import { unzipSync, zipSync } from "fflate";
import * as XLSX from "xlsx";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 64 * 1024;
const MAX_EXPANDED_BYTES = 8 * 1024 * 1024;
const MAX_SHEET_ROWS = 2048;
const MAX_COLUMNS = 64;
type ImportKind = "checkins" | "expenses" | "income";

export class ImportError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// Limit the stream even when a client omits Content-Length. Only parse the
// multipart envelope here. Both routes authorize before opening the workbook.
export async function readImportForm(req: Request): Promise<FormData> {
  const tooLarge = new ImportError("Upload too large (max 5 MB file).", 413);
  if (Number(req.headers.get("content-length")) > MAX_REQUEST_BYTES) throw tooLarge;
  const contentType = req.headers.get("content-type") || "";
  if (!req.body || !/^multipart\/form-data;/i.test(contentType)) throw new ImportError("Expected a file upload.");
  let size = 0;
  const stream = req.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > MAX_REQUEST_BYTES) throw tooLarge;
      controller.enqueue(chunk);
    },
  }));
  try {
    return await new Response(stream, { headers: { "content-type": contentType } }).formData();
  } catch {
    if (size > MAX_REQUEST_BYTES) throw tooLarge;
    throw new ImportError("Invalid file upload.");
  }
}

// Normalize the bounded ZIP so the spreadsheet parser never decompresses
// the original archive a second time using different header information.
function boundedWorkbook(bytes: Uint8Array) {
  if (bytes.length > MAX_FILE_BYTES) throw new ImportError("File too large (max 5 MB).");
  if (bytes.length < 22 || bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4) {
    throw new ImportError("Please use an unencrypted .xlsx workbook.");
  }
  let expanded = 0;
  let compressed = 0;
  const names = new Set<string>();
  const files = unzipSync(bytes, {
    filter({ name, size, originalSize, compression }) {
      expanded += originalSize;
      compressed += size;
      if (names.size >= 256 || expanded > MAX_EXPANDED_BYTES || compressed > bytes.length) {
        throw new ImportError("Workbook is too large when expanded. Copy the data into a fresh template.");
      }
      if (names.has(name) || name.includes("..") || name in Object.prototype ||
          (compression === 0 && size !== originalSize) || /vbaProject\.bin$/i.test(name)) {
        throw new ImportError("Unsupported workbook contents.");
      }
      names.add(name);
      return true;
    },
  });
  if (!files["[Content_Types].xml"] || !files["xl/workbook.xml"]) {
    throw new ImportError("Invalid .xlsx workbook.");
  }
  let cells = 0;
  for (const [name, data] of Object.entries(files)) {
    if (!/^xl\/(worksheets\/[^/]+|sharedStrings)\.xml$/i.test(name)) continue;
    const xml = new TextDecoder().decode(data);
    const tags = /<(?:\w+:)?(?:c|si|row)\b/g;
    while (tags.test(xml)) {
      if (++cells > 65536) throw new ImportError("Workbook contains too many cells.");
    }
  }
  return zipSync(files, { level: 0 });
}

export function readImportRows(bytes: Uint8Array, kind: ImportKind) {
  try {
    const book = XLSX.read(boundedWorkbook(bytes), {
      type: "array", sheets: 0, cellDates: false, cellFormula: false, cellHTML: false,
      cellText: false, nodim: true, dense: true,
    });
    const sheet = book.Sheets[book.SheetNames[0]];
    if (!sheet?.["!ref"]) throw new ImportError("Empty workbook.");
    const range = XLSX.utils.decode_range(sheet["!ref"]);
    if (range.e.r >= MAX_SHEET_ROWS || range.e.c >= MAX_COLUMNS) {
      throw new ImportError("Worksheet exceeds 2048 rows or 64 columns. Use a fresh template.");
    }
    const headers = new Set<string>();
    for (let c = range.s.c; c <= range.e.c; c++) {
      const key = sheet["!data"]?.[range.s.r]?.[c]?.v;
      if (!key) continue;
      if (typeof key !== "string" || key in Object.prototype || key === "__rowNum__" || headers.has(key)) {
        throw new ImportError("Invalid or duplicate column heading.");
      }
      headers.add(key);
    }
    const required = kind === "checkins" ? ["contact", "arrival_date"]
      : kind === "expenses" ? ["date", "amount", "category"] : ["date", "amount"];
    if (kind === "income" && headers.has("category") && !headers.has("source")) {
      throw new ImportError("Use the income template instead of the expense template.");
    }
    if (required.some(key => !headers.has(key)) ||
        (kind === "checkins" && !["first_name", "last_name", "name"].some(key => headers.has(key)))) {
      throw new ImportError("Missing required columns. Please use the matching import template.");
    }
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "", raw: true });
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("Could not read this workbook. Please use a valid .xlsx file.");
  }
}

import { NextRequest, NextResponse } from "next/server";
import { getLatestCheckinByNormalizedPhone } from "@/db/queries";
import { checkinLookupData } from "@/lib/checkinLookup";
import { normalizePhone } from "@/lib/phoneUtils";

export async function GET(req: NextRequest) {
  const phone = normalizePhone(req.nextUrl.searchParams.get("phone") || "");

  if (!phone || phone.length < 7) {
    return NextResponse.json({ found: false });
  }

  try {
    const record = await getLatestCheckinByNormalizedPhone(phone);

    if (!record) {
      return NextResponse.json({ found: false });
    }

    return NextResponse.json({
      found: true,
      data: await checkinLookupData(record),
    });
  } catch (error: any) {
    console.error("Lookup error:", error?.message || error);
    return NextResponse.json({ found: false });
  }
}

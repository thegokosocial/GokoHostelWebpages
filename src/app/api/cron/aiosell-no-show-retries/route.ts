import { NextRequest, NextResponse } from "next/server";
import { retryFailedNoShowPmsSyncs } from "@/lib/autoNoShow";

export async function POST(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const retries = await retryFailedNoShowPmsSyncs();
  return NextResponse.json({ success: true, retries });
}

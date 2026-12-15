import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { sendPushToRoles } from "@/lib/pushNotify";

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { env } = getCloudflareContext();
  const now = Math.floor(Date.now() / 1000);
  const count = await env.DB.prepare(`SELECT count(*) AS n FROM enquiry_jobs
    WHERE state IN ('unknown','failed') OR (state='sending' AND updated<=?)
    OR (state='pending' AND due<=? AND updated<=?)`)
    .bind(now - 120, now, now - 600).first("n");
  if (!count) return NextResponse.json({ count: 0 });
  const delivery = await sendPushToRoles({
    notificationType: "operations.enquiry_delivery",
    title: "Enquiry delivery needs review",
    body: `${count} email job(s) need attention. Check the enquiry recovery list.`,
    eventId: `enquiry-delivery-${Math.floor(now / 1800)}`,
    tag: "enquiry-delivery",
    url: "/admin",
  }, ["admin"]);
  return NextResponse.json({ count, delivered: delivery.delivered }, { status: delivery.delivered ? 200 : 503 });
}

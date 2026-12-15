import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { accept } from "@/lib/enquiryJobs";
import { bookingEnquirySchema } from "@/lib/bookingEnquiry";
import { EmailUnavailableError, sendBookingEnquiryEmails } from "@/lib/email";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = bookingEnquirySchema.safeParse(body);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? "Invalid enquiry";
      return NextResponse.json({ error: message }, { status: 400 });
    }

    if (parsed.data._hp?.trim()) {
      return NextResponse.json({ error: "Invalid enquiry" }, { status: 400 });
    }

    const key = req.headers.get("Idempotency-Key");
    if (key) {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key)
          || JSON.stringify(parsed.data).length > 12000) {
        return NextResponse.json({ error: "Invalid submission" }, { status: 400 });
      }
      const { env, ctx } = getCloudflareContext();
      if (["10","50","100","drain","paused"].includes(env.ENQUIRY_MODE ?? "")) {
        const status = await accept(env, key, parsed.data, req.headers.get("CF-Connecting-IP") ?? "local",
          task => ctx.waitUntil(task));
        if (status === 202) return NextResponse.json({ success: true, delivery: "queued" }, { status });
        if (status === 200) return NextResponse.json({ success: true });
        return NextResponse.json({ error: "Could not confirm your enquiry. Please try WhatsApp instead." }, { status });
      }
    }
    await sendBookingEnquiryEmails(parsed.data);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof EmailUnavailableError) {
      return NextResponse.json({ error: "Email is temporarily unavailable. Try WhatsApp instead." }, { status: 503 });
    }
    console.error("booking-enquiry send failed:", error);
    return NextResponse.json({ error: "Could not send enquiry. Please try WhatsApp instead." }, { status: 500 });
  }
}

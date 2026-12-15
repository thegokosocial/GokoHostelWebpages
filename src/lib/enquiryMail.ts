import { site } from "./site";
import { formatBookingEnquiryBody, type BookingEnquiryPayload } from "./bookingEnquiry";
export const BOOKING_EMAIL = "booking@gokohostel.com";
export const ADMIN_EMAIL = "admin@gokohostel.com";

export async function sendRecipient(email: CloudflareEnv["EMAIL"], payload: BookingEnquiryPayload, recipient: "staff" | "guest") {
  const from = { email: BOOKING_EMAIL, name: site.shortName };
  const body = formatBookingEnquiryBody(payload);
  if (recipient === "staff") return email.send({
    from,
    to: ADMIN_EMAIL,
    replyTo: payload.email,
    subject: `Booking enquiry — ${payload.name}`,
    text: body,
  });

  await email.send({
    from,
    to: payload.email,
    subject: `We received your enquiry — ${site.shortName}`,
    text: [
      `Hi ${payload.name},`,
      "",
      "Thanks for reaching out to Goko Hostel. We received your booking enquiry and will get back to you soon.",
      "",
      "If you need a faster reply, message us on WhatsApp.",
      "",
      site.shortName,
      site.url,
    ].join("\n"),
  });
}

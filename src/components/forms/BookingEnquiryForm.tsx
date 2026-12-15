"use client";

import { useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { site } from "@/lib/site";
import { bookingEnquirySchema, formatBookingEnquiryBody, type BookingEnquiryPayload } from "@/lib/bookingEnquiry";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn, todayIST } from "@/lib/utils";
import { DateRangePicker } from "@/components/dates/DateRangePicker";

export function BookingEnquiryForm() {
  const form = useForm<BookingEnquiryPayload>({
    resolver: zodResolver(bookingEnquirySchema),
    defaultValues: {
      name: "",
      email: "",
      phone: "",
      checkIn: "",
      checkOut: "",
      guests: "",
      message: "",
      _hp: "",
    },
  });

  const checkIn = form.watch("checkIn");
  const checkOut = form.watch("checkOut");
  const [submitted, setSubmitted] = useState<"whatsapp" | "email" | "queued" | null>(null);
  const submission = useRef<{ body: string; key: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  function openWhatsApp() {
    void form.handleSubmit((data) => {
      const text = encodeURIComponent(formatBookingEnquiryBody(data));
      const popup = window.open(`${site.whatsAppUrl}?text=${text}`, "_blank", "noopener,noreferrer");
      if (!popup) {
        setSubmitError("WhatsApp did not open. Allow pop-ups, then try again or send your enquiry by email.");
        return;
      }
      setSubmitted("whatsapp");
      setSubmitError(null);
    })();
  }

  function sendEnquiry() {
    void form.handleSubmit(async (data) => {
      setSubmitted(null);
      setSubmitError(null);
      setSending(true);
      try {
        const body = JSON.stringify(data);
        if (submission.current?.body !== body) submission.current = { body, key: crypto.randomUUID() };
        const res = await fetch("/api/booking-enquiry", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": submission.current.key },
          body,
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setSubmitError(json.error ?? "Could not send enquiry. Try WhatsApp instead.");
          return;
        }
        submission.current = null;
        setSubmitted(res.status === 202 ? "queued" : "email");
        form.reset();
      } catch {
        setSubmitError("Could not send enquiry. Try WhatsApp instead.");
      } finally {
        setSending(false);
      }
    })();
  }

  const fieldRing = "rounded-xl border border-brand-green/20 bg-white min-h-11 px-4 py-3 text-base text-brand-green-dark md:text-sm";

  return (
    <form
      className="mx-auto max-w-xl space-y-5 rounded-3xl border border-brand-mist bg-white p-6 shadow-card md:p-8"
      onSubmit={(e) => e.preventDefault()}
    >
      <input
        type="text"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="hidden"
        {...form.register("_hp")}
      />
      <div className="space-y-2">
        <Label htmlFor="enq-name" className="text-brand-green">
          Name
        </Label>
        <Input
          id="enq-name"
          className={cn(fieldRing, form.formState.errors.name && "border-brand-red")}
          autoComplete="name"
          aria-invalid={Boolean(form.formState.errors.name)}
          aria-describedby={form.formState.errors.name ? "enq-name-error" : undefined}
          {...form.register("name")}
        />
        {form.formState.errors.name ? (
          <p id="enq-name-error" className="text-sm text-brand-red">{form.formState.errors.name.message}</p>
        ) : null}
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="enq-email" className="text-brand-green">
            Email
          </Label>
          <Input
            id="enq-email"
            type="email"
            className={cn(fieldRing, form.formState.errors.email && "border-brand-red")}
            autoComplete="email"
            aria-invalid={Boolean(form.formState.errors.email)}
            aria-describedby={form.formState.errors.email ? "enq-email-error" : undefined}
            {...form.register("email")}
          />
          {form.formState.errors.email ? (
            <p id="enq-email-error" className="text-sm text-brand-red">{form.formState.errors.email.message}</p>
          ) : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor="enq-phone" className="text-brand-green">
            Phone
          </Label>
          <Input
            id="enq-phone"
            type="tel"
            className={cn(fieldRing, form.formState.errors.phone && "border-brand-red")}
            autoComplete="tel"
            aria-invalid={Boolean(form.formState.errors.phone)}
            aria-describedby={form.formState.errors.phone ? "enq-phone-error" : undefined}
            {...form.register("phone")}
          />
          {form.formState.errors.phone ? (
            <p id="enq-phone-error" className="text-sm text-brand-red">{form.formState.errors.phone.message}</p>
          ) : null}
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2 md:grid-cols-3">
        <div className="space-y-2 sm:col-span-2">
          <Label className="text-brand-green">Stay dates</Label>
          <DateRangePicker
            variant="marketing"
            minDate={todayIST()}
            startDate={checkIn ?? ""}
            endDate={checkOut ?? ""}
            onChange={({ startDate, endDate }) => {
              form.setValue("checkIn", startDate, { shouldValidate: true });
              form.setValue("checkOut", endDate, { shouldValidate: true });
            }}
            className={fieldRing}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="enq-guests" className="text-brand-green">
            Guests
          </Label>
          <Input
            id="enq-guests"
            inputMode="numeric"
            placeholder="e.g. 2"
            className={fieldRing}
            aria-invalid={Boolean(form.formState.errors.guests)}
            {...form.register("guests")}
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="enq-msg" className="text-brand-green">
          Message
        </Label>
        <Textarea
          id="enq-msg"
          rows={5}
          placeholder="Dates flexible? Room type? Special requests?"
          className={cn(
            fieldRing,
            "min-h-[140px] resize-y py-3",
            form.formState.errors.message && "border-brand-red"
          )}
          aria-invalid={Boolean(form.formState.errors.message)}
          aria-describedby={form.formState.errors.message ? "enq-msg-error" : undefined}
          {...form.register("message")}
        />
        {form.formState.errors.message ? (
          <p id="enq-msg-error" className="text-sm text-brand-red">{form.formState.errors.message.message}</p>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row">
        <Button
          type="button"
          variant="cta"
          className="flex-1"
          onClick={() => {
            setSubmitted(null);
            setSubmitError(null);
            openWhatsApp();
          }}
        >
          Send via WhatsApp
        </Button>
        <Button
          type="button"
          variant="ctaOutline"
          className="flex-1"
          disabled={sending}
          onClick={sendEnquiry}
        >
          {sending ? "Sending…" : "Send enquiry"}
        </Button>
      </div>
      {submitError ? (
        <p className="text-center text-sm text-brand-red" role="alert">
          {submitError}
        </p>
      ) : null}
      {submitted ? (
        <p className="text-center text-sm text-brand-green-dark/80" role="status">
          {submitted === "queued" ? "We received your enquiry. Your confirmation email is pending." : submitted === "whatsapp"
            ? "If WhatsApp did not open, check your pop-up settings."
            : "Thanks — we received your enquiry and sent a confirmation to your email."}
        </p>
      ) : null}
    </form>
  );
}

// Supabase Edge Function: booking-notifications
// Handles transactional emails (booking confirmed/cancelled, account approved)
// and scheduled reminder sweeps via Resend (https://resend.com).
//
// Deploy with:
//   supabase functions deploy booking-notifications
// Supports two email providers (automatically selects Gmail Relay if configured):
//   Option A (Free, works with @cuhk.edu.hk without a custom domain):
//     supabase secrets set GMAIL_RELAY_URL="https://script.google.com/macros/s/.../exec"
//     supabase secrets set GMAIL_RELAY_SECRET="some-long-secret-phrase"
//   Option B (Resend):
//     supabase secrets set RESEND_API_KEY=re_xxxxxxxxx
//     supabase secrets set FROM_EMAIL="ICM Scheduler <bookings@yourdomain.edu.hk>"
//   Scheduled reminders secret:
//     supabase secrets set CRON_SECRET=some-long-random-string

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const TIMEZONE = "Asia/Hong_Kong";

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parseEmailList(raw: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(raw ?? "").split(/[,;\n]+/)) {
    const cleaned = part.trim().toLowerCase();
    if (cleaned && cleaned.includes("@") && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function formatHKT(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-HK", {
      timeZone: TIMEZONE,
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso)) + " HKT";
  } catch {
    return iso;
  }
}

async function sendResendEmail(params: {
  apiKey: string;
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
}): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: params.from,
      to: params.to,
      subject: params.subject,
      html: params.html,
      text: params.text,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    return { ok: false, error: `Resend HTTP ${res.status}: ${errText}` };
  }
  return { ok: true };
}

async function sendViaGmailRelay(params: {
  url: string;
  secret: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  senderName?: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(params.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      body: JSON.stringify({
        secret: params.secret,
        to: params.to,
        subject: params.subject,
        html: params.html,
        text: params.text,
        senderName: params.senderName ?? "ICM Resource & Equipment Scheduler",
      }),
    });

    const raw = await res.text();
    if (!res.ok) {
      return { ok: false, error: `Gmail Relay HTTP ${res.status}: ${raw.slice(0, 300)}` };
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (parsed && parsed.ok === true) {
      return { ok: true };
    }
    return {
      ok: false,
      error: `Gmail Relay rejected: ${String(parsed?.error ?? raw.slice(0, 300))}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: `Gmail Relay request failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

interface MailConfig {
  gmailRelayUrl: string;
  gmailRelaySecret: string;
  resendApiKey: string;
  fromEmail: string;
}

async function sendEmail(
  config: MailConfig,
  message: { to: string[]; subject: string; html: string; text: string },
): Promise<{ ok: boolean; error?: string }> {
  const result = config.gmailRelayUrl
    ? await sendViaGmailRelay({
        url: config.gmailRelayUrl,
        secret: config.gmailRelaySecret,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
      })
    : await sendResendEmail({
        apiKey: config.resendApiKey,
        from: config.fromEmail,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
      });

  if (!result.ok) {
    console.error("Email delivery failed:", result.error);
  }
  return result;
}

function buildBookingEmail(
  kind: "confirmed" | "cancelled" | "reminder",
  data: {
    title: string;
    resourceName: string;
    location: string;
    startTime: string;
    endTime: string;
    userName: string;
    piOrGroup: string;
    notes: string;
  },
) {
  const subjectMap = {
    confirmed: `Booking Confirmed: ${data.resourceName} (${formatHKT(data.startTime)})`,
    cancelled: `Booking Cancelled: ${data.resourceName} (${formatHKT(data.startTime)})`,
    reminder: `Upcoming Booking Reminder: ${data.resourceName} (${formatHKT(data.startTime)})`,
  };
  const headingMap = {
    confirmed: "Your reservation is confirmed",
    cancelled: "A reservation has been cancelled",
    reminder: "Reminder: your reservation starts soon",
  };

  const startLabel = formatHKT(data.startTime);
  const endLabel = formatHKT(data.endTime);

  const text = [
    headingMap[kind],
    "",
    `Title: ${data.title}`,
    `Resource: ${data.resourceName}${data.location ? ` (${data.location})` : ""}`,
    `Start: ${startLabel}`,
    `End: ${endLabel}`,
    `Booked By: ${data.userName}${data.piOrGroup ? ` — ${data.piOrGroup}` : ""}`,
    data.notes ? `Notes: ${data.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto;">
      <div style="background: #0f766e; color: #ffffff; padding: 16px 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; font-size: 18px;">${escapeHtml(headingMap[kind])}</h2>
      </div>
      <div style="border: 1px solid #cbd5e1; border-top: 0; padding: 20px; border-radius: 0 0 8px 8px; background: #ffffff;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr><td style="padding: 6px 0; color: #475569; width: 120px;"><strong>Title</strong></td><td>${escapeHtml(data.title)}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>Resource</strong></td><td>${escapeHtml(data.resourceName)}${data.location ? ` (${escapeHtml(data.location)})` : ""}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>Start</strong></td><td>${escapeHtml(startLabel)}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>End</strong></td><td>${escapeHtml(endLabel)}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>Booked By</strong></td><td>${escapeHtml(data.userName)}${data.piOrGroup ? ` — ${escapeHtml(data.piOrGroup)}` : ""}</td></tr>
          ${data.notes ? `<tr><td style="padding: 6px 0; color: #475569;"><strong>Notes</strong></td><td>${escapeHtml(data.notes)}</td></tr>` : ""}
        </table>
      </div>
    </div>
  `;

  return { subject: subjectMap[kind], html, text };
}

function buildStaffBookingEmail(
  kind: "confirmed" | "cancelled",
  data: {
    title: string;
    resourceName: string;
    location: string;
    contactPerson: string;
    startTime: string;
    endTime: string;
    userName: string;
    userEmail: string;
    userPhone: string;
    piOrGroup: string;
    projectOrGrant: string;
    billingTier: string;
    estimatedFeeHkd: number;
    extraDetails: Record<string, unknown>;
    notes: string;
  },
) {
  const startLabel = formatHKT(data.startTime);
  const endLabel = formatHKT(data.endTime);
  const subject =
    kind === "confirmed"
      ? `[ICM Booking] ${data.resourceName} booked by ${data.userName} (${startLabel})`
      : `[ICM Booking Cancelled] ${data.resourceName} — ${data.userName} (${startLabel})`;
  const heading =
    kind === "confirmed"
      ? "New equipment / room booking notification"
      : "Booking cancellation notification";
  const headerBg = kind === "confirmed" ? "#0f766e" : "#b91c1c";

  const ex = data.extraDetails || {};
  const setupParts = [
    ex.participants ? `Participants: ${ex.participants}` : "",
    ex.computer_setup ? "Computer setup: Yes" : "",
    ex.provide_tea ? "Tea: Yes" : "",
  ].filter(Boolean);
  const setupLine = setupParts.join(" · ");
  const feeLabel = `HK$${Number(data.estimatedFeeHkd || 0).toFixed(0)}${data.billingTier ? ` (${data.billingTier})` : ""}`;

  const text = [
    heading,
    "",
    data.contactPerson ? `To: ${data.contactPerson}` : "",
    `Resource: ${data.resourceName}${data.location ? ` (${data.location})` : ""}`,
    `Title: ${data.title}`,
    `Start: ${startLabel}`,
    `End: ${endLabel}`,
    `Booked By: ${data.userName}${data.userEmail ? ` <${data.userEmail}>` : ""}`,
    data.userPhone ? `Phone: ${data.userPhone}` : "",
    data.piOrGroup ? `PI / Group: ${data.piOrGroup}` : "",
    data.projectOrGrant ? `Project / Grant: ${data.projectOrGrant}` : "",
    `Est. Fee: ${feeLabel}`,
    setupLine ? `Room Setup: ${setupLine}` : "",
    data.notes ? `Notes: ${data.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; max-width: 580px; margin: 0 auto;">
      <div style="background: ${headerBg}; color: #ffffff; padding: 16px 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; font-size: 18px;">${escapeHtml(heading)}</h2>
      </div>
      <div style="border: 1px solid #cbd5e1; border-top: 0; padding: 20px; border-radius: 0 0 8px 8px; background: #ffffff;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr><td style="padding: 6px 0; color: #475569; width: 130px;"><strong>Resource</strong></td><td>${escapeHtml(data.resourceName)}${data.location ? ` (${escapeHtml(data.location)})` : ""}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>Title</strong></td><td>${escapeHtml(data.title)}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>Start</strong></td><td>${escapeHtml(startLabel)}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>End</strong></td><td>${escapeHtml(endLabel)}</td></tr>
          <tr><td style="padding: 6px 0; color: #475569;"><strong>Booked By</strong></td><td>${escapeHtml(data.userName)}${data.userEmail ? ` &lt;${escapeHtml(data.userEmail)}&gt;` : ""}</td></tr>
          ${data.userPhone ? `<tr><td style="padding: 6px 0; color: #475569;"><strong>Phone</strong></td><td>${escapeHtml(data.userPhone)}</td></tr>` : ""}
          ${data.piOrGroup ? `<tr><td style="padding: 6px 0; color: #475569;"><strong>PI / Group</strong></td><td>${escapeHtml(data.piOrGroup)}</td></tr>` : ""}
          ${data.projectOrGrant ? `<tr><td style="padding: 6px 0; color: #475569;"><strong>Project / Grant</strong></td><td>${escapeHtml(data.projectOrGrant)}</td></tr>` : ""}
          <tr><td style="padding: 6px 0; color: #475569;"><strong>Est. Fee</strong></td><td>${escapeHtml(feeLabel)}</td></tr>
          ${setupLine ? `<tr><td style="padding: 6px 0; color: #475569;"><strong>Room Setup</strong></td><td>${escapeHtml(setupLine)}</td></tr>` : ""}
          ${data.notes ? `<tr><td style="padding: 6px 0; color: #475569;"><strong>Notes</strong></td><td>${escapeHtml(data.notes)}</td></tr>` : ""}
        </table>
      </div>
    </div>
  `;

  return { subject, html, text };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ sent: false, error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const gmailRelayUrl = (Deno.env.get("GMAIL_RELAY_URL") ?? "").trim();
  const gmailRelaySecret = Deno.env.get("GMAIL_RELAY_SECRET") ?? "";
  const resendApiKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const fromEmail =
    Deno.env.get("FROM_EMAIL") ?? "ICM Scheduler <onboarding@resend.dev>";
  const cronSecret = Deno.env.get("CRON_SECRET") ?? "";

  const mailConfig: MailConfig = {
    gmailRelayUrl,
    gmailRelaySecret,
    resendApiKey,
    fromEmail,
  };
  const provider = gmailRelayUrl ? "gmail_relay" : "resend";

  let payload: Record<string, unknown> = {};
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ sent: false, error: "Invalid JSON body" }, 400);
  }

  const action = String(payload.action ?? "");

  if (!gmailRelayUrl && !resendApiKey) {
    return jsonResponse({
      sent: false,
      reason: "Neither GMAIL_RELAY_URL nor RESEND_API_KEY is configured",
    });
  }

  // --------------------------------------------------------------------------
  // Action 1: Scheduled reminders (triggered by GitHub Actions cron)
  // --------------------------------------------------------------------------
  if (action === "send_due_reminders") {
    const providedSecret = req.headers.get("x-cron-secret") ?? "";
    if (!cronSecret || providedSecret !== cronSecret) {
      return jsonResponse({ sent: false, error: "Unauthorized cron request" }, 401);
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const now = new Date();
    const twoHoursLater = new Date(now.getTime() + 2 * 60 * 60 * 1000);

    const { data: dueRows, error } = await adminClient
      .from("reservations")
      .select(
        "id, title, notes, start_time, end_time, user_id, resource_id, profiles(email, full_name, pi_or_group), resources(name, location)",
      )
      .eq("status", "confirmed")
      .eq("booking_type", "reservation")
      .eq("reminder_sent", false)
      .gte("start_time", now.toISOString())
      .lte("start_time", twoHoursLater.toISOString());

    if (error) {
      return jsonResponse({ sent: false, error: error.message }, 500);
    }

    let sentCount = 0;
    const errors: string[] = [];

    for (const row of dueRows ?? []) {
      const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
      const resource = Array.isArray(row.resources) ? row.resources[0] : row.resources;
      if (!profile?.email) continue;

      const emailContent = buildBookingEmail("reminder", {
        title: row.title,
        resourceName: resource?.name ?? "Resource",
        location: resource?.location ?? "",
        startTime: row.start_time,
        endTime: row.end_time,
        userName: profile.full_name ?? profile.email,
        piOrGroup: profile.pi_or_group ?? "",
        notes: row.notes ?? "",
      });

      const result = await sendEmail(mailConfig, {
        to: [profile.email],
        ...emailContent,
      });

      if (result.ok) {
        await adminClient
          .from("reservations")
          .update({ reminder_sent: true })
          .eq("id", row.id);
        sentCount += 1;
      } else if (result.error) {
        errors.push(result.error);
      }
    }

    return jsonResponse({
      sent: sentCount > 0,
      provider,
      checked: (dueRows ?? []).length,
      sentCount,
      errors,
    });
  }

  // --------------------------------------------------------------------------
  // Action 2: Authenticated transactional notifications
  // --------------------------------------------------------------------------
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ sent: false, error: "Missing authorization token" }, 401);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const {
    data: { user },
    error: authError,
  } = await userClient.auth.getUser();
  if (authError || !user) {
    return jsonResponse({ sent: false, error: "Invalid user session" }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey);

  if (action === "booking_confirmed" || action === "booking_cancelled") {
    const reservationId = String(payload.reservation_id ?? "");
    if (!reservationId) {
      return jsonResponse({ sent: false, error: "Missing reservation_id" }, 400);
    }

    const { data: row, error } = await adminClient
      .from("reservations")
      .select(
        "id, title, project_or_grant, notes, start_time, end_time, user_id, resource_id, billing_tier, estimated_fee_hkd, extra_details, profiles(email, full_name, pi_or_group, phone), resources(name, location, contact_person, contact_email, notify_contact_on_booking)",
      )
      .eq("id", reservationId)
      .single();

    if (error || !row) {
      return jsonResponse({ sent: false, error: "Reservation not found" }, 404);
    }

    // Verify caller owns the reservation or is an approved admin
    const { data: callerProfile } = await adminClient
      .from("profiles")
      .select("role, approval_status")
      .eq("id", user.id)
      .single();
    const isAdmin =
      callerProfile?.role === "admin" &&
      callerProfile?.approval_status === "approved";

    if (row.user_id !== user.id && !isAdmin) {
      return jsonResponse({ sent: false, error: "Forbidden" }, 403);
    }

    const { data: settings } = await adminClient
      .from("system_settings")
      .select("email_notifications_enabled")
      .eq("id", 1)
      .maybeSingle();

    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const resource = Array.isArray(row.resources) ? row.resources[0] : row.resources;
    const kind = action === "booking_confirmed" ? "confirmed" : "cancelled";
    const errors: string[] = [];

    let userSent = false;
    if (settings?.email_notifications_enabled && profile?.email) {
      const emailContent = buildBookingEmail(kind, {
        title: row.title,
        resourceName: resource?.name ?? "Resource",
        location: resource?.location ?? "",
        startTime: row.start_time,
        endTime: row.end_time,
        userName: profile.full_name ?? profile.email,
        piOrGroup: profile.pi_or_group ?? "",
        notes: row.notes ?? "",
      });

      const userResult = await sendEmail(mailConfig, {
        to: [profile.email],
        ...emailContent,
      });
      userSent = userResult.ok;
      if (userResult.error) errors.push(userResult.error);
    }

    let staffSent = false;
    const staffRecipients = resource?.notify_contact_on_booking
      ? parseEmailList(resource.contact_email)
      : [];

    if (staffRecipients.length > 0) {
      const staffContent = buildStaffBookingEmail(kind, {
        title: row.title,
        resourceName: resource?.name ?? "Resource",
        location: resource?.location ?? "",
        contactPerson: resource?.contact_person ?? "",
        startTime: row.start_time,
        endTime: row.end_time,
        userName: profile?.full_name ?? profile?.email ?? "Researcher",
        userEmail: profile?.email ?? "",
        userPhone: profile?.phone ?? "",
        piOrGroup: profile?.pi_or_group ?? "",
        projectOrGrant: row.project_or_grant ?? "",
        billingTier: row.billing_tier ?? "",
        estimatedFeeHkd: Number(row.estimated_fee_hkd ?? 0),
        extraDetails: (row.extra_details as Record<string, unknown>) ?? {},
        notes: row.notes ?? "",
      });

      const staffResult = await sendEmail(mailConfig, {
        to: staffRecipients,
        ...staffContent,
      });
      staffSent = staffResult.ok;
      if (staffResult.error) errors.push(staffResult.error);
    }

    return jsonResponse({
      sent: userSent || staffSent,
      provider,
      userSent,
      staffSent,
      staffRecipients,
      errors,
    });
  }

  if (action === "account_approved") {
    const targetUserId = String(payload.user_id ?? "");
    const { data: callerProfile } = await adminClient
      .from("profiles")
      .select("role, approval_status")
      .eq("id", user.id)
      .single();

    if (
      callerProfile?.role !== "admin" ||
      callerProfile?.approval_status !== "approved"
    ) {
      return jsonResponse({ sent: false, error: "Admin access required" }, 403);
    }

    const { data: targetProfile } = await adminClient
      .from("profiles")
      .select("email, full_name")
      .eq("id", targetUserId)
      .single();

    if (!targetProfile?.email) {
      return jsonResponse({ sent: false, reason: "Target user not found" }, 404);
    }

    const result = await sendEmail(mailConfig, {
      to: [targetProfile.email],
      subject: "Your ICM Booking Account Has Been Approved",
      text: `Hello ${targetProfile.full_name},\n\nYour ICM Resource & Equipment Scheduler account has been approved. You can now sign in and reserve available instruments and shared rooms.`,
      html: `<p>Hello ${escapeHtml(targetProfile.full_name)},</p><p>Your <strong>ICM Resource &amp; Equipment Scheduler</strong> account has been approved. You can now sign in and reserve available instruments and shared rooms.</p>`,
    });

    return jsonResponse({ sent: result.ok, provider, error: result.error });
  }

  return jsonResponse({ sent: false, error: `Unknown action: ${action}` }, 400);
});

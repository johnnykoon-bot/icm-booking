// Supabase Edge Function: admin-manage-users
// Allows approved Admins to create users (pre-confirmed, without replacing the Admin session),
// reset a user's password, or delete a user account.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const VALID_TIERS = new Set(["icm_staff", "icm_pi", "non_icm_pi", "external"]);
const VALID_ROLES = new Set(["user", "admin"]);

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ ok: false, error: "Missing authorization token." }, 401);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const {
    data: { user: caller },
    error: authError,
  } = await userClient.auth.getUser();

  if (authError || !caller) {
    return jsonResponse({ ok: false, error: "Invalid or expired session." }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey);
  const { data: callerProfile, error: profileErr } = await adminClient
    .from("profiles")
    .select("role, approval_status, valid_until")
    .eq("id", caller.id)
    .single();

  const todayHKT = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const callerExpired = Boolean(
    callerProfile?.valid_until && String(callerProfile.valid_until) < todayHKT,
  );

  if (
    profileErr ||
    callerProfile?.role !== "admin" ||
    callerProfile?.approval_status !== "approved" ||
    callerExpired
  ) {
    return jsonResponse({ ok: false, error: "Admin access required." }, 403);
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const action = String(payload.action ?? "");

  if (action === "create_user") {
    const email = String(payload.email ?? "").trim().toLowerCase();
    const password = String(payload.password ?? "");
    const full_name = String(payload.full_name ?? "").trim();
    const pi_or_group = String(payload.pi_or_group ?? "").trim();
    const department_or_role = String(payload.department_or_role ?? "").trim();
    const phone = String(payload.phone ?? "").trim();
    const rawRole = String(payload.role ?? "user");
    const role = VALID_ROLES.has(rawRole) ? rawRole : "user";
    const rawTier = String(payload.user_tier ?? "icm_pi");
    const user_tier = VALID_TIERS.has(rawTier) ? rawTier : "icm_pi";
    const rawValidUntil = String(payload.valid_until ?? "").trim();
    let valid_until: string | null = null;
    if (rawValidUntil) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawValidUntil)) {
        return jsonResponse({ ok: false, error: "Valid until date must be YYYY-MM-DD." }, 400);
      }
      valid_until = rawValidUntil;
    }
    const approval_status = valid_until && valid_until < todayHKT ? "suspended" : "approved";
    const resource_ids = Array.isArray(payload.resource_ids)
      ? payload.resource_ids.map((id) => String(id)).filter(Boolean)
      : [];

    if (!email || !email.includes("@")) {
      return jsonResponse({ ok: false, error: "A valid email address is required." }, 400);
    }
    if (!full_name) {
      return jsonResponse({ ok: false, error: "Full name is required." }, 400);
    }
    if (password.length < 6) {
      return jsonResponse({ ok: false, error: "Password must be at least 6 characters." }, 400);
    }

    const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { created_by_admin: true },
      user_metadata: {
        full_name,
        pi_or_group,
        department_or_role,
        phone,
      },
    });

    if (createErr || !created?.user) {
      return jsonResponse(
        { ok: false, error: createErr?.message ?? "Could not create user." },
        400,
      );
    }

    const newUserId = created.user.id;

    // Ensure profile reflects requested role, billing tier, validity date, and approval status
    const { error: updateErr } = await adminClient
      .from("profiles")
      .upsert({
        id: newUserId,
        email,
        full_name,
        pi_or_group,
        department_or_role,
        phone,
        role,
        user_tier,
        valid_until,
        approval_status,
      });

    if (updateErr) {
      return jsonResponse({ ok: false, error: updateErr.message }, 500);
    }

    if (resource_ids.length > 0) {
      const rows = resource_ids.map((resource_id) => ({
        resource_id,
        user_id: newUserId,
        granted_by: caller.id,
      }));
      const { error: permErr } = await adminClient
        .from("resource_permissions")
        .insert(rows);
      if (permErr) {
        return jsonResponse({ ok: false, error: permErr.message }, 500);
      }
    }

    return jsonResponse({ ok: true, user_id: newUserId, email });
  }

  if (action === "reset_password") {
    const user_id = String(payload.user_id ?? "").trim();
    const password = String(payload.password ?? "");
    if (!user_id) {
      return jsonResponse({ ok: false, error: "Missing user_id." }, 400);
    }
    if (password.length < 6) {
      return jsonResponse({ ok: false, error: "New password must be at least 6 characters." }, 400);
    }

    const { error: resetErr } = await adminClient.auth.admin.updateUserById(user_id, {
      password,
      email_confirm: true,
    });
    if (resetErr) {
      return jsonResponse({ ok: false, error: resetErr.message }, 400);
    }
    return jsonResponse({ ok: true });
  }

  if (action === "delete_user") {
    const user_id = String(payload.user_id ?? "").trim();
    if (!user_id) {
      return jsonResponse({ ok: false, error: "Missing user_id." }, 400);
    }
    if (user_id === caller.id) {
      return jsonResponse({ ok: false, error: "You cannot delete your own admin account." }, 400);
    }

    const { error: delErr } = await adminClient.auth.admin.deleteUser(user_id);
    if (delErr) {
      return jsonResponse({ ok: false, error: delErr.message }, 400);
    }
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ ok: false, error: `Unknown action: ${action}` }, 400);
});

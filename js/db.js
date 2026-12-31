// ICM Resource & Equipment Scheduler — Unified Database Adapter
// Switches seamlessly between:
//  - LocalDemoAdapter (localStorage, zero network requests, works offline)
//  - SupabaseAdapter (PostgreSQL + Auth + RLS + Edge Functions)
//    Note: @supabase/supabase-js is dynamically imported ONLY when configured.

import { createDemoSeedData } from "./seed-data.js";

function generateUUID() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const RESIZE_THRESHOLD_BYTES = 1200 * 1024;

function extFromMime(mime) {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return "jpg";
}

async function prepareImageForUpload(file) {
  if (!file) throw new Error("No image file selected.");
  const mime = String(file.type || "").toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.includes(mime)) {
    throw new Error("Please select a JPEG, PNG, WebP, or GIF image.");
  }

  let blob = file;
  let contentType = mime;

  if (
    file.size > RESIZE_THRESHOLD_BYTES &&
    mime !== "image/gif" &&
    typeof createImageBitmap === "function" &&
    typeof document !== "undefined"
  ) {
    try {
      const bitmap = await createImageBitmap(file);
      const maxDim = 1400;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      if (typeof bitmap.close === "function") bitmap.close();
      const resized = await new Promise((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/jpeg", 0.85)
      );
      if (resized && resized.size > 0 && resized.size < file.size) {
        blob = resized;
        contentType = "image/jpeg";
      }
    } catch {
      // Fallback to original file if canvas optimization is unavailable
    }
  }

  if (blob.size > MAX_UPLOAD_BYTES) {
    throw new Error("Image is larger than 5 MB even after compression. Please pick a smaller photo.");
  }

  return { blob, contentType, ext: extFromMime(contentType) };
}

function enrichReservations(reservations, profiles, resources) {
  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const resourceMap = new Map(resources.map((r) => [r.id, r]));
  return reservations.map((res) => {
    const owner = profileMap.get(res.user_id);
    const resource = resourceMap.get(res.resource_id);
    return {
      ...res,
      user_name: owner?.full_name || res.user_name || (res.booking_type === "maintenance" ? "Admin Maintenance" : "Reserved"),
      user_email: owner?.email || res.user_email || "",
      pi_or_group: owner?.pi_or_group || res.pi_or_group || "",
      resource_name: resource?.name || res.resource_name || "Resource",
      resource_category: resource?.category || res.resource_category || "instrument",
      resource_group: resource?.sub_group || res.resource_group || "General",
      resource_location: resource?.location || res.resource_location || "",
      resource_image: resource?.image_url || "",
      billing_tier: res.billing_tier || owner?.user_tier || "icm_pi",
      units_count: Number(res.units_count || 1),
      estimated_fee_hkd: Number(res.estimated_fee_hkd || 0),
      extra_details: res.extra_details || {},
    };
  });
}

// ============================================================================
// 1. Local Demo Adapter (localStorage)
// ============================================================================
function createLocalDemoAdapter(config) {
  const key = config.DEMO_STORAGE_KEY || "icm_booking_demo_v1";

  function loadState() {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.resources) && Array.isArray(parsed.profiles)) {
          return parsed;
        }
      }
    } catch {
      // Fallback to fresh seed if localStorage is unavailable or corrupt
    }
    const seed = createDemoSeedData();
    saveState(seed);
    return seed;
  }

  function saveState(state) {
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      // Ignore quota errors in restricted browsing contexts
    }
  }

  function getDemoTodayHKT() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Hong_Kong",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }

  function sweepExpiredDemoProfiles(state) {
    const today = getDemoTodayHKT();
    let changed = false;
    for (const p of state.profiles || []) {
      if (p.approval_status === "approved" && p.valid_until && String(p.valid_until).slice(0, 10) < today) {
        p.approval_status = "suspended";
        changed = true;
      }
    }
    if (changed) saveState(state);
    return state;
  }

  function buildSnapshot(state) {
    sweepExpiredDemoProfiles(state);
    const currentUser =
      state.currentUserId
        ? state.profiles.find((p) => p.id === state.currentUserId) || null
        : null;
    const resources = [...state.resources].sort(
      (a, b) => Number(a.sort_order || 100) - Number(b.sort_order || 100)
    );
    const reservations = enrichReservations(state.reservations, state.profiles, resources);
    const announcements = [...state.announcements].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
    return {
      isDemoMode: true,
      currentUser,
      profiles: [...state.profiles],
      resources,
      resourcePermissions: [...state.resource_permissions],
      reservations,
      announcements,
      systemSettings: { ...state.system_settings },
    };
  }

  return {
    isDemoMode: true,

    async init() {
      return buildSnapshot(loadState());
    },

    async loadAll() {
      return buildSnapshot(loadState());
    },

    async resetDemoData() {
      const seed = createDemoSeedData();
      saveState(seed);
      return buildSnapshot(seed);
    },

    async switchDemoUser(userId) {
      const state = loadState();
      state.currentUserId = userId || null;
      saveState(state);
      return buildSnapshot(state);
    },

    async signIn(email, _password) {
      const state = loadState();
      const norm = String(email || "").trim().toLowerCase();
      const user = state.profiles.find((p) => p.email.toLowerCase() === norm);
      if (!user) {
        throw new Error("In Demo Mode, enter a demo user email or use the quick switcher in the top ribbon.");
      }
      state.currentUserId = user.id;
      saveState(state);
      return buildSnapshot(state);
    },

    async signUp({ email, full_name, pi_or_group, department_or_role, phone }) {
      const state = loadState();
      const norm = String(email || "").trim().toLowerCase();
      if (!norm) throw new Error("Email is required.");
      if (state.profiles.some((p) => p.email.toLowerCase() === norm)) {
        throw new Error("An account with this email already exists.");
      }
      const allowed = state.system_settings?.allowed_email_domains || [];
      if (allowed.length > 0) {
        const domain = norm.split("@")[1] || "";
        if (!allowed.map((d) => d.toLowerCase().trim()).includes(domain)) {
          throw new Error(`Email domain "${domain}" is not allowed (allowed: ${allowed.join(", ")}).`);
        }
      }
      const newProfile = {
        id: generateUUID(),
        email: norm,
        full_name: String(full_name || norm.split("@")[0]).trim(),
        pi_or_group: String(pi_or_group || "").trim(),
        department_or_role: String(department_or_role || "").trim(),
        phone: String(phone || "").trim(),
        role: "user",
        user_tier: "icm_pi",
        approval_status: state.system_settings?.require_admin_approval ? "pending" : "approved",
        valid_until: null,
        weekly_quota_hours_override: null,
        created_at: new Date().toISOString(),
      };
      state.profiles.push(newProfile);
      state.currentUserId = newProfile.id;
      saveState(state);
      return { snapshot: buildSnapshot(state), needsEmailConfirm: false };
    },

    async signOut() {
      const state = loadState();
      state.currentUserId = null;
      saveState(state);
      return buildSnapshot(state);
    },

    async changeOwnPassword(newPassword) {
      if (String(newPassword || "").length < 8) {
        throw new Error("Password must be at least 8 characters.");
      }
      return true;
    },

    async sendPasswordReset(email) {
      if (!String(email || "").trim()) throw new Error("Email is required.");
      return true;
    },

    onPasswordRecovery() {
      // No-op in local demo mode
    },

    async createReservation(payload) {
      const state = loadState();
      const nowIso = new Date().toISOString();
      const row = {
        id: generateUUID(),
        resource_id: payload.resource_id,
        user_id: payload.user_id,
        booking_type: payload.booking_type || "reservation",
        title: String(payload.title || "").trim(),
        project_or_grant: String(payload.project_or_grant || "").trim(),
        notes: String(payload.notes || "").trim(),
        start_time: payload.start_time,
        end_time: payload.end_time,
        billing_tier: payload.billing_tier || "icm_pi",
        units_count: Number(payload.units_count || 1),
        estimated_fee_hkd: Number(payload.estimated_fee_hkd || 0),
        extra_details: payload.extra_details || {},
        status: "confirmed",
        reminder_sent: false,
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.reservations.push(row);
      saveState(state);
      return { row, snapshot: buildSnapshot(state) };
    },

    async updateReservation(id, patch) {
      const state = loadState();
      const idx = state.reservations.findIndex((r) => r.id === id);
      if (idx === -1) throw new Error("Reservation not found.");
      state.reservations[idx] = {
        ...state.reservations[idx],
        ...patch,
        updated_at: new Date().toISOString(),
      };
      saveState(state);
      return { row: state.reservations[idx], snapshot: buildSnapshot(state) };
    },

    async cancelReservation(id) {
      return this.updateReservation(id, { status: "cancelled" });
    },

    async deleteReservation(id) {
      const state = loadState();
      state.reservations = state.reservations.filter((r) => r.id !== id);
      saveState(state);
      return buildSnapshot(state);
    },

    async updateProfile(id, patch) {
      const state = loadState();
      const idx = state.profiles.findIndex((p) => p.id === id);
      if (idx === -1) throw new Error("Profile not found.");
      const next = { ...state.profiles[idx], ...patch };
      const today = getDemoTodayHKT();
      if (next.approval_status === "approved" && next.valid_until && String(next.valid_until).slice(0, 10) < today) {
        next.approval_status = "suspended";
      }
      state.profiles[idx] = next;
      saveState(state);
      return buildSnapshot(state);
    },

    async adminCreateUser({
      email,
      full_name,
      pi_or_group = "",
      department_or_role = "",
      phone = "",
      role = "user",
      user_tier = "icm_pi",
      valid_until = null,
      resource_ids = [],
      granted_by = null,
    }) {
      const state = loadState();
      const norm = String(email || "").trim().toLowerCase();
      if (!norm) throw new Error("Email is required.");
      if (state.profiles.some((p) => p.email.toLowerCase() === norm)) {
        throw new Error("An account with this email already exists.");
      }
      const userId = generateUUID();
      const nowIso = new Date().toISOString();
      const cleanValidUntil = valid_until ? String(valid_until).slice(0, 10) : null;
      const approvalStatus = cleanValidUntil && cleanValidUntil < getDemoTodayHKT() ? "suspended" : "approved";
      state.profiles.push({
        id: userId,
        email: norm,
        full_name: String(full_name || norm.split("@")[0]).trim(),
        pi_or_group: String(pi_or_group || "").trim(),
        department_or_role: String(department_or_role || "").trim(),
        phone: String(phone || "").trim(),
        role: role === "admin" ? "admin" : "user",
        user_tier,
        valid_until: cleanValidUntil,
        approval_status: approvalStatus,
        weekly_quota_hours_override: null,
        created_at: nowIso,
      });
      for (const rid of resource_ids) {
        state.resource_permissions.push({
          id: generateUUID(),
          resource_id: rid,
          user_id: userId,
          granted_by: granted_by || state.currentUserId || null,
          granted_at: nowIso,
        });
      }
      saveState(state);
      return { user_id: userId, snapshot: buildSnapshot(state) };
    },

    async adminResetPassword(_userId, _newPassword) {
      return buildSnapshot(loadState());
    },

    async adminDeleteUser(userId) {
      const state = loadState();
      if (userId === state.currentUserId) {
        throw new Error("You cannot delete your own admin account.");
      }
      state.profiles = state.profiles.filter((p) => p.id !== userId);
      state.resource_permissions = state.resource_permissions.filter((p) => p.user_id !== userId);
      state.reservations = state.reservations.filter((r) => r.user_id !== userId);
      saveState(state);
      return buildSnapshot(state);
    },

    async setUserPermissions(userId, resourceIds, grantedBy) {
      const state = loadState();
      state.resource_permissions = state.resource_permissions.filter((p) => p.user_id !== userId);
      const nowIso = new Date().toISOString();
      for (const rid of resourceIds) {
        state.resource_permissions.push({
          id: generateUUID(),
          resource_id: rid,
          user_id: userId,
          granted_by: grantedBy || null,
          granted_at: nowIso,
        });
      }
      saveState(state);
      return buildSnapshot(state);
    },

    async setResourceAuthorizedUsers(resourceId, userIds, grantedBy) {
      const state = loadState();
      state.resource_permissions = state.resource_permissions.filter(
        (p) => p.resource_id !== resourceId
      );
      const nowIso = new Date().toISOString();
      for (const uid of userIds) {
        state.resource_permissions.push({
          id: generateUUID(),
          resource_id: resourceId,
          user_id: uid,
          granted_by: grantedBy || null,
          granted_at: nowIso,
        });
      }
      saveState(state);
      return buildSnapshot(state);
    },

    async uploadResourcePhoto(file, _resourceHint = "item") {
      const { blob } = await prepareImageForUpload(file);
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read image file."));
        reader.readAsDataURL(blob);
      });
    },

    async saveResource(payload) {
      const state = loadState();
      if (payload.id) {
        const idx = state.resources.findIndex((r) => r.id === payload.id);
        if (idx === -1) throw new Error("Resource not found.");
        state.resources[idx] = { ...state.resources[idx], ...payload };
      } else {
        state.resources.push({
          ...payload,
          id: generateUUID(),
          created_at: new Date().toISOString(),
        });
      }
      saveState(state);
      return buildSnapshot(state);
    },

    async deleteResource(id) {
      const state = loadState();
      state.resources = state.resources.filter((r) => r.id !== id);
      state.reservations = state.reservations.filter((r) => r.resource_id !== id);
      state.resource_permissions = state.resource_permissions.filter((p) => p.resource_id !== id);
      saveState(state);
      return buildSnapshot(state);
    },

    async saveAnnouncement(payload) {
      const state = loadState();
      if (payload.id) {
        const idx = state.announcements.findIndex((a) => a.id === payload.id);
        if (idx === -1) throw new Error("Announcement not found.");
        state.announcements[idx] = { ...state.announcements[idx], ...payload };
      } else {
        state.announcements.push({
          ...payload,
          id: generateUUID(),
          created_at: new Date().toISOString(),
        });
      }
      saveState(state);
      return buildSnapshot(state);
    },

    async deleteAnnouncement(id) {
      const state = loadState();
      state.announcements = state.announcements.filter((a) => a.id !== id);
      saveState(state);
      return buildSnapshot(state);
    },

    async saveSystemSettings(patch) {
      const state = loadState();
      state.system_settings = {
        ...state.system_settings,
        ...patch,
        id: 1,
        updated_at: new Date().toISOString(),
      };
      saveState(state);
      return buildSnapshot(state);
    },
  };
}

// ============================================================================
// 2. Supabase Adapter (Production PostgreSQL + Auth + RLS)
// ============================================================================
function createSupabaseAdapter(config) {
  let clientPromise = null;

  async function getClient() {
    if (!clientPromise) {
      clientPromise = import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm").then(
        ({ createClient }) => createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY)
      );
    }
    return clientPromise;
  }

  async function notifyEmail(client, body, enabled) {
    if (!enabled) return;
    try {
      await client.functions.invoke("booking-notifications", { body });
    } catch {
      // Email notifications are best-effort and never block booking flows
    }
  }

  async function loadAll() {
    const supabase = await getClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    const [settingsRes, resourcesRes, announcementsRes, reservationsRes] = await Promise.all([
      supabase.from("system_settings").select("*").eq("id", 1).maybeSingle(),
      supabase.from("resources").select("*").order("sort_order", { ascending: true }),
      supabase
        .from("announcements")
        .select("*")
        .order("pinned", { ascending: false })
        .order("created_at", { ascending: false }),
      supabase
        .from("reservations")
        .select("*")
        .order("start_time", { ascending: true }),
    ]);

    if (resourcesRes.error) throw resourcesRes.error;
    if (reservationsRes.error) throw reservationsRes.error;

    let profiles = [];
    let resourcePermissions = [];
    let currentUser = null;

    if (session?.user) {
      const [profilesRes, permsRes, dirRes] = await Promise.all([
        supabase.from("profiles").select("*").order("full_name", { ascending: true }),
        supabase.from("resource_permissions").select("*"),
        supabase.from("user_directory").select("id, full_name, pi_or_group").order("full_name", { ascending: true }),
      ]);
      if (profilesRes.error) throw profilesRes.error;
      if (permsRes.error) throw permsRes.error;
      const rawProfiles = profilesRes.data || [];
      resourcePermissions = permsRes.data || [];
      currentUser = rawProfiles.find((p) => p.id === session.user.id) || null;
      if (currentUser?.role === "admin" && currentUser?.approval_status === "approved") {
        profiles = rawProfiles;
      } else {
        const byId = new Map(rawProfiles.map((p) => [p.id, p]));
        for (const d of dirRes.data || []) {
          if (!byId.has(d.id)) {
            byId.set(d.id, {
              id: d.id,
              full_name: d.full_name,
              pi_or_group: d.pi_or_group,
              email: "",
              phone: "",
            });
          }
        }
        profiles = [...byId.values()].sort((a, b) =>
          String(a.full_name || "").localeCompare(String(b.full_name || ""))
        );
      }
    }

    const resources = resourcesRes.data || [];
    const reservations = enrichReservations(reservationsRes.data || [], profiles, resources);
    const systemSettings = settingsRes.data || {
      id: 1,
      org_name: config.ORG_NAME,
      org_subtitle: config.ORG_SUBTITLE,
      allowed_email_domains: [],
      global_weekly_quota_hours: 20.0,
      require_admin_approval: true,
      allow_public_schedule_view: true,
      email_notifications_enabled: false,
    };

    return {
      isDemoMode: false,
      currentUser,
      profiles,
      resources,
      resourcePermissions,
      reservations,
      announcements: announcementsRes.data || [],
      systemSettings,
    };
  }

  return {
    isDemoMode: false,

    async init() {
      return loadAll();
    },

    async loadAll() {
      return loadAll();
    },

    async resetDemoData() {
      return loadAll();
    },

    async switchDemoUser() {
      return loadAll();
    },

    async signIn(email, password, captchaToken = "") {
      const supabase = await getClient();
      const { error } = await supabase.auth.signInWithPassword({
        email: String(email || "").trim(),
        password: String(password || ""),
        ...(captchaToken ? { options: { captchaToken } } : {}),
      });
      if (error) throw error;
      return loadAll();
    },

    async signUp({ email, password, full_name, pi_or_group, department_or_role, phone, captchaToken = "" }) {
      const supabase = await getClient();
      const { data, error } = await supabase.auth.signUp({
        email: String(email || "").trim(),
        password: String(password || ""),
        options: {
          emailRedirectTo: window.location.origin + window.location.pathname,
          ...(captchaToken ? { captchaToken } : {}),
          data: {
            full_name: String(full_name || "").trim(),
            pi_or_group: String(pi_or_group || "").trim(),
            department_or_role: String(department_or_role || "").trim(),
            phone: String(phone || "").trim(),
          },
        },
      });
      if (error) throw error;
      const needsEmailConfirm = !data.session;
      const snapshot = await loadAll();
      return { snapshot, needsEmailConfirm };
    },

    async signOut() {
      const supabase = await getClient();
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      return loadAll();
    },

    async changeOwnPassword(newPassword) {
      const supabase = await getClient();
      const { error } = await supabase.auth.updateUser({
        password: String(newPassword || ""),
      });
      if (error) throw error;
      return true;
    },

    async sendPasswordReset(email, captchaToken = "") {
      const supabase = await getClient();
      const { error } = await supabase.auth.resetPasswordForEmail(
        String(email || "").trim().toLowerCase(),
        {
          redirectTo: window.location.origin + window.location.pathname,
          ...(captchaToken ? { captchaToken } : {}),
        }
      );
      if (error) throw error;
      return true;
    },

    async onPasswordRecovery(callback) {
      const supabase = await getClient();
      supabase.auth.onAuthStateChange(async (event) => {
        if (event === "PASSWORD_RECOVERY" && typeof callback === "function") {
          callback();
        }
      });
    },

    async createReservation(payload, emailEnabled = false) {
      const supabase = await getClient();
      const { data, error } = await supabase
        .from("reservations")
        .insert({
          resource_id: payload.resource_id,
          user_id: payload.user_id,
          booking_type: payload.booking_type || "reservation",
          title: String(payload.title || "").trim(),
          project_or_grant: String(payload.project_or_grant || "").trim(),
          notes: String(payload.notes || "").trim(),
          start_time: payload.start_time,
          end_time: payload.end_time,
          billing_tier: payload.billing_tier || "icm_pi",
          units_count: Number(payload.units_count || 1),
          estimated_fee_hkd: Number(payload.estimated_fee_hkd || 0),
          extra_details: payload.extra_details || {},
          status: "confirmed",
        })
        .select("*")
        .single();
      if (error) throw error;
      if (data.booking_type === "reservation") {
        notifyEmail(
          supabase,
          { action: "booking_confirmed", reservation_id: data.id },
          emailEnabled
        );
      }
      return { row: data, snapshot: await loadAll() };
    },

    async updateReservation(id, patch) {
      const supabase = await getClient();
      const { data, error } = await supabase
        .from("reservations")
        .update(patch)
        .eq("id", id)
        .select("*")
        .single();
      if (error) throw error;
      return { row: data, snapshot: await loadAll() };
    },

    async cancelReservation(id, emailEnabled = false) {
      const supabase = await getClient();
      const { data, error } = await supabase
        .from("reservations")
        .update({ status: "cancelled" })
        .eq("id", id)
        .select("*")
        .single();
      if (error) throw error;
      if (data.booking_type === "reservation") {
        notifyEmail(
          supabase,
          { action: "booking_cancelled", reservation_id: data.id },
          emailEnabled
        );
      }
      return { row: data, snapshot: await loadAll() };
    },

    async deleteReservation(id) {
      const supabase = await getClient();
      const { error } = await supabase.from("reservations").delete().eq("id", id);
      if (error) throw error;
      return loadAll();
    },

    async updateProfile(id, patch, notifyApproved = false, emailEnabled = false) {
      const supabase = await getClient();
      const { error } = await supabase.from("profiles").update(patch).eq("id", id);
      if (error) throw error;
      if (notifyApproved && patch.approval_status === "approved") {
        notifyEmail(supabase, { action: "account_approved", user_id: id }, emailEnabled);
      }
      return loadAll();
    },

    async adminCreateUser(payload) {
      const supabase = await getClient();
      const { data, error } = await supabase.functions.invoke("admin-manage-users", {
        body: { action: "create_user", ...payload },
      });
      if (error) {
        let msg = error.message || "Could not create user.";
        try {
          if (error.context && typeof error.context.json === "function") {
            const parsed = await error.context.json();
            if (parsed?.error) msg = parsed.error;
          }
        } catch {
          // Keep fallback message
        }
        throw new Error(msg);
      }
      if (!data?.ok) throw new Error(data?.error || "Could not create user.");
      return { user_id: data.user_id, snapshot: await loadAll() };
    },

    async adminResetPassword(userId, password) {
      const supabase = await getClient();
      const { data, error } = await supabase.functions.invoke("admin-manage-users", {
        body: { action: "reset_password", user_id: userId, password },
      });
      if (error) {
        let msg = error.message || "Could not reset password.";
        try {
          if (error.context && typeof error.context.json === "function") {
            const parsed = await error.context.json();
            if (parsed?.error) msg = parsed.error;
          }
        } catch {
          // Keep fallback message
        }
        throw new Error(msg);
      }
      if (!data?.ok) throw new Error(data?.error || "Could not reset password.");
      return loadAll();
    },

    async adminDeleteUser(userId) {
      const supabase = await getClient();
      const { data, error } = await supabase.functions.invoke("admin-manage-users", {
        body: { action: "delete_user", user_id: userId },
      });
      if (error) {
        let msg = error.message || "Could not delete user.";
        try {
          if (error.context && typeof error.context.json === "function") {
            const parsed = await error.context.json();
            if (parsed?.error) msg = parsed.error;
          }
        } catch {
          // Keep fallback message
        }
        throw new Error(msg);
      }
      if (!data?.ok) throw new Error(data?.error || "Could not delete user.");
      return loadAll();
    },

    async setUserPermissions(userId, resourceIds, grantedBy) {
      const supabase = await getClient();
      const { error: delErr } = await supabase
        .from("resource_permissions")
        .delete()
        .eq("user_id", userId);
      if (delErr) throw delErr;
      if (resourceIds.length > 0) {
        const rows = resourceIds.map((resource_id) => ({
          resource_id,
          user_id: userId,
          granted_by: grantedBy || null,
        }));
        const { error: insErr } = await supabase.from("resource_permissions").insert(rows);
        if (insErr) throw insErr;
      }
      return loadAll();
    },

    async setResourceAuthorizedUsers(resourceId, userIds, grantedBy) {
      const supabase = await getClient();
      const { error: delErr } = await supabase
        .from("resource_permissions")
        .delete()
        .eq("resource_id", resourceId);
      if (delErr) throw delErr;
      if (userIds.length > 0) {
        const rows = userIds.map((user_id) => ({
          resource_id: resourceId,
          user_id,
          granted_by: grantedBy || null,
        }));
        const { error: insErr } = await supabase.from("resource_permissions").insert(rows);
        if (insErr) throw insErr;
      }
      return loadAll();
    },

    async uploadResourcePhoto(file, resourceHint = "item") {
      const { blob, contentType, ext } = await prepareImageForUpload(file);
      const safeHint = String(resourceHint || "item")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "item";
      const filePath = `resources/${safeHint}-${Date.now()}.${ext}`;
      const supabase = await getClient();
      const { error: uploadErr } = await supabase.storage
        .from("resource-photos")
        .upload(filePath, blob, {
          contentType,
          cacheControl: "3600",
          upsert: true,
        });
      if (uploadErr) throw uploadErr;
      const { data } = supabase.storage
        .from("resource-photos")
        .getPublicUrl(filePath);
      if (!data?.publicUrl) {
        throw new Error("Upload succeeded but could not retrieve public photo URL.");
      }
      return data.publicUrl;
    },

    async saveResource(payload) {
      const supabase = await getClient();
      const clean = { ...payload };
      if (clean.id) {
        const id = clean.id;
        delete clean.id;
        const { error } = await supabase.from("resources").update(clean).eq("id", id);
        if (error) throw error;
      } else {
        delete clean.id;
        const { error } = await supabase.from("resources").insert(clean);
        if (error) throw error;
      }
      return loadAll();
    },

    async deleteResource(id) {
      const supabase = await getClient();
      const { error } = await supabase.from("resources").delete().eq("id", id);
      if (error) throw error;
      return loadAll();
    },

    async saveAnnouncement(payload) {
      const supabase = await getClient();
      const clean = { ...payload };
      if (clean.id) {
        const id = clean.id;
        delete clean.id;
        const { error } = await supabase.from("announcements").update(clean).eq("id", id);
        if (error) throw error;
      } else {
        delete clean.id;
        const { error } = await supabase.from("announcements").insert(clean);
        if (error) throw error;
      }
      return loadAll();
    },

    async deleteAnnouncement(id) {
      const supabase = await getClient();
      const { error } = await supabase.from("announcements").delete().eq("id", id);
      if (error) throw error;
      return loadAll();
    },

    async saveSystemSettings(patch) {
      const supabase = await getClient();
      const { error } = await supabase
        .from("system_settings")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", 1);
      if (error) throw error;
      return loadAll();
    },
  };
}

export function createBookingDB(config) {
  const hasSupabase =
    Boolean(String(config.SUPABASE_URL || "").trim()) &&
    Boolean(String(config.SUPABASE_ANON_KEY || "").trim());
  return hasSupabase ? createSupabaseAdapter(config) : createLocalDemoAdapter(config);
}

// ICM Resource & Equipment Scheduler — Main Application Controller
import { APP_CONFIG } from "./config.js";
import { createBookingDB } from "./db.js";
import {
  addDays,
  buildGoogleCalendarUrl,
  computeWeeklyUsage,
  diffHours,
  downloadCSV,
  formatDateTimeRange,
  formatDateYMD,
  formatHKTDateYMD,
  formatReadableDate,
  formatShortDate,
  formatTimeHHMM,
  generateICS,
  getMondayOfWeek,
  minutesToTimeString,
  parseSlotToISO,
  roundHours,
  sanitizeHexColor,
  timeStringToMinutes,
  validateBooking,
} from "./rules.js";

const db = createBookingDB(APP_CONFIG);

const todayYMD = () => formatHKTDateYMD(new Date().toISOString());

const state = {
  isDemoMode: true,
  currentUser: null,
  profiles: [],
  resources: [],
  resourcePermissions: [],
  reservations: [],
  announcements: [],
  systemSettings: {},

  activeView: "schedule",
  scheduleMode: "daily", // "daily" | "weekly"
  selectedDate: todayYMD(),
  weeklyResourceId: null,
  categoryFilter: "all", // "all" | "instrument" | "room"
  searchQuery: "",
  authorizedOnly: false,
  resourceSearch: "",
  resourceCategoryFilter: "all",
  announcementsCollapsed: false,

  adminSubTab: "users", // "users" | "resources" | "maintenance" | "settings"

  reportPreset: "month",
  reportFrom: addDays(todayYMD(), -29),
  reportTo: todayYMD(),
  reportCategory: "all",
  reportResourceId: "all",
  reportPI: "all",
  reportUserId: "all",
  reportIncludeMaintenance: false,
};

// ============================================================================
// Security & Small Helpers
// ============================================================================
function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getInitials(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
}

function isAdmin() {
  return (
    state.currentUser?.role === "admin" &&
    state.currentUser?.approval_status === "approved"
  );
}

function isApproved() {
  return state.currentUser?.approval_status === "approved";
}

function getUserPermissionIds(userId) {
  if (!userId) return [];
  return state.resourcePermissions
    .filter((p) => p.user_id === userId)
    .map((p) => p.resource_id);
}

function canUserBookResource(resource, user = state.currentUser) {
  if (!resource) return false;
  if (!user) return false;
  if (user.role === "admin" && user.approval_status === "approved") return true;
  if (user.approval_status !== "approved") return false;
  if (resource.status !== "available") return false;
  if (!resource.requires_permission) return true;
  return getUserPermissionIds(user.id).includes(resource.id);
}

function applySnapshot(snapshot) {
  state.isDemoMode = Boolean(snapshot.isDemoMode);
  state.currentUser = snapshot.currentUser || null;
  state.profiles = snapshot.profiles || [];
  state.resources = snapshot.resources || [];
  state.resourcePermissions = snapshot.resourcePermissions || [];
  state.reservations = snapshot.reservations || [];
  state.announcements = snapshot.announcements || [];
  state.systemSettings = snapshot.systemSettings || {};
  if (!state.weeklyResourceId && state.resources.length > 0) {
    state.weeklyResourceId = state.resources[0].id;
  } else if (
    state.weeklyResourceId &&
    !state.resources.some((r) => r.id === state.weeklyResourceId)
  ) {
    state.weeklyResourceId = state.resources[0]?.id || null;
  }
}

function toast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

function buildTimeOptions(selectedHHMM, startHour = 0, endHour = 24, stepMins = 30) {
  const opts = [];
  for (let m = startHour * 60; m <= endHour * 60; m += stepMins) {
    if (m > 24 * 60) break;
    const label = minutesToTimeString(m);
    opts.push(
      `<option value="${label}" ${label === selectedHHMM ? "selected" : ""}>${label}</option>`
    );
  }
  return opts.join("");
}

function getDatePresetRange(preset) {
  const t = todayYMD();
  if (preset === "week") {
    const mon = formatDateYMD(getMondayOfWeek(t));
    return { from: mon, to: addDays(mon, 6) };
  }
  if (preset === "month") {
    const [y, m] = t.split("-").map(Number);
    const first = `${y}-${String(m).padStart(2, "0")}-01`;
    const lastDay = new Date(y, m, 0).getDate();
    return { from: first, to: `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}` };
  }
  if (preset === "last30") {
    return { from: addDays(t, -29), to: t };
  }
  if (preset === "year") {
    const y = t.slice(0, 4);
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  return { from: state.reportFrom, to: state.reportTo };
}

// ============================================================================
// Modal Controller
// ============================================================================
function openModal({ title, bodyHtml, footerHtml = "", wide = false, onOpen = null }) {
  const root = document.getElementById("modal-root");
  const dialog = document.getElementById("modal-dialog");
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-body").innerHTML = bodyHtml;
  document.getElementById("modal-footer").innerHTML = footerHtml;
  dialog.classList.toggle("wide", Boolean(wide));
  root.classList.remove("hidden");
  if (typeof onOpen === "function") onOpen(dialog);
}

function closeModal() {
  document.getElementById("modal-root").classList.add("hidden");
  document.getElementById("modal-body").innerHTML = "";
  document.getElementById("modal-footer").innerHTML = "";
}

// ============================================================================
// Global Shell Rendering
// ============================================================================
function renderShell() {
  // Branding
  const orgName = state.systemSettings.org_name || APP_CONFIG.ORG_NAME;
  const orgSubtitle = state.systemSettings.org_subtitle || APP_CONFIG.ORG_SUBTITLE;
  document.getElementById("header-org-name").textContent = orgName;
  document.getElementById("header-org-subtitle").textContent = orgSubtitle;
  document.title = orgName;

  // Demo ribbon
  const ribbon = document.getElementById("demo-ribbon");
  ribbon.classList.toggle("hidden", !state.isDemoMode);
  if (state.isDemoMode) {
    const select = document.getElementById("demo-persona-select");
    select.value = state.currentUser?.id || "";
  }

  // Footer mode
  document.getElementById("footer-mode-label").textContent = `${orgName} • ${
    state.isDemoMode ? "Local Demo Mode (localStorage)" : "Connected to Supabase"
  } • All times in Hong Kong Time (HKT, UTC+8)`;

  // Header user controls
  const userArea = document.getElementById("header-user-area");
  if (state.currentUser) {
    const roleLabel =
      state.currentUser.approval_status === "pending"
        ? "Pending"
        : state.currentUser.approval_status === "suspended"
          ? "Suspended"
          : state.currentUser.role === "admin"
            ? "Admin"
            : "User";
    const badgeClass =
      state.currentUser.approval_status === "pending"
        ? "badge-amber"
        : state.currentUser.approval_status === "suspended"
          ? "badge-red"
          : state.currentUser.role === "admin"
            ? "badge-teal"
            : "badge-slate";

    userArea.innerHTML = `
      <div class="user-chip">
        <span class="user-avatar">${esc(getInitials(state.currentUser.full_name))}</span>
        <span><strong>${esc(state.currentUser.full_name)}</strong></span>
        <span class="badge ${badgeClass}">${esc(roleLabel)}</span>
      </div>
      <button id="btn-sign-out" class="btn btn-xs btn-ghost-light" type="button">Sign Out</button>
    `;
    document.getElementById("btn-sign-out").addEventListener("click", async () => {
      try {
        applySnapshot(await db.signOut());
        if (state.activeView === "admin") state.activeView = "schedule";
        renderAll();
        toast("Signed out.");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  } else {
    userArea.innerHTML = `
      <button id="btn-open-login" class="btn btn-sm btn-ghost-light" type="button">Sign In</button>
      <button id="btn-open-register" class="btn btn-sm btn-teal-light" type="button">Register</button>
    `;
    document.getElementById("btn-open-login").addEventListener("click", () => openAuthModal("login"));
    document.getElementById("btn-open-register").addEventListener("click", () => openAuthModal("register"));
  }

  // Admin nav tab & pending badge
  const adminTab = document.getElementById("nav-tab-admin");
  const pendingCount = state.profiles.filter((p) => p.approval_status === "pending").length;
  adminTab.classList.toggle("hidden", !isAdmin());
  const badge = document.getElementById("admin-pending-badge");
  badge.textContent = String(pendingCount);
  badge.classList.toggle("hidden", pendingCount === 0);

  if (!isAdmin() && state.activeView === "admin") {
    state.activeView = "schedule";
  }

  // Active nav tab highlight
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.activeView);
  });
  document.querySelectorAll(".view").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `view-${state.activeView}`);
  });

  // Pending / Suspended banner
  const statusBanner = document.getElementById("account-status-banner");
  if (state.currentUser && state.currentUser.approval_status === "pending") {
    statusBanner.className = "status-banner";
    statusBanner.innerHTML = `
      <span>⏳ <strong>Account Pending Approval:</strong> You can browse the schedule and resources, but an administrator must approve your account before you can submit bookings.</span>
      <span class="badge badge-amber">PENDING</span>
    `;
  } else if (state.currentUser && state.currentUser.approval_status === "suspended") {
    statusBanner.className = "status-banner suspended";
    statusBanner.innerHTML = `
      <span>⛔ <strong>Account Suspended:</strong> Please contact the ICM Core Facility administrator to restore booking privileges.</span>
      <span class="badge badge-red">SUSPENDED</span>
    `;
  } else {
    statusBanner.className = "status-banner hidden";
    statusBanner.innerHTML = "";
  }

  // Announcements
  renderAnnouncements();
}

function renderAnnouncements() {
  const strip = document.getElementById("announcements-strip");
  const nowMs = Date.now();
  const visible = state.announcements.filter((a) => {
    if (!a.active) return false;
    if (a.expires_at && new Date(a.expires_at).getTime() < nowMs) return false;
    return true;
  });

  if (visible.length === 0) {
    strip.classList.add("hidden");
    strip.innerHTML = "";
    return;
  }

  strip.classList.remove("hidden");
  if (state.announcementsCollapsed) {
    strip.innerHTML = `
      <div class="ann-card info" style="padding:7px 14px; align-items:center;">
        <span class="ann-title" style="margin:0;">📢 ${visible.length} active announcement${visible.length > 1 ? "s" : ""}</span>
        <button id="btn-toggle-ann" class="btn btn-xs btn-secondary" type="button">Show</button>
      </div>
    `;
  } else {
    strip.innerHTML = visible
      .map(
        (a, idx) => `
      <div class="ann-card ${esc(a.severity || "info")}">
        <div>
          <div class="ann-title">
            ${a.pinned ? '<span class="badge badge-slate">PINNED</span>' : ""}
            <span>${esc(a.title)}</span>
          </div>
          <div class="ann-body">${esc(a.body)}</div>
        </div>
        ${
          idx === 0
            ? `<button id="btn-toggle-ann" class="btn btn-xs btn-secondary" type="button">Hide</button>`
            : ""
        }
      </div>
    `
      )
      .join("");
  }

  const toggleBtn = document.getElementById("btn-toggle-ann");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      state.announcementsCollapsed = !state.announcementsCollapsed;
      renderAnnouncements();
    });
  }
}

// ============================================================================
// View 1: Schedule (Daily Matrix + Weekly Single-Resource Calendar)
// ============================================================================
function getFilteredResourcesForSchedule() {
  const q = state.searchQuery.trim().toLowerCase();
  const permIds = getUserPermissionIds(state.currentUser?.id);
  return state.resources.filter((r) => {
    if (state.categoryFilter !== "all" && r.category !== state.categoryFilter) return false;
    if (q) {
      const hay = `${r.name} ${r.sub_group} ${r.location}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (state.authorizedOnly && state.currentUser) {
      if (!isAdmin() && r.requires_permission && !permIds.includes(r.id)) return false;
    }
    return true;
  });
}

function renderScheduleView() {
  const root = document.getElementById("view-schedule");
  const monday = getMondayOfWeek(state.selectedDate);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(formatDateYMD(monday), i));
  const today = todayYMD();

  const toolbarHtml = `
    <div class="toolbar">
      <div class="toolbar-group">
        <div class="segmented" role="group" aria-label="Schedule Mode">
          <button type="button" data-sched-mode="daily" class="${state.scheduleMode === "daily" ? "active" : ""}">Daily Matrix</button>
          <button type="button" data-sched-mode="weekly" class="${state.scheduleMode === "weekly" ? "active" : ""}">Weekly Resource</button>
        </div>
        <button id="btn-date-prev" class="btn btn-xs btn-secondary" type="button">◀ Prev</button>
        <button id="btn-date-today" class="btn btn-xs btn-secondary" type="button">Today</button>
        <input id="input-sched-date" type="date" value="${esc(state.selectedDate)}" aria-label="Select date" />
        <button id="btn-date-next" class="btn btn-xs btn-secondary" type="button">Next ▶</button>
        <span class="text-muted" style="font-weight:600; font-size:13px;">
          ${
            state.scheduleMode === "daily"
              ? esc(formatReadableDate(state.selectedDate))
              : `${esc(formatShortDate(weekDays[0]))} – ${esc(formatShortDate(weekDays[6]))}`
          }
        </span>
      </div>
      <div class="toolbar-group">
        ${
          state.scheduleMode === "daily"
            ? `
          <select id="select-cat-filter" aria-label="Category filter">
            <option value="all" ${state.categoryFilter === "all" ? "selected" : ""}>All Resources</option>
            <option value="instrument" ${state.categoryFilter === "instrument" ? "selected" : ""}>Lab Instruments</option>
            <option value="room" ${state.categoryFilter === "room" ? "selected" : ""}>Shared Rooms</option>
          </select>
          <input id="input-sched-search" type="text" placeholder="Search instrument or room…" value="${esc(state.searchQuery)}" style="width:190px;" />
          <label class="checkbox-row" style="font-size:12.5px;">
            <input id="chk-authorized-only" type="checkbox" ${state.authorizedOnly ? "checked" : ""} />
            Authorized for me
          </label>
        `
            : `
          <select id="select-weekly-resource" aria-label="Select resource for weekly view" style="min-width:240px;">
            ${state.resources
              .map(
                (r) =>
                  `<option value="${esc(r.id)}" ${r.id === state.weeklyResourceId ? "selected" : ""}>${r.category === "room" ? "🏛️" : "🔬"} ${esc(r.name)}</option>`
              )
              .join("")}
          </select>
        `
        }
      </div>
    </div>
  `;

  const dayStripHtml =
    state.scheduleMode === "daily"
      ? `<div class="day-strip">
          ${Array.from({ length: 7 }, (_, i) => addDays(today, i))
            .map((ymd) => {
              const d = new Date(`${ymd}T00:00:00+08:00`);
              const dow = d.toLocaleDateString("en-HK", { weekday: "short", timeZone: "Asia/Hong_Kong" });
              const dom = d.toLocaleDateString("en-HK", { day: "numeric", month: "short", timeZone: "Asia/Hong_Kong" });
              return `<button type="button" class="day-pill ${ymd === state.selectedDate ? "active" : ""}" data-pick-date="${ymd}">
                <div class="dow">${ymd === today ? "Today" : esc(dow)}</div>
                <div class="dom">${esc(dom)}</div>
              </button>`;
            })
            .join("")}
        </div>`
      : "";

  const gridHtml =
    state.scheduleMode === "daily"
      ? buildDailyMatrixHtml(getFilteredResourcesForSchedule(), state.selectedDate)
      : buildWeeklyCalendarHtml(weekDays);

  const legendHtml = `
    <div class="legend-bar">
      <span class="legend-item"><span class="legend-swatch" style="background:#0f766e;"></span> Confirmed Reservation</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#0f766e; outline:2px solid #0f172a;"></span> Your Booking</span>
      <span class="legend-item"><span class="legend-swatch" style="background:repeating-linear-gradient(-45deg,#475569,#475569 4px,#334155 4px,#334155 8px);"></span> Maintenance Block</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#e2e8f0; border:1px solid #cbd5e1;"></span> 🔒 Training Required / Out of Service</span>
      <span class="legend-item" style="margin-left:auto;">Click any empty slot to reserve • Click a booking to inspect/edit</span>
    </div>
  `;

  root.innerHTML = `${toolbarHtml}${dayStripHtml}<div class="schedule-shell">${gridHtml}${legendHtml}</div>`;

  // Bind toolbar events
  root.querySelectorAll("[data-sched-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.scheduleMode = btn.dataset.schedMode;
      renderScheduleView();
    });
  });

  root.querySelector("#btn-date-prev").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, state.scheduleMode === "daily" ? -1 : -7);
    renderScheduleView();
  });
  root.querySelector("#btn-date-next").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, state.scheduleMode === "daily" ? 1 : 7);
    renderScheduleView();
  });
  root.querySelector("#btn-date-today").addEventListener("click", () => {
    state.selectedDate = todayYMD();
    renderScheduleView();
  });
  root.querySelector("#input-sched-date").addEventListener("change", (e) => {
    if (e.target.value) {
      state.selectedDate = e.target.value;
      renderScheduleView();
    }
  });

  root.querySelectorAll("[data-pick-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedDate = btn.dataset.pickDate;
      renderScheduleView();
    });
  });

  const catSel = root.querySelector("#select-cat-filter");
  if (catSel) {
    catSel.addEventListener("change", (e) => {
      state.categoryFilter = e.target.value;
      renderScheduleView();
    });
  }
  const searchInp = root.querySelector("#input-sched-search");
  if (searchInp) {
    searchInp.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderScheduleView();
      const restored = document.getElementById("input-sched-search");
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });
  }
  const authChk = root.querySelector("#chk-authorized-only");
  if (authChk) {
    authChk.addEventListener("change", (e) => {
      state.authorizedOnly = e.target.checked;
      renderScheduleView();
    });
  }
  const weekResSel = root.querySelector("#select-weekly-resource");
  if (weekResSel) {
    weekResSel.addEventListener("change", (e) => {
      state.weeklyResourceId = e.target.value;
      renderScheduleView();
    });
  }

  // Bind free slot clicks
  root.querySelectorAll("[data-slot-resource]").forEach((el) => {
    el.addEventListener("click", () => {
      const rid = el.dataset.slotResource;
      const ymd = el.dataset.slotDate;
      const hhmm = el.dataset.slotTime;
      const resource = state.resources.find((r) => r.id === rid);
      if (!state.currentUser) {
        toast("Please sign in to create a booking.", "warning");
        openAuthModal("login");
        return;
      }
      if (!isAdmin() && !isApproved()) {
        toast("Your account must be approved before creating bookings.", "warning");
        return;
      }
      if (!isAdmin() && resource?.status !== "available") {
        toast(`${resource.name} is currently out of service.`, "warning");
        return;
      }
      openBookingModal({
        resourceId: rid,
        dateYMD: ymd,
        startHHMM: hhmm,
      });
    });
  });

  // Bind booking block clicks
  root.querySelectorAll("[data-reservation-id]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const res = state.reservations.find((r) => r.id === el.dataset.reservationId);
      if (res) openReservationDetailModal(res);
    });
  });

  // Bind resource label click -> jump to weekly view
  root.querySelectorAll("[data-jump-weekly]").forEach((el) => {
    el.addEventListener("click", () => {
      state.weeklyResourceId = el.dataset.jumpWeekly;
      state.scheduleMode = "weekly";
      renderScheduleView();
    });
  });
}

function buildDailyMatrixHtml(resources, ymd) {
  if (resources.length === 0) {
    return `<div class="empty-state">No instruments or rooms match your current filter.</div>`;
  }

  const openHour = APP_CONFIG.DEFAULT_OPEN_HOUR;
  const closeHour = APP_CONFIG.DEFAULT_CLOSE_HOUR;
  const slotMins = APP_CONFIG.SLOT_MINUTES;
  const totalSlots = ((closeHour - openHour) * 60) / slotMins;
  const dayStartMin = openHour * 60;
  const dayEndMin = closeHour * 60;

  const dayStartMs = new Date(`${ymd}T${String(openHour).padStart(2, "0")}:00:00+08:00`).getTime();
  const dayEndMs = new Date(`${ymd}T${String(closeHour).padStart(2, "0")}:00:00+08:00`).getTime();

  // Current time red line
  let nowLinePct = null;
  if (ymd === todayYMD()) {
    const nowMs = Date.now();
    if (nowMs >= dayStartMs && nowMs <= dayEndMs) {
      nowLinePct = ((nowMs - dayStartMs) / (dayEndMs - dayStartMs)) * 100;
    }
  }

  const permIds = getUserPermissionIds(state.currentUser?.id);

  const headerCells = [];
  for (let h = openHour; h < closeHour; h++) {
    headerCells.push(
      `<div class="matrix-time-head" style="grid-column: span 2;">${String(h).padStart(2, "0")}:00</div>`
    );
  }

  const groups = [
    { key: "instrument", label: "Lab Instruments & Equipment" },
    { key: "room", label: "Shared Rooms & Suites" },
  ];

  const rowsHtml = groups
    .map((group) => {
      const items = resources.filter((r) => r.category === group.key);
      if (items.length === 0) return "";
      const groupRows = items
        .map((r) => {
          const isLockedForUser =
            Boolean(state.currentUser) &&
            !isAdmin() &&
            r.requires_permission &&
            !permIds.includes(r.id);
          const isOut = r.status !== "available";

          const slotCells = [];
          for (let i = 0; i < totalSlots; i++) {
            const mins = dayStartMin + i * slotMins;
            const hhmm = minutesToTimeString(mins);
            slotCells.push(
              `<div class="matrix-slot ${mins % 60 === 0 ? "hour-start" : ""} ${isLockedForUser || isOut ? "locked" : ""}"
                    title="${esc(r.name)} — ${hhmm}"
                    data-slot-resource="${esc(r.id)}"
                    data-slot-date="${esc(ymd)}"
                    data-slot-time="${hhmm}"></div>`
            );
          }

          const resBlocks = state.reservations
            .filter((b) => {
              if (b.status !== "confirmed" || b.resource_id !== r.id) return false;
              const s = new Date(b.start_time).getTime();
              const e = new Date(b.end_time).getTime();
              return s < dayEndMs && e > dayStartMs;
            })
            .map((b) => {
              const sMs = Math.max(new Date(b.start_time).getTime(), dayStartMs);
              const eMs = Math.min(new Date(b.end_time).getTime(), dayEndMs);
              const leftPct = ((sMs - dayStartMs) / (dayEndMs - dayStartMs)) * 100;
              const widthPct = Math.max(((eMs - sMs) / (dayEndMs - dayStartMs)) * 100, 1.8);
              const isMine = state.currentUser && b.user_id === state.currentUser.id;
              const isMaint = b.booking_type === "maintenance";
              const bg = sanitizeHexColor(r.color, "#0f766e");
              const sub = isMaint
                ? "Maintenance / Blocked"
                : `${b.user_name}${b.pi_or_group ? ` • ${b.pi_or_group}` : ""}`;
              return `
                <div class="booking-block ${isMine ? "mine" : ""} ${isMaint ? "maintenance" : ""}"
                     style="left:${leftPct}%; width:${widthPct}%; background:${bg};"
                     data-reservation-id="${esc(b.id)}"
                     title="${esc(`${b.title}\n${formatTimeHHMM(b.start_time)}–${formatTimeHHMM(b.end_time)}\n${sub}`)}">
                  <div class="bb-title">${esc(b.title)}</div>
                  <div class="bb-sub">${esc(formatTimeHHMM(b.start_time))}–${esc(formatTimeHHMM(b.end_time))} · ${esc(sub)}</div>
                </div>
              `;
            })
            .join("");

          const badges = [];
          if (isOut) badges.push('<span class="badge badge-red">Out of Service</span>');
          else if (r.requires_permission) {
            if (!state.currentUser) badges.push('<span class="badge badge-slate">🔒 Certified</span>');
            else if (isAdmin() || permIds.includes(r.id))
              badges.push('<span class="badge badge-green">✓ Authorized</span>');
            else badges.push('<span class="badge badge-amber">🔒 Locked</span>');
          }

          return `
            <div class="matrix-res-cell ${isOut ? "out-of-service" : ""}">
              <div class="res-name-row">
                <span class="color-dot" style="background:${sanitizeHexColor(r.color)};"></span>
                <a href="javascript:void(0)" data-jump-weekly="${esc(r.id)}" style="color:inherit; text-decoration:none;" title="Open weekly view">${esc(r.name)}</a>
              </div>
              <div class="res-meta-row">
                <span>${esc(r.location || r.sub_group)}</span>
                ${badges.join("")}
              </div>
            </div>
            <div class="matrix-track" style="grid-column: span ${totalSlots}; grid-template-columns: repeat(${totalSlots}, 1fr);">
              ${slotCells.join("")}
              ${nowLinePct !== null ? `<div class="now-line" style="left:${nowLinePct}%;"></div>` : ""}
              ${resBlocks}
            </div>
          `;
        })
        .join("");
      return `<div class="matrix-group-row">${esc(group.label)} (${items.length})</div>${groupRows}`;
    })
    .join("");

  return `
    <div class="matrix-scroll">
      <div class="matrix-grid" style="grid-template-columns: 235px repeat(${totalSlots}, minmax(34px, 1fr));">
        <div class="matrix-corner">Resource / Instrument</div>
        ${headerCells.join("")}
        ${rowsHtml}
      </div>
    </div>
  `;
}

function buildWeeklyCalendarHtml(weekDays) {
  const resource = state.resources.find((r) => r.id === state.weeklyResourceId);
  if (!resource) {
    return `<div class="empty-state">Select a resource to view its weekly schedule.</div>`;
  }

  const openHour = APP_CONFIG.DEFAULT_OPEN_HOUR;
  const closeHour = APP_CONFIG.DEFAULT_CLOSE_HOUR;
  const slotMins = APP_CONFIG.SLOT_MINUTES;
  const slotHeightPx = 22;
  const totalSlots = ((closeHour - openHour) * 60) / slotMins;
  const today = todayYMD();

  const headerRow = [
    `<div class="weekly-head">HKT</div>`,
    ...weekDays.map((ymd) => {
      const d = new Date(`${ymd}T00:00:00+08:00`);
      const label = d.toLocaleDateString("en-HK", {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: "Asia/Hong_Kong",
      });
      return `<div class="weekly-head ${ymd === today ? "today" : ""}">${esc(label)}</div>`;
    }),
  ].join("");

  const timeLabels = [];
  for (let h = openHour; h < closeHour; h++) {
    timeLabels.push(`<div class="weekly-time-label">${String(h).padStart(2, "0")}:00</div>`);
  }

  const dayCols = weekDays
    .map((ymd) => {
      const dayStartMs = new Date(`${ymd}T${String(openHour).padStart(2, "0")}:00:00+08:00`).getTime();
      const dayEndMs = new Date(`${ymd}T${String(closeHour).padStart(2, "0")}:00:00+08:00`).getTime();
      const totalPx = totalSlots * slotHeightPx;

      const slots = [];
      for (let i = 0; i < totalSlots; i++) {
        const mins = openHour * 60 + i * slotMins;
        const hhmm = minutesToTimeString(mins);
        slots.push(
          `<div class="weekly-slot ${mins % 60 === 0 ? "hour-start" : ""}"
                data-slot-resource="${esc(resource.id)}"
                data-slot-date="${esc(ymd)}"
                data-slot-time="${hhmm}"
                title="${esc(resource.name)} — ${ymd} ${hhmm}"></div>`
        );
      }

      const blocks = state.reservations
        .filter((b) => {
          if (b.status !== "confirmed" || b.resource_id !== resource.id) return false;
          const s = new Date(b.start_time).getTime();
          const e = new Date(b.end_time).getTime();
          return s < dayEndMs && e > dayStartMs;
        })
        .map((b) => {
          const sMs = Math.max(new Date(b.start_time).getTime(), dayStartMs);
          const eMs = Math.min(new Date(b.end_time).getTime(), dayEndMs);
          const topPx = ((sMs - dayStartMs) / (dayEndMs - dayStartMs)) * totalPx;
          const heightPx = Math.max(((eMs - sMs) / (dayEndMs - dayStartMs)) * totalPx - 2, 20);
          const isMaint = b.booking_type === "maintenance";
          const bg = sanitizeHexColor(resource.color, "#0f766e");
          return `
            <div class="weekly-block ${isMaint ? "maintenance" : ""}"
                 style="top:${topPx}px; height:${heightPx}px; background:${bg};"
                 data-reservation-id="${esc(b.id)}">
              <div style="font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(b.title)}</div>
              <div style="font-size:10.5px; opacity:0.92;">${esc(formatTimeHHMM(b.start_time))}–${esc(formatTimeHHMM(b.end_time))} · ${esc(isMaint ? "Maintenance" : b.user_name)}</div>
            </div>
          `;
        })
        .join("");

      return `<div class="weekly-day-col">${slots.join("")}${blocks}</div>`;
    })
    .join("");

  return `
    <div style="padding:10px 14px; border-bottom:1px solid var(--border-light); background:#f8fafc; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
      <div class="flex-gap">
        <span class="color-dot" style="background:${sanitizeHexColor(resource.color)}; width:12px; height:12px;"></span>
        <strong>${esc(resource.name)}</strong>
        <span class="text-soft">${esc(resource.location)} • ${esc(resource.sub_group)}</span>
        ${resource.requires_permission ? '<span class="badge badge-amber">Certification Required</span>' : '<span class="badge badge-teal">Open Access</span>'}
      </div>
      <div class="text-soft" style="font-size:12px;">
        Min ${resource.min_duration_mins}m / Max ${resource.max_duration_mins}m • Advance ≤${resource.max_advance_days}d${resource.weekly_quota_hours ? ` • Quota ${resource.weekly_quota_hours}h/wk` : ""}
      </div>
    </div>
    <div class="matrix-scroll">
      <div class="weekly-grid">
        ${headerRow}
        <div class="weekly-time-col">${timeLabels.join("")}</div>
        ${dayCols}
      </div>
    </div>
  `;
}

// ============================================================================
// View 2: My Bookings
// ============================================================================
function renderMyBookingsView() {
  const root = document.getElementById("view-my-bookings");
  if (!state.currentUser) {
    root.innerHTML = `
      <div class="card">
        <div class="empty-state">
          <h3>Sign in to view your bookings</h3>
          <p class="text-muted">Manage your upcoming reservations, check your weekly quota, and export calendar invites.</p>
          <button id="btn-myb-login" class="btn btn-primary mt-12" type="button">Sign In / Register</button>
        </div>
      </div>
    `;
    root.querySelector("#btn-myb-login").addEventListener("click", () => openAuthModal("login"));
    return;
  }

  const nowMs = Date.now();
  const mine = state.reservations
    .filter((r) => r.user_id === state.currentUser.id)
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());

  const upcoming = mine.filter(
    (r) => r.status === "confirmed" && new Date(r.end_time).getTime() >= nowMs
  );
  const pastOrCancelled = mine
    .filter((r) => r.status === "cancelled" || new Date(r.end_time).getTime() < nowMs)
    .reverse();

  const usage = computeWeeklyUsage({
    userId: state.currentUser.id,
    resourceId: null,
    weekRefIso: new Date().toISOString(),
    existingReservations: state.reservations,
  });
  const globalQuota = Number(state.systemSettings.global_weekly_quota_hours || 0);
  const pct = globalQuota > 0 ? Math.min(100, Math.round((usage.globalHours / globalQuota) * 100)) : 0;
  const fillClass = pct >= 95 ? "danger" : pct >= 75 ? "warn" : "";

  const renderRows = (list, allowActions) => {
    if (list.length === 0) {
      return `<tr><td colspan="6" class="text-soft" style="text-align:center; padding:22px;">No bookings in this section.</td></tr>`;
    }
    return list
      .map((b) => {
        const hrs = roundHours(diffHours(b.start_time, b.end_time));
        const res = state.resources.find((r) => r.id === b.resource_id);
        const statusBadge =
          b.status === "cancelled"
            ? '<span class="badge badge-red">Cancelled</span>'
            : b.booking_type === "maintenance"
              ? '<span class="badge badge-slate">Maintenance</span>'
              : '<span class="badge badge-green">Confirmed</span>';
        return `
          <tr>
            <td>
              <strong>${esc(b.title)}</strong>
              ${b.project_or_grant ? `<div class="form-hint">${esc(b.project_or_grant)}</div>` : ""}
            </td>
            <td>
              ${esc(b.resource_name)}
              <div class="form-hint">${esc(res?.location || "")}</div>
            </td>
            <td>${esc(formatDateTimeRange(b.start_time, b.end_time))}</td>
            <td>${hrs} h</td>
            <td>${statusBadge}</td>
            <td>
              <div class="flex-gap">
                ${
                  b.status === "confirmed"
                    ? `<button class="btn btn-xs btn-secondary" data-ics-id="${esc(b.id)}" type="button">.ics</button>
                       <a class="btn btn-xs btn-secondary" href="${esc(buildGoogleCalendarUrl(b, res))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">GCal</a>`
                    : ""
                }
                ${
                  allowActions && b.status === "confirmed"
                    ? `<button class="btn btn-xs btn-secondary" data-edit-res="${esc(b.id)}" type="button">Edit</button>
                       <button class="btn btn-xs btn-danger-outline" data-cancel-res="${esc(b.id)}" type="button">Cancel</button>`
                    : ""
                }
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  };

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">This Week Used Hours</div>
        <div class="kpi-value">${usage.globalHours} h${globalQuota > 0 ? ` <span style="font-size:15px; color:var(--text-soft);">/ ${globalQuota} h</span>` : ""}</div>
        <div class="kpi-sub">${esc(usage.weekStartYMD)} to ${esc(usage.weekEndYMD)}</div>
        ${
          globalQuota > 0
            ? `<div class="progress-track mt-12"><div class="progress-fill ${fillClass}" style="width:${pct}%;"></div></div>`
            : ""
        }
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Upcoming Reservations</div>
        <div class="kpi-value">${upcoming.length}</div>
        <div class="kpi-sub">Active confirmed bookings</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Authorized Instruments</div>
        <div class="kpi-value">${
          isAdmin()
            ? `${state.resources.length} / ${state.resources.length}`
            : `${state.resources.filter((r) => canUserBookResource(r)).length} / ${state.resources.length}`
        }</div>
        <div class="kpi-sub">${isAdmin() ? "Administrator full access" : "Open + certified resources"}</div>
      </div>
    </div>

    <div class="card mb-12">
      <div class="card-header">
        <h3>Upcoming Reservations (${upcoming.length})</h3>
        <button id="btn-myb-new" class="btn btn-sm btn-primary" type="button">+ New Booking</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Title</th><th>Resource</th><th>Date &amp; Time (HKT)</th><th>Duration</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${renderRows(upcoming, true)}</tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3>Past &amp; Cancelled (${pastOrCancelled.length})</h3>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Title</th><th>Resource</th><th>Date &amp; Time (HKT)</th><th>Duration</th><th>Status</th><th>Export</th></tr></thead>
          <tbody>${renderRows(pastOrCancelled, false)}</tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector("#btn-myb-new").addEventListener("click", () => openBookingModal({}));
  root.querySelectorAll("[data-ics-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = state.reservations.find((r) => r.id === btn.dataset.icsId);
      const res = state.resources.find((r) => r.id === b?.resource_id);
      if (b) generateICS(b, res, state.currentUser?.full_name);
    });
  });
  root.querySelectorAll("[data-edit-res]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = state.reservations.find((r) => r.id === btn.dataset.editRes);
      if (b) openBookingModal({ existing: b });
    });
  });
  root.querySelectorAll("[data-cancel-res]").forEach((btn) => {
    btn.addEventListener("click", () => handleCancelReservation(btn.dataset.cancelRes));
  });
}

// ============================================================================
// View 3: Resources Directory
// ============================================================================
function renderResourcesView() {
  const root = document.getElementById("view-resources");
  const q = state.resourceSearch.trim().toLowerCase();
  const permIds = getUserPermissionIds(state.currentUser?.id);

  const filtered = state.resources.filter((r) => {
    if (state.resourceCategoryFilter !== "all" && r.category !== state.resourceCategoryFilter)
      return false;
    if (q) {
      const hay = `${r.name} ${r.sub_group} ${r.location} ${r.description}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  root.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <strong style="font-size:15px;">Instruments &amp; Shared Rooms (${filtered.length})</strong>
      </div>
      <div class="toolbar-group">
        <select id="res-dir-cat">
          <option value="all" ${state.resourceCategoryFilter === "all" ? "selected" : ""}>All Categories</option>
          <option value="instrument" ${state.resourceCategoryFilter === "instrument" ? "selected" : ""}>Lab Instruments</option>
          <option value="room" ${state.resourceCategoryFilter === "room" ? "selected" : ""}>Shared Rooms</option>
        </select>
        <input id="res-dir-search" type="text" placeholder="Search name, location, SOP…" value="${esc(state.resourceSearch)}" style="width:240px;" />
      </div>
    </div>

    <div class="resources-grid">
      ${
        filtered.length === 0
          ? `<div class="empty-state" style="grid-column:1/-1;">No matching resources found.</div>`
          : filtered
              .map((r) => {
                let authBadge = '<span class="badge badge-teal">Open Access</span>';
                if (r.status !== "available") {
                  authBadge = '<span class="badge badge-red">Out of Service</span>';
                } else if (r.requires_permission) {
                  if (!state.currentUser) {
                    authBadge = '<span class="badge badge-amber">🔒 Training Required</span>';
                  } else if (isAdmin() || permIds.includes(r.id)) {
                    authBadge = '<span class="badge badge-green">✓ Authorized</span>';
                  } else {
                    authBadge = '<span class="badge badge-amber">🔒 Training Required</span>';
                  }
                }
                return `
                  <article class="resource-card" style="border-top-color:${sanitizeHexColor(r.color)};">
                    <div class="flex-gap" style="justify-content:space-between; align-items:flex-start;">
                      <div>
                        <div class="form-hint">${r.category === "room" ? "Shared Room" : "Lab Instrument"} • ${esc(r.sub_group)}</div>
                        <h3>${esc(r.name)}</h3>
                      </div>
                      ${authBadge}
                    </div>
                    <div class="text-muted" style="font-size:12.5px;">${esc(r.description || "No SOP description provided.")}</div>
                    <div class="resource-specs">
                      <div><strong>Location:</strong> ${esc(r.location || "—")}</div>
                      <div><strong>Hours:</strong> ${esc(r.open_time)}–${esc(r.close_time)}</div>
                      <div><strong>Duration:</strong> ${r.min_duration_mins}–${r.max_duration_mins} min</div>
                      <div><strong>Advance:</strong> Up to ${r.max_advance_days} days</div>
                      <div><strong>Weekly Quota:</strong> ${r.weekly_quota_hours ? `${r.weekly_quota_hours} h / wk` : "No cap"}</div>
                      <div><strong>Status:</strong> ${r.status === "available" ? "Available" : "Out of Service"}</div>
                    </div>
                    <div class="resource-card-footer">
                      <button class="btn btn-sm btn-secondary" data-dir-weekly="${esc(r.id)}" type="button">Weekly Schedule</button>
                      <button class="btn btn-sm btn-primary" data-dir-book="${esc(r.id)}" type="button" ${r.status !== "available" && !isAdmin() ? "disabled" : ""}>Book Now</button>
                    </div>
                  </article>
                `;
              })
              .join("")
      }
    </div>
  `;

  root.querySelector("#res-dir-cat").addEventListener("change", (e) => {
    state.resourceCategoryFilter = e.target.value;
    renderResourcesView();
  });
  root.querySelector("#res-dir-search").addEventListener("input", (e) => {
    state.resourceSearch = e.target.value;
    renderResourcesView();
    const inp = document.getElementById("res-dir-search");
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });
  root.querySelectorAll("[data-dir-weekly]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.weeklyResourceId = btn.dataset.dirWeekly;
      state.scheduleMode = "weekly";
      state.activeView = "schedule";
      renderAll();
    });
  });
  root.querySelectorAll("[data-dir-book]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.currentUser) {
        toast("Please sign in to book.", "warning");
        openAuthModal("login");
        return;
      }
      openBookingModal({ resourceId: btn.dataset.dirBook });
    });
  });
}

// ============================================================================
// View 4: Reports & CSV Export
// ============================================================================
function getFilteredReportRows() {
  const fromMs = new Date(`${state.reportFrom}T00:00:00+08:00`).getTime();
  const toMs = new Date(`${addDays(state.reportTo, 1)}T00:00:00+08:00`).getTime();
  return state.reservations
    .filter((b) => {
      if (b.status !== "confirmed") return false;
      if (!state.reportIncludeMaintenance && b.booking_type === "maintenance") return false;
      const sMs = new Date(b.start_time).getTime();
      if (sMs < fromMs || sMs >= toMs) return false;
      if (state.reportCategory !== "all" && b.resource_category !== state.reportCategory)
        return false;
      if (state.reportResourceId !== "all" && b.resource_id !== state.reportResourceId)
        return false;
      if (state.reportPI !== "all" && (b.pi_or_group || "Unassigned") !== state.reportPI)
        return false;
      if (state.reportUserId !== "all" && b.user_id !== state.reportUserId) return false;
      return true;
    })
    .sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
}

function renderReportsView() {
  const root = document.getElementById("view-reports");
  const rows = getFilteredReportRows();
  const totalHours = roundHours(rows.reduce((sum, r) => sum + diffHours(r.start_time, r.end_time), 0));
  const uniqueUsers = new Set(rows.filter((r) => r.booking_type === "reservation").map((r) => r.user_id)).size;

  // Aggregations
  const byResource = new Map();
  const byPI = new Map();
  for (const r of rows) {
    const hrs = diffHours(r.start_time, r.end_time);
    const rk = r.resource_id;
    const prevR = byResource.get(rk) || { name: r.resource_name, category: r.resource_category, count: 0, hours: 0 };
    prevR.count += 1;
    prevR.hours += hrs;
    byResource.set(rk, prevR);

    const pk = r.booking_type === "maintenance" ? "Maintenance / Core Facility" : r.pi_or_group || "Unassigned";
    const prevP = byPI.get(pk) || { name: pk, count: 0, hours: 0, users: new Set() };
    prevP.count += 1;
    prevP.hours += hrs;
    prevP.users.add(r.user_id);
    byPI.set(pk, prevP);
  }

  const resourceStats = [...byResource.values()]
    .map((x) => ({ ...x, hours: roundHours(x.hours) }))
    .sort((a, b) => b.hours - a.hours);
  const piStats = [...byPI.values()]
    .map((x) => ({ name: x.name, count: x.count, hours: roundHours(x.hours), userCount: x.users.size }))
    .sort((a, b) => b.hours - a.hours);

  const topResource = resourceStats[0]?.name || "—";
  const allPIs = [...new Set(state.reservations.map((r) => r.pi_or_group || "Unassigned"))].sort();

  root.innerHTML = `
    <div class="card mb-12">
      <div class="card-header">
        <h3>Usage Reports &amp; CSV Export</h3>
        <div class="flex-gap">
          <button id="btn-export-detail-csv" class="btn btn-sm btn-primary" type="button">⬇ Detailed Bookings CSV</button>
          <button id="btn-export-summary-csv" class="btn btn-sm btn-secondary" type="button">⬇ PI &amp; Resource Summary CSV</button>
        </div>
      </div>
      <div class="card-body">
        <div class="flex-gap mb-12">
          <div class="segmented">
            ${[
              ["week", "This Week"],
              ["month", "This Month"],
              ["last30", "Last 30 Days"],
              ["year", "This Year"],
            ]
              .map(
                ([k, label]) =>
                  `<button type="button" data-rep-preset="${k}" class="${state.reportPreset === k ? "active" : ""}">${label}</button>`
              )
              .join("")}
          </div>
          <label class="flex-gap text-muted" style="font-size:12.5px;">From <input id="rep-from" type="date" value="${esc(state.reportFrom)}" /></label>
          <label class="flex-gap text-muted" style="font-size:12.5px;">To <input id="rep-to" type="date" value="${esc(state.reportTo)}" /></label>
          <select id="rep-cat">
            <option value="all" ${state.reportCategory === "all" ? "selected" : ""}>All Categories</option>
            <option value="instrument" ${state.reportCategory === "instrument" ? "selected" : ""}>Lab Instruments</option>
            <option value="room" ${state.reportCategory === "room" ? "selected" : ""}>Shared Rooms</option>
          </select>
          <select id="rep-res">
            <option value="all">All Resources</option>
            ${state.resources
              .map(
                (r) =>
                  `<option value="${esc(r.id)}" ${state.reportResourceId === r.id ? "selected" : ""}>${esc(r.name)}</option>`
              )
              .join("")}
          </select>
          <select id="rep-pi">
            <option value="all">All PI / Groups</option>
            ${allPIs
              .map((pi) => `<option value="${esc(pi)}" ${state.reportPI === pi ? "selected" : ""}>${esc(pi)}</option>`)
              .join("")}
          </select>
          <select id="rep-user">
            <option value="all">All Users</option>
            ${state.profiles
              .map(
                (p) =>
                  `<option value="${esc(p.id)}" ${state.reportUserId === p.id ? "selected" : ""}>${esc(p.full_name)}</option>`
              )
              .join("")}
          </select>
          <label class="checkbox-row" style="font-size:12.5px;">
            <input id="rep-maint" type="checkbox" ${state.reportIncludeMaintenance ? "checked" : ""} />
            Include Maintenance
          </label>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Total Booked Hours</div>
        <div class="kpi-value">${totalHours} h</div>
        <div class="kpi-sub">${esc(state.reportFrom)} to ${esc(state.reportTo)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Reservations</div>
        <div class="kpi-value">${rows.length}</div>
        <div class="kpi-sub">Confirmed entries matching filter</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Active Researchers</div>
        <div class="kpi-value">${uniqueUsers}</div>
        <div class="kpi-sub">Distinct users</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Top Resource</div>
        <div class="kpi-value" style="font-size:17px;">${esc(topResource)}</div>
        <div class="kpi-sub">${resourceStats[0] ? `${resourceStats[0].hours} h booked` : "No usage yet"}</div>
      </div>
    </div>

    <div class="two-col mb-12">
      <div class="card">
        <div class="card-header"><h3>By Instrument / Room</h3></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Resource</th><th>Bookings</th><th>Hours</th><th style="width:140px;">Share</th></tr></thead>
            <tbody>
              ${
                resourceStats.length === 0
                  ? `<tr><td colspan="4" class="text-soft" style="text-align:center; padding:18px;">No data.</td></tr>`
                  : resourceStats
                      .map((x) => {
                        const pct = totalHours > 0 ? Math.round((x.hours / totalHours) * 100) : 0;
                        return `<tr>
                          <td><strong>${esc(x.name)}</strong></td>
                          <td>${x.count}</td>
                          <td>${x.hours} h</td>
                          <td>
                            <div class="flex-gap" style="gap:6px;">
                              <div class="progress-track" style="flex:1;"><div class="progress-fill" style="width:${pct}%;"></div></div>
                              <span style="font-size:11.5px; width:34px; text-align:right;">${pct}%</span>
                            </div>
                          </td>
                        </tr>`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>By PI / Research Group</h3></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>PI / Group</th><th>Users</th><th>Bookings</th><th>Hours</th><th style="width:120px;">Share</th></tr></thead>
            <tbody>
              ${
                piStats.length === 0
                  ? `<tr><td colspan="5" class="text-soft" style="text-align:center; padding:18px;">No data.</td></tr>`
                  : piStats
                      .map((x) => {
                        const pct = totalHours > 0 ? Math.round((x.hours / totalHours) * 100) : 0;
                        return `<tr>
                          <td><strong>${esc(x.name)}</strong></td>
                          <td>${x.userCount}</td>
                          <td>${x.count}</td>
                          <td>${x.hours} h</td>
                          <td>
                            <div class="flex-gap" style="gap:6px;">
                              <div class="progress-track" style="flex:1;"><div class="progress-fill" style="width:${pct}%;"></div></div>
                              <span style="font-size:11.5px; width:34px; text-align:right;">${pct}%</span>
                            </div>
                          </td>
                        </tr>`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Detailed Reservation Log (${rows.length})</h3></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Date</th><th>Time (HKT)</th><th>Resource</th><th>User</th><th>PI / Group</th><th>Title / Grant</th><th>Hours</th></tr></thead>
          <tbody>
            ${
              rows.length === 0
                ? `<tr><td colspan="7" class="text-soft" style="text-align:center; padding:22px;">No reservations match these filters.</td></tr>`
                : rows
                    .map(
                      (r) => `
                  <tr>
                    <td>${esc(formatHKTDateYMD(r.start_time))}</td>
                    <td>${esc(formatTimeHHMM(r.start_time))}–${esc(formatTimeHHMM(r.end_time))}</td>
                    <td>${esc(r.resource_name)}</td>
                    <td>${esc(r.booking_type === "maintenance" ? "Maintenance" : r.user_name)}</td>
                    <td>${esc(r.pi_or_group || "—")}</td>
                    <td><strong>${esc(r.title)}</strong>${r.project_or_grant ? ` <span class="badge badge-slate">${esc(r.project_or_grant)}</span>` : ""}</td>
                    <td>${roundHours(diffHours(r.start_time, r.end_time))} h</td>
                  </tr>
                `
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelectorAll("[data-rep-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.reportPreset = btn.dataset.repPreset;
      const range = getDatePresetRange(state.reportPreset);
      state.reportFrom = range.from;
      state.reportTo = range.to;
      renderReportsView();
    });
  });
  root.querySelector("#rep-from").addEventListener("change", (e) => {
    state.reportPreset = "custom";
    state.reportFrom = e.target.value;
    renderReportsView();
  });
  root.querySelector("#rep-to").addEventListener("change", (e) => {
    state.reportPreset = "custom";
    state.reportTo = e.target.value;
    renderReportsView();
  });
  root.querySelector("#rep-cat").addEventListener("change", (e) => {
    state.reportCategory = e.target.value;
    renderReportsView();
  });
  root.querySelector("#rep-res").addEventListener("change", (e) => {
    state.reportResourceId = e.target.value;
    renderReportsView();
  });
  root.querySelector("#rep-pi").addEventListener("change", (e) => {
    state.reportPI = e.target.value;
    renderReportsView();
  });
  root.querySelector("#rep-user").addEventListener("change", (e) => {
    state.reportUserId = e.target.value;
    renderReportsView();
  });
  root.querySelector("#rep-maint").addEventListener("change", (e) => {
    state.reportIncludeMaintenance = e.target.checked;
    renderReportsView();
  });

  root.querySelector("#btn-export-detail-csv").addEventListener("click", () => {
    downloadCSV(
      `icm-bookings-${state.reportFrom}-to-${state.reportTo}.csv`,
      ["Date", "Start (HKT)", "End (HKT)", "Hours", "Type", "Resource", "Category", "User", "Email", "PI / Group", "Title", "Project / Grant", "Notes"],
      rows.map((r) => [
        formatHKTDateYMD(r.start_time),
        formatTimeHHMM(r.start_time),
        formatTimeHHMM(r.end_time),
        roundHours(diffHours(r.start_time, r.end_time)),
        r.booking_type,
        r.resource_name,
        r.resource_category,
        r.user_name,
        r.user_email || "",
        r.pi_or_group || "",
        r.title,
        r.project_or_grant || "",
        r.notes || "",
      ])
    );
    toast("Detailed bookings CSV downloaded.");
  });

  root.querySelector("#btn-export-summary-csv").addEventListener("click", () => {
    const out = [
      ...resourceStats.map((x) => ["By Resource", x.name, x.count, x.hours, totalHours > 0 ? `${Math.round((x.hours / totalHours) * 100)}%` : "0%"]),
      ...piStats.map((x) => ["By PI / Group", x.name, x.count, x.hours, totalHours > 0 ? `${Math.round((x.hours / totalHours) * 100)}%` : "0%"]),
    ];
    downloadCSV(
      `icm-summary-${state.reportFrom}-to-${state.reportTo}.csv`,
      ["Breakdown", "Name", "Bookings", "Total Hours", "Share"],
      out
    );
    toast("Summary CSV downloaded.");
  });
}

// ============================================================================
// View 5: Admin Console (4 Sub-tabs)
// ============================================================================
function renderAdminView() {
  const root = document.getElementById("view-admin");
  if (!isAdmin()) {
    root.innerHTML = `<div class="card"><div class="empty-state">Administrator access required.</div></div>`;
    return;
  }
  const pendingCount = state.profiles.filter((p) => p.approval_status === "pending").length;

  const tabsHtml = `
    <div class="subtabs">
      <button class="subtab ${state.adminSubTab === "users" ? "active" : ""}" data-admin-tab="users" type="button">
        Users &amp; Permissions ${pendingCount > 0 ? `<span class="nav-badge" style="margin-left:4px;">${pendingCount}</span>` : ""}
      </button>
      <button class="subtab ${state.adminSubTab === "resources" ? "active" : ""}" data-admin-tab="resources" type="button">Instruments &amp; Rooms</button>
      <button class="subtab ${state.adminSubTab === "maintenance" ? "active" : ""}" data-admin-tab="maintenance" type="button">Maintenance &amp; Announcements</button>
      <button class="subtab ${state.adminSubTab === "settings" ? "active" : ""}" data-admin-tab="settings" type="button">System Settings</button>
    </div>
  `;

  let bodyHtml = "";
  if (state.adminSubTab === "users") bodyHtml = buildAdminUsersHtml();
  else if (state.adminSubTab === "resources") bodyHtml = buildAdminResourcesHtml();
  else if (state.adminSubTab === "maintenance") bodyHtml = buildAdminMaintenanceHtml();
  else bodyHtml = buildAdminSettingsHtml();

  root.innerHTML = `${tabsHtml}${bodyHtml}`;

  root.querySelectorAll("[data-admin-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.adminSubTab = btn.dataset.adminTab;
      renderAdminView();
    });
  });

  if (state.adminSubTab === "users") bindAdminUsersEvents(root);
  else if (state.adminSubTab === "resources") bindAdminResourcesEvents(root);
  else if (state.adminSubTab === "maintenance") bindAdminMaintenanceEvents(root);
  else bindAdminSettingsEvents(root);
}

function buildAdminUsersHtml() {
  const sorted = [...state.profiles].sort((a, b) => {
    const order = { pending: 0, approved: 1, suspended: 2 };
    if (order[a.approval_status] !== order[b.approval_status])
      return order[a.approval_status] - order[b.approval_status];
    return a.full_name.localeCompare(b.full_name);
  });

  return `
    <div class="card">
      <div class="card-header">
        <h3>User Approvals &amp; Instrument Permissions (${sorted.length})</h3>
        <span class="text-soft" style="font-size:12px;">Click "Permissions" to grant certified instrument access or custom weekly quota overrides.</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Name &amp; Email</th><th>PI / Group</th><th>Status</th><th>Role</th><th>Certified Instruments</th><th>Quota Override</th><th>Actions</th></tr></thead>
          <tbody>
            ${sorted
              .map((u) => {
                const permIds = getUserPermissionIds(u.id);
                const permNames = permIds
                  .map((rid) => state.resources.find((r) => r.id === rid)?.name)
                  .filter(Boolean);
                const statusBadge =
                  u.approval_status === "approved"
                    ? '<span class="badge badge-green">Approved</span>'
                    : u.approval_status === "pending"
                      ? '<span class="badge badge-amber">Pending</span>'
                      : '<span class="badge badge-red">Suspended</span>';
                return `
                  <tr>
                    <td>
                      <strong>${esc(u.full_name)}</strong>
                      <div class="form-hint">${esc(u.email)}</div>
                    </td>
                    <td>${esc(u.pi_or_group || "—")}<div class="form-hint">${esc(u.department_or_role || "")}</div></td>
                    <td>${statusBadge}</td>
                    <td>${u.role === "admin" ? '<span class="badge badge-teal">Admin</span>' : '<span class="badge badge-slate">User</span>'}</td>
                    <td style="max-width:220px; font-size:12px;">${
                      u.role === "admin"
                        ? '<span class="text-soft">All (Admin)</span>'
                        : permNames.length > 0
                          ? esc(permNames.join(", "))
                          : '<span class="text-soft">Open access only</span>'
                    }</td>
                    <td>${u.weekly_quota_hours_override != null ? `${u.weekly_quota_hours_override} h/wk` : '<span class="text-soft">Default</span>'}</td>
                    <td>
                      <div class="flex-gap">
                        ${
                          u.approval_status !== "approved"
                            ? `<button class="btn btn-xs btn-primary" data-user-approve="${esc(u.id)}" type="button">Approve</button>`
                            : ""
                        }
                        <button class="btn btn-xs btn-secondary" data-user-perms="${esc(u.id)}" type="button">Permissions</button>
                        ${
                          u.id !== state.currentUser.id
                            ? `
                              <button class="btn btn-xs btn-secondary" data-user-toggle-role="${esc(u.id)}" type="button">${u.role === "admin" ? "Remove Admin" : "Make Admin"}</button>
                              ${
                                u.approval_status !== "suspended"
                                  ? `<button class="btn btn-xs btn-danger-outline" data-user-suspend="${esc(u.id)}" type="button">Suspend</button>`
                                  : ""
                              }
                            `
                            : ""
                        }
                      </div>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function bindAdminUsersEvents(root) {
  root.querySelectorAll("[data-user-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        applySnapshot(
          await db.updateProfile(
            btn.dataset.userApprove,
            { approval_status: "approved" },
            true,
            state.systemSettings.email_notifications_enabled
          )
        );
        renderAll();
        toast("User account approved.");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  root.querySelectorAll("[data-user-suspend]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Suspend this user account? They will no longer be able to create bookings.")) return;
      try {
        applySnapshot(await db.updateProfile(btn.dataset.userSuspend, { approval_status: "suspended" }));
        renderAll();
        toast("User account suspended.", "warning");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  root.querySelectorAll("[data-user-toggle-role]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = state.profiles.find((p) => p.id === btn.dataset.userToggleRole);
      if (!target) return;
      const nextRole = target.role === "admin" ? "user" : "admin";
      try {
        applySnapshot(await db.updateProfile(target.id, { role: nextRole }));
        renderAll();
        toast(`${target.full_name} is now ${nextRole}.`);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  root.querySelectorAll("[data-user-perms]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = state.profiles.find((p) => p.id === btn.dataset.userPerms);
      if (target) openUserPermissionsModal(target);
    });
  });
}

function buildAdminResourcesHtml() {
  return `
    <div class="card">
      <div class="card-header">
        <h3>Manage Instruments &amp; Shared Rooms (${state.resources.length})</h3>
        <button id="btn-admin-add-resource" class="btn btn-sm btn-primary" type="button">+ Add Instrument / Room</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Type / Group</th><th>Location</th><th>Access</th><th>Rules</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${state.resources
              .map((r) => {
                const authCount = state.resourcePermissions.filter((p) => p.resource_id === r.id).length;
                return `
                  <tr>
                    <td>
                      <div class="flex-gap" style="gap:7px;">
                        <span class="color-dot" style="background:${sanitizeHexColor(r.color)};"></span>
                        <strong>${esc(r.name)}</strong>
                      </div>
                    </td>
                    <td>${r.category === "room" ? "Room" : "Instrument"}<div class="form-hint">${esc(r.sub_group)}</div></td>
                    <td>${esc(r.location || "—")}</td>
                    <td>${r.requires_permission ? `<span class="badge badge-amber">Restricted (${authCount})</span>` : '<span class="badge badge-teal">Open</span>'}</td>
                    <td style="font-size:12px;">${r.min_duration_mins}–${r.max_duration_mins}m · ≤${r.max_advance_days}d · ${r.weekly_quota_hours ? `${r.weekly_quota_hours}h/wk` : "No cap"}</td>
                    <td>${r.status === "available" ? '<span class="badge badge-green">Available</span>' : '<span class="badge badge-red">Out of Service</span>'}</td>
                    <td>
                      <div class="flex-gap">
                        <button class="btn btn-xs btn-secondary" data-res-edit="${esc(r.id)}" type="button">Edit</button>
                        <button class="btn btn-xs btn-secondary" data-res-users="${esc(r.id)}" type="button">Users</button>
                        <button class="btn btn-xs btn-secondary" data-res-toggle="${esc(r.id)}" type="button">${r.status === "available" ? "Mark Offline" : "Set Available"}</button>
                        <button class="btn btn-xs btn-danger-outline" data-res-delete="${esc(r.id)}" type="button">Delete</button>
                      </div>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function bindAdminResourcesEvents(root) {
  root.querySelector("#btn-admin-add-resource").addEventListener("click", () => openResourceEditorModal(null));
  root.querySelectorAll("[data-res-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = state.resources.find((x) => x.id === btn.dataset.resEdit);
      if (r) openResourceEditorModal(r);
    });
  });
  root.querySelectorAll("[data-res-users]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = state.resources.find((x) => x.id === btn.dataset.resUsers);
      if (r) openResourceUsersModal(r);
    });
  });
  root.querySelectorAll("[data-res-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const r = state.resources.find((x) => x.id === btn.dataset.resToggle);
      if (!r) return;
      try {
        applySnapshot(
          await db.saveResource({
            id: r.id,
            status: r.status === "available" ? "out_of_service" : "available",
          })
        );
        renderAll();
        toast(`${r.name} status updated.`);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  root.querySelectorAll("[data-res-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const r = state.resources.find((x) => x.id === btn.dataset.resDelete);
      if (!r) return;
      if (!confirm(`Delete "${r.name}" and all its reservations? This cannot be undone.`)) return;
      try {
        applySnapshot(await db.deleteResource(r.id));
        renderAll();
        toast("Resource deleted.");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

function buildAdminMaintenanceHtml() {
  const maintBlocks = state.reservations
    .filter((b) => b.booking_type === "maintenance" && b.status === "confirmed")
    .sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());

  return `
    <div class="two-col">
      <div class="card">
        <div class="card-header">
          <h3>Schedule Maintenance Block</h3>
        </div>
        <div class="card-body">
          <form id="form-maint-block" class="form-grid">
            <div class="form-field full">
              <label>Instrument / Room</label>
              <select id="maint-resource" required>
                ${state.resources.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join("")}
              </select>
            </div>
            <div class="form-field full">
              <label>Maintenance Title</label>
              <input id="maint-title" type="text" placeholder="e.g., 🔧 Preventive Maintenance & Calibration" required />
            </div>
            <div class="form-field">
              <label>Start Date</label>
              <input id="maint-start-date" type="date" value="${todayYMD()}" required />
            </div>
            <div class="form-field">
              <label>End Date (inclusive)</label>
              <input id="maint-end-date" type="date" value="${todayYMD()}" required />
            </div>
            <div class="form-field">
              <label>Daily Start Time</label>
              <select id="maint-start-time">${buildTimeOptions("09:00", 8, 22, 30)}</select>
            </div>
            <div class="form-field">
              <label>Daily End Time</label>
              <select id="maint-end-time">${buildTimeOptions("17:00", 8, 22, 30)}</select>
            </div>
            <div class="form-field full">
              <label>Notes</label>
              <textarea id="maint-notes" rows="2" placeholder="Contact info or service engineer details…"></textarea>
            </div>
            <div class="form-field full">
              <button class="btn btn-primary" type="submit">Block Maintenance Time</button>
            </div>
          </form>

          <hr style="border:0; border-top:1px solid var(--border-light); margin:16px 0;" />
          <h4 style="margin:0 0 8px;">Active Maintenance Blocks (${maintBlocks.length})</h4>
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${
              maintBlocks.length === 0
                ? `<div class="text-soft">No scheduled maintenance blocks.</div>`
                : maintBlocks
                    .map(
                      (m) => `
                  <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; background:var(--surface-alt); border-radius:6px;">
                    <div>
                      <strong>${esc(m.title)}</strong>
                      <div class="form-hint">${esc(m.resource_name)} • ${esc(formatDateTimeRange(m.start_time, m.end_time))}</div>
                    </div>
                    <button class="btn btn-xs btn-danger-outline" data-del-maint="${esc(m.id)}" type="button">Remove</button>
                  </div>
                `
                    )
                    .join("")
            }
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Homepage Announcements</h3>
          <button id="btn-add-announcement" class="btn btn-sm btn-primary" type="button">+ New Announcement</button>
        </div>
        <div class="card-body" style="display:flex; flex-direction:column; gap:10px;">
          ${
            state.announcements.length === 0
              ? `<div class="empty-state">No announcements created yet.</div>`
              : state.announcements
                  .map(
                    (a) => `
                <div class="ann-card ${esc(a.severity || "info")}" style="${!a.active ? "opacity:0.55;" : ""}">
                  <div>
                    <div class="ann-title">
                      ${a.pinned ? '<span class="badge badge-slate">PINNED</span>' : ""}
                      ${!a.active ? '<span class="badge badge-slate">HIDDEN</span>' : ""}
                      <span>${esc(a.title)}</span>
                    </div>
                    <div class="ann-body">${esc(a.body)}</div>
                  </div>
                  <div class="flex-gap" style="flex-shrink:0;">
                    <button class="btn btn-xs btn-secondary" data-ann-toggle="${esc(a.id)}" type="button">${a.active ? "Hide" : "Show"}</button>
                    <button class="btn btn-xs btn-secondary" data-ann-edit="${esc(a.id)}" type="button">Edit</button>
                    <button class="btn btn-xs btn-danger-outline" data-ann-delete="${esc(a.id)}" type="button">Delete</button>
                  </div>
                </div>
              `
                  )
                  .join("")
          }
        </div>
      </div>
    </div>
  `;
}

function bindAdminMaintenanceEvents(root) {
  root.querySelector("#form-maint-block").addEventListener("submit", async (e) => {
    e.preventDefault();
    const resourceId = root.querySelector("#maint-resource").value;
    const title = root.querySelector("#maint-title").value.trim();
    const startDate = root.querySelector("#maint-start-date").value;
    const endDate = root.querySelector("#maint-end-date").value;
    const startTime = root.querySelector("#maint-start-time").value;
    const endTime = root.querySelector("#maint-end-time").value;
    const notes = root.querySelector("#maint-notes").value.trim();

    if (endDate < startDate || timeStringToMinutes(endTime) <= timeStringToMinutes(startTime)) {
      toast("Please choose a valid date and time range.", "error");
      return;
    }

    let created = 0;
    let cursor = startDate;
    try {
      while (cursor <= endDate && created < 14) {
        const startIso = parseSlotToISO(cursor, startTime);
        const endIso = parseSlotToISO(cursor, endTime);
        const res = await db.createReservation(
          {
            resource_id: resourceId,
            user_id: state.currentUser.id,
            booking_type: "maintenance",
            title,
            project_or_grant: "Maintenance",
            notes,
            start_time: startIso,
            end_time: endIso,
          },
          false
        );
        applySnapshot(res.snapshot);
        created += 1;
        cursor = addDays(cursor, 1);
      }
      renderAll();
      toast(`Created ${created} maintenance block${created > 1 ? "s" : ""}.`);
    } catch (err) {
      toast(err.message, "error");
    }
  });

  root.querySelectorAll("[data-del-maint]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        applySnapshot(await db.deleteReservation(btn.dataset.delMaint));
        renderAll();
        toast("Maintenance block removed.");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  root.querySelector("#btn-add-announcement").addEventListener("click", () => openAnnouncementModal(null));
  root.querySelectorAll("[data-ann-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const a = state.announcements.find((x) => x.id === btn.dataset.annToggle);
      if (!a) return;
      try {
        applySnapshot(await db.saveAnnouncement({ id: a.id, active: !a.active }));
        renderAll();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  root.querySelectorAll("[data-ann-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const a = state.announcements.find((x) => x.id === btn.dataset.annEdit);
      if (a) openAnnouncementModal(a);
    });
  });
  root.querySelectorAll("[data-ann-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Delete this announcement?")) return;
      try {
        applySnapshot(await db.deleteAnnouncement(btn.dataset.annDelete));
        renderAll();
        toast("Announcement deleted.");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

function buildAdminSettingsHtml() {
  const s = state.systemSettings;
  const domainsStr = Array.isArray(s.allowed_email_domains)
    ? s.allowed_email_domains.join(", ")
    : "";

  return `
    <div class="two-col">
      <div class="card">
        <div class="card-header">
          <h3>System Settings</h3>
          <span class="badge ${state.isDemoMode ? "badge-amber" : "badge-green"}">${state.isDemoMode ? "Local Demo Mode" : "Connected to Supabase"}</span>
        </div>
        <div class="card-body">
          <form id="form-system-settings" class="form-grid">
            <div class="form-field full">
              <label>Organization Name</label>
              <input id="set-org-name" type="text" value="${esc(s.org_name || "")}" required />
            </div>
            <div class="form-field full">
              <label>Subtitle</label>
              <input id="set-org-sub" type="text" value="${esc(s.org_subtitle || "")}" />
            </div>
            <div class="form-field full">
              <label>Allowed Email Domains (comma-separated, leave blank for any)</label>
              <input id="set-domains" type="text" placeholder="e.g., cuhk.edu.hk, link.cuhk.edu.hk" value="${esc(domainsStr)}" />
            </div>
            <div class="form-field">
              <label>Global Weekly Quota (hours/user, blank = unlimited)</label>
              <input id="set-global-quota" type="number" step="0.5" min="0" value="${s.global_weekly_quota_hours ?? ""}" />
            </div>
            <div class="form-field" style="justify-content:center; gap:8px; padding-top:14px;">
              <label class="checkbox-row"><input id="set-req-approval" type="checkbox" ${s.require_admin_approval ? "checked" : ""} /> Require admin approval for new users</label>
              <label class="checkbox-row"><input id="set-public-view" type="checkbox" ${s.allow_public_schedule_view ? "checked" : ""} /> Allow public schedule viewing</label>
              <label class="checkbox-row"><input id="set-email-notif" type="checkbox" ${s.email_notifications_enabled ? "checked" : ""} /> Enable email notifications (Edge Function)</label>
            </div>
            <div class="form-field full">
              <button class="btn btn-primary" type="submit">Save System Settings</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>Cloud Deployment Checklist</h3></div>
        <div class="card-body">
          <p class="text-muted" style="margin-top:0;">Deploy this site for <strong>\$0/year</strong> on GitHub Pages + Supabase Free Tier:</p>
          <ol style="padding-left:18px; display:flex; flex-direction:column; gap:8px; font-size:13px;">
            <li>Create a free project at <strong>supabase.com</strong> and run <code>supabase/schema.sql</code> in the SQL Editor.</li>
            <li>Paste your <code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code> into <code>js/config.js</code>.</li>
            <li>Upload the <code>icm-booking/</code> contents to a GitHub repository and turn on <strong>Settings → Pages → GitHub Actions</strong>.</li>
            <li>Register your first account on the live site — it is automatically promoted to <strong>Approved Admin</strong>.</li>
            <li><em>(Optional)</em> Deploy <code>supabase/functions/booking-notifications</code> and add Resend + GitHub Actions secrets for automated emails and keep-alive pings.</li>
          </ol>
          <button id="btn-settings-guide" class="btn btn-sm btn-secondary mt-12" type="button">Open Full Setup Guide</button>
        </div>
      </div>
    </div>
  `;
}

function bindAdminSettingsEvents(root) {
  root.querySelector("#form-system-settings").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawDomains = root.querySelector("#set-domains").value;
    const allowed_email_domains = rawDomains
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
    const rawQuota = root.querySelector("#set-global-quota").value.trim();
    const patch = {
      org_name: root.querySelector("#set-org-name").value.trim(),
      org_subtitle: root.querySelector("#set-org-sub").value.trim(),
      allowed_email_domains,
      global_weekly_quota_hours: rawQuota === "" ? null : Number(rawQuota),
      require_admin_approval: root.querySelector("#set-req-approval").checked,
      allow_public_schedule_view: root.querySelector("#set-public-view").checked,
      email_notifications_enabled: root.querySelector("#set-email-notif").checked,
    };
    try {
      applySnapshot(await db.saveSystemSettings(patch));
      renderAll();
      toast("System settings saved.");
    } catch (err) {
      toast(err.message, "error");
    }
  });
  root.querySelector("#btn-settings-guide").addEventListener("click", openGoLiveGuideModal);
}

// ============================================================================
// Modals: Booking, Reservation Details, Auth, Admin Helpers, Go Live Guide
// ============================================================================
function openBookingModal({ existing = null, resourceId = null, dateYMD = null, startHHMM = null }) {
  if (!state.currentUser) {
    openAuthModal("login");
    return;
  }

  const isEdit = Boolean(existing);
  const initialResId = existing?.resource_id || resourceId || state.resources[0]?.id || "";
  const initialDate = existing ? formatHKTDateYMD(existing.start_time) : dateYMD || state.selectedDate || todayYMD();
  const initialStart = existing ? formatTimeHHMM(existing.start_time) : startHHMM || "09:00";
  const initialEndMins = existing
    ? timeStringToMinutes(formatTimeHHMM(existing.end_time))
    : Math.min(22 * 60, timeStringToMinutes(initialStart) + 60);
  const initialEnd = minutesToTimeString(initialEndMins);
  const initialType = existing?.booking_type || "reservation";
  const initialUserId = existing?.user_id || state.currentUser.id;

  const userOptions = isAdmin()
    ? state.profiles
        .filter((p) => p.approval_status === "approved")
        .map(
          (p) =>
            `<option value="${esc(p.id)}" ${p.id === initialUserId ? "selected" : ""}>${esc(p.full_name)} (${esc(p.pi_or_group || p.email)})</option>`
        )
        .join("")
    : "";

  const bodyHtml = `
    <form id="booking-form" class="form-grid">
      <div class="form-field full">
        <label>Instrument / Room</label>
        <select id="bf-resource" required>
          ${state.resources
            .map(
              (r) =>
                `<option value="${esc(r.id)}" ${r.id === initialResId ? "selected" : ""}>${esc(r.name)} (${esc(r.location)})${r.requires_permission ? " 🔒" : ""}${r.status !== "available" ? " [Out of Service]" : ""}</option>`
            )
            .join("")}
        </select>
      </div>

      ${
        isAdmin()
          ? `
        <div class="form-field">
          <label>Booking Type (Admin)</label>
          <select id="bf-type">
            <option value="reservation" ${initialType === "reservation" ? "selected" : ""}>Regular Reservation</option>
            <option value="maintenance" ${initialType === "maintenance" ? "selected" : ""}>Maintenance / Downtime Block</option>
          </select>
        </div>
        <div class="form-field">
          <label>Book On Behalf Of</label>
          <select id="bf-user">${userOptions}</select>
        </div>
      `
          : ""
      }

      <div class="form-field full">
        <label>Reservation Title</label>
        <input id="bf-title" type="text" placeholder="e.g., LC-MS Metabolomics Run / Group Meeting" value="${esc(existing?.title || "")}" required />
      </div>

      <div class="form-field">
        <label>Date</label>
        <input id="bf-date" type="date" value="${esc(initialDate)}" required />
      </div>
      <div class="form-field">
        <label>Project / Grant Code (optional)</label>
        <input id="bf-grant" type="text" placeholder="e.g., HMRF-2026-014" value="${esc(existing?.project_or_grant || "")}" />
      </div>

      <div class="form-field">
        <label>Start Time (HKT)</label>
        <select id="bf-start">${buildTimeOptions(initialStart, 8, 22, 30)}</select>
      </div>
      <div class="form-field">
        <label>End Time (HKT)</label>
        <select id="bf-end">${buildTimeOptions(initialEnd, 8, 22, 30)}</select>
      </div>

      <div class="form-field full">
        <label>Notes / Sample Info (optional)</label>
        <textarea id="bf-notes" rows="2" placeholder="Column, mobile phase, biosafety notes…">${esc(existing?.notes || "")}</textarea>
      </div>
    </form>

    <div id="booking-validation-panel" class="check-list"></div>
  `;

  const footerHtml = `
    <button type="button" class="btn btn-secondary" id="bf-cancel">Close</button>
    <button type="button" class="btn btn-primary" id="bf-submit">${isEdit ? "Save Changes" : "Confirm Booking"}</button>
  `;

  openModal({
    title: isEdit ? "Edit Reservation" : "New Reservation",
    bodyHtml,
    footerHtml,
    onOpen: (dialog) => {
      const panel = dialog.querySelector("#booking-validation-panel");
      const submitBtn = dialog.querySelector("#bf-submit");

      const readDraft = () => {
        const rid = dialog.querySelector("#bf-resource").value;
        const ymd = dialog.querySelector("#bf-date").value;
        const st = dialog.querySelector("#bf-start").value;
        const et = dialog.querySelector("#bf-end").value;
        const bType = dialog.querySelector("#bf-type")?.value || "reservation";
        const uid = dialog.querySelector("#bf-user")?.value || state.currentUser.id;
        return {
          id: existing?.id || null,
          resource_id: rid,
          user_id: uid,
          booking_type: bType,
          title: dialog.querySelector("#bf-title").value.trim(),
          project_or_grant: dialog.querySelector("#bf-grant").value.trim(),
          notes: dialog.querySelector("#bf-notes").value.trim(),
          start_time: parseSlotToISO(ymd, st),
          end_time: parseSlotToISO(ymd, et),
          original_start_time: existing?.start_time || null,
        };
      };

      const refreshValidation = () => {
        const draft = readDraft();
        const resource = state.resources.find((r) => r.id === draft.resource_id);
        const targetProfile =
          state.profiles.find((p) => p.id === draft.user_id) || state.currentUser;
        const permIds = getUserPermissionIds(targetProfile?.id);
        const result = validateBooking({
          draft,
          existingReservations: state.reservations,
          resource,
          userProfile: targetProfile,
          userPermissionResourceIds: permIds,
          systemSettings: state.systemSettings,
          isAdminOverride: isAdmin(),
        });

        panel.innerHTML = `
          <div style="font-size:11.5px; font-weight:700; color:var(--text-soft); text-transform:uppercase;">Live Policy Checks ${isAdmin() ? "(Admin Override Enabled)" : ""}</div>
          ${result.checks
            .map(
              (c) => `
            <div class="rule-check ${c.passed ? "pass" : "fail"}">
              <span>${c.passed ? "✓" : "✕"} ${esc(c.label)}</span>
              <span>${esc(c.detail || (c.passed ? "OK" : ""))}</span>
            </div>
          `
            )
            .join("")}
        `;
        submitBtn.disabled = !result.valid;
        return result;
      };

      dialog.querySelectorAll("#bf-resource, #bf-date, #bf-start, #bf-end, #bf-type, #bf-user").forEach((el) => {
        el.addEventListener("change", refreshValidation);
      });
      refreshValidation();

      dialog.querySelector("#bf-cancel").addEventListener("click", closeModal);
      submitBtn.addEventListener("click", async () => {
        const draft = readDraft();
        if (!draft.title) {
          toast("Please enter a reservation title.", "error");
          dialog.querySelector("#bf-title").focus();
          return;
        }
        const check = refreshValidation();
        if (!check.valid) {
          toast(check.errors[0] || "Booking validation failed.", "error");
          return;
        }

        try {
          if (isEdit) {
            const res = await db.updateReservation(existing.id, {
              resource_id: draft.resource_id,
              user_id: draft.user_id,
              booking_type: draft.booking_type,
              title: draft.title,
              project_or_grant: draft.project_or_grant,
              notes: draft.notes,
              start_time: draft.start_time,
              end_time: draft.end_time,
            });
            applySnapshot(res.snapshot);
            toast("Reservation updated.");
          } else {
            const res = await db.createReservation(
              draft,
              state.systemSettings.email_notifications_enabled
            );
            applySnapshot(res.snapshot);
            toast(
              draft.booking_type === "maintenance"
                ? "Maintenance block created."
                : "Reservation confirmed!"
            );
          }
          closeModal();
          renderAll();
        } catch (err) {
          toast(err.message || "Could not save reservation.", "error");
        }
      });
    },
  });
}

function openReservationDetailModal(booking) {
  const resource = state.resources.find((r) => r.id === booking.resource_id);
  const canModify =
    isAdmin() || (state.currentUser && state.currentUser.id === booking.user_id && booking.status === "confirmed");
  const isMaint = booking.booking_type === "maintenance";

  openModal({
    title: isMaint ? "Maintenance Block Details" : "Reservation Details",
    bodyHtml: `
      <div style="display:flex; flex-direction:column; gap:10px; font-size:13.5px;">
        <div class="flex-gap">
          <span class="badge ${isMaint ? "badge-slate" : "badge-green"}">${isMaint ? "MAINTENANCE" : esc(booking.status.toUpperCase())}</span>
          <span class="badge badge-teal">${roundHours(diffHours(booking.start_time, booking.end_time))} hours</span>
        </div>
        <h3 style="margin:2px 0 4px;">${esc(booking.title)}</h3>
        <div class="resource-specs">
          <div><strong>Resource:</strong> ${esc(booking.resource_name)}</div>
          <div><strong>Location:</strong> ${esc(resource?.location || "—")}</div>
          <div style="grid-column:1/-1;"><strong>When (HKT):</strong> ${esc(formatDateTimeRange(booking.start_time, booking.end_time))}</div>
          <div><strong>Booked By:</strong> ${esc(isMaint ? "Core Facility Admin" : booking.user_name)}</div>
          <div><strong>PI / Group:</strong> ${esc(booking.pi_or_group || "—")}</div>
          ${booking.project_or_grant ? `<div style="grid-column:1/-1;"><strong>Project / Grant:</strong> ${esc(booking.project_or_grant)}</div>` : ""}
        </div>
        ${booking.notes ? `<div><strong>Notes:</strong><div class="text-muted" style="margin-top:3px;">${esc(booking.notes)}</div></div>` : ""}
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="rd-ics" type="button">.ics</button>
      <a class="btn btn-secondary" href="${esc(buildGoogleCalendarUrl(booking, resource))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Google Calendar</a>
      ${canModify ? `<button class="btn btn-secondary" id="rd-edit" type="button">Edit</button>` : ""}
      ${canModify && booking.status === "confirmed" ? `<button class="btn btn-danger-outline" id="rd-cancel" type="button">Cancel Booking</button>` : ""}
      <button class="btn btn-primary" id="rd-close" type="button">Close</button>
    `,
    onOpen: (dialog) => {
      dialog.querySelector("#rd-close").addEventListener("click", closeModal);
      dialog.querySelector("#rd-ics").addEventListener("click", () => {
        generateICS(booking, resource, booking.user_name);
      });
      const editBtn = dialog.querySelector("#rd-edit");
      if (editBtn) {
        editBtn.addEventListener("click", () => {
          closeModal();
          openBookingModal({ existing: booking });
        });
      }
      const cancelBtn = dialog.querySelector("#rd-cancel");
      if (cancelBtn) {
        cancelBtn.addEventListener("click", async () => {
          closeModal();
          await handleCancelReservation(booking.id);
        });
      }
    },
  });
}

async function handleCancelReservation(id) {
  if (!confirm("Cancel this reservation and release the time slot?")) return;
  try {
    const res = await db.cancelReservation(id, state.systemSettings.email_notifications_enabled);
    applySnapshot(res.snapshot);
    renderAll();
    toast("Reservation cancelled.");
  } catch (err) {
    toast(err.message, "error");
  }
}

function openAuthModal(mode = "login") {
  const isReg = mode === "register";
  openModal({
    title: isReg ? "Register Account" : "Sign In",
    bodyHtml: `
      <div class="segmented mb-12" style="width:100%; display:flex;">
        <button type="button" id="auth-tab-login" class="${!isReg ? "active" : ""}" style="flex:1;">Sign In</button>
        <button type="button" id="auth-tab-reg" class="${isReg ? "active" : ""}" style="flex:1;">Register</button>
      </div>
      ${
        state.isDemoMode && !isReg
          ? `<div class="status-banner" style="font-size:12px;">Demo mode emails: <strong>raymond.wong@cuhk.edu.hk</strong> (Admin), <strong>alice.chen@cuhk.edu.hk</strong> (User). Any password works in demo mode.</div>`
          : ""
      }
      <form id="auth-form" class="form-grid">
        <div class="form-field full">
          <label>Institutional Email</label>
          <input id="af-email" type="email" required placeholder="name@cuhk.edu.hk" />
        </div>
        ${
          isReg
            ? `
          <div class="form-field">
            <label>Full Name</label>
            <input id="af-name" type="text" required placeholder="Dr. / Mr. / Ms." />
          </div>
          <div class="form-field">
            <label>PI / Research Group</label>
            <input id="af-pi" type="text" required placeholder="e.g., Prof. Lin Lab" />
          </div>
          <div class="form-field">
            <label>Position / Role</label>
            <input id="af-dept" type="text" placeholder="e.g., PhD Student / Postdoc" />
          </div>
          <div class="form-field">
            <label>Phone (optional)</label>
            <input id="af-phone" type="text" placeholder="3943-xxxx" />
          </div>
        `
            : ""
        }
        <div class="form-field full">
          <label>Password</label>
          <input id="af-pass" type="password" ${state.isDemoMode ? "" : "required minlength='6'"} placeholder="${state.isDemoMode ? "Optional in demo mode" : "Minimum 6 characters"}" />
        </div>
      </form>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="af-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="af-submit" type="button">${isReg ? "Create Account" : "Sign In"}</button>
    `,
    onOpen: (dialog) => {
      dialog.querySelector("#auth-tab-login").addEventListener("click", () => openAuthModal("login"));
      dialog.querySelector("#auth-tab-reg").addEventListener("click", () => openAuthModal("register"));
      dialog.querySelector("#af-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#af-submit").addEventListener("click", async () => {
        const email = dialog.querySelector("#af-email").value.trim();
        const password = dialog.querySelector("#af-pass").value;
        try {
          if (isReg) {
            const { snapshot, needsEmailConfirm } = await db.signUp({
              email,
              password,
              full_name: dialog.querySelector("#af-name").value.trim(),
              pi_or_group: dialog.querySelector("#af-pi").value.trim(),
              department_or_role: dialog.querySelector("#af-dept").value.trim(),
              phone: dialog.querySelector("#af-phone").value.trim(),
            });
            applySnapshot(snapshot);
            closeModal();
            renderAll();
            toast(
              needsEmailConfirm
                ? "Registration submitted! Please check your email to confirm, then await admin approval."
                : "Account created! Awaiting admin approval if required."
            );
          } else {
            applySnapshot(await db.signIn(email, password));
            closeModal();
            renderAll();
            toast(`Welcome back, ${state.currentUser?.full_name || email}!`);
          }
        } catch (err) {
          toast(err.message || "Authentication failed.", "error");
        }
      });
    },
  });
}

function openUserPermissionsModal(user) {
  const currentPerms = getUserPermissionIds(user.id);
  const restricted = state.resources.filter((r) => r.requires_permission);

  openModal({
    title: `Permissions — ${user.full_name}`,
    bodyHtml: `
      <div class="form-field mb-12">
        <label>Per-Resource Weekly Quota Override (hours, leave blank for default)</label>
        <input id="up-quota" type="number" step="0.5" min="0" value="${user.weekly_quota_hours_override ?? ""}" placeholder="Use each resource's default quota" />
      </div>
      <div class="form-field">
        <label>Certified Access for Restricted Instruments &amp; Suites</label>
        <div class="check-list">
          ${
            restricted.length === 0
              ? `<div class="text-soft">No resources currently require permission.</div>`
              : restricted
                  .map(
                    (r) => `
                <label class="checkbox-row" style="justify-content:space-between; width:100%;">
                  <span><span class="color-dot" style="display:inline-block; margin-right:6px; background:${sanitizeHexColor(r.color)};"></span><strong>${esc(r.name)}</strong> <span class="form-hint">(${esc(r.location)})</span></span>
                  <input type="checkbox" data-perm-res="${esc(r.id)}" ${currentPerms.includes(r.id) ? "checked" : ""} />
                </label>
              `
                  )
                  .join("")
          }
        </div>
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="up-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="up-save" type="button">Save Permissions</button>
    `,
    onOpen: (dialog) => {
      dialog.querySelector("#up-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#up-save").addEventListener("click", async () => {
        const checked = [...dialog.querySelectorAll("[data-perm-res]:checked")].map(
          (el) => el.dataset.permRes
        );
        const rawQ = dialog.querySelector("#up-quota").value.trim();
        try {
          await db.updateProfile(user.id, {
            weekly_quota_hours_override: rawQ === "" ? null : Number(rawQ),
          });
          applySnapshot(await db.setUserPermissions(user.id, checked, state.currentUser.id));
          closeModal();
          renderAll();
          toast(`Updated permissions for ${user.full_name}.`);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    },
  });
}

function openResourceUsersModal(resource) {
  const currentUsers = state.resourcePermissions
    .filter((p) => p.resource_id === resource.id)
    .map((p) => p.user_id);

  openModal({
    title: `Authorized Users — ${resource.name}`,
    bodyHtml: `
      <p class="text-muted" style="margin-top:0;">Select approved users who have completed training for this resource.</p>
      <div class="check-list">
        ${state.profiles
          .filter((p) => p.role !== "admin")
          .map(
            (p) => `
          <label class="checkbox-row" style="justify-content:space-between; width:100%;">
            <span><strong>${esc(p.full_name)}</strong> <span class="form-hint">${esc(p.pi_or_group || p.email)}</span></span>
            <input type="checkbox" data-auth-user="${esc(p.id)}" ${currentUsers.includes(p.id) ? "checked" : ""} />
          </label>
        `
          )
          .join("")}
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="ru-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="ru-save" type="button">Save List</button>
    `,
    onOpen: (dialog) => {
      dialog.querySelector("#ru-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#ru-save").addEventListener("click", async () => {
        const ids = [...dialog.querySelectorAll("[data-auth-user]:checked")].map(
          (el) => el.dataset.authUser
        );
        try {
          applySnapshot(
            await db.setResourceAuthorizedUsers(resource.id, ids, state.currentUser.id)
          );
          closeModal();
          renderAll();
          toast("Authorized users updated.");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    },
  });
}

function openResourceEditorModal(existing) {
  const r = existing || {
    name: "",
    category: "instrument",
    sub_group: "General",
    location: "",
    description: "",
    color: "#0f766e",
    requires_permission: false,
    status: "available",
    min_duration_mins: 30,
    max_duration_mins: 240,
    max_advance_days: 14,
    weekly_quota_hours: 12,
    open_time: "08:00",
    close_time: "22:00",
    sort_order: 100,
  };

  openModal({
    title: existing ? `Edit Resource — ${r.name}` : "Add Instrument / Room",
    wide: true,
    bodyHtml: `
      <form id="res-edit-form" class="form-grid">
        <div class="form-field full">
          <label>Name</label>
          <input id="re-name" type="text" value="${esc(r.name)}" required />
        </div>
        <div class="form-field">
          <label>Category</label>
          <select id="re-cat">
            <option value="instrument" ${r.category === "instrument" ? "selected" : ""}>Lab Instrument</option>
            <option value="room" ${r.category === "room" ? "selected" : ""}>Shared Room</option>
          </select>
        </div>
        <div class="form-field">
          <label>Sub-group</label>
          <input id="re-group" type="text" value="${esc(r.sub_group)}" placeholder="e.g., Chromatography" />
        </div>
        <div class="form-field">
          <label>Location</label>
          <input id="re-loc" type="text" value="${esc(r.location)}" placeholder="e.g., E204 Core Lab" />
        </div>
        <div class="form-field">
          <label>Display Color</label>
          <input id="re-color" type="color" value="${sanitizeHexColor(r.color)}" style="height:36px; padding:2px;" />
        </div>
        <div class="form-field">
          <label>Min Duration (minutes)</label>
          <input id="re-min" type="number" min="15" step="15" value="${r.min_duration_mins}" />
        </div>
        <div class="form-field">
          <label>Max Duration (minutes)</label>
          <input id="re-max" type="number" min="30" step="15" value="${r.max_duration_mins}" />
        </div>
        <div class="form-field">
          <label>Advance Booking Limit (days)</label>
          <input id="re-adv" type="number" min="1" value="${r.max_advance_days}" />
        </div>
        <div class="form-field">
          <label>Weekly Quota (hours, blank = none)</label>
          <input id="re-quota" type="number" step="0.5" min="0" value="${r.weekly_quota_hours ?? ""}" />
        </div>
        <div class="form-field">
          <label>Status</label>
          <select id="re-status">
            <option value="available" ${r.status === "available" ? "selected" : ""}>Available</option>
            <option value="out_of_service" ${r.status === "out_of_service" ? "selected" : ""}>Out of Service</option>
          </select>
        </div>
        <div class="form-field">
          <label>Sort Order</label>
          <input id="re-sort" type="number" value="${r.sort_order ?? 100}" />
        </div>
        <div class="form-field full">
          <label class="checkbox-row">
            <input id="re-perm" type="checkbox" ${r.requires_permission ? "checked" : ""} />
            Require training certification / explicit admin permission to book
          </label>
        </div>
        <div class="form-field full">
          <label>Description / SOP Notes</label>
          <textarea id="re-desc" rows="3">${esc(r.description)}</textarea>
        </div>
      </form>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="re-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="re-save" type="button">${existing ? "Save Changes" : "Create Resource"}</button>
    `,
    onOpen: (dialog) => {
      dialog.querySelector("#re-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#re-save").addEventListener("click", async () => {
        const name = dialog.querySelector("#re-name").value.trim();
        if (!name) {
          toast("Resource name is required.", "error");
          return;
        }
        const rawQ = dialog.querySelector("#re-quota").value.trim();
        const payload = {
          ...(existing ? { id: existing.id } : {}),
          name,
          category: dialog.querySelector("#re-cat").value,
          sub_group: dialog.querySelector("#re-group").value.trim() || "General",
          location: dialog.querySelector("#re-loc").value.trim(),
          color: sanitizeHexColor(dialog.querySelector("#re-color").value),
          min_duration_mins: Number(dialog.querySelector("#re-min").value) || 30,
          max_duration_mins: Number(dialog.querySelector("#re-max").value) || 240,
          max_advance_days: Number(dialog.querySelector("#re-adv").value) || 14,
          weekly_quota_hours: rawQ === "" ? null : Number(rawQ),
          status: dialog.querySelector("#re-status").value,
          sort_order: Number(dialog.querySelector("#re-sort").value) || 100,
          requires_permission: dialog.querySelector("#re-perm").checked,
          description: dialog.querySelector("#re-desc").value.trim(),
          open_time: r.open_time || "08:00",
          close_time: r.close_time || "22:00",
        };
        try {
          applySnapshot(await db.saveResource(payload));
          closeModal();
          renderAll();
          toast(existing ? "Resource updated." : "Resource created.");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    },
  });
}

function openAnnouncementModal(existing) {
  const a = existing || { title: "", body: "", severity: "info", pinned: false, active: true };
  openModal({
    title: existing ? "Edit Announcement" : "New Announcement",
    bodyHtml: `
      <form class="form-grid">
        <div class="form-field full">
          <label>Title</label>
          <input id="an-title" type="text" value="${esc(a.title)}" required />
        </div>
        <div class="form-field full">
          <label>Message Body</label>
          <textarea id="an-body" rows="3" required>${esc(a.body)}</textarea>
        </div>
        <div class="form-field">
          <label>Severity</label>
          <select id="an-sev">
            <option value="info" ${a.severity === "info" ? "selected" : ""}>Info (Teal)</option>
            <option value="warning" ${a.severity === "warning" ? "selected" : ""}>Warning (Amber)</option>
            <option value="urgent" ${a.severity === "urgent" ? "selected" : ""}>Urgent (Red)</option>
          </select>
        </div>
        <div class="form-field" style="justify-content:center; padding-top:14px;">
          <label class="checkbox-row"><input id="an-pinned" type="checkbox" ${a.pinned ? "checked" : ""} /> Pin to top</label>
          <label class="checkbox-row"><input id="an-active" type="checkbox" ${a.active ? "checked" : ""} /> Visible on homepage</label>
        </div>
      </form>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="an-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="an-save" type="button">Save Announcement</button>
    `,
    onOpen: (dialog) => {
      dialog.querySelector("#an-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#an-save").addEventListener("click", async () => {
        const title = dialog.querySelector("#an-title").value.trim();
        const body = dialog.querySelector("#an-body").value.trim();
        if (!title || !body) {
          toast("Title and message are required.", "error");
          return;
        }
        try {
          applySnapshot(
            await db.saveAnnouncement({
              ...(existing ? { id: existing.id } : { created_by: state.currentUser.id }),
              title,
              body,
              severity: dialog.querySelector("#an-sev").value,
              pinned: dialog.querySelector("#an-pinned").checked,
              active: dialog.querySelector("#an-active").checked,
            })
          );
          closeModal();
          renderAll();
          toast("Announcement saved.");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    },
  });
}

function openGoLiveGuideModal() {
  openModal({
    title: "Go Live on GitHub Pages + Supabase ($0/year)",
    wide: true,
    bodyHtml: `
      <div style="display:flex; flex-direction:column; gap:12px; font-size:13.5px;">
        <p style="margin:0;">This app is currently running in <strong>Local Demo Mode</strong> using your browser's storage. To share it with your whole lab at <strong>$0/year</strong>:</p>
        <div>
          <strong>Step 1 — Create Free Supabase Database</strong>
          <div class="text-muted">Sign up at supabase.com → New Project → open <strong>SQL Editor</strong> → paste and run <code>supabase/schema.sql</code>.</div>
        </div>
        <div>
          <strong>Step 2 — Connect <code>js/config.js</code></strong>
          <div class="text-muted">Copy your <em>Project URL</em> and <em>anon public key</em> from Supabase → Settings → API into <code>js/config.js</code>:</div>
          <div class="code-block">SUPABASE_URL: "https://your-project-id.supabase.co",
SUPABASE_ANON_KEY: "your-anon-public-key",</div>
        </div>
        <div>
          <strong>Step 3 — Publish on GitHub Pages</strong>
          <div class="text-muted">Create a GitHub repository, upload all files inside <code>icm-booking/</code> (drag-and-drop works right in the browser), then go to <strong>Settings → Pages → Source: GitHub Actions</strong>.</div>
        </div>
        <div>
          <strong>Step 4 — Claim First Admin Account</strong>
          <div class="text-muted">Visit your GitHub Pages URL and register the first user. The database trigger automatically promotes the first registered account to <strong>Approved Admin</strong>.</div>
        </div>
        <div class="form-hint">See <code>README.md</code> for optional email confirmations/reminders (Resend) and automated keep-alive GitHub Actions secrets.</div>
      </div>
    `,
    footerHtml: `<button class="btn btn-primary" id="gl-close" type="button">Got It</button>`,
    onOpen: (dialog) => dialog.querySelector("#gl-close").addEventListener("click", closeModal),
  });
}

// ============================================================================
// Master Render & Initialization
// ============================================================================
function renderAll() {
  renderShell();
  if (state.activeView === "schedule") renderScheduleView();
  else if (state.activeView === "my-bookings") renderMyBookingsView();
  else if (state.activeView === "resources") renderResourcesView();
  else if (state.activeView === "reports") renderReportsView();
  else if (state.activeView === "admin") renderAdminView();
}

function bindStaticListeners() {
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeView = btn.dataset.view;
      renderAll();
    });
  });

  document.getElementById("btn-header-new-booking").addEventListener("click", () => {
    if (!state.currentUser) {
      toast("Please sign in to create a booking.", "warning");
      openAuthModal("login");
      return;
    }
    openBookingModal({});
  });

  document.getElementById("modal-close-btn").addEventListener("click", closeModal);
  document.getElementById("modal-root").addEventListener("click", (e) => {
    if (e.target.id === "modal-root") closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  document.getElementById("demo-persona-select").addEventListener("change", async (e) => {
    applySnapshot(await db.switchDemoUser(e.target.value || null));
    if (!isAdmin() && state.activeView === "admin") state.activeView = "schedule";
    renderAll();
    toast(
      state.currentUser
        ? `Switched persona to ${state.currentUser.full_name}.`
        : "Viewing public signed-out schedule."
    );
  });

  document.getElementById("btn-reset-demo").addEventListener("click", async () => {
    if (!confirm("Reset all demo bookings, users, and instruments back to default?")) return;
    applySnapshot(await db.resetDemoData());
    renderAll();
    toast("Demo data reset.");
  });

  document.getElementById("btn-open-guide").addEventListener("click", openGoLiveGuideModal);
}

async function boot() {
  bindStaticListeners();
  try {
    applySnapshot(await db.init());
    renderAll();
  } catch (err) {
    console.error("Boot error:", err);
    document.getElementById("view-schedule").innerHTML = `
      <div class="card"><div class="empty-state">
        <h3>Failed to initialize booking portal</h3>
        <p class="text-muted">${esc(err.message || String(err))}</p>
      </div></div>
    `;
  }
}

boot();

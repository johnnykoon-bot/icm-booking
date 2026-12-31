// ICM Resource & Equipment Scheduler — Main Application Controller (Photo-First Redesign)
import { APP_CONFIG, BILLING_UNITS, RESOURCE_CATEGORIES, USER_TIERS } from "./config.js?v=20261231k";
import { createBookingDB } from "./db.js?v=20261231k";
import {
  addDays,
  buildGoogleCalendarUrl,
  calculateEstimatedFee,
  computeWeeklyUsage,
  diffHours,
  downloadCSV,
  formatDateTimeRange,
  formatDateYMD,
  formatFeeSummary,
  formatHKTDateYMD,
  formatReadableDate,
  formatScheduleHours,
  formatShortDate,
  formatTimeHHMM,
  generateICS,
  getBillingTierLabel,
  getBillingUnitShort,
  getEffectiveApprovalStatus,
  getEffectiveBillingUnit,
  getMondayOfWeek,
  getUnitLabelPlural,
  isAccountExpired,
  isResourceOpenOnDay,
  isUnitQuantityBased,
  minutesToTimeString,
  parseSlotToISO,
  roundHours,
  roundMoney,
  safeImageUrl,
  sanitizeHexColor,
  timeStringToMinutes,
  validateBooking,
} from "./rules.js?v=20261231k";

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

  // Shared smart filters
  groupFilter: "all", // "all" | one of the 6 RESOURCE_CATEGORIES keys
  buildingFilter: "all", // "all" | "SCE" | "RRSSB"
  contactFilter: "all", // "all" | contact name
  searchQuery: "",
  authorizedOnly: false,
  announcementsCollapsed: false,
  scheduleSort: "default",
  resourceSort: "default",
  adminResourceSearch: "",
  sorts: {
    adminResources: { key: "sort_order", dir: "asc" },
    adminUsers: { key: "status", dir: "asc" },
    myUpcoming: { key: "start_time", dir: "asc" },
    myPast: { key: "start_time", dir: "desc" },
    reportByResource: { key: "fee", dir: "desc" },
    reportByPI: { key: "fee", dir: "desc" },
    reportLog: { key: "start_time", dir: "desc" },
  },

  adminSubTab: "users", // "users" | "resources" | "maintenance" | "settings"

  reportPreset: "month",
  reportFrom: addDays(todayYMD(), -29),
  reportTo: todayYMD(),
  reportGroup: "all",
  reportResourceId: "all",
  reportPI: "all",
  reportUserId: "all",
  reportIncludeMaintenance: false,
};

// ============================================================================
// Security & Helpers
// ============================================================================
function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function linkifyEscaped(value) {
  return esc(value).replace(/(https?:\/\/[^\s<)]+)/g, (url) => {
    const clean = url.replace(/[.,;]+$/, "");
    const trailing = url.slice(clean.length);
    return `<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>${trailing}`;
  });
}

function getInitials(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
}

function getCategoryColor(subGroup) {
  const match = RESOURCE_CATEGORIES.find((c) => c.key === subGroup);
  return match ? match.color : "#0f766e";
}

function getCategoryIcon(subGroup, isRoom = false) {
  if (isRoom) return "🏛️";
  const map = {
    "Flow Cytometry & Bioanalysis": "🧬",
    "Microscopy & Imaging": "🔬",
    "Histology Suite": "🧪",
    "Biological Safety Cabinets": "🛡️",
    "Analytical & Phytochemistry": "⚗️",
    "Rooms & Core Services": "🛠️",
  };
  return map[subGroup] || "🔬";
}

function getOrderedGroupsPresent(resources) {
  const known = RESOURCE_CATEGORIES.map((c) => c.key);
  const extras = [...new Set(resources.map((r) => r.sub_group || "General"))].filter(
    (g) => !known.includes(g)
  );
  return [...known, ...extras];
}

function getUniqueContacts() {
  return [
    ...new Set(
      state.resources
        .map((r) => String(r.contact_person || "").split("(")[0].trim())
        .filter(Boolean)
    ),
  ].sort();
}

function normalizeNameTokens(text) {
  return String(text || "")
    .replace(/\([^)]*\)/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}

function findStaffEmailByContact(contactText) {
  const key = normalizeNameTokens(contactText);
  if (!key) return "";
  const match = state.profiles.find(
    (p) => p.email && normalizeNameTokens(p.full_name) === key
  );
  return match ? match.email : "";
}

function compareValues(a, b, dir = "asc") {
  const aEmpty = a === null || a === undefined || a === "";
  const bEmpty = b === null || b === undefined || b === "";
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  const mult = dir === "desc" ? -1 : 1;
  if (typeof a === "number" && typeof b === "number") {
    return (a - b) * mult;
  }
  if (typeof a === "boolean" && typeof b === "boolean") {
    return (Number(a) - Number(b)) * mult;
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" }) * mult;
}

function getCategoryOrderIndex(subGroup) {
  const idx = RESOURCE_CATEGORIES.findIndex((c) => c.key === subGroup);
  return idx === -1 ? 999 : idx;
}

function sortResourceList(list, sortKey = "default") {
  const arr = [...list];
  const byName = (a, b) => compareValues(a.name, b.name, "asc");
  arr.sort((a, b) => {
    switch (sortKey) {
      case "name_asc":
        return compareValues(a.name, b.name, "asc");
      case "name_desc":
        return compareValues(a.name, b.name, "desc");
      case "group_asc":
        return compareValues(a.sub_group || "", b.sub_group || "", "asc") || byName(a, b);
      case "location_asc":
        return compareValues(a.location || "", b.location || "", "asc") || byName(a, b);
      case "schedule_asc":
        return compareValues(formatScheduleHours(a), formatScheduleHours(b), "asc") || byName(a, b);
      case "rate_asc":
        return (
          compareValues(Number(a.rate_icm_pi || 0), Number(b.rate_icm_pi || 0), "asc") ||
          compareValues(Number(a.rate_non_icm_pi || 0), Number(b.rate_non_icm_pi || 0), "asc") ||
          byName(a, b)
        );
      case "rate_desc":
        return (
          compareValues(Number(a.rate_icm_pi || 0), Number(b.rate_icm_pi || 0), "desc") ||
          compareValues(Number(a.rate_non_icm_pi || 0), Number(b.rate_non_icm_pi || 0), "desc") ||
          byName(a, b)
        );
      case "status_asc": {
        const rank = (s) => (s === "available" ? 0 : 1);
        return compareValues(rank(a.status), rank(b.status), "asc") || byName(a, b);
      }
      case "default":
      default:
        return (
          compareValues(getCategoryOrderIndex(a.sub_group), getCategoryOrderIndex(b.sub_group), "asc") ||
          compareValues(Number(a.sort_order ?? 999), Number(b.sort_order ?? 999), "asc") ||
          byName(a, b)
        );
    }
  });
  return arr;
}

function buildResourceSortOptionsHtml(selectedKey = "default") {
  const opts = [
    ["default", "Sort: Default (By Category)"],
    ["name_asc", "Item Name (A → Z)"],
    ["name_desc", "Item Name (Z → A)"],
    ["group_asc", "Category / Room (A → Z)"],
    ["location_asc", "Room / Location (A → Z)"],
    ["schedule_asc", "Schedule Hours"],
    ["rate_asc", "Rate (Low → High)"],
    ["rate_desc", "Rate (High → Low)"],
    ["status_asc", "Status (Available First)"],
  ];
  return opts
    .map(([val, label]) => `<option value="${val}" ${selectedKey === val ? "selected" : ""}>${esc(label)}</option>`)
    .join("");
}

function thSort(tableId, colKey, label, defaultDir = "asc") {
  const cur = state.sorts[tableId] || { key: "", dir: "asc" };
  const active = cur.key === colKey;
  const icon = active ? (cur.dir === "asc" ? "▲" : "▼") : "↕";
  const ariaSort = active ? (cur.dir === "asc" ? "ascending" : "descending") : "none";
  return `<th class="sortable-th${active ? " active" : ""}" data-sort-table="${esc(tableId)}" data-sort-key="${esc(colKey)}" data-sort-default="${esc(defaultDir)}" aria-sort="${ariaSort}" title="Click to sort by ${esc(label)}"><span class="sort-th-inner"><span>${esc(label)}</span><span class="sort-icon">${icon}</span></span></th>`;
}

function bindSortHeaders(root, tableHandlers) {
  root.querySelectorAll("th.sortable-th[data-sort-table]").forEach((th) => {
    th.addEventListener("click", () => {
      const tableId = th.dataset.sortTable;
      const colKey = th.dataset.sortKey;
      const defaultDir = th.dataset.sortDefault || "asc";
      const cur = state.sorts[tableId] || { key: "", dir: "asc" };
      state.sorts[tableId] =
        cur.key === colKey
          ? { key: colKey, dir: cur.dir === "asc" ? "desc" : "asc" }
          : { key: colKey, dir: defaultDir };
      if (typeof tableHandlers[tableId] === "function") {
        tableHandlers[tableId]();
      }
    });
  });
}

function isAdmin() {
  return (
    state.currentUser?.role === "admin" &&
    getEffectiveApprovalStatus(state.currentUser) === "approved"
  );
}

function isApproved() {
  return getEffectiveApprovalStatus(state.currentUser) === "approved";
}

function diffDaysYMD(fromYMD, toYMD) {
  const [y1, m1, d1] = fromYMD.split("-").map(Number);
  const [y2, m2, d2] = toYMD.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

function addMonthsYMD(ymd, months) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1 + months, d);
  const targetMonth = ((m - 1 + months) % 12 + 12) % 12;
  if (dt.getMonth() !== targetMonth) dt.setDate(0);
  return formatDateYMD(dt);
}

function getValidityMeta(validUntil) {
  const ymd = validUntil ? String(validUntil).slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return { ymd: "", text: "No expiry", style: "", expired: false, daysLeft: null };
  }
  const daysLeft = diffDaysYMD(todayYMD(), ymd);
  if (daysLeft < 0) {
    return { ymd, text: "Expired · auto-suspended", style: "color:var(--red-600); font-weight:600;", expired: true, daysLeft };
  }
  if (daysLeft === 0) {
    return { ymd, text: "Expires after today", style: "color:#b45309; font-weight:600;", expired: false, daysLeft: 0 };
  }
  if (daysLeft <= 30) {
    return { ymd, text: `Expires in ${daysLeft}d`, style: "color:#b45309; font-weight:600;", expired: false, daysLeft };
  }
  return { ymd, text: `Valid (${daysLeft}d left)`, style: "", expired: false, daysLeft };
}

function getUserPermissionIds(userId) {
  if (!userId) return [];
  return state.resourcePermissions
    .filter((p) => p.user_id === userId)
    .map((p) => p.resource_id);
}

function canUserBookResource(resource, user = state.currentUser) {
  if (!resource || !user) return false;
  const effStatus = getEffectiveApprovalStatus(user);
  if (user.role === "admin" && effStatus === "approved") return true;
  if (effStatus !== "approved") return false;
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
  setTimeout(() => el.remove(), 4200);
}

function buildTimeOptions(selectedHHMM, startHour = 8, endHour = 23, stepMins = 30) {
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
    return {
      from: first,
      to: `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
    };
  }
  if (preset === "last30") return { from: addDays(t, -29), to: t };
  if (preset === "year") {
    const y = t.slice(0, 4);
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  return { from: state.reportFrom, to: state.reportTo };
}

function filterResourcesBySharedControls() {
  const q = state.searchQuery.trim().toLowerCase();
  const permIds = getUserPermissionIds(state.currentUser?.id);
  return state.resources.filter((r) => {
    if (state.groupFilter !== "all" && r.sub_group !== state.groupFilter) return false;
    if (state.buildingFilter !== "all" && (r.building || "") !== state.buildingFilter) return false;
    if (state.contactFilter !== "all") {
      const cName = String(r.contact_person || "").split("(")[0].trim();
      if (cName !== state.contactFilter) return false;
    }
    if (q) {
      const hay = `${r.name} ${r.sub_group} ${r.location} ${r.building} ${r.contact_person} ${r.description} ${r.usage_notes}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (state.authorizedOnly && state.currentUser) {
      if (!isAdmin() && r.requires_permission && !permIds.includes(r.id)) return false;
    }
    return true;
  });
}

function buildCategoryPillsHtml() {
  const ordered = getOrderedGroupsPresent(state.resources);
  const pills = [
    `<button type="button" class="cat-pill ${state.groupFilter === "all" ? "active" : ""}" data-pick-group="all">
       All <span class="pill-count">${state.resources.length}</span>
     </button>`,
  ];
  for (const g of ordered) {
    const count = state.resources.filter((r) => r.sub_group === g).length;
    if (count === 0) continue;
    const color = getCategoryColor(g);
    pills.push(
      `<button type="button" class="cat-pill ${state.groupFilter === g ? "active" : ""}" data-pick-group="${esc(g)}">
         <span class="pill-dot" style="background:${sanitizeHexColor(color)};"></span>
         ${esc(g)} <span class="pill-count">${count}</span>
       </button>`
    );
  }
  return `<div class="cat-pills">${pills.join("")}</div>`;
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
  const orgName = state.systemSettings.org_name || APP_CONFIG.ORG_NAME;
  const orgSubtitle = state.systemSettings.org_subtitle || APP_CONFIG.ORG_SUBTITLE;
  document.getElementById("header-org-name").textContent = orgName;
  document.getElementById("header-org-subtitle").textContent = orgSubtitle;
  document.title = orgName;

  const ribbon = document.getElementById("demo-ribbon");
  ribbon.classList.toggle("hidden", !state.isDemoMode);
  if (state.isDemoMode) {
    document.getElementById("demo-persona-select").value = state.currentUser?.id || "";
  }

  document.getElementById("footer-mode-label").textContent = `${orgName} • ${
    state.isDemoMode ? "Local Demo Mode" : "Live Cloud (Supabase)"
  } • All times in Hong Kong Time (HKT, UTC+8)`;

  const userArea = document.getElementById("header-user-area");
  if (state.currentUser) {
    const effStatus = getEffectiveApprovalStatus(state.currentUser);
    const roleLabel =
      effStatus === "pending"
        ? "Pending"
        : effStatus === "suspended"
          ? isAccountExpired(state.currentUser) ? "Expired" : "Suspended"
          : state.currentUser.role === "admin"
            ? "Admin"
            : getBillingTierLabel(state.currentUser.user_tier);
    const badgeClass =
      effStatus === "pending"
        ? "badge-amber"
        : effStatus === "suspended"
          ? "badge-red"
          : state.currentUser.role === "admin"
            ? "badge-teal"
            : "badge-blue";

    userArea.innerHTML = `
      <div class="user-chip">
        <span class="user-avatar">${esc(getInitials(state.currentUser.full_name))}</span>
        <span><strong>${esc(state.currentUser.full_name)}</strong></span>
        <span class="badge ${badgeClass}">${esc(roleLabel)}</span>
      </div>
      <button id="btn-change-password" class="btn btn-xs btn-ghost-light" type="button">Password</button>
      <button id="btn-sign-out" class="btn btn-xs btn-ghost-light" type="button">Sign Out</button>
    `;
    document.getElementById("btn-change-password").addEventListener("click", () => openChangePasswordModal(false));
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

  const adminTab = document.getElementById("nav-tab-admin");
  const pendingCount = state.profiles.filter((p) => p.approval_status === "pending").length;
  adminTab.classList.toggle("hidden", !isAdmin());
  const badge = document.getElementById("admin-pending-badge");
  badge.textContent = String(pendingCount);
  badge.classList.toggle("hidden", pendingCount === 0);

  if (!isAdmin() && state.activeView === "admin") state.activeView = "schedule";

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.activeView);
  });
  document.querySelectorAll(".view").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `view-${state.activeView}`);
  });

  const statusBanner = document.getElementById("account-status-banner");
  const curEffStatus = state.currentUser ? getEffectiveApprovalStatus(state.currentUser) : null;
  const curValidMeta = state.currentUser ? getValidityMeta(state.currentUser.valid_until) : null;
  if (state.currentUser && curEffStatus === "pending") {
    statusBanner.className = "status-banner";
    statusBanner.innerHTML = `
      <span>⏳ <strong>Account Pending Approval:</strong> You can browse all equipment, photos, and schedules, but an administrator must approve your account before booking.</span>
      <span class="badge badge-amber">PENDING</span>
    `;
  } else if (state.currentUser && curEffStatus === "suspended") {
    statusBanner.className = "status-banner suspended";
    statusBanner.innerHTML = curValidMeta?.expired
      ? `
          <span>⛔ <strong>Account Expired &amp; Auto-Suspended:</strong> Your account validity ended on <strong>${esc(curValidMeta.ymd)}</strong>. Please contact the ICM Core Facility administrator to renew access.</span>
          <span class="badge badge-red">EXPIRED</span>
        `
      : `
          <span>⛔ <strong>Account Suspended:</strong> Please contact the ICM Core Facility administrator to restore booking privileges.</span>
          <span class="badge badge-red">SUSPENDED</span>
        `;
  } else if (state.currentUser && curValidMeta && curValidMeta.daysLeft !== null && curValidMeta.daysLeft <= 14) {
    statusBanner.className = "status-banner";
    statusBanner.innerHTML = `
      <span>🗓 <strong>Account Validity Notice:</strong> Your account is valid until <strong>${esc(curValidMeta.ymd)}</strong> (${curValidMeta.daysLeft === 0 ? "auto-suspends after today" : `${curValidMeta.daysLeft} day(s) remaining`}). Contact ICM Admin if you need an extension.</span>
      <span class="badge badge-amber">EXPIRING SOON</span>
    `;
  } else {
    statusBanner.className = "status-banner hidden";
    statusBanner.innerHTML = "";
  }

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
        <span class="ann-title" style="margin:0;">📢 ${visible.length} ICM announcement${visible.length > 1 ? "s" : ""} &amp; usage guidelines</span>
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
          <div class="ann-body">${linkifyEscaped(a.body)}</div>
        </div>
        ${idx === 0 ? `<button id="btn-toggle-ann" class="btn btn-xs btn-secondary" type="button">Hide</button>` : ""}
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
// Equipment Quick-Info & Photo Lightbox Modal
// ============================================================================
function openResourceInfoModal(resource) {
  const img = safeImageUrl(resource.image_url);
  const permIds = getUserPermissionIds(state.currentUser?.id);
  const color = sanitizeHexColor(resource.color || getCategoryColor(resource.sub_group));
  const authLabel =
    resource.status !== "available"
      ? '<span class="badge badge-red">Out of Service</span>'
      : !resource.requires_permission
        ? '<span class="badge badge-teal">Open Access</span>'
        : isAdmin() || permIds.includes(resource.id)
          ? '<span class="badge badge-green">✓ Authorized</span>'
          : '<span class="badge badge-amber">🔒 Training Required</span>';

  const effUnit = getEffectiveBillingUnit(resource);
  const unitShort = getBillingUnitShort(effUnit);
  const rateHtml =
    effUnit === "free" ||
    (Number(resource.rate_icm_pi || 0) === 0 &&
      Number(resource.rate_non_icm_pi || 0) === 0 &&
      Number(resource.rate_external || 0) === 0)
      ? `<div class="rate-strip free">Free of charge</div>`
      : `<div class="rate-strip">
           <div><div class="rate-cell-label">ICM PI</div><div class="rate-cell-val">HK$${Number(resource.rate_icm_pi || 0)}${unitShort}</div></div>
           <div><div class="rate-cell-label">Non-ICM PI</div><div class="rate-cell-val">HK$${Number(resource.rate_non_icm_pi || 0)}${unitShort}</div></div>
           <div><div class="rate-cell-label">External</div><div class="rate-cell-val">HK$${Number(resource.rate_external || 0)}${unitShort}</div></div>
         </div>`;

  openModal({
    title: resource.name,
    wide: true,
    bodyHtml: `
      ${
        img
          ? `<img src="${esc(img)}" alt="${esc(resource.name)}" class="detail-hero-photo" />`
          : `<div class="resource-photo-fallback" style="background:${color}; height:140px; border-radius:10px; margin-bottom:12px;"><div class="fallback-icon">${getCategoryIcon(resource.sub_group, resource.is_conference_room)}</div><div>${esc(resource.sub_group)}</div></div>`
      }
      <div class="flex-gap mb-12">
        <span class="badge" style="background:${color}; color:#fff;">${esc(resource.sub_group)}</span>
        ${resource.building ? `<span class="badge badge-slate">${esc(resource.building)}</span>` : ""}
        ${authLabel}
        ${resource.round_up_hour ? '<span class="badge badge-blue">Rounded up to hour</span>' : ""}
      </div>
      ${rateHtml}
      <div class="resource-specs mt-12">
        <div><strong>Location:</strong> ${esc(resource.location || "—")}</div>
        <div><strong>In-Charge:</strong> ${esc(resource.contact_person || "—")}</div>
        <div><strong>Schedule:</strong> ${esc(formatScheduleHours(resource))}</div>
        <div><strong>Duration:</strong> ${resource.min_duration_mins}–${resource.max_duration_mins} min</div>
        <div><strong>Daily Hour Cap:</strong> ${resource.daily_quota_hours ? `${resource.daily_quota_hours} h/day` : "No cap"}</div>
        <div><strong>Max Bookings/Day:</strong> ${resource.max_bookings_per_day ? `${resource.max_bookings_per_day}x / day` : "No cap"}</div>
        <div><strong>Advance Limit:</strong> Up to ${resource.max_advance_days} days</div>
        <div><strong>Min Billable Units:</strong> ${resource.min_units > 1 ? `${resource.min_units} ${getUnitLabelPlural(resource.billing_unit)}` : "1"}</div>
      </div>
      ${resource.description ? `<div class="mt-12"><strong>Description</strong><div class="text-muted" style="margin-top:3px; white-space:pre-line;">${linkifyEscaped(resource.description)}</div></div>` : ""}
      ${resource.usage_notes ? `<div class="mt-12"><strong>Usage Notes &amp; Policy</strong><div class="text-muted" style="margin-top:3px; white-space:pre-line;">${linkifyEscaped(resource.usage_notes)}</div></div>` : ""}
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="ri-weekly">Weekly Schedule</button>
      <button type="button" class="btn btn-secondary" id="ri-close">Close</button>
      <button type="button" class="btn btn-primary" id="ri-book" ${resource.status !== "available" && !isAdmin() ? "disabled" : ""}>Book This Resource</button>
    `,
    onOpen: (dialog) => {
      dialog.querySelector("#ri-close").addEventListener("click", closeModal);
      dialog.querySelector("#ri-weekly").addEventListener("click", () => {
        closeModal();
        state.weeklyResourceId = resource.id;
        state.scheduleMode = "weekly";
        state.activeView = "schedule";
        renderAll();
      });
      dialog.querySelector("#ri-book").addEventListener("click", () => {
        closeModal();
        if (!state.currentUser) {
          toast("Please sign in to create a booking.", "warning");
          openAuthModal("login");
          return;
        }
        openBookingModal({ resourceId: resource.id });
      });
    },
  });
}

function renderSignInGateCard(root, title, description) {
  root.innerHTML = `
    <div class="card">
      <div class="empty-state" style="padding:44px 20px;">
        <div style="font-size:34px; margin-bottom:8px;">🔒</div>
        <h3 style="margin:0 0 6px;">${esc(title)}</h3>
        <p class="text-muted" style="max-width:460px; margin:0 auto 16px;">${esc(description)}</p>
        <div class="flex-gap" style="justify-content:center;">
          <button id="btn-gate-signin" class="btn btn-primary" type="button">Sign In</button>
          <button id="btn-gate-register" class="btn btn-secondary" type="button">Register (CUHK Email)</button>
        </div>
      </div>
    </div>
  `;
  root.querySelector("#btn-gate-signin").addEventListener("click", () => openAuthModal("login"));
  root.querySelector("#btn-gate-register").addEventListener("click", () => openAuthModal("register"));
}

// ============================================================================
// View 1: Schedule (Daily Matrix with Photos & Off-Hours + Weekly Resource)
// ============================================================================
function renderScheduleView() {
  const root = document.getElementById("view-schedule");
  if (!state.currentUser && state.resources.length === 0) {
    renderSignInGateCard(
      root,
      "Sign in to view ICM schedules & equipment",
      "For privacy and security, live equipment schedules, room bookings, and staff contacts are restricted to signed-in ICM / CUHK users."
    );
    return;
  }
  const monday = getMondayOfWeek(state.selectedDate);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(formatDateYMD(monday), i));
  const today = todayYMD();
  const contacts = getUniqueContacts();

  const categoryPills = state.scheduleMode === "daily" ? buildCategoryPillsHtml() : "";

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
          <select id="select-bldg-filter" aria-label="Building filter">
            <option value="all" ${state.buildingFilter === "all" ? "selected" : ""}>All Buildings</option>
            <option value="SCE" ${state.buildingFilter === "SCE" ? "selected" : ""}>SCE Building</option>
            <option value="RRSSB" ${state.buildingFilter === "RRSSB" ? "selected" : ""}>RRSSB Building</option>
          </select>
          <select id="select-contact-filter" aria-label="Contact staff filter">
            <option value="all">All Staff</option>
            ${contacts.map((c) => `<option value="${esc(c)}" ${state.contactFilter === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select>
          <select id="select-sched-sort" aria-label="Sort equipment">
            ${buildResourceSortOptionsHtml(state.scheduleSort)}
          </select>
          <input id="input-sched-search" type="text" placeholder="Search equipment or room…" value="${esc(state.searchQuery)}" style="width:190px;" />
          <label class="checkbox-row" style="font-size:12.5px;">
            <input id="chk-authorized-only" type="checkbox" ${state.authorizedOnly ? "checked" : ""} />
            Authorized for me
          </label>
        `
            : `
          <select id="select-weekly-resource" aria-label="Select resource for weekly view" style="min-width:290px;">
            ${state.resources
              .map(
                (r) =>
                  `<option value="${esc(r.id)}" ${r.id === state.weeklyResourceId ? "selected" : ""}>${getCategoryIcon(r.sub_group, r.is_conference_room)} ${esc(r.name)}</option>`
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
              const isSun = dow === "Sun";
              return `<button type="button" class="day-pill ${ymd === state.selectedDate ? "active" : ""} ${isSun ? "closed-day" : ""}" data-pick-date="${ymd}">
                <div class="dow">${ymd === today ? "Today" : esc(dow)}${isSun ? " (Closed)" : ""}</div>
                <div class="dom">${esc(dom)}</div>
              </button>`;
            })
            .join("")}
        </div>`
      : "";

  const gridHtml =
    state.scheduleMode === "daily"
      ? buildDailyMatrixHtml(filterResourcesBySharedControls(), state.selectedDate)
      : buildWeeklyCalendarHtml(weekDays);

  const legendHtml = `
    <div class="legend-bar">
      <span class="legend-item"><span class="legend-swatch" style="background:#0284c7;"></span> Confirmed Booking</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#0284c7; outline:2px solid #0f172a;"></span> Your Booking</span>
      <span class="legend-item"><span class="legend-swatch" style="background:repeating-linear-gradient(-45deg,#475569,#475569 4px,#334155 4px,#334155 8px);"></span> Maintenance</span>
      <span class="legend-item"><span class="legend-swatch" style="background:repeating-linear-gradient(-45deg,#f1f5f9,#f1f5f9 3px,#e2e8f0 3px,#e2e8f0 6px); border:1px solid #cbd5e1;"></span> Closed / Locked</span>
      <span class="legend-item" style="margin-left:auto;">Click any photo for SOP &amp; HK$ rates • Click any open slot to book</span>
    </div>
  `;

  root.innerHTML = `${categoryPills}${toolbarHtml}${dayStripHtml}<div class="schedule-shell">${gridHtml}${legendHtml}</div>`;

  // Bind category pills
  root.querySelectorAll("[data-pick-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.groupFilter = btn.dataset.pickGroup;
      renderScheduleView();
    });
  });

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

  const bldgSel = root.querySelector("#select-bldg-filter");
  if (bldgSel) bldgSel.addEventListener("change", (e) => { state.buildingFilter = e.target.value; renderScheduleView(); });
  const staffSel = root.querySelector("#select-contact-filter");
  if (staffSel) staffSel.addEventListener("change", (e) => { state.contactFilter = e.target.value; renderScheduleView(); });
  const schedSortSel = root.querySelector("#select-sched-sort");
  if (schedSortSel) schedSortSel.addEventListener("change", (e) => { state.scheduleSort = e.target.value; renderScheduleView(); });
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
  if (authChk) authChk.addEventListener("change", (e) => { state.authorizedOnly = e.target.checked; renderScheduleView(); });
  const weekResSel = root.querySelector("#select-weekly-resource");
  if (weekResSel) weekResSel.addEventListener("change", (e) => { state.weeklyResourceId = e.target.value; renderScheduleView(); });

  root.querySelectorAll("[data-info-resource]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const res = state.resources.find((r) => r.id === el.dataset.infoResource);
      if (res) openResourceInfoModal(res);
    });
  });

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
      openBookingModal({ resourceId: rid, dateYMD: ymd, startHHMM: hhmm });
    });
  });

  root.querySelectorAll("[data-reservation-id]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const res = state.reservations.find((r) => r.id === el.dataset.reservationId);
      if (res) openReservationDetailModal(res);
    });
  });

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

  const openHour = APP_CONFIG.DEFAULT_OPEN_HOUR; // 8
  const closeHour = APP_CONFIG.DEFAULT_CLOSE_HOUR; // 23
  const slotMins = APP_CONFIG.SLOT_MINUTES; // 30
  const totalSlots = ((closeHour - openHour) * 60) / slotMins; // 30 slots
  const dayStartMin = openHour * 60;

  const dayStartMs = new Date(`${ymd}T${String(openHour).padStart(2, "0")}:00:00+08:00`).getTime();
  const dayEndMs = new Date(`${ymd}T${String(closeHour).padStart(2, "0")}:00:00+08:00`).getTime();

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

  const renderResourceRow = (r, gColor, showCategoryDot = false) => {
    const openOnDay = isResourceOpenOnDay(r, ymd);
    const rOpenMin = timeStringToMinutes(r.open_time || "08:00");
    const rCloseMin = timeStringToMinutes(r.close_time || "23:00");
    const isLockedForUser =
      Boolean(state.currentUser) &&
      !isAdmin() &&
      r.requires_permission &&
      !permIds.includes(r.id);
    const isOut = r.status !== "available";
    const color = sanitizeHexColor(r.color || gColor);
    const img = safeImageUrl(r.image_url);

    const slotCells = [];
    for (let i = 0; i < totalSlots; i++) {
      const mins = dayStartMin + i * slotMins;
      const hhmm = minutesToTimeString(mins);
      const isOffHours = !openOnDay || mins < rOpenMin || mins >= rCloseMin;
      slotCells.push(
        `<div class="matrix-slot ${mins % 60 === 0 ? "hour-start" : ""} ${isOffHours ? "off-hours" : isLockedForUser || isOut ? "locked" : ""}"
              title="${esc(r.name)} — ${hhmm}${isOffHours ? " (Closed)" : ""}"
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
        const widthPct = Math.max(((eMs - sMs) / (dayEndMs - dayStartMs)) * 100, 2);
        const isMine = state.currentUser && b.user_id === state.currentUser.id;
        const isMaint = b.booking_type === "maintenance";
        const sub = isMaint
          ? "Maintenance / Blocked"
          : `${b.user_name}${b.pi_or_group ? ` • ${b.pi_or_group}` : ""}`;
        return `
          <div class="booking-block ${isMine ? "mine" : ""} ${isMaint ? "maintenance" : ""}"
               style="left:${leftPct}%; width:${widthPct}%; background:${color};"
               data-reservation-id="${esc(b.id)}"
               title="${esc(`${b.title}\n${formatTimeHHMM(b.start_time)}–${formatTimeHHMM(b.end_time)}\n${sub}`)}">
            <div class="bb-title">${esc(b.title)}</div>
            <div class="bb-sub">${esc(formatTimeHHMM(b.start_time))}–${esc(formatTimeHHMM(b.end_time))} · ${esc(sub)}</div>
          </div>
        `;
      })
      .join("");

    const statusTag = isOut
      ? '<span class="badge badge-red">Out of Service</span>'
      : !openOnDay
        ? '<span class="badge badge-slate">Closed Today</span>'
        : r.requires_permission && state.currentUser
          ? isAdmin() || permIds.includes(r.id)
            ? '<span class="badge badge-green">✓ Auth</span>'
            : '<span class="badge badge-amber">🔒</span>'
          : "";

    const thumbHtml = img
      ? `<img class="res-thumb" src="${esc(img)}" alt="${esc(r.name)}" loading="lazy" data-info-resource="${esc(r.id)}" title="Click for photo, SOP & HK$ rates" />`
      : `<div class="res-thumb-placeholder" style="background:${color};" data-info-resource="${esc(r.id)}" title="Click for SOP & details">${getCategoryIcon(r.sub_group, r.is_conference_room)}</div>`;

    return `
      <div class="matrix-res-cell ${isOut ? "out-of-service" : ""}">
        ${thumbHtml}
        <div class="res-cell-info">
          <div class="res-name-row">
            <a href="javascript:void(0)" data-jump-weekly="${esc(r.id)}" title="Open weekly view: ${esc(r.name)}">${esc(r.name)}</a>
          </div>
          <div class="res-meta-row">
            ${showCategoryDot ? `<span class="color-dot" style="width:7px; height:7px; display:inline-block; background:${color}; flex-shrink:0;" title="${esc(r.sub_group)}"></span>` : ""}
            <span>${esc(formatScheduleHours(r))}</span>
            ${statusTag}
          </div>
        </div>
      </div>
      <div class="matrix-track" style="grid-column: span ${totalSlots}; grid-template-columns: repeat(${totalSlots}, 1fr);">
        ${slotCells.join("")}
        ${nowLinePct !== null ? `<div class="now-line" style="left:${nowLinePct}%;"></div>` : ""}
        ${resBlocks}
      </div>
    `;
  };

  let rowsHtml = "";
  if (state.scheduleSort && state.scheduleSort !== "default") {
    const sortedFlat = sortResourceList(resources, state.scheduleSort);
    rowsHtml = sortedFlat
      .map((r) => renderResourceRow(r, getCategoryColor(r.sub_group), true))
      .join("");
  } else {
    const groups = getOrderedGroupsPresent(resources);
    rowsHtml = groups
      .map((groupName) => {
        const items = sortResourceList(
          resources.filter((r) => (r.sub_group || "General") === groupName),
          "default"
        );
        if (items.length === 0) return "";
        const gColor = sanitizeHexColor(getCategoryColor(groupName));
        const groupRows = items.map((r) => renderResourceRow(r, gColor, false)).join("");
        return `<div class="matrix-group-row" style="border-left-color:${gColor};">
                  <span class="color-dot" style="background:${gColor};"></span>
                  <span>${esc(groupName)} (${items.length})</span>
                </div>${groupRows}`;
      })
      .join("");
  }

  return `
    <div class="matrix-scroll">
      <div class="matrix-grid" style="grid-template-columns: var(--matrix-label-col, 295px) repeat(${totalSlots}, minmax(var(--matrix-slot-min, 33px), 1fr));">
        <div class="matrix-corner">Equipment / Room</div>
        ${headerCells.join("")}
        ${rowsHtml}
      </div>
    </div>
  `;
}

function buildWeeklyCalendarHtml(weekDays) {
  const resource = state.resources.find((r) => r.id === state.weeklyResourceId);
  if (!resource) return `<div class="empty-state">Select a resource to view its weekly schedule.</div>`;

  const openHour = APP_CONFIG.DEFAULT_OPEN_HOUR;
  const closeHour = APP_CONFIG.DEFAULT_CLOSE_HOUR;
  const slotMins = APP_CONFIG.SLOT_MINUTES;
  const slotHeightPx = 22;
  const totalSlots = ((closeHour - openHour) * 60) / slotMins;
  const rOpenMin = timeStringToMinutes(resource.open_time || "08:00");
  const rCloseMin = timeStringToMinutes(resource.close_time || "23:00");
  const today = todayYMD();
  const color = sanitizeHexColor(resource.color || getCategoryColor(resource.sub_group));
  const img = safeImageUrl(resource.image_url);

  const headerRow = [
    `<div class="weekly-head">HKT</div>`,
    ...weekDays.map((ymd) => {
      const d = new Date(`${ymd}T00:00:00+08:00`);
      const label = d.toLocaleDateString("en-HK", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Hong_Kong" });
      const closed = !isResourceOpenOnDay(resource, ymd);
      return `<div class="weekly-head ${ymd === today ? "today" : ""}">${esc(label)}${closed ? " (Closed)" : ""}</div>`;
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
      const openOnDay = isResourceOpenOnDay(resource, ymd);

      const slots = [];
      for (let i = 0; i < totalSlots; i++) {
        const mins = openHour * 60 + i * slotMins;
        const hhmm = minutesToTimeString(mins);
        const off = !openOnDay || mins < rOpenMin || mins >= rCloseMin;
        slots.push(
          `<div class="weekly-slot ${mins % 60 === 0 ? "hour-start" : ""} ${off ? "off-hours" : ""}"
                data-slot-resource="${esc(resource.id)}"
                data-slot-date="${esc(ymd)}"
                data-slot-time="${hhmm}"
                title="${esc(resource.name)} — ${ymd} ${hhmm}${off ? " (Closed)" : ""}"></div>`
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
          return `
            <div class="weekly-block ${isMaint ? "maintenance" : ""}"
                 style="top:${topPx}px; height:${heightPx}px; background:${color};"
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
    <div style="padding:11px 14px; border-bottom:1px solid var(--border-light); background:#f8fafc; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
      <div class="flex-gap">
        ${img ? `<img src="${esc(img)}" class="res-thumb" alt="${esc(resource.name)}" data-info-resource="${esc(resource.id)}" />` : ""}
        <div>
          <strong>${esc(resource.name)}</strong>
          <div class="text-soft" style="font-size:12px;">${esc(resource.location)} • ${esc(resource.contact_person || "ICM Core")} • ${esc(formatScheduleHours(resource))}</div>
        </div>
      </div>
      <div class="flex-gap">
        <span class="badge badge-teal">${esc(formatFeeSummary(resource))}</span>
        <button class="btn btn-xs btn-secondary" type="button" data-info-resource="${esc(resource.id)}">Photo &amp; SOP</button>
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
// View 2: Photo-First Equipment & Rooms Directory
// ============================================================================
function renderResourcesView() {
  const root = document.getElementById("view-resources");
  if (!state.currentUser && state.resources.length === 0) {
    renderSignInGateCard(
      root,
      "Sign in to browse ICM equipment & rooms",
      "Sign in with your registered account to view photos, SOP guidelines, rates, and availability."
    );
    return;
  }
  const filtered = sortResourceList(filterResourcesBySharedControls(), state.resourceSort);
  const permIds = getUserPermissionIds(state.currentUser?.id);
  const contacts = getUniqueContacts();

  root.innerHTML = `
    ${buildCategoryPillsHtml()}
    <div class="toolbar">
      <div class="toolbar-group">
        <strong style="font-size:15px;">Equipment, Facilities &amp; Rooms (${filtered.length})</strong>
      </div>
      <div class="toolbar-group">
        <select id="res-bldg-filter">
          <option value="all" ${state.buildingFilter === "all" ? "selected" : ""}>All Buildings</option>
          <option value="SCE" ${state.buildingFilter === "SCE" ? "selected" : ""}>SCE Building</option>
          <option value="RRSSB" ${state.buildingFilter === "RRSSB" ? "selected" : ""}>RRSSB Building</option>
        </select>
        <select id="res-staff-filter">
          <option value="all">All Staff</option>
          ${contacts.map((c) => `<option value="${esc(c)}" ${state.contactFilter === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
        </select>
        <select id="res-sort-select" aria-label="Sort equipment">
          ${buildResourceSortOptionsHtml(state.resourceSort)}
        </select>
        <input id="res-dir-search" type="text" placeholder="Search name, room, SOP, staff…" value="${esc(state.searchQuery)}" style="width:220px;" />
      </div>
    </div>

    <div class="resources-grid">
      ${
        filtered.length === 0
          ? `<div class="empty-state" style="grid-column:1/-1;">No matching equipment or rooms found.</div>`
          : filtered
              .map((r) => {
                const color = sanitizeHexColor(r.color || getCategoryColor(r.sub_group));
                const img = safeImageUrl(r.image_url);
                let authBadge = '<span class="badge badge-teal">Open Access</span>';
                if (r.status !== "available") {
                  authBadge = '<span class="badge badge-red">Out of Service</span>';
                } else if (r.requires_permission) {
                  if (!state.currentUser) authBadge = '<span class="badge badge-amber">🔒 Trained Only</span>';
                  else if (isAdmin() || permIds.includes(r.id)) authBadge = '<span class="badge badge-green">✓ Authorized</span>';
                  else authBadge = '<span class="badge badge-amber">🔒 Trained Only</span>';
                }

                const effUnit = getEffectiveBillingUnit(r);
                const unitShort = getBillingUnitShort(effUnit);
                const isFree =
                  effUnit === "free" ||
                  (Number(r.rate_icm_pi || 0) === 0 &&
                    Number(r.rate_non_icm_pi || 0) === 0 &&
                    Number(r.rate_external || 0) === 0);

                const rateHtml = isFree
                  ? `<div class="rate-strip free">Free of charge</div>`
                  : `<div class="rate-strip">
                       <div><div class="rate-cell-label">ICM PI</div><div class="rate-cell-val">HK$${Number(r.rate_icm_pi || 0)}${unitShort}</div></div>
                       <div><div class="rate-cell-label">Non-ICM PI</div><div class="rate-cell-val">HK$${Number(r.rate_non_icm_pi || 0)}${unitShort}</div></div>
                       <div><div class="rate-cell-label">External</div><div class="rate-cell-val">HK$${Number(r.rate_external || 0)}${unitShort}</div></div>
                     </div>`;

                return `
                  <article class="resource-card">
                    <div class="resource-photo-wrap" data-info-resource="${esc(r.id)}" title="Click to enlarge photo & view SOP">
                      ${
                        img
                          ? `<img src="${esc(img)}" alt="${esc(r.name)}" loading="lazy" />`
                          : `<div class="resource-photo-fallback" style="background:${color};">
                               <div class="fallback-icon">${getCategoryIcon(r.sub_group, r.is_conference_room)}</div>
                               <div>${esc(r.sub_group)}</div>
                             </div>`
                      }
                      <div class="photo-badge-tl">
                        <span class="badge" style="background:${color}; color:#fff; box-shadow:0 1px 3px rgba(0,0,0,0.28);">${esc(r.sub_group)}</span>
                        ${r.building ? `<span class="badge badge-slate" style="background:rgba(255,255,255,0.92);">${esc(r.building)}</span>` : ""}
                      </div>
                      <div class="photo-badge-tr">${authBadge}</div>
                    </div>

                    <div class="resource-card-content">
                      <h3>${esc(r.name)}</h3>
                      ${rateHtml}
                      <div class="resource-specs">
                        <div><strong>Room:</strong> ${esc(r.location || "—")}</div>
                        <div><strong>Hours:</strong> ${esc(formatScheduleHours(r))}</div>
                        <div><strong>Contact:</strong> ${esc(r.contact_person || "—")}</div>
                        <div><strong>Limits:</strong> ${r.max_duration_mins}m max${r.max_bookings_per_day ? ` · ${r.max_bookings_per_day}x/d` : ""}</div>
                      </div>
                      <div class="resource-card-footer">
                        <button class="btn btn-xs btn-secondary" data-info-resource="${esc(r.id)}" type="button">Details &amp; SOP</button>
                        <button class="btn btn-xs btn-secondary" data-dir-weekly="${esc(r.id)}" type="button">Weekly</button>
                        <button class="btn btn-sm btn-primary" style="margin-left:auto;" data-dir-book="${esc(r.id)}" type="button" ${r.status !== "available" && !isAdmin() ? "disabled" : ""}>Book Now</button>
                      </div>
                    </div>
                  </article>
                `;
              })
              .join("")
      }
    </div>
  `;

  root.querySelectorAll("[data-pick-group]").forEach((btn) => {
    btn.addEventListener("click", () => { state.groupFilter = btn.dataset.pickGroup; renderResourcesView(); });
  });
  root.querySelector("#res-bldg-filter").addEventListener("change", (e) => { state.buildingFilter = e.target.value; renderResourcesView(); });
  root.querySelector("#res-staff-filter").addEventListener("change", (e) => { state.contactFilter = e.target.value; renderResourcesView(); });
  root.querySelector("#res-sort-select").addEventListener("change", (e) => { state.resourceSort = e.target.value; renderResourcesView(); });
  root.querySelector("#res-dir-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderResourcesView();
    const inp = document.getElementById("res-dir-search");
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  root.querySelectorAll("[data-info-resource]").forEach((el) => {
    el.addEventListener("click", () => {
      const r = state.resources.find((x) => x.id === el.dataset.infoResource);
      if (r) openResourceInfoModal(r);
    });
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
// View 3: My Bookings
// ============================================================================
function renderMyBookingsView() {
  const root = document.getElementById("view-my-bookings");
  if (!state.currentUser) {
    root.innerHTML = `
      <div class="card">
        <div class="empty-state">
          <h3>Sign in to view your bookings</h3>
          <p class="text-muted">Manage your upcoming reservations, check estimated HK$ fees, and export calendar invites.</p>
          <button id="btn-myb-login" class="btn btn-primary mt-12" type="button">Sign In / Register</button>
        </div>
      </div>
    `;
    root.querySelector("#btn-myb-login").addEventListener("click", () => openAuthModal("login"));
    return;
  }

  const sortBookings = (list, sortSpec) => {
    const { key, dir } = sortSpec || { key: "start_time", dir: "asc" };
    return [...list].sort((a, b) => {
      switch (key) {
        case "title":
          return compareValues(a.title, b.title, dir);
        case "resource_name":
          return compareValues(a.resource_name, b.resource_name, dir);
        case "duration":
          return compareValues(diffHours(a.start_time, a.end_time), diffHours(b.start_time, b.end_time), dir);
        case "fee":
          return compareValues(Number(a.estimated_fee_hkd || 0), Number(b.estimated_fee_hkd || 0), dir);
        case "status": {
          const lbl = (x) => (x.status === "cancelled" ? "Cancelled" : x.booking_type === "maintenance" ? "Maintenance" : "Confirmed");
          return compareValues(lbl(a), lbl(b), dir);
        }
        case "start_time":
        default:
          return compareValues(new Date(a.start_time).getTime(), new Date(b.start_time).getTime(), dir);
      }
    });
  };

  const nowMs = Date.now();
  const mine = state.reservations.filter((r) => r.user_id === state.currentUser.id);
  const upcoming = sortBookings(
    mine.filter((r) => r.status === "confirmed" && new Date(r.end_time).getTime() >= nowMs),
    state.sorts.myUpcoming
  );
  const pastOrCancelled = sortBookings(
    mine.filter((r) => r.status === "cancelled" || new Date(r.end_time).getTime() < nowMs),
    state.sorts.myPast
  );
  const upcomingFees = roundMoney(upcoming.reduce((s, r) => s + Number(r.estimated_fee_hkd || 0), 0));

  const usage = computeWeeklyUsage({
    userId: state.currentUser.id,
    resourceId: null,
    weekRefIso: new Date().toISOString(),
    existingReservations: state.reservations,
  });

  const renderRows = (list, allowActions) => {
    if (list.length === 0) {
      return `<tr><td colspan="7" class="text-soft" style="text-align:center; padding:22px;">No bookings in this section.</td></tr>`;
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
            <td><strong>${esc(b.title)}</strong>${b.project_or_grant ? `<div class="form-hint">${esc(b.project_or_grant)}</div>` : ""}</td>
            <td>${esc(b.resource_name)}<div class="form-hint">${esc(res?.location || "")}</div></td>
            <td>${esc(formatDateTimeRange(b.start_time, b.end_time))}</td>
            <td>${hrs} h</td>
            <td><strong>HK$${Number(b.estimated_fee_hkd || 0).toFixed(0)}</strong><div class="form-hint">${esc(getBillingTierLabel(b.billing_tier))}</div></td>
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
        <div class="kpi-value">${usage.globalHours} h</div>
        <div class="kpi-sub">${esc(usage.weekStartYMD)} to ${esc(usage.weekEndYMD)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Upcoming Reservations</div>
        <div class="kpi-value">${upcoming.length}</div>
        <div class="kpi-sub">Active confirmed bookings</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Upcoming Est. Charges</div>
        <div class="kpi-value">HK$${upcomingFees.toFixed(0)}</div>
        <div class="kpi-sub">Your tier: ${esc(getBillingTierLabel(state.currentUser.user_tier))}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Authorized Resources</div>
        <div class="kpi-value">${isAdmin() ? `${state.resources.length} / ${state.resources.length}` : `${state.resources.filter((r) => canUserBookResource(r)).length} / ${state.resources.length}`}</div>
        <div class="kpi-sub">${isAdmin() ? "Administrator full access" : "Open + certified equipment"}</div>
      </div>
    </div>

    <div class="card mb-12">
      <div class="card-header">
        <h3>Upcoming Reservations (${upcoming.length})</h3>
        <button id="btn-myb-new" class="btn btn-sm btn-primary" type="button">+ New Booking</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${thSort("myUpcoming", "title", "Title")}${thSort("myUpcoming", "resource_name", "Resource")}${thSort("myUpcoming", "start_time", "Date & Time (HKT)")}${thSort("myUpcoming", "duration", "Duration", "desc")}${thSort("myUpcoming", "fee", "Est. Fee", "desc")}${thSort("myUpcoming", "status", "Status")}<th>Actions</th></tr></thead>
          <tbody>${renderRows(upcoming, true)}</tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Past &amp; Cancelled (${pastOrCancelled.length})</h3></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${thSort("myPast", "title", "Title")}${thSort("myPast", "resource_name", "Resource")}${thSort("myPast", "start_time", "Date & Time (HKT)", "desc")}${thSort("myPast", "duration", "Duration", "desc")}${thSort("myPast", "fee", "Est. Fee", "desc")}${thSort("myPast", "status", "Status")}<th>Export</th></tr></thead>
          <tbody>${renderRows(pastOrCancelled, false)}</tbody>
        </table>
      </div>
    </div>
  `;

  bindSortHeaders(root, {
    myUpcoming: renderMyBookingsView,
    myPast: renderMyBookingsView,
  });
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
// View 4: Reports & Billing CSV Export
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
      if (state.reportGroup !== "all" && (b.resource_group || "") !== state.reportGroup) return false;
      if (state.reportResourceId !== "all" && b.resource_id !== state.reportResourceId) return false;
      if (state.reportPI !== "all" && (b.pi_or_group || "Unassigned") !== state.reportPI) return false;
      if (state.reportUserId !== "all" && b.user_id !== state.reportUserId) return false;
      return true;
    })
    .sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
}

function renderReportsView() {
  const root = document.getElementById("view-reports");
  if (!state.currentUser && state.resources.length === 0) {
    renderSignInGateCard(
      root,
      "Sign in to view usage reports & billing",
      "Sign in with your approved ICM / CUHK account to access usage summaries and CSV exports."
    );
    return;
  }
  const rows = getFilteredReportRows();
  const totalHours = roundHours(rows.reduce((sum, r) => sum + diffHours(r.start_time, r.end_time), 0));
  const totalFee = roundMoney(rows.reduce((sum, r) => sum + Number(r.estimated_fee_hkd || 0), 0));
  const uniqueUsers = new Set(rows.filter((r) => r.booking_type === "reservation").map((r) => r.user_id)).size;

  const byResource = new Map();
  const byPI = new Map();
  for (const r of rows) {
    const hrs = diffHours(r.start_time, r.end_time);
    const fee = Number(r.estimated_fee_hkd || 0);
    const prevR = byResource.get(r.resource_id) || { name: r.resource_name, group: r.resource_group, count: 0, hours: 0, fee: 0 };
    prevR.count += 1;
    prevR.hours += hrs;
    prevR.fee += fee;
    byResource.set(r.resource_id, prevR);

    const pk = r.booking_type === "maintenance" ? "Maintenance / Core Facility" : r.pi_or_group || "Unassigned";
    const prevP = byPI.get(pk) || { name: pk, count: 0, hours: 0, fee: 0, users: new Set() };
    prevP.count += 1;
    prevP.hours += hrs;
    prevP.fee += fee;
    prevP.users.add(r.user_id);
    byPI.set(pk, prevP);
  }

  const resSort = state.sorts.reportByResource || { key: "fee", dir: "desc" };
  const resourceStats = [...byResource.values()]
    .map((x) => ({ ...x, hours: roundHours(x.hours), fee: roundMoney(x.fee) }))
    .sort((a, b) => compareValues(a[resSort.key], b[resSort.key], resSort.dir) || compareValues(a.name, b.name, "asc"));

  const piSort = state.sorts.reportByPI || { key: "fee", dir: "desc" };
  const piStats = [...byPI.values()]
    .map((x) => ({ name: x.name, count: x.count, hours: roundHours(x.hours), fee: roundMoney(x.fee), userCount: x.users.size }))
    .sort((a, b) => compareValues(a[piSort.key], b[piSort.key], piSort.dir) || compareValues(a.name, b.name, "asc"));

  const logSort = state.sorts.reportLog || { key: "start_time", dir: "desc" };
  const sortedLogRows = [...rows].sort((a, b) => {
    switch (logSort.key) {
      case "date":
        return compareValues(formatHKTDateYMD(a.start_time), formatHKTDateYMD(b.start_time), logSort.dir) || compareValues(new Date(a.start_time).getTime(), new Date(b.start_time).getTime(), logSort.dir);
      case "time":
        return compareValues(formatTimeHHMM(a.start_time), formatTimeHHMM(b.start_time), logSort.dir);
      case "resource_name":
        return compareValues(a.resource_name, b.resource_name, logSort.dir);
      case "user_name": {
        const ua = a.booking_type === "maintenance" ? "Maintenance" : a.user_name;
        const ub = b.booking_type === "maintenance" ? "Maintenance" : b.user_name;
        return compareValues(ua, ub, logSort.dir);
      }
      case "billing_tier":
        return compareValues(getBillingTierLabel(a.billing_tier), getBillingTierLabel(b.billing_tier), logSort.dir);
      case "hours":
        return compareValues(diffHours(a.start_time, a.end_time), diffHours(b.start_time, b.end_time), logSort.dir);
      case "fee":
        return compareValues(Number(a.estimated_fee_hkd || 0), Number(b.estimated_fee_hkd || 0), logSort.dir);
      case "start_time":
      default:
        return compareValues(new Date(a.start_time).getTime(), new Date(b.start_time).getTime(), logSort.dir);
    }
  });

  const allPIs = [...new Set(state.reservations.map((r) => r.pi_or_group || "Unassigned"))].sort();
  const groups = getOrderedGroupsPresent(state.resources);

  root.innerHTML = `
    <div class="card mb-12">
      <div class="card-header">
        <h3>Usage Reports &amp; Billing CSV Export</h3>
        <div class="flex-gap">
          <button id="btn-export-detail-csv" class="btn btn-sm btn-primary" type="button">⬇ Detailed Billing CSV</button>
          <button id="btn-export-summary-csv" class="btn btn-sm btn-secondary" type="button">⬇ PI &amp; Resource Summary CSV</button>
        </div>
      </div>
      <div class="card-body">
        <div class="flex-gap">
          <div class="segmented">
            ${[["week", "This Week"], ["month", "This Month"], ["last30", "Last 30 Days"], ["year", "This Year"]]
              .map(([k, label]) => `<button type="button" data-rep-preset="${k}" class="${state.reportPreset === k ? "active" : ""}">${label}</button>`)
              .join("")}
          </div>
          <label class="flex-gap text-muted" style="font-size:12.5px;">From <input id="rep-from" type="date" value="${esc(state.reportFrom)}" /></label>
          <label class="flex-gap text-muted" style="font-size:12.5px;">To <input id="rep-to" type="date" value="${esc(state.reportTo)}" /></label>
          <select id="rep-group">
            <option value="all">All Categories</option>
            ${groups.map((g) => `<option value="${esc(g)}" ${state.reportGroup === g ? "selected" : ""}>${esc(g)}</option>`).join("")}
          </select>
          <select id="rep-res">
            <option value="all">All Resources</option>
            ${state.resources.map((r) => `<option value="${esc(r.id)}" ${state.reportResourceId === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}
          </select>
          <select id="rep-pi">
            <option value="all">All PI / Groups</option>
            ${allPIs.map((pi) => `<option value="${esc(pi)}" ${state.reportPI === pi ? "selected" : ""}>${esc(pi)}</option>`).join("")}
          </select>
          <select id="rep-user">
            <option value="all">All Users</option>
            ${state.profiles.map((p) => `<option value="${esc(p.id)}" ${state.reportUserId === p.id ? "selected" : ""}>${esc(p.full_name)}</option>`).join("")}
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
        <div class="kpi-label">Total Est. Charges</div>
        <div class="kpi-value" style="color:var(--teal-700);">HK$${totalFee.toFixed(0)}</div>
        <div class="kpi-sub">Effective 13 Feb 2026 rates</div>
      </div>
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
    </div>

    <div class="two-col mb-12">
      <div class="card">
        <div class="card-header"><h3>By Equipment / Room</h3></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr>${thSort("reportByResource", "name", "Resource")}${thSort("reportByResource", "count", "Bookings", "desc")}${thSort("reportByResource", "hours", "Hours", "desc")}${thSort("reportByResource", "fee", "Est. Fee", "desc")}</tr></thead>
            <tbody>
              ${
                resourceStats.length === 0
                  ? `<tr><td colspan="4" class="text-soft" style="text-align:center; padding:18px;">No data.</td></tr>`
                  : resourceStats.map((x) => `<tr><td><strong>${esc(x.name)}</strong></td><td>${x.count}</td><td>${x.hours} h</td><td><strong>HK$${x.fee.toFixed(0)}</strong></td></tr>`).join("")
              }
            </tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h3>By PI / Research Group</h3></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr>${thSort("reportByPI", "name", "PI / Group")}${thSort("reportByPI", "userCount", "Users", "desc")}${thSort("reportByPI", "hours", "Hours", "desc")}${thSort("reportByPI", "fee", "Est. Fee", "desc")}</tr></thead>
            <tbody>
              ${
                piStats.length === 0
                  ? `<tr><td colspan="4" class="text-soft" style="text-align:center; padding:18px;">No data.</td></tr>`
                  : piStats.map((x) => `<tr><td><strong>${esc(x.name)}</strong></td><td>${x.userCount}</td><td>${x.hours} h</td><td><strong>HK$${x.fee.toFixed(0)}</strong></td></tr>`).join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Detailed Billing Log (${sortedLogRows.length})</h3></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${thSort("reportLog", "date", "Date", "desc")}${thSort("reportLog", "time", "Time")}${thSort("reportLog", "resource_name", "Resource")}${thSort("reportLog", "user_name", "User / PI")}${thSort("reportLog", "billing_tier", "Tier")}${thSort("reportLog", "hours", "Hours", "desc")}${thSort("reportLog", "fee", "Est. Fee", "desc")}</tr></thead>
          <tbody>
            ${
              sortedLogRows.length === 0
                ? `<tr><td colspan="7" class="text-soft" style="text-align:center; padding:22px;">No reservations match these filters.</td></tr>`
                : sortedLogRows
                    .map(
                      (r) => `
                  <tr>
                    <td>${esc(formatHKTDateYMD(r.start_time))}</td>
                    <td>${esc(formatTimeHHMM(r.start_time))}–${esc(formatTimeHHMM(r.end_time))}</td>
                    <td>${esc(r.resource_name)}</td>
                    <td>${esc(r.booking_type === "maintenance" ? "Maintenance" : r.user_name)}<div class="form-hint">${esc(r.pi_or_group || "")}</div></td>
                    <td><span class="badge badge-slate">${esc(getBillingTierLabel(r.billing_tier))}</span></td>
                    <td>${roundHours(diffHours(r.start_time, r.end_time))} h</td>
                    <td><strong>HK$${Number(r.estimated_fee_hkd || 0).toFixed(0)}</strong></td>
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

  bindSortHeaders(root, {
    reportByResource: renderReportsView,
    reportByPI: renderReportsView,
    reportLog: renderReportsView,
  });
  root.querySelectorAll("[data-rep-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.reportPreset = btn.dataset.repPreset;
      const range = getDatePresetRange(state.reportPreset);
      state.reportFrom = range.from;
      state.reportTo = range.to;
      renderReportsView();
    });
  });
  root.querySelector("#rep-from").addEventListener("change", (e) => { state.reportPreset = "custom"; state.reportFrom = e.target.value; renderReportsView(); });
  root.querySelector("#rep-to").addEventListener("change", (e) => { state.reportPreset = "custom"; state.reportTo = e.target.value; renderReportsView(); });
  root.querySelector("#rep-group").addEventListener("change", (e) => { state.reportGroup = e.target.value; renderReportsView(); });
  root.querySelector("#rep-res").addEventListener("change", (e) => { state.reportResourceId = e.target.value; renderReportsView(); });
  root.querySelector("#rep-pi").addEventListener("change", (e) => { state.reportPI = e.target.value; renderReportsView(); });
  root.querySelector("#rep-user").addEventListener("change", (e) => { state.reportUserId = e.target.value; renderReportsView(); });
  root.querySelector("#rep-maint").addEventListener("change", (e) => { state.reportIncludeMaintenance = e.target.checked; renderReportsView(); });

  root.querySelector("#btn-export-detail-csv").addEventListener("click", () => {
    downloadCSV(
      `icm-billing-${state.reportFrom}-to-${state.reportTo}.csv`,
      ["Date", "Start (HKT)", "End (HKT)", "Hours", "Units", "Billing Tier", "Est. Fee (HKD)", "Type", "Category", "Resource", "User", "Email", "PI / Group", "Title", "Project / Grant", "Room Setup Requests", "Notes"],
      rows.map((r) => {
        const ex = r.extra_details || {};
        const confStr = [
          ex.participants ? `Participants: ${ex.participants}` : "",
          ex.computer_setup ? "Computer Setup: Yes" : "",
          ex.provide_tea ? "Tea: Yes" : "",
        ].filter(Boolean).join("; ");
        return [
          formatHKTDateYMD(r.start_time),
          formatTimeHHMM(r.start_time),
          formatTimeHHMM(r.end_time),
          roundHours(diffHours(r.start_time, r.end_time)),
          r.units_count || 1,
          getBillingTierLabel(r.billing_tier),
          Number(r.estimated_fee_hkd || 0).toFixed(2),
          r.booking_type,
          r.resource_group || "",
          r.resource_name,
          r.user_name,
          r.user_email || "",
          r.pi_or_group || "",
          r.title,
          r.project_or_grant || "",
          confStr,
          r.notes || "",
        ];
      })
    );
    toast("Detailed billing CSV downloaded.");
  });

  root.querySelector("#btn-export-summary-csv").addEventListener("click", () => {
    const out = [
      ...resourceStats.map((x) => ["By Resource", x.name, x.count, x.hours, x.fee.toFixed(2)]),
      ...piStats.map((x) => ["By PI / Group", x.name, x.count, x.hours, x.fee.toFixed(2)]),
    ];
    downloadCSV(`icm-billing-summary-${state.reportFrom}-to-${state.reportTo}.csv`, ["Breakdown", "Name", "Bookings", "Total Hours", "Est. Total Fee (HKD)"], out);
    toast("Summary billing CSV downloaded.");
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
        Users &amp; Billing Tiers ${pendingCount > 0 ? `<span class="nav-badge" style="margin-left:4px;">${pendingCount}</span>` : ""}
      </button>
      <button class="subtab ${state.adminSubTab === "resources" ? "active" : ""}" data-admin-tab="resources" type="button">Equipment &amp; Rooms (${state.resources.length})</button>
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
    btn.addEventListener("click", () => { state.adminSubTab = btn.dataset.adminTab; renderAdminView(); });
  });

  if (state.adminSubTab === "users") bindAdminUsersEvents(root);
  else if (state.adminSubTab === "resources") bindAdminResourcesEvents(root);
  else if (state.adminSubTab === "maintenance") bindAdminMaintenanceEvents(root);
  else bindAdminSettingsEvents(root);
}

function buildAdminUsersHtml() {
  const { key, dir } = state.sorts.adminUsers || { key: "status", dir: "asc" };
  const statusRank = { pending: 0, approved: 1, suspended: 2 };
  const roleRank = { admin: 0, user: 1 };
  const sorted = [...state.profiles].sort((a, b) => {
    let cmp = 0;
    switch (key) {
      case "full_name":
        cmp = compareValues(a.full_name, b.full_name, dir);
        break;
      case "pi_or_group":
        cmp = compareValues(a.pi_or_group || "", b.pi_or_group || "", dir);
        break;
      case "user_tier":
        cmp = compareValues(getBillingTierLabel(a.user_tier), getBillingTierLabel(b.user_tier), dir);
        break;
      case "role":
        cmp = compareValues(roleRank[a.role] ?? 9, roleRank[b.role] ?? 9, dir);
        break;
      case "certified": {
        const ca = a.role === "admin" ? 999999 : getUserPermissionIds(a.id).length;
        const cb = b.role === "admin" ? 999999 : getUserPermissionIds(b.id).length;
        cmp = compareValues(ca, cb, dir);
        break;
      }
      case "valid_until": {
        const va = a.valid_until ? String(a.valid_until).slice(0, 10) : (dir === "asc" ? "9999-12-31" : "0000-01-01");
        const vb = b.valid_until ? String(b.valid_until).slice(0, 10) : (dir === "asc" ? "9999-12-31" : "0000-01-01");
        cmp = compareValues(va, vb, dir);
        break;
      }
      case "status":
      default:
        cmp = compareValues(
          statusRank[getEffectiveApprovalStatus(a)] ?? 9,
          statusRank[getEffectiveApprovalStatus(b)] ?? 9,
          dir
        );
        break;
    }
    return cmp || compareValues(a.full_name, b.full_name, "asc");
  });

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h3>User Approvals, Permissions &amp; Billing Tiers (${sorted.length})</h3>
          <div class="text-soft" style="font-size:12px; margin-top:2px;">Add accounts directly, approve sign-ups, set charging tiers or account validity dates (auto-suspends after the date set), or click any column header to sort.</div>
        </div>
        <button id="btn-admin-add-user" class="btn btn-sm btn-primary" type="button">+ Add User</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${thSort("adminUsers", "full_name", "Name & Email")}${thSort("adminUsers", "pi_or_group", "PI / Group")}${thSort("adminUsers", "user_tier", "Billing Tier")}${thSort("adminUsers", "status", "Status")}${thSort("adminUsers", "valid_until", "Valid Until")}${thSort("adminUsers", "role", "Role")}${thSort("adminUsers", "certified", "Certified", "desc")}<th>Actions</th></tr></thead>
          <tbody>
            ${sorted
              .map((u) => {
                const permCount = getUserPermissionIds(u.id).length;
                const effStatus = getEffectiveApprovalStatus(u);
                const validMeta = getValidityMeta(u.valid_until);
                const statusBadge =
                  effStatus === "approved"
                    ? '<span class="badge badge-green">Approved</span>'
                    : effStatus === "pending"
                      ? '<span class="badge badge-amber">Pending</span>'
                      : validMeta.expired
                        ? '<span class="badge badge-red">Suspended</span><div class="form-hint" style="color:var(--red-600);">Expired</div>'
                        : '<span class="badge badge-red">Suspended</span>';
                return `
                  <tr>
                    <td><strong>${esc(u.full_name)}</strong><div class="form-hint">${esc(u.email)}${u.phone ? ` · ☎ ${esc(u.phone)}` : ""}</div></td>
                    <td>${esc(u.pi_or_group || "—")}<div class="form-hint">${esc(u.department_or_role || "")}</div></td>
                    <td>
                      <select class="input-sm" data-user-tier="${esc(u.id)}">
                        ${USER_TIERS.map((t) => `<option value="${t.key}" ${(u.user_tier || "icm_pi") === t.key ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
                      </select>
                    </td>
                    <td>${statusBadge}</td>
                    <td>
                      <div style="display:flex; align-items:center; gap:4px;">
                        <input
                          type="date"
                          class="input-sm"
                          style="min-width:130px; padding:4px 6px;"
                          data-user-valid-until="${esc(u.id)}"
                          value="${esc(validMeta.ymd)}"
                          aria-label="Account valid until date for ${esc(u.full_name)}"
                        />
                        ${validMeta.ymd ? `<button type="button" class="btn btn-xs btn-secondary" data-user-clear-valid="${esc(u.id)}" title="Remove expiry date (no expiry)" style="padding:3px 6px;">&times;</button>` : ""}
                      </div>
                      <div class="form-hint" style="${validMeta.style}">${esc(validMeta.text)}</div>
                    </td>
                    <td>${u.role === "admin" ? '<span class="badge badge-teal">Admin</span>' : '<span class="badge badge-slate">User</span>'}</td>
                    <td>${u.role === "admin" ? "All" : `${permCount} items`}</td>
                    <td>
                      <div class="flex-gap">
                        ${effStatus !== "approved" ? `<button class="btn btn-xs btn-primary" data-user-approve="${esc(u.id)}" type="button">${validMeta.expired ? "Renew" : "Approve"}</button>` : ""}
                        <button class="btn btn-xs btn-secondary" data-user-edit="${esc(u.id)}" type="button">Edit</button>
                        <button class="btn btn-xs btn-secondary" data-user-perms="${esc(u.id)}" type="button">Permissions</button>
                        ${
                          u.id !== state.currentUser.id
                            ? `<button class="btn btn-xs btn-secondary" data-user-toggle-role="${esc(u.id)}" type="button">${u.role === "admin" ? "Demote" : "Make Admin"}</button>
                               ${effStatus !== "suspended" ? `<button class="btn btn-xs btn-danger-outline" data-user-suspend="${esc(u.id)}" type="button">Suspend</button>` : ""}`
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

function openApproveRenewModal(user) {
  const defaultNewDate = addMonthsYMD(todayYMD(), 12);
  openModal({
    title: `Renew & Approve — ${user.full_name}`,
    bodyHtml: `
      <p class="text-muted" style="margin-top:0;">
        This account expired on <strong>${esc(String(user.valid_until).slice(0, 10))}</strong> and was auto-suspended.
        Set a new validity date (or leave blank for no expiry) to reactivate the account.
      </p>
      <div class="form-field">
        <label>New Account Valid Until (Optional)</label>
        <input id="ar-valid-until" type="date" min="${esc(todayYMD())}" value="${esc(defaultNewDate)}" />
        <div class="flex-gap" style="margin-top:6px;">
          <button type="button" class="btn btn-xs btn-secondary" data-ar-preset="6">+6 Months</button>
          <button type="button" class="btn btn-xs btn-secondary" data-ar-preset="12">+1 Year</button>
          <button type="button" class="btn btn-xs btn-secondary" data-ar-preset="0">No Expiry</button>
        </div>
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="ar-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="ar-confirm" type="button">Approve &amp; Renew</button>
    `,
    onOpen: (dialog) => {
      const dateInput = dialog.querySelector("#ar-valid-until");
      dialog.querySelectorAll("[data-ar-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const m = Number(btn.dataset.arPreset);
          dateInput.value = m > 0 ? addMonthsYMD(todayYMD(), m) : "";
        });
      });
      dialog.querySelector("#ar-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#ar-confirm").addEventListener("click", async () => {
        const chosen = dateInput.value.trim() || null;
        if (chosen && chosen < todayYMD()) {
          toast("Please choose today or a future date (or leave blank for no expiry).", "error");
          return;
        }
        try {
          applySnapshot(
            await db.updateProfile(
              user.id,
              { approval_status: "approved", valid_until: chosen },
              true,
              state.systemSettings.email_notifications_enabled
            )
          );
          closeModal();
          renderAll();
          toast(chosen ? `User approved & valid until ${chosen}.` : "User approved with no expiry.");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    },
  });
}

function bindAdminUsersEvents(root) {
  bindSortHeaders(root, { adminUsers: renderAdminView });
  const addUserBtn = root.querySelector("#btn-admin-add-user");
  if (addUserBtn) {
    addUserBtn.addEventListener("click", openAddUserModal);
  }
  root.querySelectorAll("[data-user-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = state.profiles.find((p) => p.id === btn.dataset.userEdit);
      if (target) openEditUserModal(target);
    });
  });
  root.querySelectorAll("[data-user-tier]").forEach((sel) => {
    sel.addEventListener("change", async () => {
      try {
        applySnapshot(await db.updateProfile(sel.dataset.userTier, { user_tier: sel.value }));
        toast("Billing tier updated.");
        renderAll();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  root.querySelectorAll("[data-user-valid-until]").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const targetId = inp.dataset.userValidUntil;
      const val = inp.value.trim() || null;
      if (targetId === state.currentUser.id && val && val < todayYMD()) {
        toast("You cannot set a past expiry date on your own Admin account.", "error");
        renderAdminView();
        return;
      }
      try {
        const patch = { valid_until: val };
        if (val && val < todayYMD()) patch.approval_status = "suspended";
        applySnapshot(await db.updateProfile(targetId, patch));
        renderAll();
        toast(
          !val
            ? "Account expiry removed (no expiry)."
            : val < todayYMD()
              ? `Validity date set to ${val} — account auto-suspended.`
              : `Account valid until ${val}.`,
          val && val < todayYMD() ? "warning" : "info"
        );
      } catch (err) {
        toast(err.message, "error");
        renderAdminView();
      }
    });
  });
  root.querySelectorAll("[data-user-clear-valid]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        applySnapshot(await db.updateProfile(btn.dataset.userClearValid, { valid_until: null }));
        renderAll();
        toast("Account expiry removed (no expiry).");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  root.querySelectorAll("[data-user-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = state.profiles.find((p) => p.id === btn.dataset.userApprove);
      if (target && isAccountExpired(target)) {
        openApproveRenewModal(target);
        return;
      }
      try {
        applySnapshot(await db.updateProfile(btn.dataset.userApprove, { approval_status: "approved" }, true, state.systemSettings.email_notifications_enabled));
        renderAll();
        toast("User approved.");
      } catch (err) { toast(err.message, "error"); }
    });
  });
  root.querySelectorAll("[data-user-suspend]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Suspend this user account?")) return;
      try {
        applySnapshot(await db.updateProfile(btn.dataset.userSuspend, { approval_status: "suspended" }));
        renderAll();
        toast("User suspended.", "warning");
      } catch (err) { toast(err.message, "error"); }
    });
  });
  root.querySelectorAll("[data-user-toggle-role]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = state.profiles.find((p) => p.id === btn.dataset.userToggleRole);
      if (!target) return;
      try {
        applySnapshot(await db.updateProfile(target.id, { role: target.role === "admin" ? "user" : "admin" }));
        renderAll();
        toast("Role updated.");
      } catch (err) { toast(err.message, "error"); }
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
  const q = (state.adminResourceSearch || "").trim().toLowerCase();
  const filtered = state.resources.filter((r) => {
    if (!q) return true;
    const hay = `${r.name} ${r.sub_group} ${r.location} ${r.building} ${r.contact_person}`.toLowerCase();
    return hay.includes(q);
  });
  const { key, dir } = state.sorts.adminResources || { key: "sort_order", dir: "asc" };
  const statusRank = (s) => (s === "available" ? 0 : 1);
  const sorted = [...filtered].sort((a, b) => {
    let cmp = 0;
    switch (key) {
      case "name":
        cmp = compareValues(a.name, b.name, dir);
        break;
      case "category":
        cmp =
          compareValues(a.sub_group || "", b.sub_group || "", dir) ||
          compareValues(a.location || "", b.location || "", dir);
        break;
      case "schedule":
        cmp = compareValues(formatScheduleHours(a), formatScheduleHours(b), dir);
        break;
      case "rate":
        cmp =
          compareValues(Number(a.rate_icm_pi || 0), Number(b.rate_icm_pi || 0), dir) ||
          compareValues(Number(a.rate_non_icm_pi || 0), Number(b.rate_non_icm_pi || 0), dir) ||
          compareValues(Number(a.rate_external || 0), Number(b.rate_external || 0), dir);
        break;
      case "status":
        cmp = compareValues(statusRank(a.status), statusRank(b.status), dir);
        break;
      case "notify_staff":
        cmp =
          compareValues(Boolean(a.notify_contact_on_booking), Boolean(b.notify_contact_on_booking), dir) ||
          compareValues(a.contact_email || "", b.contact_email || "", "asc");
        break;
      case "sort_order":
      default:
        cmp =
          compareValues(getCategoryOrderIndex(a.sub_group), getCategoryOrderIndex(b.sub_group), "asc") ||
          compareValues(Number(a.sort_order ?? 999), Number(b.sort_order ?? 999), "asc");
        break;
    }
    return cmp || compareValues(a.name, b.name, "asc");
  });
  const countLabel = q ? `${sorted.length} of ${state.resources.length}` : `${state.resources.length}`;

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h3>Manage Equipment &amp; Shared Rooms (${countLabel})</h3>
          <div class="text-soft" style="font-size:12px; margin-top:2px;">Click any column header to sort by item, category/room, schedule, rate, or status.</div>
        </div>
        <div class="flex-gap">
          <input id="admin-res-search" type="text" placeholder="Search item, room, staff…" value="${esc(state.adminResourceSearch)}" style="width:210px;" aria-label="Search equipment and rooms" />
          <button id="btn-admin-add-resource" class="btn btn-sm btn-primary" type="button">+ Add Equipment / Room</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${thSort("adminResources", "name", "Item")}${thSort("adminResources", "category", "Category / Room")}${thSort("adminResources", "schedule", "Schedule")}${thSort("adminResources", "rate", "Rates (ICM / Non-ICM / Ext)")}${thSort("adminResources", "status", "Status")}${thSort("adminResources", "notify_staff", "Notify Staff", "desc")}<th>Actions</th></tr></thead>
          <tbody>
            ${
              sorted.length === 0
                ? `<tr><td colspan="7" class="text-soft" style="text-align:center; padding:22px;">No equipment or rooms match "${esc(state.adminResourceSearch)}".</td></tr>`
                : sorted
                    .map((r) => {
                      const img = safeImageUrl(r.image_url);
                      const authCount = state.resourcePermissions.filter((p) => p.resource_id === r.id).length;
                      const staffEmail = String(r.contact_email || "").trim();
                      return `
                        <tr>
                          <td>
                            <div class="flex-gap" style="gap:8px; flex-wrap:nowrap;">
                              ${img ? `<img class="table-thumb" src="${esc(img)}" alt="" />` : `<span class="color-dot" style="background:${sanitizeHexColor(r.color)};"></span>`}
                              <strong>${esc(r.name)}</strong>
                            </div>
                          </td>
                          <td>${esc(r.sub_group)}<div class="form-hint">${esc(r.location || "—")} · ${esc(r.contact_person || "")}</div></td>
                          <td style="font-size:12px;">${esc(formatScheduleHours(r))}<div class="form-hint">${r.requires_permission ? `Certified (${authCount})` : "Open"}</div></td>
                          <td style="font-size:12px;">${esc(formatFeeSummary(r))}</td>
                          <td>${r.status === "available" ? '<span class="badge badge-green">Available</span>' : '<span class="badge badge-red">Out of Service</span>'}</td>
                          <td>
                            <label class="checkbox-row" style="font-size:12px; gap:6px;">
                              <input type="checkbox" data-res-notify="${esc(r.id)}" ${r.notify_contact_on_booking ? "checked" : ""} />
                              <span>${r.notify_contact_on_booking ? "Email On" : "Off"}</span>
                            </label>
                            <div class="form-hint" style="max-width:170px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${esc(staffEmail || "No email set")}">${esc(staffEmail || "No email set")}</div>
                          </td>
                          <td>
                            <div class="flex-gap">
                              <button class="btn btn-xs btn-secondary" data-res-edit="${esc(r.id)}" type="button">Edit</button>
                              <button class="btn btn-xs btn-secondary" data-res-users="${esc(r.id)}" type="button">Users</button>
                              <button class="btn btn-xs btn-secondary" data-res-toggle="${esc(r.id)}" type="button">${r.status === "available" ? "Offline" : "Enable"}</button>
                              <button class="btn btn-xs btn-danger-outline" data-res-delete="${esc(r.id)}" type="button">Delete</button>
                            </div>
                          </td>
                        </tr>
                      `;
                    })
                    .join("")
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function bindAdminResourcesEvents(root) {
  bindSortHeaders(root, { adminResources: renderAdminView });
  const searchInp = root.querySelector("#admin-res-search");
  if (searchInp) {
    searchInp.addEventListener("input", (e) => {
      state.adminResourceSearch = e.target.value;
      renderAdminView();
      const restored = document.getElementById("admin-res-search");
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });
  }
  root.querySelector("#btn-admin-add-resource").addEventListener("click", () => openResourceEditorModal(null));
  root.querySelectorAll("[data-res-notify]").forEach((chk) => {
    chk.addEventListener("change", async () => {
      const r = state.resources.find((x) => x.id === chk.dataset.resNotify);
      if (!r) return;
      const checked = chk.checked;
      const autoEmail = String(r.contact_email || "").trim() || findStaffEmailByContact(r.contact_person);
      if (checked && !autoEmail) {
        chk.checked = false;
        toast("Please set a Contact Staff Email in Edit first.", "warning");
        openResourceEditorModal(r);
        return;
      }
      const patch = { id: r.id, notify_contact_on_booking: checked };
      if (checked && !String(r.contact_email || "").trim() && autoEmail) {
        patch.contact_email = autoEmail;
      }
      try {
        applySnapshot(await db.saveResource(patch));
        renderAll();
        toast(
          checked
            ? `Will email ${autoEmail} after bookings.`
            : "Contact staff email notification turned off."
        );
      } catch (err) {
        chk.checked = !checked;
        toast(err.message, "error");
      }
    });
  });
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
        applySnapshot(await db.saveResource({ id: r.id, status: r.status === "available" ? "out_of_service" : "available" }));
        renderAll();
        toast(`${r.name} status updated.`);
      } catch (err) { toast(err.message, "error"); }
    });
  });
  root.querySelectorAll("[data-res-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const r = state.resources.find((x) => x.id === btn.dataset.resDelete);
      if (!r || !confirm(`Delete "${r.name}" and all its reservations?`)) return;
      try {
        applySnapshot(await db.deleteResource(r.id));
        renderAll();
        toast("Resource deleted.");
      } catch (err) { toast(err.message, "error"); }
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
        <div class="card-header"><h3>Schedule Maintenance Block</h3></div>
        <div class="card-body">
          <form id="form-maint-block" class="form-grid">
            <div class="form-field full">
              <label>Instrument / Room</label>
              <select id="maint-resource" required>${state.resources.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join("")}</select>
            </div>
            <div class="form-field full">
              <label>Maintenance Title</label>
              <input id="maint-title" type="text" placeholder="e.g., 🔧 Defrost / Preventive Calibration" required />
            </div>
            <div class="form-field"><label>Start Date</label><input id="maint-start-date" type="date" value="${todayYMD()}" required /></div>
            <div class="form-field"><label>End Date (inclusive)</label><input id="maint-end-date" type="date" value="${todayYMD()}" required /></div>
            <div class="form-field"><label>Daily Start Time</label><select id="maint-start-time">${buildTimeOptions("09:00", 8, 23, 30)}</select></div>
            <div class="form-field"><label>Daily End Time</label><select id="maint-end-time">${buildTimeOptions("18:00", 8, 23, 30)}</select></div>
            <div class="form-field full"><label>Notes</label><textarea id="maint-notes" rows="2"></textarea></div>
            <div class="form-field full"><button class="btn btn-primary" type="submit">Block Maintenance Time</button></div>
          </form>
          <hr style="border:0; border-top:1px solid var(--border-light); margin:16px 0;" />
          <h4 style="margin:0 0 8px;">Active Maintenance Blocks (${maintBlocks.length})</h4>
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${
              maintBlocks.length === 0
                ? `<div class="text-soft">No scheduled maintenance blocks.</div>`
                : maintBlocks.map((m) => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; background:var(--surface-alt); border-radius:6px;"><div><strong>${esc(m.title)}</strong><div class="form-hint">${esc(m.resource_name)} • ${esc(formatDateTimeRange(m.start_time, m.end_time))}</div></div><button class="btn btn-xs btn-danger-outline" data-del-maint="${esc(m.id)}" type="button">Remove</button></div>`).join("")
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
              ? `<div class="empty-state">No announcements yet.</div>`
              : state.announcements
                  .map(
                    (a) => `
                <div class="ann-card ${esc(a.severity || "info")}" style="${!a.active ? "opacity:0.55;" : ""}">
                  <div>
                    <div class="ann-title">${a.pinned ? '<span class="badge badge-slate">PINNED</span>' : ""}${!a.active ? '<span class="badge badge-slate">HIDDEN</span>' : ""}<span>${esc(a.title)}</span></div>
                    <div class="ann-body">${linkifyEscaped(a.body)}</div>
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
      toast("Invalid date or time range.", "error");
      return;
    }
    let created = 0;
    let cursor = startDate;
    try {
      while (cursor <= endDate && created < 14) {
        const res = await db.createReservation(
          { resource_id: resourceId, user_id: state.currentUser.id, booking_type: "maintenance", title, project_or_grant: "Maintenance", notes, start_time: parseSlotToISO(cursor, startTime), end_time: parseSlotToISO(cursor, endTime), billing_tier: "icm_staff", units_count: 1, estimated_fee_hkd: 0 },
          false
        );
        applySnapshot(res.snapshot);
        created += 1;
        cursor = addDays(cursor, 1);
      }
      renderAll();
      toast(`Created ${created} maintenance block(s).`);
    } catch (err) { toast(err.message, "error"); }
  });
  root.querySelectorAll("[data-del-maint]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        applySnapshot(await db.deleteReservation(btn.dataset.delMaint));
        renderAll();
        toast("Maintenance block removed.");
      } catch (err) { toast(err.message, "error"); }
    });
  });
  root.querySelector("#btn-add-announcement").addEventListener("click", () => openAnnouncementModal(null));
  root.querySelectorAll("[data-ann-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const a = state.announcements.find((x) => x.id === btn.dataset.annToggle);
      if (a) { try { applySnapshot(await db.saveAnnouncement({ id: a.id, active: !a.active })); renderAll(); } catch (err) { toast(err.message, "error"); } }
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
      try { applySnapshot(await db.deleteAnnouncement(btn.dataset.annDelete)); renderAll(); toast("Announcement deleted."); } catch (err) { toast(err.message, "error"); }
    });
  });
}

function buildAdminSettingsHtml() {
  const s = state.systemSettings;
  const domainsStr = Array.isArray(s.allowed_email_domains) ? s.allowed_email_domains.join(", ") : "";
  return `
    <div class="card" style="max-width:680px;">
      <div class="card-header">
        <h3>System Settings</h3>
        <span class="badge ${state.isDemoMode ? "badge-amber" : "badge-green"}">${state.isDemoMode ? "Local Demo Mode" : "Connected to Supabase"}</span>
      </div>
      <div class="card-body">
        <form id="form-system-settings" class="form-grid">
          <div class="form-field full"><label>Organization Name</label><input id="set-org-name" type="text" value="${esc(s.org_name || "")}" required /></div>
          <div class="form-field full"><label>Subtitle</label><input id="set-org-sub" type="text" value="${esc(s.org_subtitle || "")}" /></div>
          <div class="form-field full"><label>Allowed Email Domains (comma-separated, blank = any)</label><input id="set-domains" type="text" placeholder="e.g., cuhk.edu.hk, link.cuhk.edu.hk" value="${esc(domainsStr)}" /></div>
          <div class="form-field"><label>Global Weekly Quota (hours/user)</label><input id="set-global-quota" type="number" step="0.5" min="0" value="${s.global_weekly_quota_hours ?? ""}" /></div>
          <div class="form-field" style="justify-content:center; gap:8px; padding-top:14px;">
            <label class="checkbox-row"><input id="set-req-approval" type="checkbox" ${s.require_admin_approval ? "checked" : ""} /> Require admin approval for new users</label>
            <label class="checkbox-row"><input id="set-public-view" type="checkbox" ${s.allow_public_schedule_view ? "checked" : ""} /> Allow public schedule viewing</label>
            <label class="checkbox-row"><input id="set-email-notif" type="checkbox" ${s.email_notifications_enabled ? "checked" : ""} /> Enable email notifications (Edge Function)</label>
          </div>
          <div class="form-field full"><button class="btn btn-primary" type="submit">Save System Settings</button></div>
        </form>
      </div>
    </div>
  `;
}

function bindAdminSettingsEvents(root) {
  root.querySelector("#form-system-settings").addEventListener("submit", async (e) => {
    e.preventDefault();
    const allowed_email_domains = root.querySelector("#set-domains").value.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
    const rawQuota = root.querySelector("#set-global-quota").value.trim();
    try {
      applySnapshot(await db.saveSystemSettings({
        org_name: root.querySelector("#set-org-name").value.trim(),
        org_subtitle: root.querySelector("#set-org-sub").value.trim(),
        allowed_email_domains,
        global_weekly_quota_hours: rawQuota === "" ? null : Number(rawQuota),
        require_admin_approval: root.querySelector("#set-req-approval").checked,
        allow_public_schedule_view: root.querySelector("#set-public-view").checked,
        email_notifications_enabled: root.querySelector("#set-email-notif").checked,
      }));
      renderAll();
      toast("System settings saved.");
    } catch (err) { toast(err.message, "error"); }
  });
}

// ============================================================================
// Smart Booking Modal (Photo Header + Live Fee Box + Conference Room Fields)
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
    : Math.min(23 * 60, timeStringToMinutes(initialStart) + 60);
  const initialEnd = minutesToTimeString(initialEndMins);
  const initialType = existing?.booking_type || "reservation";
  const initialUserId = existing?.user_id || state.currentUser.id;
  const initialTier = existing?.billing_tier || state.currentUser.user_tier || "icm_pi";
  const initialUnits = existing?.units_count || 1;
  const initialExtra = existing?.extra_details || {};

  const userOptions = isAdmin()
    ? state.profiles.filter((p) => getEffectiveApprovalStatus(p) === "approved").map((p) => `<option value="${esc(p.id)}" ${p.id === initialUserId ? "selected" : ""}>${esc(p.full_name)} (${esc(p.pi_or_group || p.email)})</option>`).join("")
    : "";

  const bodyHtml = `
    <div id="bf-res-mini"></div>
    <form id="booking-form" class="form-grid">
      <div class="form-field full">
        <label>Equipment / Facility / Room</label>
        <select id="bf-resource" required>
          ${state.resources
            .map((r) => `<option value="${esc(r.id)}" ${r.id === initialResId ? "selected" : ""}>${esc(r.name)}${r.requires_permission ? " 🔒" : ""}${r.status !== "available" ? " [Out of Service]" : ""}</option>`)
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
            <option value="maintenance" ${initialType === "maintenance" ? "selected" : ""}>Maintenance Block</option>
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
        <input id="bf-title" type="text" placeholder="e.g., Flow Cytometry Panel / Group Meeting" value="${esc(existing?.title || "")}" required />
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
        <select id="bf-start">${buildTimeOptions(initialStart, 8, 23, 30)}</select>
      </div>
      <div class="form-field">
        <label>End Time (HKT)</label>
        <select id="bf-end">${buildTimeOptions(initialEnd, 8, 23, 30)}</select>
      </div>

      <div class="form-field" id="bf-tier-wrap">
        <label>Billing Tier</label>
        <select id="bf-tier" ${!isAdmin() ? "disabled" : ""}>
          ${USER_TIERS.map((t) => `<option value="${t.key}" ${t.key === initialTier ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
        </select>
      </div>
      <div class="form-field hidden" id="bf-units-wrap">
        <label id="bf-units-label">Quantity</label>
        <input id="bf-units" type="number" min="1" step="1" value="${initialUnits}" />
      </div>

      <div class="conf-box hidden" id="bf-conf-wrap">
        <strong style="font-size:13px; color:#9a3412;">Conference Room Setup Details</strong>
        <div class="form-grid" style="margin-top:8px;">
          <div class="form-field">
            <label>Number of Participants</label>
            <input id="bf-conf-participants" type="number" min="1" value="${esc(initialExtra.participants || "")}" placeholder="e.g., 12" />
          </div>
          <div class="form-field" style="justify-content:center; gap:8px; padding-top:16px;">
            <label class="checkbox-row"><input id="bf-conf-pc" type="checkbox" ${initialExtra.computer_setup ? "checked" : ""} /> Setup a computer?</label>
            <label class="checkbox-row"><input id="bf-conf-tea" type="checkbox" ${initialExtra.provide_tea ? "checked" : ""} /> Provide tea?</label>
          </div>
        </div>
      </div>

      <div class="form-field full">
        <label>Notes / Sample Info (optional)</label>
        <textarea id="bf-notes" rows="2" placeholder="Sample ID, panel, special requests…">${esc(existing?.notes || "")}</textarea>
      </div>
    </form>

    <div id="bf-fee-box" class="fee-box"></div>
    <div id="booking-validation-panel" class="check-list"></div>
  `;

  openModal({
    title: isEdit ? "Edit Reservation" : "New Reservation",
    wide: true,
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="bf-cancel">Close</button>
      <button type="button" class="btn btn-primary" id="bf-submit">${isEdit ? "Save Changes" : "Confirm Booking"}</button>
    `,
    onOpen: (dialog) => {
      const miniEl = dialog.querySelector("#bf-res-mini");
      const feeBox = dialog.querySelector("#bf-fee-box");
      const panel = dialog.querySelector("#booking-validation-panel");
      const submitBtn = dialog.querySelector("#bf-submit");
      const unitsWrap = dialog.querySelector("#bf-units-wrap");
      const unitsLabel = dialog.querySelector("#bf-units-label");
      const unitsInput = dialog.querySelector("#bf-units");
      const confWrap = dialog.querySelector("#bf-conf-wrap");

      const readDraft = () => {
        const rid = dialog.querySelector("#bf-resource").value;
        const ymd = dialog.querySelector("#bf-date").value;
        const st = dialog.querySelector("#bf-start").value;
        const et = dialog.querySelector("#bf-end").value;
        const bType = dialog.querySelector("#bf-type")?.value || "reservation";
        const uid = dialog.querySelector("#bf-user")?.value || state.currentUser.id;
        const resource = state.resources.find((r) => r.id === rid);
        const billingTier = dialog.querySelector("#bf-tier")?.value || state.currentUser.user_tier || "icm_pi";
        const unitsCount = isUnitQuantityBased(resource)
          ? Math.max(Number(resource?.min_units || 1), Math.round(Number(unitsInput.value || 1)))
          : 1;
        const extraDetails = resource?.is_conference_room
          ? {
              participants: Number(dialog.querySelector("#bf-conf-participants").value || 0) || null,
              computer_setup: dialog.querySelector("#bf-conf-pc").checked,
              provide_tea: dialog.querySelector("#bf-conf-tea").checked,
            }
          : {};
        const fee = bType === "maintenance"
          ? { amount: 0, explanation: "Maintenance block — no charge" }
          : calculateEstimatedFee({ resource, startTime: parseSlotToISO(ymd, st), endTime: parseSlotToISO(ymd, et), billingTier, unitsCount });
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
          billing_tier: billingTier,
          units_count: unitsCount,
          estimated_fee_hkd: fee.amount,
          extra_details: extraDetails,
          _feeMeta: fee,
        };
      };

      const refresh = () => {
        const draft = readDraft();
        const resource = state.resources.find((r) => r.id === draft.resource_id);
        const targetProfile = state.profiles.find((p) => p.id === draft.user_id) || state.currentUser;
        const permIds = getUserPermissionIds(targetProfile?.id);

        if (resource) {
          const img = safeImageUrl(resource.image_url);
          miniEl.innerHTML = `
            <div class="modal-resource-header">
              ${img ? `<img src="${esc(img)}" alt="" />` : ""}
              <div style="flex:1; min-width:0;">
                <div style="font-weight:700; font-size:13.5px;">${esc(resource.name)}</div>
                <div class="form-hint">${esc(formatScheduleHours(resource))} • ${esc(resource.contact_person || "ICM Core")}</div>
              </div>
              <span class="badge" style="background:${sanitizeHexColor(resource.color)}; color:#fff;">${esc(resource.sub_group)}</span>
            </div>
          `;
          if (isUnitQuantityBased(resource)) {
            unitsWrap.classList.remove("hidden");
            const minU = Math.max(1, Number(resource.min_units || 1));
            unitsLabel.textContent = `${getUnitLabelPlural(resource.billing_unit)}${minU > 1 ? ` (min ${minU})` : ""}`;
            unitsInput.min = String(minU);
            if (Number(unitsInput.value || 0) < minU) unitsInput.value = String(minU);
          } else {
            unitsWrap.classList.add("hidden");
          }
          confWrap.classList.toggle("hidden", !resource.is_conference_room);
        }

        // Re-read after clamping min_units
        const finalDraft = readDraft();
        feeBox.innerHTML = `
          <div>
            <div style="font-size:11.5px; font-weight:700; text-transform:uppercase; color:#0f766e;">Estimated Charge (${esc(getBillingTierLabel(finalDraft.billing_tier))})</div>
            <div class="form-hint">${esc(finalDraft._feeMeta.explanation)}</div>
          </div>
          <div class="fee-box-amount">HK$${Number(finalDraft.estimated_fee_hkd || 0).toFixed(0)}</div>
        `;

        const result = validateBooking({
          draft: finalDraft,
          existingReservations: state.reservations,
          resource,
          userProfile: targetProfile,
          userPermissionResourceIds: permIds,
          systemSettings: state.systemSettings,
          isAdminOverride: isAdmin(),
        });

        panel.innerHTML = `
          <div style="font-size:11.5px; font-weight:700; color:var(--text-soft); text-transform:uppercase;">Live Policy Checks ${isAdmin() ? "(Admin Override Enabled)" : ""}</div>
          ${result.checks.map((c) => `<div class="rule-check ${c.passed ? "pass" : "fail"}"><span>${c.passed ? "✓" : "✕"} ${esc(c.label)}</span><span>${esc(c.detail || (c.passed ? "OK" : ""))}</span></div>`).join("")}
        `;
        submitBtn.disabled = !result.valid;
        return { draft: finalDraft, result };
      };

      dialog.querySelectorAll("#bf-resource, #bf-date, #bf-start, #bf-end, #bf-type, #bf-user, #bf-tier, #bf-units").forEach((el) => {
        el.addEventListener("change", refresh);
        if (el.id === "bf-units") el.addEventListener("input", refresh);
      });
      refresh();

      dialog.querySelector("#bf-cancel").addEventListener("click", closeModal);
      submitBtn.addEventListener("click", async () => {
        const { draft, result } = refresh();
        if (!draft.title) {
          toast("Please enter a reservation title.", "error");
          dialog.querySelector("#bf-title").focus();
          return;
        }
        if (!result.valid) {
          toast(result.errors[0] || "Booking validation failed.", "error");
          return;
        }
        const payload = {
          resource_id: draft.resource_id,
          user_id: draft.user_id,
          booking_type: draft.booking_type,
          title: draft.title,
          project_or_grant: draft.project_or_grant,
          notes: draft.notes,
          start_time: draft.start_time,
          end_time: draft.end_time,
          billing_tier: draft.billing_tier,
          units_count: draft.units_count,
          estimated_fee_hkd: draft.estimated_fee_hkd,
          extra_details: draft.extra_details,
        };
        try {
          if (isEdit) {
            const res = await db.updateReservation(existing.id, payload);
            applySnapshot(res.snapshot);
            toast("Reservation updated.");
          } else {
            const bookedRes = state.resources.find((x) => x.id === draft.resource_id);
            const shouldNotify = Boolean(
              state.systemSettings.email_notifications_enabled ||
                bookedRes?.notify_contact_on_booking
            );
            const res = await db.createReservation(payload, shouldNotify);
            applySnapshot(res.snapshot);
            toast(draft.booking_type === "maintenance" ? "Maintenance block created." : "Reservation confirmed!");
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
  const canModify = isAdmin() || (state.currentUser && state.currentUser.id === booking.user_id && booking.status === "confirmed");
  const isMaint = booking.booking_type === "maintenance";
  const ex = booking.extra_details || {};

  openModal({
    title: isMaint ? "Maintenance Block Details" : "Reservation Details",
    bodyHtml: `
      <div style="display:flex; flex-direction:column; gap:10px; font-size:13.5px;">
        <div class="flex-gap">
          <span class="badge ${isMaint ? "badge-slate" : "badge-green"}">${isMaint ? "MAINTENANCE" : esc(booking.status.toUpperCase())}</span>
          <span class="badge badge-teal">${roundHours(diffHours(booking.start_time, booking.end_time))} hours</span>
          ${!isMaint ? `<span class="badge badge-blue">Est. HK$${Number(booking.estimated_fee_hkd || 0).toFixed(0)} (${esc(getBillingTierLabel(booking.billing_tier))})</span>` : ""}
        </div>
        <h3 style="margin:2px 0 4px;">${esc(booking.title)}</h3>
        <div class="resource-specs">
          <div><strong>Resource:</strong> ${esc(booking.resource_name)}</div>
          <div><strong>Location:</strong> ${esc(resource?.location || "—")}</div>
          <div style="grid-column:1/-1;"><strong>When (HKT):</strong> ${esc(formatDateTimeRange(booking.start_time, booking.end_time))}</div>
          <div><strong>Booked By:</strong> ${esc(isMaint ? "Core Facility Admin" : booking.user_name)}</div>
          <div><strong>PI / Group:</strong> ${esc(booking.pi_or_group || "—")}</div>
          ${booking.project_or_grant ? `<div style="grid-column:1/-1;"><strong>Project / Grant:</strong> ${esc(booking.project_or_grant)}</div>` : ""}
          ${ex.participants ? `<div><strong>Participants:</strong> ${esc(ex.participants)}</div>` : ""}
          ${ex.computer_setup || ex.provide_tea ? `<div><strong>Setup:</strong> ${esc([ex.computer_setup ? "Computer" : "", ex.provide_tea ? "Tea" : ""].filter(Boolean).join(", "))}</div>` : ""}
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
      dialog.querySelector("#rd-ics").addEventListener("click", () => generateICS(booking, resource, booking.user_name));
      const editBtn = dialog.querySelector("#rd-edit");
      if (editBtn) editBtn.addEventListener("click", () => { closeModal(); openBookingModal({ existing: booking }); });
      const cancelBtn = dialog.querySelector("#rd-cancel");
      if (cancelBtn) cancelBtn.addEventListener("click", async () => { closeModal(); await handleCancelReservation(booking.id); });
    },
  });
}

async function handleCancelReservation(id) {
  if (!confirm("Cancel this reservation and release the time slot?")) return;
  try {
    const existing = state.reservations.find((r) => r.id === id);
    const bookedRes = state.resources.find((x) => x.id === existing?.resource_id);
    const shouldNotify = Boolean(
      state.systemSettings.email_notifications_enabled ||
        bookedRes?.notify_contact_on_booking
    );
    const res = await db.cancelReservation(id, shouldNotify);
    applySnapshot(res.snapshot);
    renderAll();
    toast("Reservation cancelled.");
  } catch (err) { toast(err.message, "error"); }
}

function evaluatePasswordRules(pw) {
  const s = String(pw || "");
  const rules = [
    { id: "len", label: "At least 8 characters", ok: s.length >= 8 },
    { id: "lower", label: "Lowercase letter (a–z)", ok: /[a-z]/.test(s) },
    { id: "upper", label: "Uppercase letter (A–Z)", ok: /[A-Z]/.test(s) },
    { id: "digit", label: "Number (0–9)", ok: /[0-9]/.test(s) },
    { id: "symbol", label: "Symbol (e.g. ! @ # $ % & *)", ok: /[^A-Za-z0-9]/.test(s) },
  ];
  return { valid: rules.every((r) => r.ok), rules };
}

function renderPasswordRulesHtml(pw = "") {
  const { rules } = evaluatePasswordRules(pw);
  return `
    <div style="font-size:11.5px; font-weight:700; color:var(--text-soft); text-transform:uppercase; margin-bottom:2px;">Password Requirements</div>
    ${rules
      .map(
        (r) =>
          `<div class="rule-check ${r.ok ? "pass" : ""}" style="${r.ok ? "" : "color:var(--text-muted);"}"><span>${r.ok ? "✓" : "•"} ${esc(r.label)}</span></div>`
      )
      .join("")}
  `;
}

function openAuthModal(mode = "login") {
  const isReg = mode === "register";
  const isReset = mode === "reset";
  const siteKey = String(APP_CONFIG.TURNSTILE_SITE_KEY || "").trim();
  const isLocalHost =
    window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";
  const useTurnstile = !state.isDemoMode && Boolean(siteKey) && !isLocalHost;
  const allowedDomains =
    Array.isArray(state.systemSettings?.allowed_email_domains) && state.systemSettings.allowed_email_domains.length
      ? state.systemSettings.allowed_email_domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
      : ["cuhk.edu.hk", "link.cuhk.edu.hk"];
  const allowedDomainsText = allowedDomains.map((d) => `@${d}`).join(" or ");

  openModal({
    title: isReg ? "Register Account" : isReset ? "Reset Password" : "Sign In",
    bodyHtml: `
      ${
        isReset
          ? `<p class="text-muted" style="margin-top:0;">Enter your registered email address and we'll send you a password reset link.</p>`
          : `<div class="segmented mb-12" style="width:100%; display:flex;">
               <button type="button" id="auth-tab-login" class="${!isReg ? "active" : ""}" style="flex:1;">Sign In</button>
               <button type="button" id="auth-tab-reg" class="${isReg ? "active" : ""}" style="flex:1;">Register</button>
             </div>`
      }
      <form id="auth-form" class="form-grid">
        <div class="form-field full">
          <label>Institutional Email${isReg ? " *" : ""}</label>
          <input id="af-email" type="email" required placeholder="${isReg ? "name@cuhk.edu.hk or sid@link.cuhk.edu.hk" : "name@cuhk.edu.hk"}" />
          ${
            isReg
              ? `<span class="form-hint" style="color:var(--teal-700); font-weight:500;">CUHK email only (${escapeHtml(allowedDomainsText)}). External / non-CUHK users: please contact ICM Admin to create an account.</span>`
              : ""
          }
        </div>
        ${
          isReg
            ? `
          <div class="form-field"><label>Full Name *</label><input id="af-name" type="text" required placeholder="Dr. / Mr. / Ms." /></div>
          <div class="form-field"><label>PI / Research Group *</label><input id="af-pi" type="text" required placeholder="e.g., Prof. Lin Lab" /></div>
          <div class="form-field"><label>Position / Role</label><input id="af-dept" type="text" placeholder="e.g., PhD Student / Postdoc" /></div>
          <div class="form-field"><label>Phone Number (Office: 3943xxxx or Mobile) *</label><input id="af-phone" type="tel" required placeholder="e.g., 3943-1234 or 9123-4567" /></div>
        `
            : ""
        }
        ${
          !isReset
            ? `<div class="form-field full">
                 <div class="flex-gap" style="justify-content:space-between;">
                   <label style="margin:0;">Password${isReg ? " *" : ""}</label>
                   ${!isReg ? `<button type="button" id="auth-forgot-btn" class="btn btn-xs btn-secondary" style="border:0; background:transparent; color:var(--teal-700); padding:0; font-weight:600;">Forgot password?</button>` : ""}
                 </div>
                 <input id="af-pass" type="password" ${state.isDemoMode ? "" : isReg ? "required minlength='8'" : "required minlength='6'"} placeholder="${state.isDemoMode ? "Optional in demo mode" : isReg ? "8+ chars: A–Z, a–z, 0–9 & symbol" : "Enter your password"}" />
                 ${isReg ? `<div id="af-pw-rules" class="check-list" style="margin-top:6px; padding:8px 10px; gap:3px;">${renderPasswordRulesHtml("")}</div>` : ""}
               </div>`
            : ""
        }
      </form>
      ${
        useTurnstile
          ? `<div id="auth-turnstile-wrap" style="margin-top:12px; min-height:65px; display:flex; align-items:center;"><span class="form-hint">Loading security check…</span></div>`
          : ""
      }
    `,
    footerHtml: `
      ${isReset ? `<button class="btn btn-secondary" id="af-back-login" type="button" style="margin-right:auto;">← Back to Sign In</button>` : ""}
      <button class="btn btn-secondary" id="af-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="af-submit" type="button">${isReg ? "Create Account" : isReset ? "Send Reset Link" : "Sign In"}</button>
    `,
    onOpen: (dialog) => {
      let captchaToken = "";
      let widgetId = null;
      let mountTimer = null;

      const cleanupTurnstile = () => {
        if (mountTimer) { clearInterval(mountTimer); mountTimer = null; }
        if (widgetId !== null && window.turnstile && typeof window.turnstile.remove === "function") {
          try { window.turnstile.remove(widgetId); } catch {}
          widgetId = null;
        }
      };

      const resetTurnstile = () => {
        captchaToken = "";
        if (widgetId !== null && window.turnstile && typeof window.turnstile.reset === "function") {
          try { window.turnstile.reset(widgetId); } catch {}
        }
      };

      if (useTurnstile) {
        const wrap = dialog.querySelector("#auth-turnstile-wrap");
        const tryMount = () => {
          if (!wrap || !document.body.contains(wrap)) {
            cleanupTurnstile();
            return true;
          }
          if (window.turnstile && typeof window.turnstile.render === "function") {
            wrap.innerHTML = "";
            widgetId = window.turnstile.render(wrap, {
              sitekey: siteKey,
              theme: "light",
              callback: (token) => { captchaToken = token || ""; },
              "expired-callback": () => { captchaToken = ""; },
              "error-callback": () => { captchaToken = ""; },
            });
            return true;
          }
          return false;
        };
        if (!tryMount()) {
          let tries = 0;
          mountTimer = setInterval(() => {
            tries += 1;
            if (tryMount() || tries >= 40) {
              clearInterval(mountTimer);
              mountTimer = null;
              if (widgetId === null && wrap && document.body.contains(wrap)) {
                wrap.innerHTML = `<span class="form-hint" style="color:var(--red-600);">Security check could not load — please refresh the page.</span>`;
              }
            }
          }, 150);
        }
      }

      const switchMode = (nextMode) => {
        cleanupTurnstile();
        openAuthModal(nextMode);
      };

      const loginTab = dialog.querySelector("#auth-tab-login");
      const regTab = dialog.querySelector("#auth-tab-reg");
      const forgotBtn = dialog.querySelector("#auth-forgot-btn");
      const backBtn = dialog.querySelector("#af-back-login");
      if (isReg) {
        const pwInput = dialog.querySelector("#af-pass");
        const pwRulesEl = dialog.querySelector("#af-pw-rules");
        if (pwInput && pwRulesEl) {
          pwInput.addEventListener("input", () => {
            pwRulesEl.innerHTML = renderPasswordRulesHtml(pwInput.value);
          });
        }
      }
      if (loginTab) loginTab.addEventListener("click", () => switchMode("login"));
      if (regTab) regTab.addEventListener("click", () => switchMode("register"));
      if (forgotBtn) forgotBtn.addEventListener("click", () => switchMode("reset"));
      if (backBtn) backBtn.addEventListener("click", () => switchMode("login"));
      dialog.querySelector("#af-cancel").addEventListener("click", () => {
        cleanupTurnstile();
        closeModal();
      });

      const submitBtn = dialog.querySelector("#af-submit");
      submitBtn.addEventListener("click", async () => {
        const email = dialog.querySelector("#af-email").value.trim();
        if (!email) {
          toast("Please enter your email address.", "error");
          return;
        }
        if (useTurnstile && !captchaToken) {
          toast("Please complete the security verification check first.", "warning");
          return;
        }
        if (isReset) {
          submitBtn.disabled = true;
          try {
            await db.sendPasswordReset(email, captchaToken);
            cleanupTurnstile();
            closeModal();
            toast("If an account exists for that email, a reset link has been sent. Check your inbox.");
          } catch (err) {
            resetTurnstile();
            submitBtn.disabled = false;
            toast(err.message || "Could not send password reset email.", "error");
          }
          return;
        }
        const password = dialog.querySelector("#af-pass").value;
        try {
          if (isReg) {
            const emailDomain = email.includes("@") ? email.split("@").pop().toLowerCase() : "";
            if (!state.isDemoMode && allowedDomains.length && !allowedDomains.includes(emailDomain)) {
              toast(`Self-registration requires a CUHK email (${allowedDomainsText}). External users: please contact ICM Admin.`, "error");
              dialog.querySelector("#af-email").focus();
              return;
            }
            const full_name = dialog.querySelector("#af-name").value.trim();
            const pi_or_group = dialog.querySelector("#af-pi").value.trim();
            const department_or_role = dialog.querySelector("#af-dept").value.trim();
            const phone = dialog.querySelector("#af-phone").value.trim();
            const phoneDigits = phone.replace(/\D/g, "");
            if (!full_name) {
              toast("Full Name is required.", "error");
              dialog.querySelector("#af-name").focus();
              return;
            }
            if (!pi_or_group) {
              toast("PI / Research Group is required.", "error");
              dialog.querySelector("#af-pi").focus();
              return;
            }
            if (phoneDigits.length < 8) {
              toast("Please enter a valid phone number (office 3943xxxx or mobile, at least 8 digits).", "error");
              dialog.querySelector("#af-phone").focus();
              return;
            }
            if (!state.isDemoMode) {
              const pwCheck = evaluatePasswordRules(password);
              if (!pwCheck.valid) {
                toast("Password must be 8+ characters and include uppercase, lowercase, a number, and a symbol.", "error");
                dialog.querySelector("#af-pass").focus();
                return;
              }
            }
            submitBtn.disabled = true;
            const { snapshot, needsEmailConfirm } = await db.signUp({
              email,
              password,
              full_name,
              pi_or_group,
              department_or_role,
              phone,
              captchaToken,
            });
            cleanupTurnstile();
            applySnapshot(snapshot);
            closeModal();
            renderAll();
            toast(needsEmailConfirm ? "Registration submitted! Check your email to confirm, then await admin approval." : "Account created!");
          } else {
            submitBtn.disabled = true;
            applySnapshot(await db.signIn(email, password, captchaToken));
            cleanupTurnstile();
            closeModal();
            renderAll();
            toast(`Welcome back, ${state.currentUser?.full_name || email}!`);
          }
        } catch (err) {
          resetTurnstile();
          submitBtn.disabled = false;
          toast(err.message || "Authentication failed.", "error");
        }
      });
    },
  });
}

function openChangePasswordModal(isRecovery = false) {
  openModal({
    title: isRecovery ? "Set Your New Password" : "Change Password",
    bodyHtml: `
      <p class="text-muted" style="margin-top:0;">
        ${
          isRecovery
            ? "Choose a strong new password for your ICM Booking account."
            : "Update your password to a personal, strong password meeting all requirements below."
        }
      </p>
      <form class="form-grid">
        <div class="form-field full">
          <label>New Password</label>
          <input id="cp-new" type="password" minlength="8" placeholder="8+ chars: A–Z, a–z, 0–9 & symbol" required />
          <div id="cp-pw-rules" class="check-list" style="margin-top:6px; padding:8px 10px; gap:3px;">${renderPasswordRulesHtml("")}</div>
        </div>
        <div class="form-field full">
          <label>Confirm New Password</label>
          <input id="cp-confirm" type="password" minlength="8" placeholder="Re-enter your new password" required />
        </div>
      </form>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="cp-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="cp-save" type="button">Update Password</button>
    `,
    onOpen: (dialog) => {
      const saveBtn = dialog.querySelector("#cp-save");
      const cpNewInp = dialog.querySelector("#cp-new");
      const cpRulesEl = dialog.querySelector("#cp-pw-rules");
      cpNewInp.addEventListener("input", () => {
        cpRulesEl.innerHTML = renderPasswordRulesHtml(cpNewInp.value);
      });
      dialog.querySelector("#cp-cancel").addEventListener("click", closeModal);
      saveBtn.addEventListener("click", async () => {
        const p1 = cpNewInp.value;
        const p2 = dialog.querySelector("#cp-confirm").value;
        if (p1.toLowerCase() === "icm2026!") {
          toast("Please choose a personal password instead of the shared starter password.", "error");
          return;
        }
        const pwCheck = evaluatePasswordRules(p1);
        if (!pwCheck.valid) {
          toast("Password must be 8+ characters and include uppercase, lowercase, a number, and a symbol.", "error");
          cpNewInp.focus();
          return;
        }
        if (p1 !== p2) {
          toast("Passwords do not match.", "error");
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Updating…";
        try {
          await db.changeOwnPassword(p1);
          closeModal();
          applySnapshot(await db.loadAll());
          renderAll();
          toast("Password updated successfully!");
        } catch (err) {
          toast(err.message || "Could not update password.", "error");
          saveBtn.disabled = false;
          saveBtn.textContent = "Update Password";
        }
      });
    },
  });
}

function generateTempPassword(length = 12) {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*";
  const all = upper + lower + digits + symbols;
  const pick = (pool) => pool[Math.floor(Math.random() * pool.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < Math.max(8, length)) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function openAddUserModal() {
  const restricted = sortResourceList(
    state.resources.filter((r) => r.requires_permission),
    "default"
  );
  const initialPass = generateTempPassword(12);
  openModal({
    title: "Add New User",
    wide: true,
    bodyHtml: `
      <form class="form-grid">
        <div class="form-field">
          <label>Full Name *</label>
          <input id="au-name" type="text" required placeholder="e.g., Dr. Chan Tai Man" />
        </div>
        <div class="form-field">
          <label>Email Address *</label>
          <input id="au-email" type="email" required placeholder="name@cuhk.edu.hk" />
        </div>
        <div class="form-field full">
          <label>Temporary Password * (8+ chars: A–Z, a–z, 0–9 &amp; symbol — share with the user)</label>
          <div class="flex-gap" style="flex-wrap:nowrap;">
            <input id="au-pass" type="text" value="${esc(initialPass)}" style="flex:1; font-family:monospace;" minlength="8" required />
            <button type="button" class="btn btn-sm btn-secondary" id="au-gen-pass">Generate</button>
          </div>
        </div>
        <div class="form-field">
          <label>PI / Research Group</label>
          <input id="au-pi" type="text" placeholder="e.g., Prof. Lin Lab / ICM" />
        </div>
        <div class="form-field">
          <label>Position / Role Title</label>
          <input id="au-dept" type="text" placeholder="e.g., PhD Student / Scientific Officer" />
        </div>
        <div class="form-field">
          <label>Phone (Office: 3943xxxx or Mobile)</label>
          <input id="au-phone" type="tel" placeholder="e.g., 3943-1234 or 9123-4567" />
        </div>
        <div class="form-field">
          <label>Billing Tier</label>
          <select id="au-tier">
            ${USER_TIERS.map((t) => `<option value="${t.key}" ${t.key === "icm_pi" ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
          </select>
        </div>
        <div class="form-field">
          <label>Account Role</label>
          <select id="au-role">
            <option value="user" selected>User (standard researcher)</option>
            <option value="admin">Admin (full console access)</option>
          </select>
        </div>
        <div class="form-field">
          <label>Account Valid Until (Optional)</label>
          <input id="au-valid-until" type="date" />
          <div class="flex-gap" style="margin-top:4px;">
            <button type="button" class="btn btn-xs btn-secondary" data-au-valid-preset="6">+6 Mo</button>
            <button type="button" class="btn btn-xs btn-secondary" data-au-valid-preset="12">+1 Yr</button>
            <button type="button" class="btn btn-xs btn-secondary" data-au-valid-preset="0">No Expiry</button>
          </div>
          <span class="form-hint">Auto-suspends after this date (HKT). Leave blank for no expiry.</span>
        </div>
        <div class="form-field full">
          <details class="photo-url-details" style="margin-top:2px;">
            <summary style="font-weight:600; color:var(--text);">Initial Authorized Equipment &amp; Rooms (optional — ${restricted.length} permission-controlled items)</summary>
            <div class="check-list" style="max-height:240px; overflow-y:auto; margin-top:8px;">
              ${restricted.map((r) => `<label class="checkbox-row" style="justify-content:space-between; width:100%;"><span><span class="color-dot" style="display:inline-block; margin-right:6px; background:${sanitizeHexColor(r.color)};"></span><strong>${esc(r.name)}</strong></span><input type="checkbox" data-au-perm="${esc(r.id)}" /></label>`).join("")}
            </div>
          </details>
        </div>
      </form>
      <div class="form-hint mt-12">The account is created <strong>already confirmed &amp; approved</strong> so your colleague can sign in right away (you stay logged in as Admin).</div>
    `,
    footerHtml: `<button class="btn btn-secondary" id="au-cancel" type="button">Cancel</button><button class="btn btn-primary" id="au-submit" type="button">Create User</button>`,
    onOpen: (dialog) => {
      const passInput = dialog.querySelector("#au-pass");
      const validInput = dialog.querySelector("#au-valid-until");
      const submitBtn = dialog.querySelector("#au-submit");
      dialog.querySelector("#au-gen-pass").addEventListener("click", () => {
        passInput.value = generateTempPassword(12);
      });
      dialog.querySelectorAll("[data-au-valid-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const m = Number(btn.dataset.auValidPreset);
          validInput.value = m > 0 ? addMonthsYMD(todayYMD(), m) : "";
        });
      });
      dialog.querySelector("#au-cancel").addEventListener("click", closeModal);
      submitBtn.addEventListener("click", async () => {
        const full_name = dialog.querySelector("#au-name").value.trim();
        const email = dialog.querySelector("#au-email").value.trim().toLowerCase();
        const password = passInput.value;
        if (!full_name || !email) {
          toast("Full name and email are required.", "error");
          return;
        }
        if (!evaluatePasswordRules(password).valid) {
          toast("Password must be 8+ characters with uppercase, lowercase, number, and symbol.", "error");
          return;
        }
        const resource_ids = [...dialog.querySelectorAll("[data-au-perm]:checked")].map((el) => el.dataset.auPerm);
        submitBtn.disabled = true;
        submitBtn.textContent = "Creating user…";
        try {
          const { snapshot } = await db.adminCreateUser({
            full_name,
            email,
            password,
            pi_or_group: dialog.querySelector("#au-pi").value.trim(),
            department_or_role: dialog.querySelector("#au-dept").value.trim(),
            phone: dialog.querySelector("#au-phone").value.trim(),
            user_tier: dialog.querySelector("#au-tier").value,
            role: dialog.querySelector("#au-role").value,
            valid_until: validInput.value.trim() || null,
            resource_ids,
          });
          applySnapshot(snapshot);
          renderAll();
          const portalUrl = window.location.origin + window.location.pathname;
          const shareText = `ICM Resource & Equipment Scheduler\nURL: ${portalUrl}\nEmail: ${email}\nTemporary Password: ${password}`;
          openModal({
            title: "User Account Created",
            bodyHtml: `
              <p style="margin-top:0;"><strong>${esc(full_name)}</strong> has been added and can sign in immediately.</p>
              <div class="code-block">${esc(shareText)}</div>
              <div class="form-hint mt-12">Send these login details to your colleague so they can sign in right away.</div>
            `,
            footerHtml: `<button class="btn btn-secondary" id="auc-copy" type="button">Copy Login Details</button><button class="btn btn-primary" id="auc-done" type="button">Done</button>`,
            onOpen: (dlg) => {
              dlg.querySelector("#auc-done").addEventListener("click", closeModal);
              dlg.querySelector("#auc-copy").addEventListener("click", async () => {
                try {
                  await navigator.clipboard.writeText(shareText);
                  toast("Login details copied!");
                } catch {
                  toast("Select and copy the box above.", "warning");
                }
              });
            },
          });
        } catch (err) {
          toast(err.message || "Could not create user.", "error");
          submitBtn.disabled = false;
          submitBtn.textContent = "Create User";
        }
      });
    },
  });
}

function openEditUserModal(user) {
  const isSelf = user.id === state.currentUser?.id;
  const effStatus = getEffectiveApprovalStatus(user);
  const currentValid = user.valid_until ? String(user.valid_until).slice(0, 10) : "";
  openModal({
    title: `Edit User — ${user.full_name}`,
    bodyHtml: `
      <form class="form-grid">
        <div class="form-field full"><label>Email (read-only)</label><input type="email" value="${esc(user.email)}" disabled /></div>
        <div class="form-field"><label>Full Name</label><input id="eu-name" type="text" value="${esc(user.full_name)}" required /></div>
        <div class="form-field"><label>PI / Research Group</label><input id="eu-pi" type="text" value="${esc(user.pi_or_group || "")}" /></div>
        <div class="form-field"><label>Position / Role Title</label><input id="eu-dept" type="text" value="${esc(user.department_or_role || "")}" /></div>
        <div class="form-field"><label>Phone</label><input id="eu-phone" type="text" value="${esc(user.phone || "")}" /></div>
        <div class="form-field">
          <label>Billing Tier</label>
          <select id="eu-tier">
            ${USER_TIERS.map((t) => `<option value="${t.key}" ${(user.user_tier || "icm_pi") === t.key ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
          </select>
        </div>
        <div class="form-field">
          <label>Account Valid Until (Optional)</label>
          <input id="eu-valid-until" type="date" value="${esc(currentValid)}" />
          <div class="flex-gap" style="margin-top:4px;">
            <button type="button" class="btn btn-xs btn-secondary" data-eu-valid-preset="6">+6 Mo</button>
            <button type="button" class="btn btn-xs btn-secondary" data-eu-valid-preset="12">+1 Yr</button>
            <button type="button" class="btn btn-xs btn-secondary" data-eu-valid-preset="0">No Expiry</button>
          </div>
          <span class="form-hint">Auto-suspends after this date (HKT). Leave blank for no expiry.</span>
        </div>
        ${
          effStatus === "suspended"
            ? `<div class="form-field full">
                 <label class="checkbox-row">
                   <input id="eu-reactivate" type="checkbox" ${isAccountExpired(user) ? "checked" : ""} />
                   <span>Reactivate account (set status back to Approved when saving a valid/blank date)</span>
                 </label>
               </div>`
            : ""
        }
        <div class="form-field full">
          <label>Reset Password (optional — leave blank to keep current; 8+ chars: A–Z, a–z, 0–9 &amp; symbol)</label>
          <input id="eu-new-pass" type="text" placeholder="e.g., IcmUser#2026" style="font-family:monospace;" />
        </div>
      </form>
    `,
    footerHtml: `
      ${!isSelf ? `<button class="btn btn-danger-outline" id="eu-delete" type="button" style="margin-right:auto;">Delete User</button>` : ""}
      <button class="btn btn-secondary" id="eu-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="eu-save" type="button">Save Changes</button>
    `,
    onOpen: (dialog) => {
      const validInput = dialog.querySelector("#eu-valid-until");
      dialog.querySelectorAll("[data-eu-valid-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const m = Number(btn.dataset.euValidPreset);
          validInput.value = m > 0 ? addMonthsYMD(todayYMD(), m) : "";
        });
      });
      dialog.querySelector("#eu-cancel").addEventListener("click", closeModal);
      const delBtn = dialog.querySelector("#eu-delete");
      if (delBtn) {
        delBtn.addEventListener("click", async () => {
          if (!confirm(`Permanently delete ${user.full_name} (${user.email}) and their reservations?`)) return;
          try {
            applySnapshot(await db.adminDeleteUser(user.id));
            closeModal();
            renderAll();
            toast("User deleted.");
          } catch (err) { toast(err.message, "error"); }
        });
      }
      dialog.querySelector("#eu-save").addEventListener("click", async () => {
        const full_name = dialog.querySelector("#eu-name").value.trim();
        if (!full_name) { toast("Full name is required.", "error"); return; }
        const newValid = validInput.value.trim() || null;
        if (isSelf && newValid && newValid < todayYMD()) {
          toast("You cannot set a past expiry date on your own Admin account.", "error");
          return;
        }
        const newPass = dialog.querySelector("#eu-new-pass").value;
        if (newPass && !evaluatePasswordRules(newPass).valid) {
          toast("New password must be 8+ characters with uppercase, lowercase, number, and symbol.", "error");
          return;
        }
        const reactivateEl = dialog.querySelector("#eu-reactivate");
        const patch = {
          full_name,
          pi_or_group: dialog.querySelector("#eu-pi").value.trim(),
          department_or_role: dialog.querySelector("#eu-dept").value.trim(),
          phone: dialog.querySelector("#eu-phone").value.trim(),
          user_tier: dialog.querySelector("#eu-tier").value,
          valid_until: newValid,
        };
        if (newValid && newValid < todayYMD()) {
          patch.approval_status = "suspended";
        } else if (reactivateEl && reactivateEl.checked) {
          patch.approval_status = "approved";
        }
        try {
          let snap = await db.updateProfile(user.id, patch);
          if (newPass) {
            snap = await db.adminResetPassword(user.id, newPass);
          }
          applySnapshot(snap);
          closeModal();
          renderAll();
          toast(
            patch.approval_status === "suspended"
              ? "User updated — validity date is in the past so account was auto-suspended."
              : newPass
                ? "User profile & password updated."
                : "User profile updated.",
            patch.approval_status === "suspended" ? "warning" : "info"
          );
        } catch (err) { toast(err.message, "error"); }
      });
    },
  });
}

function openUserPermissionsModal(user) {
  const currentPerms = getUserPermissionIds(user.id);
  const restricted = sortResourceList(
    state.resources.filter((r) => r.requires_permission),
    "default"
  );
  const openAvailable = sortResourceList(
    state.resources.filter((r) => !r.requires_permission && r.status === "available"),
    "default"
  );
  openModal({
    title: `Permissions — ${user.full_name}`,
    wide: true,
    bodyHtml: `
      <div class="form-field mb-12">
        <label>Per-Resource Weekly Quota Override (hours, blank = default)</label>
        <input id="up-quota" type="number" step="0.5" min="0" value="${user.weekly_quota_hours_override ?? ""}" />
      </div>
      <div class="form-field">
        <div class="flex-gap" style="justify-content:space-between; align-items:center;">
          <label style="margin:0;">Authorized Equipment, Rooms &amp; Services (${restricted.length})</label>
          <div class="flex-gap">
            <button type="button" class="btn btn-xs btn-secondary" id="up-select-all">Select All</button>
            <button type="button" class="btn btn-xs btn-secondary" id="up-clear-all">Clear All</button>
          </div>
        </div>
        <div class="check-list" style="max-height:360px; overflow-y:auto;">
          ${restricted.map((r) => `<label class="checkbox-row" style="justify-content:space-between; width:100%;"><span><span class="color-dot" style="display:inline-block; margin-right:6px; background:${sanitizeHexColor(r.color)};"></span><strong>${esc(r.name)}</strong></span><input type="checkbox" data-perm-res="${esc(r.id)}" ${currentPerms.includes(r.id) ? "checked" : ""} /></label>`).join("")}
        </div>
        ${
          openAvailable.length > 0
            ? `<div class="form-hint mt-12">Open to all approved users (no permission required): <strong>${esc(openAvailable.map((r) => r.name).join(", "))}</strong>. You can toggle permission control in <em>Equipment &amp; Rooms → Edit</em> or <em>Users</em>.</div>`
            : ""
        }
      </div>
    `,
    footerHtml: `<button class="btn btn-secondary" id="up-cancel" type="button">Cancel</button><button class="btn btn-primary" id="up-save" type="button">Save Permissions</button>`,
    onOpen: (dialog) => {
      dialog.querySelector("#up-select-all").addEventListener("click", () => {
        dialog.querySelectorAll("[data-perm-res]").forEach((el) => { el.checked = true; });
      });
      dialog.querySelector("#up-clear-all").addEventListener("click", () => {
        dialog.querySelectorAll("[data-perm-res]").forEach((el) => { el.checked = false; });
      });
      dialog.querySelector("#up-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#up-save").addEventListener("click", async () => {
        const checked = [...dialog.querySelectorAll("[data-perm-res]:checked")].map((el) => el.dataset.permRes);
        const rawQ = dialog.querySelector("#up-quota").value.trim();
        try {
          await db.updateProfile(user.id, { weekly_quota_hours_override: rawQ === "" ? null : Number(rawQ) });
          applySnapshot(await db.setUserPermissions(user.id, checked, state.currentUser.id));
          closeModal();
          renderAll();
          toast(`Updated permissions for ${user.full_name}.`);
        } catch (err) { toast(err.message, "error"); }
      });
    },
  });
}

function openResourceUsersModal(resource) {
  const currentUsers = state.resourcePermissions.filter((p) => p.resource_id === resource.id).map((p) => p.user_id);
  openModal({
    title: `Authorized Users — ${resource.name}`,
    bodyHtml: `
      <label class="checkbox-row mb-12" style="padding:10px 12px; background:var(--surface-alt); border:1px solid var(--border-light); border-radius:var(--radius-sm); width:100%;">
        <input id="ru-require-perm" type="checkbox" ${resource.requires_permission ? "checked" : ""} />
        <span><strong>Require permission to book</strong> <span class="form-hint">(unchecked = open to all approved users)</span></span>
      </label>
      <div class="check-list">
        ${state.profiles.filter((p) => p.role !== "admin").map((p) => `<label class="checkbox-row" style="justify-content:space-between; width:100%;"><span><strong>${esc(p.full_name)}</strong> <span class="form-hint">${esc(p.pi_or_group || p.email)}</span></span><input type="checkbox" data-auth-user="${esc(p.id)}" ${currentUsers.includes(p.id) ? "checked" : ""} /></label>`).join("")}
      </div>
    `,
    footerHtml: `<button class="btn btn-secondary" id="ru-cancel" type="button">Cancel</button><button class="btn btn-primary" id="ru-save" type="button">Save List</button>`,
    onOpen: (dialog) => {
      dialog.querySelector("#ru-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#ru-save").addEventListener("click", async () => {
        const requirePerm = dialog.querySelector("#ru-require-perm").checked;
        const ids = [...dialog.querySelectorAll("[data-auth-user]:checked")].map((el) => el.dataset.authUser);
        try {
          if (requirePerm !== Boolean(resource.requires_permission)) {
            await db.saveResource({ id: resource.id, requires_permission: requirePerm });
          }
          applySnapshot(await db.setResourceAuthorizedUsers(resource.id, ids, state.currentUser.id));
          closeModal();
          renderAll();
          toast("Authorized users updated.");
        } catch (err) { toast(err.message, "error"); }
      });
    },
  });
}

function openResourceEditorModal(existing) {
  const r = existing || {
    name: "", category: "instrument", sub_group: "Flow Cytometry & Bioanalysis", location: "", building: "SCE",
    contact_person: "", contact_email: "", notify_contact_on_booking: false, description: "", usage_notes: "", color: "#0284c7", image_url: "",
    requires_permission: true, status: "available", min_duration_mins: 60, max_duration_mins: 180,
    max_advance_days: 30, weekly_quota_hours: null, daily_quota_hours: null, max_bookings_per_day: null,
    available_days: [1, 2, 3, 4, 5, 6], open_time: "08:00", close_time: "23:00",
    billing_unit: "per hour", round_up_hour: false, rate_icm_pi: 0, rate_non_icm_pi: 0, rate_external: 0, min_units: 1,
    is_conference_room: false, sort_order: 330,
  };
  const schedKey =
    (r.available_days || []).join(",") === "1,2,3,4,5" && r.close_time === "17:30"
      ? "conf"
      : (r.available_days || []).join(",") === "1,2,3,4,5"
        ? "m-f"
        : "m-s";

  const staffChoices = state.profiles
    .filter((p) => p.approval_status === "approved" && (p.role === "admin" || p.user_tier === "icm_staff"))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));

  openModal({
    title: existing ? `Edit — ${r.name}` : "Add Equipment / Room",
    wide: true,
    bodyHtml: `
      <form class="form-grid">
        <div class="form-field full"><label>Name</label><input id="re-name" type="text" value="${esc(r.name)}" required /></div>
        <div class="form-field">
          <label>Category</label>
          <select id="re-group">${RESOURCE_CATEGORIES.map((c) => `<option value="${esc(c.key)}" ${r.sub_group === c.key ? "selected" : ""}>${esc(c.key)}</option>`).join("")}</select>
        </div>
        <div class="form-field">
          <label>Building</label>
          <select id="re-bldg"><option value="">None</option><option value="SCE" ${r.building === "SCE" ? "selected" : ""}>SCE</option><option value="RRSSB" ${r.building === "RRSSB" ? "selected" : ""}>RRSSB</option></select>
        </div>
        <div class="form-field"><label>Room / Location</label><input id="re-loc" type="text" value="${esc(r.location)}" /></div>
        <div class="form-field">
          <label>Contact Staff</label>
          <input id="re-contact" type="text" list="re-staff-datalist" value="${esc(r.contact_person)}" placeholder="e.g., Stephen Kim (3943 6128)" />
          <datalist id="re-staff-datalist">
            ${staffChoices.map((p) => `<option value="${esc(p.full_name)}${p.phone ? ` (${esc(p.phone)})` : ""}"></option>`).join("")}
          </datalist>
        </div>
        <div class="form-field full">
          <label>Contact Staff Email (comma-separated for multiple)</label>
          <input id="re-contact-email" type="text" value="${esc(r.contact_email || "")}" placeholder="e.g., staff@cuhk.edu.hk (comma-separated for multiple)" />
        </div>
        <div class="form-field">
          <label>Operating Schedule</label>
          <select id="re-sched">
            <option value="m-s" ${schedKey === "m-s" ? "selected" : ""}>Mon–Sat, 08:00–23:00</option>
            <option value="m-f" ${schedKey === "m-f" ? "selected" : ""}>Mon–Fri, 09:00–18:00</option>
            <option value="conf" ${schedKey === "conf" ? "selected" : ""}>Mon–Fri, 09:00–17:30 (Conf Room)</option>
          </select>
        </div>
        <div class="form-field"><label>Status</label><select id="re-status"><option value="available" ${r.status === "available" ? "selected" : ""}>Available</option><option value="out_of_service" ${r.status === "out_of_service" ? "selected" : ""}>Out of Service</option></select></div>
        <div class="form-field full">
          <label>Resource Photo</label>
          <div class="photo-upload-box" id="re-photo-dropzone">
            <div class="photo-upload-preview" id="re-photo-preview">
              ${
                safeImageUrl(r.image_url)
                  ? `<img src="${esc(safeImageUrl(r.image_url))}" alt="${esc(r.name || "Preview")}" />`
                  : `<span>No photo</span>`
              }
            </div>
            <div class="photo-upload-controls">
              <div class="flex-gap">
                <button type="button" class="btn btn-sm btn-secondary" id="re-photo-pick-btn">📷 Upload Photo</button>
                <button type="button" class="btn btn-xs btn-danger-outline ${safeImageUrl(r.image_url) ? "" : "hidden"}" id="re-photo-remove-btn">Remove Photo</button>
              </div>
              <input id="re-photo-file" type="file" accept="image/jpeg,image/png,image/webp,image/gif" class="hidden" />
              <div class="photo-upload-status" id="re-photo-status">Drag &amp; drop a photo here, or click Upload Photo (JPEG/PNG/WebP/GIF, max 5 MB — large photos auto-resize).</div>
            </div>
          </div>
          <details class="photo-url-details">
            <summary>Advanced: edit photo link manually</summary>
            <input id="re-img" type="text" value="${esc(r.image_url)}" placeholder="./images/resources/... or https://..." />
          </details>
        </div>
        <div class="form-field"><label>Color</label><input id="re-color" type="color" value="${sanitizeHexColor(r.color)}" style="height:36px; padding:2px;" /></div>
        <div class="form-field"><label>Min Duration (min)</label><input id="re-min" type="number" value="${r.min_duration_mins}" /></div>
        <div class="form-field"><label>Max Duration (min)</label><input id="re-max" type="number" value="${r.max_duration_mins}" /></div>
        <div class="form-field"><label>Daily Hour Quota (blank = none)</label><input id="re-dquota" type="number" step="0.5" value="${r.daily_quota_hours ?? ""}" /></div>
        <div class="form-field"><label>Max Bookings / Day (blank = none)</label><input id="re-dcount" type="number" value="${r.max_bookings_per_day ?? ""}" /></div>
        <div class="form-field">
          <label>Billing Unit</label>
          <select id="re-bunit">${BILLING_UNITS.map((u) => `<option value="${u.key}" ${r.billing_unit === u.key ? "selected" : ""}>${esc(u.label)}</option>`).join("")}</select>
        </div>
        <div class="form-field"><label>Min Units</label><input id="re-minu" type="number" min="1" value="${r.min_units || 1}" /></div>
        <div class="form-field"><label>ICM PI Rate (HK$)</label><input id="re-r1" type="number" step="1" value="${r.rate_icm_pi ?? 0}" /></div>
        <div class="form-field"><label>Non-ICM PI Rate (HK$)</label><input id="re-r2" type="number" step="1" value="${r.rate_non_icm_pi ?? 0}" /></div>
        <div class="form-field"><label>External Rate (HK$)</label><input id="re-r3" type="number" step="1" value="${r.rate_external ?? 0}" /></div>
        <div class="form-field" style="justify-content:center; gap:6px; padding-top:12px;">
          <label class="checkbox-row"><input id="re-perm" type="checkbox" ${r.requires_permission ? "checked" : ""} /> Require user permission (authorized users only)</label>
          <label class="checkbox-row"><input id="re-round" type="checkbox" ${r.round_up_hour ? "checked" : ""} /> Round up hourly billing</label>
          <label class="checkbox-row"><input id="re-conf" type="checkbox" ${r.is_conference_room ? "checked" : ""} /> Conference room form</label>
          <label class="checkbox-row"><input id="re-notify-contact" type="checkbox" ${r.notify_contact_on_booking ? "checked" : ""} /> Email contact staff on booking</label>
        </div>
        <div class="form-field full"><label>Description</label><textarea id="re-desc" rows="2">${esc(r.description)}</textarea></div>
        <div class="form-field full"><label>Usage Notes &amp; Policy</label><textarea id="re-notes" rows="2">${esc(r.usage_notes)}</textarea></div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="re-cancel" type="button">Cancel</button><button class="btn btn-primary" id="re-save" type="button">Save</button>`,
    onOpen: (dialog) => {
      const dropzone = dialog.querySelector("#re-photo-dropzone");
      const previewEl = dialog.querySelector("#re-photo-preview");
      const pickBtn = dialog.querySelector("#re-photo-pick-btn");
      const removeBtn = dialog.querySelector("#re-photo-remove-btn");
      const fileInput = dialog.querySelector("#re-photo-file");
      const statusEl = dialog.querySelector("#re-photo-status");
      const imgUrlInput = dialog.querySelector("#re-img");
      const saveBtn = dialog.querySelector("#re-save");
      let isUploadingPhoto = false;

      const setPreview = (url) => {
        const safe = safeImageUrl(url);
        if (safe) {
          previewEl.innerHTML = `<img src="${esc(safe)}" alt="Preview" />`;
          removeBtn.classList.remove("hidden");
        } else {
          previewEl.innerHTML = `<span>No photo</span>`;
          removeBtn.classList.add("hidden");
        }
      };

      const handlePhotoFile = async (file) => {
        if (!file || isUploadingPhoto) return;
        isUploadingPhoto = true;
        saveBtn.disabled = true;
        pickBtn.disabled = true;
        statusEl.className = "photo-upload-status";
        statusEl.textContent = "Optimizing & uploading photo…";
        try {
          const hint = dialog.querySelector("#re-name").value.trim() || r.name || "item";
          const uploadedUrl = await db.uploadResourcePhoto(file, hint);
          imgUrlInput.value = uploadedUrl;
          setPreview(uploadedUrl);
          statusEl.className = "photo-upload-status ok";
          statusEl.textContent = "Photo uploaded! Click Save to apply changes.";
          toast("Photo uploaded! Remember to click Save.");
        } catch (err) {
          statusEl.className = "photo-upload-status error";
          statusEl.textContent = err.message || "Could not upload photo.";
          toast(err.message || "Could not upload photo.", "error");
        } finally {
          isUploadingPhoto = false;
          saveBtn.disabled = false;
          pickBtn.disabled = false;
          fileInput.value = "";
        }
      };

      pickBtn.addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (file) handlePhotoFile(file);
      });
      removeBtn.addEventListener("click", () => {
        imgUrlInput.value = "";
        setPreview("");
        statusEl.className = "photo-upload-status";
        statusEl.textContent = "Photo removed. Click Save to apply changes.";
      });
      imgUrlInput.addEventListener("input", () => setPreview(imgUrlInput.value));

      ["dragenter", "dragover"].forEach((evt) => {
        dropzone.addEventListener(evt, (e) => {
          e.preventDefault();
          dropzone.classList.add("dragover");
        });
      });
      ["dragleave", "drop"].forEach((evt) => {
        dropzone.addEventListener(evt, (e) => {
          e.preventDefault();
          dropzone.classList.remove("dragover");
        });
      });
      dropzone.addEventListener("drop", (e) => {
        const file = e.dataTransfer?.files?.[0];
        if (file) handlePhotoFile(file);
      });

      const contactInp = dialog.querySelector("#re-contact");
      const contactEmailInp = dialog.querySelector("#re-contact-email");
      const notifyContactChk = dialog.querySelector("#re-notify-contact");
      contactInp.addEventListener("change", () => {
        const matched = findStaffEmailByContact(contactInp.value);
        if (matched) contactEmailInp.value = matched;
      });

      const bunitSel = dialog.querySelector("#re-bunit");
      const rateInputs = [dialog.querySelector("#re-r1"), dialog.querySelector("#re-r2"), dialog.querySelector("#re-r3")];
      bunitSel.addEventListener("change", () => {
        if (bunitSel.value === "free") {
          rateInputs.forEach((inp) => { inp.value = "0"; });
        }
      });
      rateInputs.forEach((inp) => {
        const autoSwitchUnit = () => {
          if (bunitSel.value === "free" && rateInputs.some((x) => Number(x.value || 0) > 0)) {
            bunitSel.value = "per hour";
          }
        };
        inp.addEventListener("input", autoSwitchUnit);
        inp.addEventListener("change", autoSwitchUnit);
      });

      dialog.querySelector("#re-cancel").addEventListener("click", closeModal);
      saveBtn.addEventListener("click", async () => {
        if (isUploadingPhoto) {
          toast("Please wait for the photo upload to finish.", "warning");
          return;
        }
        const name = dialog.querySelector("#re-name").value.trim();
        if (!name) { toast("Name is required.", "error"); return; }
        const sKey = dialog.querySelector("#re-sched").value;
        const sched = sKey === "conf" ? { days: [1, 2, 3, 4, 5], open: "09:00", close: "17:30" } : sKey === "m-f" ? { days: [1, 2, 3, 4, 5], open: "09:00", close: "18:00" } : { days: [1, 2, 3, 4, 5, 6], open: "08:00", close: "23:00" };
        const rawDQ = dialog.querySelector("#re-dquota").value.trim();
        const rawDC = dialog.querySelector("#re-dcount").value.trim();
        const isConf = dialog.querySelector("#re-conf").checked;
        const contactPerson = dialog.querySelector("#re-contact").value.trim();
        let contactEmail = contactEmailInp.value.trim();
        const notifyContact = notifyContactChk.checked;
        if (notifyContact && !contactEmail) {
          contactEmail = findStaffEmailByContact(contactPerson);
          if (contactEmail) contactEmailInp.value = contactEmail;
        }
        if (notifyContact && !contactEmail) {
          toast("Please enter a Contact Staff Email before enabling booking emails.", "error");
          contactEmailInp.focus();
          return;
        }
        const r1 = Number(dialog.querySelector("#re-r1").value) || 0;
        const r2 = Number(dialog.querySelector("#re-r2").value) || 0;
        const r3 = Number(dialog.querySelector("#re-r3").value) || 0;
        let billingUnit = bunitSel.value;
        if (billingUnit === "free" && (r1 > 0 || r2 > 0 || r3 > 0)) {
          billingUnit = "per hour";
        }
        const payload = {
          ...(existing ? { id: existing.id } : {}),
          name,
          category: isConf ? "room" : "instrument",
          sub_group: dialog.querySelector("#re-group").value,
          building: dialog.querySelector("#re-bldg").value,
          location: dialog.querySelector("#re-loc").value.trim(),
          contact_person: contactPerson,
          contact_email: contactEmail,
          notify_contact_on_booking: notifyContact,
          image_url: dialog.querySelector("#re-img").value.trim(),
          color: sanitizeHexColor(dialog.querySelector("#re-color").value),
          status: dialog.querySelector("#re-status").value,
          min_duration_mins: Number(dialog.querySelector("#re-min").value) || 30,
          max_duration_mins: Number(dialog.querySelector("#re-max").value) || 180,
          daily_quota_hours: rawDQ === "" ? null : Number(rawDQ),
          max_bookings_per_day: rawDC === "" ? null : Number(rawDC),
          available_days: sched.days,
          open_time: sched.open,
          close_time: sched.close,
          billing_unit: billingUnit,
          min_units: Number(dialog.querySelector("#re-minu").value) || 1,
          rate_icm_pi: r1,
          rate_non_icm_pi: r2,
          rate_external: r3,
          requires_permission: dialog.querySelector("#re-perm").checked,
          round_up_hour: dialog.querySelector("#re-round").checked,
          is_conference_room: isConf,
          description: dialog.querySelector("#re-desc").value.trim(),
          usage_notes: dialog.querySelector("#re-notes").value.trim(),
        };
        try {
          applySnapshot(await db.saveResource(payload));
          closeModal();
          renderAll();
          toast("Resource saved.");
        } catch (err) { toast(err.message, "error"); }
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
        <div class="form-field full"><label>Title</label><input id="an-title" type="text" value="${esc(a.title)}" required /></div>
        <div class="form-field full"><label>Message Body</label><textarea id="an-body" rows="4" required>${esc(a.body)}</textarea></div>
        <div class="form-field"><label>Severity</label><select id="an-sev"><option value="info" ${a.severity === "info" ? "selected" : ""}>Info</option><option value="warning" ${a.severity === "warning" ? "selected" : ""}>Warning</option><option value="urgent" ${a.severity === "urgent" ? "selected" : ""}>Urgent</option></select></div>
        <div class="form-field" style="justify-content:center; padding-top:14px;">
          <label class="checkbox-row"><input id="an-pinned" type="checkbox" ${a.pinned ? "checked" : ""} /> Pin to top</label>
          <label class="checkbox-row"><input id="an-active" type="checkbox" ${a.active ? "checked" : ""} /> Visible</label>
        </div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="an-cancel" type="button">Cancel</button><button class="btn btn-primary" id="an-save" type="button">Save</button>`,
    onOpen: (dialog) => {
      dialog.querySelector("#an-cancel").addEventListener("click", closeModal);
      dialog.querySelector("#an-save").addEventListener("click", async () => {
        try {
          applySnapshot(await db.saveAnnouncement({
            ...(existing ? { id: existing.id } : { created_by: state.currentUser.id }),
            title: dialog.querySelector("#an-title").value.trim(),
            body: dialog.querySelector("#an-body").value.trim(),
            severity: dialog.querySelector("#an-sev").value,
            pinned: dialog.querySelector("#an-pinned").checked,
            active: dialog.querySelector("#an-active").checked,
          }));
          closeModal();
          renderAll();
          toast("Announcement saved.");
        } catch (err) { toast(err.message, "error"); }
      });
    },
  });
}

function openGoLiveGuideModal() {
  openModal({
    title: "Connected to Live Supabase & GitHub Pages",
    bodyHtml: `<p>Your site is connected to <strong>${esc(APP_CONFIG.SUPABASE_URL)}</strong> and deployed on GitHub Pages.</p>`,
    footerHtml: `<button class="btn btn-primary" id="gl-close" type="button">Close</button>`,
    onOpen: (dialog) => dialog.querySelector("#gl-close").addEventListener("click", closeModal),
  });
}

// ============================================================================
// Master Render & Initialization
// ============================================================================
function renderAll() {
  renderShell();
  if (state.activeView === "schedule") renderScheduleView();
  else if (state.activeView === "resources") renderResourcesView();
  else if (state.activeView === "my-bookings") renderMyBookingsView();
  else if (state.activeView === "reports") renderReportsView();
  else if (state.activeView === "admin") renderAdminView();
}

function bindStaticListeners() {
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => { state.activeView = btn.dataset.view; renderAll(); });
  });
  document.getElementById("btn-header-new-booking").addEventListener("click", () => {
    if (!state.currentUser) { toast("Please sign in to create a booking.", "warning"); openAuthModal("login"); return; }
    openBookingModal({});
  });
  document.getElementById("modal-close-btn").addEventListener("click", closeModal);
  document.getElementById("modal-root").addEventListener("click", (e) => { if (e.target.id === "modal-root") closeModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
  document.getElementById("demo-persona-select").addEventListener("change", async (e) => {
    applySnapshot(await db.switchDemoUser(e.target.value || null));
    renderAll();
  });
  document.getElementById("btn-reset-demo").addEventListener("click", async () => {
    if (confirm("Reset demo data?")) { applySnapshot(await db.resetDemoData()); renderAll(); }
  });
  document.getElementById("btn-open-guide").addEventListener("click", openGoLiveGuideModal);
}

async function boot() {
  bindStaticListeners();
  db.onPasswordRecovery(() => {
    openChangePasswordModal(true);
  });
  try {
    applySnapshot(await db.init());
    renderAll();
  } catch (err) {
    console.error("Boot error:", err);
    document.getElementById("view-schedule").innerHTML = `<div class="card"><div class="empty-state"><h3>Failed to load booking portal</h3><p class="text-muted">${esc(err.message || String(err))}</p></div></div>`;
  }
}

boot();

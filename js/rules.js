// ICM Resource & Equipment Scheduler — Pure Rules, Date Helpers, Calendar & CSV Export

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function formatDateYMD(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseYMD(ymd) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0);
}

export function addDays(ymd, delta) {
  const d = parseYMD(ymd);
  d.setDate(d.getDate() + delta);
  return formatDateYMD(d);
}

export function getMondayOfWeek(dateInput) {
  const d = typeof dateInput === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)
    ? parseYMD(dateInput)
    : new Date(dateInput);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

export function parseSlotToISO(ymd, hhmm) {
  const [hh, mm] = String(hhmm).split(":").map(Number);
  return `${ymd}T${pad2(hh || 0)}:${pad2(mm || 0)}:00+08:00`;
}

export function formatTimeHHMM(isoStr) {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "00:00";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export function formatHKTDateYMD(isoStr) {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export function formatReadableDate(ymd) {
  const d = parseYMD(ymd);
  return d.toLocaleDateString("en-HK", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatShortDate(ymd) {
  const d = parseYMD(ymd);
  return d.toLocaleDateString("en-HK", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export function formatDateTimeRange(startIso, endIso) {
  const sDate = formatHKTDateYMD(startIso);
  const eDate = formatHKTDateYMD(endIso);
  const sTime = formatTimeHHMM(startIso);
  const eTime = formatTimeHHMM(endIso);
  if (sDate === eDate) {
    return `${formatShortDate(sDate)}, ${sTime}–${eTime}`;
  }
  return `${formatShortDate(sDate)} ${sTime} – ${formatShortDate(eDate)} ${eTime}`;
}

export function timeStringToMinutes(hhmm) {
  const [h, m] = String(hhmm || "00:00").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function minutesToTimeString(totalMinutes) {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${pad2(h)}:${pad2(m)}`;
}

export function diffHours(startIso, endIso) {
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  return Math.max(0, ms / 3600000);
}

export function diffMinutes(startIso, endIso) {
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  return Math.round(ms / 60000);
}

// Half-open [start, end) overlap check
export function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  const aS = new Date(aStart).getTime();
  const aE = new Date(aEnd).getTime();
  const bS = new Date(bStart).getTime();
  const bE = new Date(bEnd).getTime();
  return aS < bE && bS < aE;
}

export function roundHours(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

export function computeWeeklyUsage({
  userId,
  resourceId,
  weekRefIso,
  existingReservations,
  excludeReservationId = null,
}) {
  const refDateYMD = formatHKTDateYMD(weekRefIso);
  const monday = getMondayOfWeek(refDateYMD);
  const weekStartYMD = formatDateYMD(monday);
  const weekEndYMD = addDays(weekStartYMD, 7);
  const weekStartMs = new Date(`${weekStartYMD}T00:00:00+08:00`).getTime();
  const weekEndMs = new Date(`${weekEndYMD}T00:00:00+08:00`).getTime();

  let resourceHours = 0;
  let globalHours = 0;

  for (const r of existingReservations || []) {
    if (r.status !== "confirmed" || r.booking_type !== "reservation") continue;
    if (r.user_id !== userId) continue;
    if (excludeReservationId && r.id === excludeReservationId) continue;
    const sMs = new Date(r.start_time).getTime();
    if (sMs >= weekStartMs && sMs < weekEndMs) {
      const h = diffHours(r.start_time, r.end_time);
      globalHours += h;
      if (resourceId && r.resource_id === resourceId) {
        resourceHours += h;
      }
    }
  }

  return {
    weekStartYMD,
    weekEndYMD: addDays(weekEndYMD, -1),
    resourceHours: roundHours(resourceHours),
    globalHours: roundHours(globalHours),
  };
}

/**
 * Unified client-side booking validation mirroring supabase/schema.sql trigger rules.
 * Returns { valid, errors, checks, metrics }.
 */
export function validateBooking({
  draft,
  existingReservations = [],
  resource,
  userProfile,
  userPermissionResourceIds = [],
  systemSettings = {},
  isAdminOverride = false,
  now = new Date(),
}) {
  const errors = [];
  const checks = [];

  const addCheck = (id, label, passed, detail = "") => {
    checks.push({ id, label, passed, detail });
    if (!passed) errors.push(detail || label);
  };

  if (!resource) {
    addCheck("resource", "Valid resource", false, "Please select an instrument or room.");
    return { valid: false, errors, checks, metrics: {} };
  }

  if (!userProfile && !isAdminOverride) {
    addCheck("auth", "Signed in", false, "Please sign in to create a reservation.");
    return { valid: false, errors, checks, metrics: {} };
  }

  if (!isAdminOverride && userProfile.approval_status !== "approved") {
    addCheck(
      "approval",
      "Account approved",
      false,
      "Your account is pending administrator approval before booking."
    );
  } else {
    checks.push({ id: "approval", label: "Account approved", passed: true, detail: "" });
  }

  const startMs = new Date(draft.start_time).getTime();
  const endMs = new Date(draft.end_time).getTime();
  const durationMins = Number.isNaN(startMs) || Number.isNaN(endMs) ? 0 : Math.round((endMs - startMs) / 60000);
  const durationHrs = roundHours(durationMins / 60);

  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    addCheck("time_order", "Valid time range", false, "End time must be after start time.");
  } else {
    checks.push({
      id: "time_order",
      label: "Valid time range",
      passed: true,
      detail: `${durationHrs} h (${durationMins} min)`,
    });
  }

  // Status check
  if (resource.status !== "available" && !isAdminOverride) {
    addCheck(
      "status",
      "Resource available",
      false,
      `${resource.name} is currently marked out of service.`
    );
  } else {
    checks.push({
      id: "status",
      label: "Resource available",
      passed: resource.status === "available" || isAdminOverride,
      detail: resource.status === "available" ? "In service" : "Admin override (out of service)",
    });
  }

  // Overlap check (always enforced, even for admins)
  const conflict = existingReservations.find(
    (r) =>
      r.status === "confirmed" &&
      r.resource_id === resource.id &&
      r.id !== draft.id &&
      rangesOverlap(draft.start_time, draft.end_time, r.start_time, r.end_time)
  );
  if (conflict) {
    const ownerLabel =
      conflict.booking_type === "maintenance"
        ? "Maintenance Block"
        : conflict.user_name || "Another user";
    addCheck(
      "overlap",
      "No time conflict",
      false,
      `Overlaps with "${conflict.title}" (${ownerLabel}, ${formatTimeHHMM(conflict.start_time)}–${formatTimeHHMM(conflict.end_time)}).`
    );
  } else {
    checks.push({ id: "overlap", label: "No time conflict", passed: true, detail: "Slot is free" });
  }

  const targetUserId = draft.user_id || userProfile?.id;
  const usage = !Number.isNaN(startMs)
    ? computeWeeklyUsage({
        userId: targetUserId,
        resourceId: resource.id,
        weekRefIso: draft.start_time,
        existingReservations,
        excludeReservationId: draft.id || null,
      })
    : { weekStartYMD: "", weekEndYMD: "", resourceHours: 0, globalHours: 0 };

  const effectiveResourceQuota =
    userProfile?.weekly_quota_hours_override !== null &&
    userProfile?.weekly_quota_hours_override !== undefined &&
    userProfile?.weekly_quota_hours_override !== ""
      ? Number(userProfile.weekly_quota_hours_override)
      : resource.weekly_quota_hours !== null &&
          resource.weekly_quota_hours !== undefined &&
          resource.weekly_quota_hours !== ""
        ? Number(resource.weekly_quota_hours)
        : null;

  const globalQuota =
    systemSettings?.global_weekly_quota_hours !== null &&
    systemSettings?.global_weekly_quota_hours !== undefined &&
    systemSettings?.global_weekly_quota_hours !== ""
      ? Number(systemSettings.global_weekly_quota_hours)
      : null;

  // Non-admin policies
  if (!isAdminOverride && draft.booking_type !== "maintenance") {
    // Permission check
    if (resource.requires_permission) {
      const hasPerm = userPermissionResourceIds.includes(resource.id);
      addCheck(
        "permission",
        "Instrument authorization",
        hasPerm,
        hasPerm
          ? "Certified user"
          : `Training certification required to book ${resource.name}.`
      );
    } else {
      checks.push({
        id: "permission",
        label: "Instrument authorization",
        passed: true,
        detail: "Open access",
      });
    }

    // Past grace period (15 min)
    const graceMs = now.getTime() - 15 * 60 * 1000;
    const isEditingUnchangedStart =
      draft.id && draft.original_start_time && new Date(draft.original_start_time).getTime() === startMs;
    if (!Number.isNaN(startMs) && !isEditingUnchangedStart && startMs < graceMs) {
      addCheck("not_past", "Not in the past", false, "Cannot schedule a booking in the past.");
    } else {
      checks.push({ id: "not_past", label: "Not in the past", passed: true, detail: "" });
    }

    // Duration limits
    if (durationMins > 0) {
      const minD = Number(resource.min_duration_mins || 30);
      const maxD = Number(resource.max_duration_mins || 240);
      const ok = durationMins >= minD && durationMins <= maxD;
      addCheck(
        "duration",
        `Duration (${minD}–${maxD} min)`,
        ok,
        ok
          ? `${durationMins} min OK`
          : durationMins < minD
            ? `Minimum booking duration is ${minD} minutes.`
            : `Maximum booking duration is ${maxD} minutes (${roundHours(maxD / 60)} h).`
      );
    }

    // Advance window
    const maxAdv = Number(resource.max_advance_days || 14);
    const maxAdvMs = now.getTime() + maxAdv * 86400000;
    if (!Number.isNaN(startMs)) {
      const ok = startMs <= maxAdvMs;
      addCheck(
        "advance",
        `Advance window (≤${maxAdv} days)`,
        ok,
        ok ? "Within window" : `You can only book up to ${maxAdv} days in advance.`
      );
    }

    // Per-resource weekly quota
    if (effectiveResourceQuota !== null && !Number.isNaN(effectiveResourceQuota)) {
      const projected = roundHours(usage.resourceHours + durationHrs);
      const ok = projected <= effectiveResourceQuota;
      addCheck(
        "resource_quota",
        "Instrument weekly quota",
        ok,
        ok
          ? `${projected} / ${effectiveResourceQuota} h`
          : `Resource weekly quota exceeded (${projected} h > ${effectiveResourceQuota} h limit).`
      );
    }

    // Global weekly quota
    if (globalQuota !== null && !Number.isNaN(globalQuota)) {
      const projected = roundHours(usage.globalHours + durationHrs);
      const ok = projected <= globalQuota;
      addCheck(
        "global_quota",
        "Overall weekly quota",
        ok,
        ok
          ? `${projected} / ${globalQuota} h`
          : `Global weekly quota exceeded (${projected} h > ${globalQuota} h limit).`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    checks,
    metrics: {
      durationMins,
      durationHrs,
      weekStartYMD: usage.weekStartYMD,
      weekEndYMD: usage.weekEndYMD,
      resourceUsedHours: usage.resourceHours,
      resourceQuotaHours: effectiveResourceQuota,
      globalUsedHours: usage.globalHours,
      globalQuotaHours: globalQuota,
    },
  };
}

// ============================================================================
// Calendar & CSV Export Utilities
// ============================================================================

function toICSDate(isoStr) {
  return new Date(isoStr).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function escapeICS(str) {
  return String(str || "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

export function generateICS(reservation, resource, ownerName = "") {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ICM Scheduler//Resource Booking//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${reservation.id}@icm-scheduler`,
    `DTSTAMP:${toICSDate(new Date().toISOString())}`,
    `DTSTART:${toICSDate(reservation.start_time)}`,
    `DTEND:${toICSDate(reservation.end_time)}`,
    `SUMMARY:${escapeICS(`${resource?.name || "Resource"}: ${reservation.title}`)}`,
    `LOCATION:${escapeICS(resource?.location || "")}`,
    `DESCRIPTION:${escapeICS(
      [
        `Booked by: ${ownerName || reservation.user_name || ""}`,
        reservation.project_or_grant ? `Project/Grant: ${reservation.project_or_grant}` : "",
        reservation.notes ? `Notes: ${reservation.notes}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    )}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `icm-booking-${formatHKTDateYMD(reservation.start_time)}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildGoogleCalendarUrl(reservation, resource) {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `${resource?.name || "Resource"}: ${reservation.title}`,
    dates: `${toICSDate(reservation.start_time)}/${toICSDate(reservation.end_time)}`,
    details: [
      reservation.project_or_grant ? `Project/Grant: ${reservation.project_or_grant}` : "",
      reservation.notes || "",
    ]
      .filter(Boolean)
      .join("\n"),
    location: resource?.location || "",
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function escapeCSVCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function downloadCSV(filename, headers, rows) {
  const csvLines = [
    headers.map(escapeCSVCell).join(","),
    ...rows.map((row) => row.map(escapeCSVCell).join(",")),
  ];
  // UTF-8 BOM ensures Microsoft Excel on Windows displays Chinese/special characters cleanly
  const blob = new Blob(["\uFEFF" + csvLines.join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function sanitizeHexColor(value, fallback = "#0f766e") {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? value : fallback;
}

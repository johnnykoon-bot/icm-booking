// ICM Resource & Equipment Scheduler — Pure Rules, Fee Calculator, Date Helpers, Calendar & CSV Export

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
  const d =
    typeof dateInput === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)
      ? parseYMD(dateInput)
      : new Date(dateInput);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

// ISO weekday in HKT: 1=Mon .. 7=Sun
export function getISODayOfWeek(isoOrYmd) {
  const isoStr = /^\d{4}-\d{2}-\d{2}$/.test(String(isoOrYmd))
    ? `${isoOrYmd}T12:00:00+08:00`
    : isoOrYmd;
  const d = new Date(isoStr);
  const short = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Hong_Kong",
    weekday: "short",
  }).format(d);
  const map = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return map[short] || 1;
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

export function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

// ============================================================================
// Schedule Availability & 3-Tier Billing Helpers
// ============================================================================

export function formatScheduleHours(resource) {
  if (!resource) return "—";
  const days = Array.isArray(resource.available_days) && resource.available_days.length > 0
    ? [...resource.available_days].sort((a, b) => a - b)
    : [1, 2, 3, 4, 5, 6];
  const dayNames = { 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat", 7: "Sun" };
  let dayLabel = "";
  if (days.join(",") === "1,2,3,4,5,6") dayLabel = "Mon–Sat";
  else if (days.join(",") === "1,2,3,4,5") dayLabel = "Mon–Fri";
  else if (days.join(",") === "1,2,3,4,5,6,7") dayLabel = "Daily";
  else dayLabel = days.map((d) => dayNames[d] || d).join(", ");
  return `${dayLabel} ${resource.open_time || "08:00"}–${resource.close_time || "23:00"}`;
}

export function isResourceOpenOnDay(resource, ymd) {
  const days = Array.isArray(resource?.available_days) && resource.available_days.length > 0
    ? resource.available_days.map(Number)
    : [1, 2, 3, 4, 5, 6];
  const isoDay = getISODayOfWeek(ymd);
  return days.includes(isoDay);
}

export function getRateForTier(resource, billingTier = "icm_pi") {
  if (!resource || billingTier === "icm_staff") return 0;
  if (billingTier === "non_icm_pi") return Number(resource.rate_non_icm_pi || 0);
  if (billingTier === "external") return Number(resource.rate_external || 0);
  return Number(resource.rate_icm_pi || 0);
}

export function getBillingTierLabel(tier) {
  const map = {
    icm_staff: "ICM Staff",
    icm_pi: "ICM PI",
    non_icm_pi: "Non-ICM PI",
    external: "External",
  };
  return map[tier] || "ICM PI";
}

export function getBillingUnitShort(unit) {
  const map = {
    "per hour": "/hr",
    "per run": "/run",
    "per miniplate": "/miniplate",
    "per disc": "/disc",
    "per block": "/block",
    "per day": "/day",
    free: "Free",
  };
  return map[unit] || "";
}

export function isUnitQuantityBased(resource) {
  const u = resource?.billing_unit || "per hour";
  return ["per block", "per miniplate", "per disc", "per run", "per day"].includes(u);
}

export function getUnitLabelPlural(unit) {
  const map = {
    "per block": "Blocks",
    "per miniplate": "Miniplates",
    "per disc": "Diagnostic Discs",
    "per run": "Runs",
    "per day": "Days",
  };
  return map[unit] || "Units";
}

export function getEffectiveBillingUnit(resource) {
  const unit = resource?.billing_unit || "per hour";
  const hasNonZeroRate =
    Number(resource?.rate_icm_pi || 0) > 0 ||
    Number(resource?.rate_non_icm_pi || 0) > 0 ||
    Number(resource?.rate_external || 0) > 0;
  if (unit === "free" && hasNonZeroRate) return "per hour";
  return unit;
}

export function formatFeeSummary(resource) {
  if (!resource) return "—";
  const unit = getEffectiveBillingUnit(resource);
  const r1 = Number(resource.rate_icm_pi || 0);
  const r2 = Number(resource.rate_non_icm_pi || 0);
  const r3 = Number(resource.rate_external || 0);
  if (unit === "free" || (r1 === 0 && r2 === 0 && r3 === 0)) {
    return "Free of charge";
  }
  const suffix = getBillingUnitShort(unit);
  if (r1 === r2 && r2 === r3) {
    return `HK$${r1} ${suffix}`;
  }
  return `ICM-PI HK$${r1} · Non-ICM HK$${r2} · Ext HK$${r3} ${suffix}`;
}

export function calculateEstimatedFee({
  resource,
  startTime,
  endTime,
  billingTier = "icm_pi",
  unitsCount = 1,
}) {
  if (!resource) return { amount: 0, rate: 0, billableUnits: 0, unitLabel: "hr", explanation: "No resource selected" };
  const unit = getEffectiveBillingUnit(resource);
  const rate = getRateForTier(resource, billingTier);
  if (unit === "free" || billingTier === "icm_staff" || rate === 0) {
    return {
      amount: 0,
      rate,
      billableUnits: 0,
      unitLabel: unit,
      explanation: billingTier === "icm_staff" ? "ICM internal staff rate (HK$0)" : "No charge",
    };
  }

  if (unit === "per hour") {
    const rawHours = diffHours(startTime, endTime);
    const billableHours = resource.round_up_hour ? Math.ceil(rawHours) : roundHours(rawHours);
    const amount = roundMoney(billableHours * rate);
    return {
      amount,
      rate,
      billableUnits: billableHours,
      unitLabel: "hr",
      explanation: resource.round_up_hour && billableHours !== roundHours(rawHours)
        ? `${roundHours(rawHours)} h rounded up to ${billableHours} h × HK$${rate}/hr`
        : `${billableHours} h × HK$${rate}/hr`,
    };
  }

  const minU = Math.max(1, Number(resource.min_units || 1));
  const rawU = Math.max(1, Math.round(Number(unitsCount || 1)));
  const effectiveU = Math.max(rawU, minU);
  const amount = roundMoney(effectiveU * rate);
  return {
    amount,
    rate,
    billableUnits: effectiveU,
    unitLabel: unit.replace(/^per\s+/, ""),
    explanation: effectiveU > rawU
      ? `${effectiveU} (min ${minU}) × HK$${rate} ${unit}`
      : `${effectiveU} × HK$${rate} ${unit}`,
  };
}

// ============================================================================
// Usage Computation (Weekly & Daily)
// ============================================================================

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

export function computeDailyUsage({
  userId,
  resourceId,
  dayRefIso,
  existingReservations,
  excludeReservationId = null,
}) {
  const dayYMD = formatHKTDateYMD(dayRefIso);
  const dayStartMs = new Date(`${dayYMD}T00:00:00+08:00`).getTime();
  const dayEndMs = new Date(`${addDays(dayYMD, 1)}T00:00:00+08:00`).getTime();

  let resourceHours = 0;
  let bookingCount = 0;

  for (const r of existingReservations || []) {
    if (r.status !== "confirmed" || r.booking_type !== "reservation") continue;
    if (r.user_id !== userId) continue;
    if (resourceId && r.resource_id !== resourceId) continue;
    if (excludeReservationId && r.id === excludeReservationId) continue;
    const sMs = new Date(r.start_time).getTime();
    if (sMs >= dayStartMs && sMs < dayEndMs) {
      resourceHours += diffHours(r.start_time, r.end_time);
      bookingCount += 1;
    }
  }

  return {
    dayYMD,
    resourceHours: roundHours(resourceHours),
    bookingCount,
  };
}

export function isAccountExpired(profile, now = new Date()) {
  const validUntil = profile?.valid_until ? String(profile.valid_until).slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) return false;
  return validUntil < formatHKTDateYMD(now.toISOString());
}

export function getEffectiveApprovalStatus(profile, now = new Date()) {
  if (!profile) return "pending";
  if (profile.approval_status === "approved" && isAccountExpired(profile, now)) {
    return "suspended";
  }
  return profile.approval_status || "pending";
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

  if (!isAdminOverride && isAccountExpired(userProfile, now)) {
    addCheck(
      "approval",
      "Account validity",
      false,
      `Your account validity expired on ${String(userProfile.valid_until).slice(0, 10)}. Please contact an administrator to renew.`
    );
  } else if (!isAdminOverride && userProfile.approval_status !== "approved") {
    addCheck(
      "approval",
      "Account approved",
      false,
      userProfile.approval_status === "suspended"
        ? "Your account is suspended. Please contact an administrator to restore access."
        : "Your account is pending administrator approval before booking."
    );
  } else {
    checks.push({ id: "approval", label: "Account approved", passed: true, detail: "" });
  }

  const startMs = new Date(draft.start_time).getTime();
  const endMs = new Date(draft.end_time).getTime();
  const durationMins =
    Number.isNaN(startMs) || Number.isNaN(endMs) ? 0 : Math.round((endMs - startMs) / 60000);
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

  const dailyUsage = !Number.isNaN(startMs)
    ? computeDailyUsage({
        userId: targetUserId,
        resourceId: resource.id,
        dayRefIso: draft.start_time,
        existingReservations,
        excludeReservationId: draft.id || null,
      })
    : { dayYMD: "", resourceHours: 0, bookingCount: 0 };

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
        "Resource authorization",
        hasPerm,
        hasPerm
          ? "Authorized user"
          : `Permission / authorization required to book ${resource.name}.`
      );
    } else {
      checks.push({
        id: "permission",
        label: "Resource authorization",
        passed: true,
        detail: "Open access",
      });
    }

    // Operating days & hours check
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
      const startDayYMD = formatHKTDateYMD(draft.start_time);
      const endDayYMD = formatHKTDateYMD(draft.end_time);
      const openOk = isResourceOpenOnDay(resource, startDayYMD);
      if (!openOk) {
        addCheck(
          "schedule_hours",
          "Operating schedule",
          false,
          `Closed on this day. Schedule: ${formatScheduleHours(resource)}.`
        );
      } else if (startDayYMD === endDayYMD) {
        const sMin = timeStringToMinutes(formatTimeHHMM(draft.start_time));
        const eMin = timeStringToMinutes(formatTimeHHMM(draft.end_time));
        const openMin = timeStringToMinutes(resource.open_time || "08:00");
        const closeMin = timeStringToMinutes(resource.close_time || "23:00");
        const inHours = sMin >= openMin && eMin <= closeMin;
        addCheck(
          "schedule_hours",
          "Operating hours",
          inHours,
          inHours
            ? formatScheduleHours(resource)
            : `Outside operating hours (${formatScheduleHours(resource)}).`
        );
      } else {
        checks.push({
          id: "schedule_hours",
          label: "Operating hours",
          passed: true,
          detail: "Multi-day booking",
        });
      }
    }

    // Past grace period (15 min)
    const graceMs = now.getTime() - 15 * 60 * 1000;
    const isEditingUnchangedStart =
      draft.id &&
      draft.original_start_time &&
      new Date(draft.original_start_time).getTime() === startMs;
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

    // Daily hour quota
    if (resource.daily_quota_hours !== null && resource.daily_quota_hours !== undefined && resource.daily_quota_hours !== "") {
      const dCap = Number(resource.daily_quota_hours);
      const projected = roundHours(dailyUsage.resourceHours + durationHrs);
      const ok = projected <= dCap;
      addCheck(
        "daily_quota",
        "Daily hour quota",
        ok,
        ok
          ? `${projected} / ${dCap} h today`
          : `Daily limit exceeded (${projected} h > ${dCap} h/day limit).`
      );
    }

    // Max bookings per day
    if (resource.max_bookings_per_day !== null && resource.max_bookings_per_day !== undefined && resource.max_bookings_per_day !== "") {
      const maxCount = Number(resource.max_bookings_per_day);
      const projectedCount = dailyUsage.bookingCount + 1;
      const ok = projectedCount <= maxCount;
      addCheck(
        "daily_count",
        "Daily booking limit",
        ok,
        ok
          ? `${projectedCount} / ${maxCount} today`
          : `Maximum ${maxCount} booking${maxCount > 1 ? "s" : ""} per day allowed.`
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
      dailyUsedHours: dailyUsage.resourceHours,
      dailyBookingCount: dailyUsage.bookingCount,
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
  const extra = reservation.extra_details || {};
  const extraLine =
    extra.participants || extra.computer_setup || extra.provide_tea
      ? `Room Setup: ${[
          extra.participants ? `${extra.participants} participants` : "",
          extra.computer_setup ? "Computer setup" : "",
          extra.provide_tea ? "Tea service" : "",
        ]
          .filter(Boolean)
          .join(", ")}`
      : "";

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
        reservation.estimated_fee_hkd ? `Est. Fee: HK$${reservation.estimated_fee_hkd}` : "",
        extraLine,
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
      reservation.estimated_fee_hkd ? `Est. Fee: HK$${reservation.estimated_fee_hkd}` : "",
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

export function safeImageUrl(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  if (s.startsWith("./") || s.startsWith("https://") || s.startsWith("http://")) return s;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(s)) return s;
  return "";
}

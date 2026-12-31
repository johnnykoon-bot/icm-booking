// ICM Resource & Equipment Scheduler — Configuration
// Connected to your live Supabase project (icm-booking).
// Note: sb_publishable_... keys are safe for public browsers; all security is enforced
// by PostgreSQL Row Level Security and triggers in supabase/schema.sql.

export const APP_CONFIG = {
  SUPABASE_URL: "https://wpvslxnbejuqnejcfmcx.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_YaCXvDDGrWCF2wieKwjJ6w_CUtyFw4k",

  // Cloudflare Turnstile public site key (bot protection on Sign In / Register / Reset)
  TURNSTILE_SITE_KEY: "0x4AAAAAAHLE48NrO7g0DNut",

  // Branding defaults (overridden by system_settings row once loaded)
  ORG_NAME: "ICM Resource & Equipment Scheduler",
  ORG_SUBTITLE: "Institute of Chinese Medicine — Shared Instruments, Facilities & Rooms",

  // Schedule grid configuration (HKT, matches Mon–Sat 08:00–23:00 schedule)
  TIMEZONE: "Asia/Hong_Kong",
  DEFAULT_OPEN_HOUR: 8,
  DEFAULT_CLOSE_HOUR: 23,
  SLOT_MINUTES: 30,

  // Local Demo Mode storage key (unused when Supabase credentials above are set)
  DEMO_STORAGE_KEY: "icm_booking_demo_v2",
};

// Ordered 6 color-coded ICM equipment & facility categories
export const RESOURCE_CATEGORIES = [
  { key: "Flow Cytometry & Bioanalysis", color: "#0284c7", shortLabel: "Bioanalysis" },
  { key: "Microscopy & Imaging", color: "#7c3aed", shortLabel: "Imaging" },
  { key: "Histology Suite", color: "#d97706", shortLabel: "Histology" },
  { key: "Biological Safety Cabinets", color: "#1d4ed8", shortLabel: "BSC" },
  { key: "Analytical & Phytochemistry", color: "#0f766e", shortLabel: "Analytical" },
  { key: "Rooms & Core Services", color: "#ea580c", shortLabel: "Rooms & Services" },
];

// 4 Billing Tiers matching ICM charging policy
export const USER_TIERS = [
  { key: "icm_staff", label: "ICM Staff (Internal, HK$0)" },
  { key: "icm_pi", label: "ICM PI" },
  { key: "non_icm_pi", label: "Non-ICM PI (CUHK)" },
  { key: "external", label: "External / Non-CUHK" },
];

export const BILLING_UNITS = [
  { key: "per hour", label: "Per hour" },
  { key: "per run", label: "Per run" },
  { key: "per miniplate", label: "Per miniplate" },
  { key: "per disc", label: "Per disc" },
  { key: "per block", label: "Per block" },
  { key: "per day", label: "Per day" },
  { key: "free", label: "No charge" },
];

// ICM Resource & Equipment Scheduler — Configuration
// Connected to your live Supabase project (icm-booking).
// Note: sb_publishable_... keys are safe for public browsers; all security is enforced
// by PostgreSQL Row Level Security and triggers in supabase/schema.sql.

export const APP_CONFIG = {
  SUPABASE_URL: "https://wpvslxnbejuqnejcfmcx.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_YaCXvDDGrWCF2wieKwjJ6w_CUtyFw4k",

  // Branding defaults (overridden by system_settings row once loaded)
  ORG_NAME: "ICM Resource & Equipment Scheduler",
  ORG_SUBTITLE: "Institute of Chinese Medicine — Lab Instruments & Shared Rooms",

  // Schedule grid configuration
  TIMEZONE: "Asia/Hong_Kong",
  DEFAULT_OPEN_HOUR: 8,
  DEFAULT_CLOSE_HOUR: 22,
  SLOT_MINUTES: 30,

  // Local Demo Mode storage key (unused when Supabase credentials above are set)
  DEMO_STORAGE_KEY: "icm_booking_demo_v1",
};

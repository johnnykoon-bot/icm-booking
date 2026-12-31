-- ============================================================================
-- ICM Resource & Equipment Scheduler — Supabase PostgreSQL Schema
-- Zero-cost replacement for Booked Scheduler hosted on GitHub Pages + Supabase
-- Run this entire script in the Supabase SQL Editor (idempotent / safe to rerun).
-- ============================================================================

-- Required extensions
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

-- ============================================================================
-- 1. TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text UNIQUE NOT NULL,
  full_name text NOT NULL,
  pi_or_group text NOT NULL DEFAULT '',
  department_or_role text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  approval_status text NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'suspended')),
  valid_until date,
  weekly_quota_hours_override numeric(5,2),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('instrument', 'room')),
  sub_group text NOT NULL DEFAULT 'General',
  location text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '#0f766e',
  requires_permission boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'out_of_service')),
  min_duration_mins integer NOT NULL DEFAULT 30 CHECK (min_duration_mins > 0),
  max_duration_mins integer NOT NULL DEFAULT 240 CHECK (max_duration_mins >= min_duration_mins),
  max_advance_days integer NOT NULL DEFAULT 14 CHECK (max_advance_days >= 1),
  weekly_quota_hours numeric(5,2),
  open_time text NOT NULL DEFAULT '08:00',
  close_time text NOT NULL DEFAULT '22:00',
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.resource_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES public.resources(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (resource_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES public.resources(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  booking_type text NOT NULL DEFAULT 'reservation' CHECK (booking_type IN ('reservation', 'maintenance')),
  title text NOT NULL,
  project_or_grant text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  start_time timestamptz NOT NULL,
  end_time timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
  reminder_sent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reservations_valid_time_range CHECK (end_time > start_time)
);

-- Database-level overlap prevention for confirmed bookings & maintenance blocks
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'reservations_no_overlap'
      AND conrelid = 'public.reservations'::regclass
  ) THEN
    ALTER TABLE public.reservations
      ADD CONSTRAINT reservations_no_overlap
      EXCLUDE USING gist (
        resource_id WITH =,
        tstzrange(start_time, end_time, '[)') WITH &&
      )
      WHERE (status = 'confirmed');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_reservations_resource_time
  ON public.reservations (resource_id, start_time, end_time)
  WHERE status = 'confirmed';

CREATE INDEX IF NOT EXISTS idx_reservations_user_time
  ON public.reservations (user_id, start_time DESC);

CREATE INDEX IF NOT EXISTS idx_reservations_reminder_due
  ON public.reservations (start_time)
  WHERE status = 'confirmed' AND booking_type = 'reservation' AND reminder_sent = false;

CREATE TABLE IF NOT EXISTS public.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  body text NOT NULL,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'urgent')),
  pinned boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.system_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  org_name text NOT NULL DEFAULT 'ICM Resource & Equipment Scheduler',
  org_subtitle text NOT NULL DEFAULT 'Institute of Chinese Medicine — Lab Instruments & Shared Rooms',
  allowed_email_domains text[] NOT NULL DEFAULT '{}',
  global_weekly_quota_hours numeric(5,2) DEFAULT 20.0,
  require_admin_approval boolean NOT NULL DEFAULT true,
  allow_public_schedule_view boolean NOT NULL DEFAULT true,
  email_notifications_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. HELPER FUNCTIONS (Private non-exposed schema, SECURITY DEFINER)
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated, anon;

DROP FUNCTION IF EXISTS public.is_admin();
DROP FUNCTION IF EXISTS public.is_approved_user();
DROP FUNCTION IF EXISTS public.public_schedule_enabled();

CREATE OR REPLACE FUNCTION private.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = (select auth.uid())
      AND role = 'admin'
      AND approval_status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION private.is_approved_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = (select auth.uid())
      AND approval_status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION private.public_schedule_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT allow_public_schedule_view FROM public.system_settings WHERE id = 1),
    true
  );
$$;

-- ============================================================================
-- 3. TRIGGERS (User Bootstrap, Profile Protection, Booking Rule Enforcement)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_has_profiles boolean;
  v_settings public.system_settings%ROWTYPE;
  v_email_domain text;
  v_role text := 'user';
  v_status text := 'pending';
  v_meta jsonb := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb);
BEGIN
  SELECT * INTO v_settings FROM public.system_settings WHERE id = 1;

  -- Check allowed email domains if configured
  IF v_settings.id IS NOT NULL
     AND array_length(v_settings.allowed_email_domains, 1) IS NOT NULL THEN
    v_email_domain := lower(split_part(COALESCE(NEW.email, ''), '@', 2));
    IF NOT EXISTS (
      SELECT 1
      FROM unnest(v_settings.allowed_email_domains) AS d
      WHERE lower(btrim(d)) = v_email_domain
    ) THEN
      RAISE EXCEPTION 'Email domain "%" is not authorized for registration.', v_email_domain;
    END IF;
  END IF;

  -- Automatically promote the very first registered user to approved Admin
  SELECT EXISTS (SELECT 1 FROM public.profiles) INTO v_has_profiles;
  IF NOT v_has_profiles THEN
    v_role := 'admin';
    v_status := 'approved';
  ELSE
    v_role := 'user';
    IF COALESCE(v_settings.require_admin_approval, true) THEN
      v_status := 'pending';
    ELSE
      v_status := 'approved';
    END IF;
  END IF;

  INSERT INTO public.profiles (
    id,
    email,
    full_name,
    pi_or_group,
    department_or_role,
    phone,
    role,
    approval_status
  ) VALUES (
    NEW.id,
    lower(COALESCE(NEW.email, '')),
    COALESCE(NULLIF(btrim(v_meta->>'full_name'), ''), split_part(COALESCE(NEW.email, 'User'), '@', 1)),
    COALESCE(btrim(v_meta->>'pi_or_group'), ''),
    COALESCE(btrim(v_meta->>'department_or_role'), ''),
    COALESCE(btrim(v_meta->>'phone'), ''),
    v_role,
    v_status
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Prevent non-admin users from escalating role, approval_status, or quota override
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (select auth.uid()) IS NOT NULL AND NOT private.is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Only administrators can change user roles.';
    END IF;
    IF NEW.approval_status IS DISTINCT FROM OLD.approval_status THEN
      RAISE EXCEPTION 'Only administrators can change account approval status.';
    END IF;
    IF NEW.weekly_quota_hours_override IS DISTINCT FROM OLD.weekly_quota_hours_override THEN
      RAISE EXCEPTION 'Only administrators can modify weekly quota overrides.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_privileged_fields ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileged_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileged_fields();

-- Enforce reservation policies server-side (Asia/Hong_Kong ISO weeks)
CREATE OR REPLACE FUNCTION public.validate_reservation_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_resource public.resources%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_settings public.system_settings%ROWTYPE;
  v_duration_mins numeric;
  v_duration_hrs numeric;
  v_week_start timestamptz;
  v_week_end timestamptz;
  v_resource_used_hrs numeric;
  v_global_used_hrs numeric;
  v_effective_resource_quota numeric;
  v_is_admin boolean;
BEGIN
  NEW.updated_at := now();

  IF NEW.status = 'cancelled' THEN
    RETURN NEW;
  END IF;

  IF NEW.end_time <= NEW.start_time THEN
    RAISE EXCEPTION 'End time must be after start time.';
  END IF;

  -- Allow service role (no auth.uid()) or admins to bypass policy rules
  -- (overlap constraint and end_time > start_time are still enforced by Postgres)
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_is_admin := private.is_admin();
  IF v_is_admin THEN
    RETURN NEW;
  END IF;

  -- Non-admin checks
  IF NEW.booking_type <> 'reservation' THEN
    RAISE EXCEPTION 'Only administrators can create maintenance blocks.';
  END IF;

  IF NEW.user_id <> auth.uid() THEN
    RAISE EXCEPTION 'You can only create or modify bookings for your own account.';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid();
  IF v_profile.id IS NULL OR v_profile.approval_status <> 'approved' THEN
    RAISE EXCEPTION 'Your account must be approved by an administrator before booking.';
  END IF;

  SELECT * INTO v_resource FROM public.resources WHERE id = NEW.resource_id;
  IF v_resource.id IS NULL THEN
    RAISE EXCEPTION 'Selected resource does not exist.';
  END IF;

  IF v_resource.status <> 'available' THEN
    RAISE EXCEPTION 'This resource is currently out of service.';
  END IF;

  IF v_resource.requires_permission THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.resource_permissions
      WHERE resource_id = NEW.resource_id
        AND user_id = NEW.user_id
    ) THEN
      RAISE EXCEPTION 'You are not authorized to book "%". Please request training/access from an admin.', v_resource.name;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.start_time IS DISTINCT FROM OLD.start_time) THEN
    IF NEW.start_time < (now() - interval '15 minutes') THEN
      RAISE EXCEPTION 'Cannot schedule a reservation in the past.';
    END IF;
  END IF;

  v_duration_mins := EXTRACT(EPOCH FROM (NEW.end_time - NEW.start_time)) / 60.0;
  v_duration_hrs := v_duration_mins / 60.0;

  IF v_duration_mins < v_resource.min_duration_mins THEN
    RAISE EXCEPTION 'Minimum booking duration for "%" is % minutes.', v_resource.name, v_resource.min_duration_mins;
  END IF;

  IF v_duration_mins > v_resource.max_duration_mins THEN
    RAISE EXCEPTION 'Maximum booking duration for "%" is % minutes.', v_resource.name, v_resource.max_duration_mins;
  END IF;

  IF NEW.start_time > (now() + make_interval(days => v_resource.max_advance_days)) THEN
    RAISE EXCEPTION 'You can only book "%" up to % days in advance.', v_resource.name, v_resource.max_advance_days;
  END IF;

  -- Compute ISO week boundaries in Asia/Hong_Kong timezone
  v_week_start := date_trunc('week', NEW.start_time AT TIME ZONE 'Asia/Hong_Kong') AT TIME ZONE 'Asia/Hong_Kong';
  v_week_end := v_week_start + interval '7 days';

  -- Per-resource weekly quota (profile override takes precedence if set)
  v_effective_resource_quota := COALESCE(v_profile.weekly_quota_hours_override, v_resource.weekly_quota_hours);
  IF v_effective_resource_quota IS NOT NULL THEN
    SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (end_time - start_time)) / 3600.0), 0)
      INTO v_resource_used_hrs
      FROM public.reservations
     WHERE user_id = NEW.user_id
       AND resource_id = NEW.resource_id
       AND status = 'confirmed'
       AND booking_type = 'reservation'
       AND id IS DISTINCT FROM NEW.id
       AND start_time >= v_week_start
       AND start_time < v_week_end;

    IF (v_resource_used_hrs + v_duration_hrs) > v_effective_resource_quota THEN
      RAISE EXCEPTION 'Weekly quota exceeded for "%" (used %h + %h > %h limit).',
        v_resource.name,
        round(v_resource_used_hrs, 2),
        round(v_duration_hrs, 2),
        v_effective_resource_quota;
    END IF;
  END IF;

  -- Global weekly quota across all resources
  SELECT * INTO v_settings FROM public.system_settings WHERE id = 1;
  IF v_settings.global_weekly_quota_hours IS NOT NULL THEN
    SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (end_time - start_time)) / 3600.0), 0)
      INTO v_global_used_hrs
      FROM public.reservations
     WHERE user_id = NEW.user_id
       AND status = 'confirmed'
       AND booking_type = 'reservation'
       AND id IS DISTINCT FROM NEW.id
       AND start_time >= v_week_start
       AND start_time < v_week_end;

    IF (v_global_used_hrs + v_duration_hrs) > v_settings.global_weekly_quota_hours THEN
      RAISE EXCEPTION 'Global weekly quota exceeded (used %h + %h > %h limit).',
        round(v_global_used_hrs, 2),
        round(v_duration_hrs, 2),
        v_settings.global_weekly_quota_hours;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_reservation_rules ON public.reservations;
CREATE TRIGGER trg_validate_reservation_rules
  BEFORE INSERT OR UPDATE ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.validate_reservation_rules();

-- Restrict trigger functions from being invoked directly via the Data API RPC endpoint
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_profile_privileged_fields() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.validate_reservation_rules() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. ROW LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resource_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;

-- system_settings
DROP POLICY IF EXISTS "system_settings_select" ON public.system_settings;
DROP POLICY IF EXISTS "system_settings_select_authenticated" ON public.system_settings;
DROP POLICY IF EXISTS "system_settings_select_anon" ON public.system_settings;
CREATE POLICY "system_settings_select_authenticated" ON public.system_settings
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "system_settings_select_anon" ON public.system_settings
  FOR SELECT TO anon USING (allow_public_schedule_view = true);

DROP POLICY IF EXISTS "system_settings_admin_all" ON public.system_settings;
DROP POLICY IF EXISTS "system_settings_admin_insert" ON public.system_settings;
DROP POLICY IF EXISTS "system_settings_admin_update" ON public.system_settings;
DROP POLICY IF EXISTS "system_settings_admin_delete" ON public.system_settings;
CREATE POLICY "system_settings_admin_insert" ON public.system_settings
  FOR INSERT TO authenticated WITH CHECK (private.is_admin());
CREATE POLICY "system_settings_admin_update" ON public.system_settings
  FOR UPDATE TO authenticated USING (private.is_admin()) WITH CHECK (private.is_admin());
CREATE POLICY "system_settings_admin_delete" ON public.system_settings
  FOR DELETE TO authenticated USING (private.is_admin());

-- resources
DROP POLICY IF EXISTS "resources_select" ON public.resources;
DROP POLICY IF EXISTS "resources_select_authenticated" ON public.resources;
DROP POLICY IF EXISTS "resources_select_anon" ON public.resources;
CREATE POLICY "resources_select_authenticated" ON public.resources
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "resources_select_anon" ON public.resources
  FOR SELECT TO anon USING (private.public_schedule_enabled());

DROP POLICY IF EXISTS "resources_admin_insert" ON public.resources;
CREATE POLICY "resources_admin_insert" ON public.resources
  FOR INSERT TO authenticated WITH CHECK (private.is_admin());

DROP POLICY IF EXISTS "resources_admin_update" ON public.resources;
CREATE POLICY "resources_admin_update" ON public.resources
  FOR UPDATE TO authenticated USING (private.is_admin()) WITH CHECK (private.is_admin());

DROP POLICY IF EXISTS "resources_admin_delete" ON public.resources;
CREATE POLICY "resources_admin_delete" ON public.resources
  FOR DELETE TO authenticated USING (private.is_admin());

-- announcements
DROP POLICY IF EXISTS "announcements_select" ON public.announcements;
DROP POLICY IF EXISTS "announcements_select_authenticated" ON public.announcements;
DROP POLICY IF EXISTS "announcements_select_anon" ON public.announcements;
CREATE POLICY "announcements_select_authenticated" ON public.announcements
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "announcements_select_anon" ON public.announcements
  FOR SELECT TO anon USING (private.public_schedule_enabled());

DROP POLICY IF EXISTS "announcements_admin_insert" ON public.announcements;
CREATE POLICY "announcements_admin_insert" ON public.announcements
  FOR INSERT TO authenticated WITH CHECK (private.is_admin());

DROP POLICY IF EXISTS "announcements_admin_update" ON public.announcements;
CREATE POLICY "announcements_admin_update" ON public.announcements
  FOR UPDATE TO authenticated USING (private.is_admin()) WITH CHECK (private.is_admin());

DROP POLICY IF EXISTS "announcements_admin_delete" ON public.announcements;
CREATE POLICY "announcements_admin_delete" ON public.announcements
  FOR DELETE TO authenticated USING (private.is_admin());

-- profiles
DROP POLICY IF EXISTS "profiles_select_authenticated" ON public.profiles;
CREATE POLICY "profiles_select_authenticated" ON public.profiles
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "profiles_update_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_update_own_or_admin" ON public.profiles
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = id OR private.is_admin())
  WITH CHECK ((select auth.uid()) = id OR private.is_admin());

DROP POLICY IF EXISTS "profiles_delete_admin" ON public.profiles;
CREATE POLICY "profiles_delete_admin" ON public.profiles
  FOR DELETE TO authenticated USING (private.is_admin());

-- resource_permissions
DROP POLICY IF EXISTS "resource_permissions_select_authenticated" ON public.resource_permissions;
CREATE POLICY "resource_permissions_select_authenticated" ON public.resource_permissions
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "resource_permissions_admin_insert" ON public.resource_permissions;
CREATE POLICY "resource_permissions_admin_insert" ON public.resource_permissions
  FOR INSERT TO authenticated WITH CHECK (private.is_admin());

DROP POLICY IF EXISTS "resource_permissions_admin_update" ON public.resource_permissions;
CREATE POLICY "resource_permissions_admin_update" ON public.resource_permissions
  FOR UPDATE TO authenticated USING (private.is_admin()) WITH CHECK (private.is_admin());

DROP POLICY IF EXISTS "resource_permissions_admin_delete" ON public.resource_permissions;
CREATE POLICY "resource_permissions_admin_delete" ON public.resource_permissions
  FOR DELETE TO authenticated USING (private.is_admin());

-- reservations
DROP POLICY IF EXISTS "reservations_select" ON public.reservations;
DROP POLICY IF EXISTS "reservations_select_authenticated" ON public.reservations;
DROP POLICY IF EXISTS "reservations_select_anon" ON public.reservations;
CREATE POLICY "reservations_select_authenticated" ON public.reservations
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "reservations_select_anon" ON public.reservations
  FOR SELECT TO anon USING (private.public_schedule_enabled());

DROP POLICY IF EXISTS "reservations_insert" ON public.reservations;
CREATE POLICY "reservations_insert" ON public.reservations
  FOR INSERT TO authenticated WITH CHECK (
    private.is_admin()
    OR (private.is_approved_user() AND user_id = (select auth.uid()))
  );

DROP POLICY IF EXISTS "reservations_update" ON public.reservations;
CREATE POLICY "reservations_update" ON public.reservations
  FOR UPDATE TO authenticated
  USING (
    private.is_admin()
    OR (private.is_approved_user() AND user_id = (select auth.uid()))
  )
  WITH CHECK (
    private.is_admin()
    OR (private.is_approved_user() AND user_id = (select auth.uid()))
  );

DROP POLICY IF EXISTS "reservations_delete_admin" ON public.reservations;
CREATE POLICY "reservations_delete_admin" ON public.reservations
  FOR DELETE TO authenticated USING (private.is_admin());

-- Explicit Data API grants (RLS still governs row-level access)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON public.system_settings, public.resources, public.announcements, public.reservations TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles, public.resources, public.resource_permissions, public.reservations, public.announcements, public.system_settings TO authenticated;

-- ============================================================================
-- 5. INITIAL SEED DATA (Idempotent)
-- ============================================================================

INSERT INTO public.system_settings (
  id,
  org_name,
  org_subtitle,
  allowed_email_domains,
  global_weekly_quota_hours,
  require_admin_approval,
  allow_public_schedule_view,
  email_notifications_enabled
) VALUES (
  1,
  'ICM Resource & Equipment Scheduler',
  'Institute of Chinese Medicine — Lab Instruments & Shared Rooms',
  '{}',
  20.0,
  true,
  true,
  false
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.resources (
  id, name, category, sub_group, location, description, color,
  requires_permission, status, min_duration_mins, max_duration_mins,
  max_advance_days, weekly_quota_hours, open_time, close_time, sort_order
) VALUES
  (
    '11111111-1111-4111-8111-111111111101',
    'Agilent 1290 UHPLC-DAD',
    'instrument',
    'Chromatography',
    'E204 Core Lab',
    'Ultra-high performance liquid chromatography system with diode-array detector. Flush column with 10% methanol before shutdown.',
    '#0f766e',
    true, 'available', 30, 360, 14, 12.0, '08:00', '22:00', 10
  ),
  (
    '11111111-1111-4111-8111-111111111102',
    'Agilent 6545 Q-TOF LC-MS/MS',
    'instrument',
    'Mass Spectrometry',
    'E206 MS Suite',
    'High-resolution quadrupole time-of-flight mass spectrometer. Certified users only; record sample ID and mobile phase in logbook.',
    '#0369a1',
    true, 'available', 60, 480, 14, 16.0, '08:00', '22:00', 20
  ),
  (
    '11111111-1111-4111-8111-111111111103',
    'Zeiss LSM 900 Confocal Microscope',
    'instrument',
    'Imaging',
    'E212 Dark Room',
    'Inverted confocal laser scanning microscope with 405/488/561/640 nm lasers. Clean oil immersion lenses after every session.',
    '#7c3aed',
    true, 'available', 30, 240, 14, 8.0, '08:00', '22:00', 30
  ),
  (
    '11111111-1111-4111-8111-111111111104',
    'QuantStudio 5 Real-Time qPCR',
    'instrument',
    'Molecular Biology',
    'E208 Bench 4',
    '96-well 0.2 mL real-time PCR system. Bring optical adhesive film and seal plates outside the instrument deck.',
    '#2563eb',
    false, 'available', 30, 180, 14, 10.0, '08:00', '22:00', 40
  ),
  (
    '11111111-1111-4111-8111-111111111105',
    'Beckman High-Speed Refrigerated Centrifuge',
    'instrument',
    'Sample Prep',
    'E202 Prep Area',
    'Balance rotor tubes within 0.1 g before spinning. Return rotors to cold room storage after use.',
    '#0d9488',
    false, 'available', 30, 120, 7, 8.0, '08:00', '22:00', 50
  ),
  (
    '11111111-1111-4111-8111-111111111106',
    'Labconco Freeze Dryer',
    'instrument',
    'Sample Prep',
    'E202 Prep Area',
    'Benchtop lyophilizer for herbal extracts and aqueous fractions. Defrost condenser promptly when complete.',
    '#0891b2',
    false, 'available', 60, 720, 14, 24.0, '08:00', '22:00', 60
  ),
  (
    '11111111-1111-4111-8111-111111111107',
    'ICM Seminar & Conference Room E301',
    'room',
    'Meeting Spaces',
    'E301 (3/F)',
    '24-seat seminar room equipped with 4K projector, Zoom video bar, and whiteboard. Restore chairs after meetings.',
    '#b45309',
    false, 'available', 30, 240, 30, 10.0, '08:00', '22:00', 70
  ),
  (
    '11111111-1111-4111-8111-111111111108',
    'Cell & Tissue Culture Suite B',
    'room',
    'Biosafety Suites',
    'E215 (2/F)',
    'Biosafety Level 2 culture suite with two BSC cabinets and CO2 incubators. UV-sterilize hood for 15 mins after work.',
    '#be123c',
    true, 'available', 30, 240, 14, 12.0, '08:00', '22:00', 80
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.announcements (id, title, body, severity, pinned, active)
VALUES
  (
    '22222222-2222-4222-8222-222222222201',
    'Welcome to the ICM Resource & Equipment Scheduler',
    'First-time users: please register with your institutional email and wait for admin approval before booking. Training certification is required for UHPLC, Q-TOF LC-MS/MS, Confocal Microscope, and Cell Culture Suite B.',
    'info',
    true,
    true
  ),
  (
    '22222222-2222-4222-8222-222222222202',
    'Scheduled Q-TOF Calibration & Column Flush',
    'Please leave maintenance blocks clear on the Agilent 6545 Q-TOF LC-MS/MS during quarterly calibration windows. Contact the core facility manager for urgent samples.',
    'warning',
    false,
    true
  )
ON CONFLICT (id) DO NOTHING;

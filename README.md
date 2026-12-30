# ICM Resource & Equipment Scheduler (GitHub Pages + Supabase)

A free (`$0/year`), zero-build replacement for Booked Scheduler (`icm.bookedscheduler.io`) tailored for shared **lab instruments & equipment** and **shared rooms**.

- **Hosting:** GitHub Pages (static HTML/CSS/ES Modules — no Node.js or build step needed)
- **Backend:** Supabase Free Tier (PostgreSQL + Auth + Row Level Security + database-level overlap prevention)
- **Automation:** GitHub Actions (Pages deploy, keep-alive ping so free Supabase never pauses, and optional email reminders)
- **Offline Preview:** Built-in **Local Demo Mode** (`localStorage`) so you can test every feature immediately before connecting Supabase

---

## Features Included

- **Schedule Grid:** Daily all-resource matrix (grouped by Lab Instruments & Shared Rooms, 30-min HKT slots, current-time indicator, clickable empty slots, maintenance blocks, 🔒 restricted icons) + Weekly single-resource calendar
- **Access & Approval Workflow:** User self-registration with admin approval queue, role-based access (`user` / `admin`), optional allowed email domains (e.g. `cuhk.edu.hk`), and per-instrument training certification permissions
- **Booking Policy Enforcement (Client + PostgreSQL Triggers):** Overlap prevention (`EXCLUDE USING gist`), min/max booking duration, advance-booking window, per-resource weekly hour quota, global weekly quota, and per-user quota overrides
- **My Bookings:** Weekly quota meter, upcoming vs. past/cancelled history, `.ics` download, Google Calendar link, Edit & Cancel
- **Resources Directory:** Searchable instrument & room cards with SOP notes, rules, hours, and authorization badges
- **Reports & CSV Export:** Utilization summaries by Instrument/Room and by PI/Research Group, detailed booking log, and Excel-ready UTF-8 CSV exports
- **Admin Console:** User approvals & permission checklists, instrument/room CRUD & out-of-service toggles, single/multi-day maintenance blocks, homepage announcements, and system settings
- **Optional Email Notifications:** Booking confirmations, cancellations, account approvals, and 2-hour reminders via Supabase Edge Function + Resend

---

## Quick Start (4 Steps)

### Step 1: Preview Locally Right Now (Demo Mode)
Double-click **`start-local-preview.bat`**, which starts a local server and opens `http://localhost:8080` in your browser.

*(Because ES modules require HTTP rather than opening `index.html` directly via `file://`, always use `start-local-preview.bat` when testing locally.)*

Use the **Local Demo Mode** ribbon at the top to switch between:
- **Dr. Raymond Wong (Admin)** — full Admin Console, maintenance blocks, approvals
- **Alice Chen (Researcher)** — certified for UHPLC & Cell Culture Suite B (locked out of Q-TOF & Confocal)
- **Marcus Ho (Q-TOF Certified)** — certified for Q-TOF & Confocal
- **Bob Lam (Pending Approval)** — shows how unapproved users appear in the Admin queue

---

### Step 2: Create a Free Supabase Database
1. Go to [https://supabase.com](https://supabase.com), sign in, and create a new **Free** project.
2. Open **SQL Editor → New Query**.
3. Copy the entire contents of **`supabase/schema.sql`** and click **Run**.
   - This creates all 6 tables (`profiles`, `resources`, `resource_permissions`, `reservations`, `announcements`, `system_settings`), RLS policies, overlap-prevention constraints, server-side quota/permission triggers, and starter ICM instruments/rooms.
4. Go to **Project Settings → API** and copy:
   - **Project URL** (e.g., `https://abcdefg.supabase.co`)
   - **anon public key**

---

### Step 3: Connect the Frontend (`js/config.js`)
Open **`js/config.js`** and paste your Supabase credentials:

```js
export const APP_CONFIG = {
  SUPABASE_URL: "https://your-project-id.supabase.co",
  SUPABASE_ANON_KEY: "your-anon-public-key",
  // ...
};
```

> **Note:** Leaving `SUPABASE_URL` or `SUPABASE_ANON_KEY` empty keeps the site in Local Demo Mode. Filling both automatically switches the app to your live Supabase database.

*(Security note: the `anon` key is designed to be public in browsers. All real security is enforced by PostgreSQL Row Level Security and triggers in `supabase/schema.sql`.)*

---

### Step 4: Publish Free on GitHub Pages
Because `git` is not required, you can publish straight from your browser:
1. Create a new repository on [https://github.com](https://github.com) (e.g., `icm-booking`).
2. Click **Add file → Upload files**, and drag-and-drop all files and folders **inside** `icm-booking/` (making sure `index.html`, `.nojekyll`, `css/`, `js/`, `supabase/`, and `.github/` are at the top level of the repo).
   - *Tip:* Make sure hidden folders like `.github/` and `.nojekyll` are included (in Windows File Explorer: **View → Show → Hidden items**).
3. Click **Commit changes** (to branch `main`).
4. Go to **Repository Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
5. Wait ~1 minute — your live site will appear at `https://<your-username>.github.io/<repo-name>/`.
6. Open your live site and click **Register** to create the very first account — the database trigger automatically promotes the first registered user to **Approved Admin**.

---

## Optional: Automated Keep-Alive & Email Reminders

Free Supabase projects pause after 7 days of inactivity. To keep yours awake automatically **and** send 2-hour reminder emails:

1. In your GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret**, and add:
   - `SUPABASE_URL` — your Supabase Project URL
   - `SUPABASE_ANON_KEY` — your Supabase `anon` key
   - `CRON_SECRET` — any long random secret string (only needed if enabling email reminders)
   The included workflow `.github/workflows/reminders-and-keepalive.yml` runs every 30 minutes and automatically skips unconfigured secrets.

2. To enable email confirmations, cancellations, approvals, and reminders:
   - Create a free account at [https://resend.com](https://resend.com) and generate an API key.
   - Deploy `supabase/functions/booking-notifications/index.ts` via the Supabase CLI:
     ```bash
     supabase functions deploy booking-notifications
     supabase secrets set RESEND_API_KEY=re_xxxxxxxxx
     supabase secrets set FROM_EMAIL="ICM Scheduler <bookings@yourdomain.edu.hk>"
     supabase secrets set CRON_SECRET=your-same-cron-secret
     ```
   - In the site's **Admin Console → System Settings**, enable **Enable email notifications (Edge Function)** and save.

---

## Project Structure

```text
icm-booking/
├── index.html                                    # Zero-build SPA shell
├── .nojekyll                                     # GitHub Pages static pass-through
├── start-local-preview.bat                       # Windows 1-click preview launcher (no Python/Node needed)
├── scripts/
│   └── local-server.ps1                          # Built-in PowerShell static HTTP server
├── README.md                                     # This guide
├── css/
│   └── styles.css                                # Institutional theme & responsive grid CSS
├── js/
│   ├── config.js                                 # Supabase URL/key & org settings
│   ├── seed-data.js                              # Pre-seeded ICM demo data
│   ├── rules.js                                  # Validation, quota, ICS & CSV helpers
│   ├── db.js                                     # Unified LocalDemo / Supabase adapters
│   └── app.js                                    # UI controller (all 5 views + modals)
├── supabase/
│   ├── schema.sql                                # Full PostgreSQL schema, triggers & RLS
│   └── functions/booking-notifications/index.ts  # Optional Resend email Edge Function
└── .github/workflows/
    ├── deploy-pages.yml                          # GitHub Pages deployment workflow
    └── reminders-and-keepalive.yml               # Keep-alive ping + reminder cron
```

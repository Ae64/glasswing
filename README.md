# Glasswing 🦋

A gentle day companion for one person, plus a **guide portal** for the person supporting them.

- **App** (`index.html`): today, sleep history, to-dos, routines and the 3-lives system.
- **Guide portal** (`admin.html`): see everything and add locked to-dos and routines. It's also the only place proof photos can be opened.

The site is static and hosted on GitHub Pages. Data lives in a free **Supabase** project (Postgres, login, storage and two small functions).

## Try it now (demo mode)

```
npm start        # http://localhost:8787   ·   portal: http://localhost:8787/admin.html
```

With no Supabase details in `public/config.js`, the app runs in **demo mode**. Any email and password work, and all data stays in that browser.

## What is stored where

| Data | Where |
|---|---|
| Theme, butterfly mode, name, motion setting, onboarding | **This device only** (localStorage) |
| To-dos, routines, check-offs, sleep, rest days, push subscription | Supabase, protected by row-level security |
| Proof photos | Supabase Storage, **encrypted on the phone** with the guide's public key before upload. The phone keeps no copy. |
| Guide's private photo key | **Only on the guide's device** (IndexedDB, as a key the page can use but not read back), plus a backup file protected by a passphrase |
| Webhook token | Only a SHA-256 hash is stored |

Someone who gets into the user's account sees no photos. They can't read the photo storage, and the files they could upload stay unreadable without your private key.

## Security model

- **Two accounts only.** Sign-ups are turned off, and each account has a role in `profiles`.
- **The guide needs a second step.** The portal requires an authenticator-app code (TOTP). The database only treats a session as admin when that code was verified in the session (`aal2`), so a stolen password alone gets nothing.
- **Locks are enforced in the database,** not just hidden in the UI. Triggers stop the user from editing, deleting, pausing or snoozing anything the guide created, and from un-ticking a guide routine. Items that need a photo can't be completed without one.
- **Content-Security-Policy:**
  - Scripts only run from this site, and the Supabase library is pinned and copied into the repo (`public/vendor/supabase.js`).
  - The page can only connect to Supabase.
  - No referrer is sent.
- **The anon key in `config.js` is public by design.** Everything it can do is limited by the security rules in `supabase/schema.sql`.

## Setup (about 20 minutes)

### 1. Supabase project

1. Create a free project at supabase.com.
2. In **Authentication › Sign In / Providers › Email**, turn **off "Allow new users to sign up"**.
3. In **Authentication › Users › Add user**, create two users with long passwords: one for the person using the app, one for you. Tick "auto confirm".
4. In the **SQL editor**, run `supabase/schema.sql`.
5. Still in the SQL editor, give each account its role:
   ```sql
   insert into profiles (id, role) select id, 'user'  from auth.users where email = 'THEIR EMAIL';
   insert into profiles (id, role) select id, 'admin' from auth.users where email = 'YOUR EMAIL';
   ```
6. In **Authentication › Multi-Factor**, make sure **TOTP** is enabled. The portal walks you through linking an authenticator app on first sign-in.
7. In **Database › Replication**, you can optionally turn on realtime for `tasks`, `routines`, `routine_checks` and `sleeps` so screens update live.

### 2. Functions (webhooks and reminders)

```
npx web-push generate-vapid-keys            # gives a public and a private key
npx supabase login
npx supabase link --project-ref <ref>
npx supabase secrets set CRON_SECRET=<long random string> VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private> VAPID_SUBJECT=mailto:<your email>
npx supabase functions deploy hooks  --no-verify-jwt
npx supabase functions deploy notify --no-verify-jwt
```

Then, in the SQL editor:

```sql
select vault.create_secret('https://<ref>.supabase.co/functions/v1/notify', 'notify_url');
select vault.create_secret('<same CRON_SECRET>', 'cron_secret');
```

`notify` runs every 5 minutes. It sends a push **24 hours** and **2 hours** before each to-do deadline and each routine occurrence. A to-do with no time is due at **11:59 pm** that day.

### 3. Config and deploy

1. Fill in `public/config.js` with `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `VAPID_PUBLIC_KEY` (public half only).
2. Push this folder to a GitHub repo. Under **Settings › Pages**, set **Source: GitHub Actions**. The included workflow publishes `public/`.
3. Open `…/admin.html` and sign in. Then go to **Setup** and:
   - **Create a new key** (choose a passphrase) and keep the downloaded backup file safe.
   - **Make a new token** for the hooks.
4. On their iPhone, open the site, then **Share › Add to Home Screen**. Open it from the Home Screen, sign in, then **Settings › Turn on reminders**.

### 4. Hooks

- **Discord bot (sleep):** `POST https://<ref>.supabase.co/functions/v1/hooks?kind=sleep` with `Authorization: Bearer <token>` and the body `{"at": <unix seconds | ISO>}`.
- **iOS Shortcut (wake):** create an automation (Automation › NFC › your tag) that runs *Get contents of URL* on `https://<ref>.supabase.co/functions/v1/hooks?kind=wake&token=<token>`. Then add *Show notification* using the `message` field from the response.

## Code layout

| Part | Files |
|---|---|
| Database, security rules and schedules | `supabase/schema.sql` |
| Webhooks and reminders | `supabase/functions/hooks`, `supabase/functions/notify` |
| Data access (Supabase or demo) | `public/js/db.js` |
| Photo encryption | `public/js/crypto.js` |
| Rows → app model | `public/js/model.js` |
| Rules (lives, schedules, countdowns) | `public/js/logic.js` |
| User app | `public/js/api.js`, `main.js`, `views.js`, `ui.js`, `butterfly.js`, `push.js`, `sw.js` |
| Guide portal | `public/admin.html`, `public/js/admin.js`, `public/css/admin.css` |

## Phone activity and alarms

Every iOS Shortcut (one per app opened, app closed, and alarm) gets its own link:

`…/functions/v1/hooks?event=<event>&label=<label>&token=<token>`

- `event` is one of `app_open`, `app_close`, `alarm_start`, `alarm_snooze` or `alarm_stop`.
- `label` names that Shortcut, e.g. `TikTok` or `7am alarm`. It's what the portal shows.

The portal's **Setup → Shortcut links** builds and copies these for you.

From app activity it works out bedtime and wake time. Bedtime is the last app opened or closed before an idle stretch of over an hour past 1 am. Wake time is the first app opened after it, ignoring brief checks such as stopping an alarm. Nights entered by hand always win over detected ones.

Alarms between falling asleep and getting up are counted. The time from the first alarm to getting up is shown in red as broken sleep. App names are only readable in the portal, and phone events are deleted after 60 days.

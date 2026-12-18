// Public configuration. Everything here is safe to publish: the anon key only grants what
// the database's row-level security allows, and every table is locked down (see supabase/schema.sql).
// Leave SUPABASE_URL empty to run in local demo mode (data stays in this browser only).
window.GLASSWING = {
  SUPABASE_URL: 'https://vnycrsndjyzkvlmfajpd.supabase.co',            // e.g. 'https://abcd1234.supabase.co'
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZueWNyc25kanl6a3ZsbWZhanBkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc2MjMxNDMsImV4cCI6MjExMzE5OTE0M30.kzLDttPU2vs369-auk-wbxbbSg2_tMIWsRor6g0kxl8',       // Project settings › API › anon public key
  VAPID_PUBLIC_KEY: 'BB4Cnr3rioZezTruEEZOhcR46ic70mMaZBxVCjM9EoqYsNTAm5Fza5Kj6tKhgKx9X3hZULlHmgJtol18nB10B2E',        // from `npx web-push generate-vapid-keys` (public half only)
  ADMIN_LABEL: 'Absar',        // admin-made items show "by Absar" in the user's app
};

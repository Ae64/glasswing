// Webhook ingestion for automatic sleep and wake logging.
//   POST|GET  /functions/v1/hooks?kind=sleep|wake|app|alarm   Authorization: Bearer <hook token>  (or ?token=)
//   body/query: at = ISO | unix seconds | unix ms (optional, defaults to now)
//   Phone Shortcuts (one per app/alarm): ?event=<event>&label=<name>
//     event = app_open | app_close | alarm_start | alarm_snooze | alarm_stop
//     label = whatever names this Shortcut, e.g. TikTok or "7am alarm" (shown in the portal)
//   App opens work out bedtime and wake time on their own (see _shared/sleep_infer.ts).
// Deploy with:  supabase functions deploy hooks --no-verify-jwt   (the hook token is the auth)
import { admin, json, sha256Hex, safeEqual } from '../_shared/util.ts';
import { inferNights, alarmStats } from '../_shared/sleep_infer.ts';

const MAX_NIGHT = 20 * 3600e3;

function parseAt(v: unknown) {
  if (v == null || v === '') return new Date();
  const n = Number(v);
  const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(String(v));
  return isNaN(d.getTime()) ? null : d;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type' } });
  const url = new URL(req.url);
  let body: Record<string, unknown> = {};
  if (req.method === 'POST') { try { body = await req.json(); } catch { body = {}; } }

  const h = req.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (url.searchParams.get('token') || String(body.token || ''));
  const db = admin();
  const { data: row } = await db.from('hook_tokens').select('token_hash').eq('id', 1).maybeSingle();
  if (!token || !row || !safeEqual(await sha256Hex(token), row.token_hash)) return json(401, { error: 'Missing or wrong token' });

  const EVENTS = ['app_open', 'app_close', 'alarm_start', 'alarm_snooze', 'alarm_stop'];
  const param = (k: string) => String(body[k] ?? url.searchParams.get(k) ?? '').trim();
  let event = param('event').toLowerCase();
  // Older style: kind=app (opened) / kind=alarm&action=…
  if (!event && param('kind') === 'app') event = 'app_' + (param('action').toLowerCase() || 'open');
  if (!event && param('kind') === 'alarm') event = 'alarm_' + param('action').toLowerCase();
  const kind = event ? 'phone' : param('kind');
  if (kind === 'phone' && !EVENTS.includes(event)) return json(400, { error: 'event must be one of ' + EVENTS.join(', ') });
  if (!['sleep', 'wake', 'phone'].includes(kind)) return json(400, { error: 'Send event=… (phone Shortcuts) or kind=sleep|wake' });
  const at = parseAt(body.at ?? url.searchParams.get('at'));
  if (!at) return json(400, { error: 'Could not read "at"' });

  if (kind === 'phone') {
    const { data: u } = await db.from('profiles').select('id, tz').eq('role', 'user').limit(1).maybeSingle();
    if (!u) return json(500, { error: 'No user account set up' });
    const label = (param('label') || param('app')).slice(0, 80) || null;
    await db.from('phone_events').insert({ owner: u.id, kind: event, at: at.toISOString(), detail: label });
    await refreshNights(db, u.id, u.tz || 'UTC', at);
    return json(200, { ok: true, event, label });
  }
  const source = String(body.source || url.searchParams.get('source') || 'auto').slice(0, 20);

  const { data: user } = await db.from('profiles').select('id').eq('role', 'user').limit(1).maybeSingle();
  if (!user) return json(500, { error: 'No user account set up' });
  const owner = user.id;
  const since = new Date(at.getTime() - MAX_NIGHT).toISOString();
  const { data: recent } = await db.from('sleeps').select('*').eq('owner', owner)
    .or(`sleep_at.gte.${since},wake_at.gte.${since}`).order('created_at', { ascending: false });
  const nights = recent || [];

  let rec;
  if (kind === 'sleep') {
    // A second fire within 3h just moves the bedtime (bot double-post / "still awake").
    const open = nights.find(s => !s.wake_at && s.sleep_at && Math.abs(at.getTime() - new Date(s.sleep_at).getTime()) < 3 * 3600e3);
    if (open) ({ data: rec } = await db.from('sleeps').update({ sleep_at: at.toISOString(), sleep_source: source }).eq('id', open.id).select().single());
    else ({ data: rec } = await db.from('sleeps').insert({ owner, sleep_at: at.toISOString(), sleep_source: source }).select().single());
  } else {
    const open = nights.filter(s => !s.wake_at && s.sleep_at && new Date(s.sleep_at) < at)
      .sort((a, b) => +new Date(b.sleep_at) - +new Date(a.sleep_at))[0];
    const dup = nights.find(s => s.wake_at && Math.abs(new Date(s.wake_at).getTime() - at.getTime()) < 30 * 60e3);
    if (open) ({ data: rec } = await db.from('sleeps').update({ wake_at: at.toISOString(), wake_source: source }).eq('id', open.id).select().single());
    else if (dup) rec = dup;
    else ({ data: rec } = await db.from('sleeps').insert({ owner, wake_at: at.toISOString(), wake_source: source }).select().single());
  }

  const mins = rec?.sleep_at && rec?.wake_at ? Math.round((+new Date(rec.wake_at) - +new Date(rec.sleep_at)) / 60000) : null;
  const message = kind === 'sleep' ? 'Goodnight. Rest is allowed.'
    : mins ? `Good morning. You rested ${Math.floor(mins / 60)}h ${mins % 60}m.` : 'Good morning.';
  return json(200, { ok: true, minutes: mins, message });
});

// Re-work out the nights around this moment from phone activity, and attach alarm counts.
// Nights logged by hand (or by the sleep/wake hooks) win: phone data only fills in what's missing.
// deno-lint-ignore no-explicit-any
async function refreshNights(db: any, owner: string, tz: string, at: Date) {
  const from = new Date(at.getTime() - 40 * 3600e3).toISOString(), to = new Date(at.getTime() + 4 * 3600e3).toISOString();
  const { data: events } = await db.from('phone_events').select('kind, at').eq('owner', owner).gte('at', from).lte('at', to).order('at');
  const { data: sleeps } = await db.from('sleeps').select('*').eq('owner', owner)
    .or(`sleep_at.gte.${from},wake_at.gte.${from}`);
  const rows = sleeps || [];
  const overlaps = (r: any, n: { sleepAt: string; wakeAt: string }) => {
    const s = +new Date(r.sleep_at || r.wake_at), w = +new Date(r.wake_at || r.sleep_at);
    return s <= +new Date(n.wakeAt) + 3600e3 && w >= +new Date(n.sleepAt) - 3600e3;
  };
  for (const n of inferNights(events || [], tz)) {
    const mine = rows.find(r => overlaps(r, n));
    if (!mine) { await db.from('sleeps').insert({ owner, sleep_at: n.sleepAt, wake_at: n.wakeAt, sleep_source: 'phone', wake_source: 'phone' }); continue; }
    const patch: Record<string, string> = {};
    if (!mine.sleep_at || mine.sleep_source === 'phone') { patch.sleep_at = n.sleepAt; patch.sleep_source = 'phone'; }
    if (!mine.wake_at || mine.wake_source === 'phone') { patch.wake_at = n.wakeAt; patch.wake_source = 'phone'; }
    if (Object.keys(patch).length) await db.from('sleeps').update(patch).eq('id', mine.id);
  }
  const { data: fresh } = await db.from('sleeps').select('id, sleep_at, wake_at').eq('owner', owner).gte('wake_at', from);
  for (const r of fresh || []) {
    const st = alarmStats({ sleepAt: r.sleep_at, wakeAt: r.wake_at }, events || []);
    await db.from('sleeps').update({ alarms: st }).eq('id', r.id);
  }
}

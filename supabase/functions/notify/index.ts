// Reminder sender. Called every 5 minutes by pg_cron (see schema.sql).
// Sends a push 24 hours and 2 hours before each to-do deadline and each routine occurrence.
// Deploy with:  supabase functions deploy notify --no-verify-jwt   (guarded by CRON_SECRET)
// Secrets: CRON_SECRET, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:you@example.com)
import webpush from 'npm:web-push@3.6.7';
import { admin, json, safeEqual, zoned, localDate } from '../_shared/util.ts';

const H = 3600e3;

Deno.serve(async (req) => {
  if (!safeEqual(req.headers.get('x-cron-secret') || '', Deno.env.get('CRON_SECRET') || '\u0000')) return json(401, { error: 'no' });
  webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT')!, Deno.env.get('VAPID_PUBLIC_KEY')!, Deno.env.get('VAPID_PRIVATE_KEY')!);
  const db = admin();
  const now = new Date();
  const { data: user } = await db.from('profiles').select('id, tz').eq('role', 'user').limit(1).maybeSingle();
  if (!user) return json(200, { sent: 0 });
  const tz = user.tz || 'UTC';
  const { data: subs } = await db.from('push_subscriptions').select('*').eq('owner', user.id);
  const messages: { title: string; body: string; tag: string }[] = [];
  const left = (ms: number) => ms > 20 * H ? 'tomorrow' : ms >= H ? `in about ${Math.round(ms / H)} hours` : `in ${Math.max(1, Math.round(ms / 60000))} minutes`;

  // ---- to-dos
  const { data: tasks } = await db.from('tasks').select('*').eq('owner', user.id).is('done_at', null).not('due_at', 'is', null)
    .lte('due_at', new Date(now.getTime() + 24 * H).toISOString()).gt('due_at', now.toISOString());
  for (const t of tasks || []) {
    const ms = +new Date(t.due_at) - +now;
    if (ms <= 2 * H && !t.notified_2) {
      messages.push({ title: t.title, body: `Due ${left(ms)}. Small steps count.`, tag: `task-${t.id}` });
      await db.from('tasks').update({ notified_2: true, notified_24: true }).eq('id', t.id);
    } else if (ms > 2 * H && !t.notified_24) {
      messages.push({ title: t.title, body: `Due ${left(ms)}.`, tag: `task-${t.id}` });
      await db.from('tasks').update({ notified_24: true }).eq('id', t.id);
    }
  }

  // ---- routines: look at today, tomorrow and the day after in the user's time zone
  const { data: routines } = await db.from('routines').select('*').eq('owner', user.id).eq('paused', false);
  for (const r of routines || []) {
    for (let i = 0; i <= 2; i++) {
      const d = localDate(now, tz, i);
      if (d.key < r.start_date) continue;
      if (r.snooze_until && d.key <= r.snooze_until) continue;
      const due = r.freq === 'daily' || (r.freq === 'weekly' && (r.days?.length ? r.days : [1]).includes(d.dow))
        || (r.freq === 'monthly' && d.d === Math.min(r.dom, d.lastDom));
      if (!due) continue;
      const [hh, mm] = r.due_time.split(':').map(Number);
      const deadline = zoned(d.y, d.m, d.d, hh, mm, tz);
      const ms = +deadline - +now;
      if (ms <= 0 || ms > 24 * H) continue;
      const kind = ms <= 2 * H ? '2h' : '24h';
      const { data: done } = await db.from('routine_checks').select('day').eq('routine_id', r.id).eq('day', d.key).maybeSingle();
      if (done) continue;
      const { data: fresh } = await db.from('routine_notifs').upsert({ routine_id: r.id, day: d.key, kind }, { onConflict: 'routine_id,day,kind', ignoreDuplicates: true }).select();
      if (!fresh?.length) continue; // already sent
      if (kind === '2h') await db.from('routine_notifs').upsert({ routine_id: r.id, day: d.key, kind: '24h' }, { onConflict: 'routine_id,day,kind', ignoreDuplicates: true });
      messages.push({ title: r.title, body: `${kind === '2h' ? 'Coming up' : 'Due'} ${left(ms)}.`, tag: `routine-${r.id}-${d.key}` });
    }
  }

  // ---- deliver
  let sent = 0;
  for (const m of messages) for (const s of subs || []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(m), { TTL: 3600 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await db.from('push_subscriptions').delete().eq('endpoint', s.endpoint);
    }
  }
  return json(200, { sent, queued: messages.length });
});

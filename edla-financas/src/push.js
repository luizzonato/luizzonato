// Avisos no celular (Web Push): monta o texto de cada pessoa e envia uma vez por dia (cron do Cloudflare).
import { buildPushPayload } from '@block65/webcrypto-web-push';
import { upcomingDues, dueAlerts, alertSummary } from '../public/calc.js';

const BRT_OFFSET_MS = 3 * 3600 * 1000; // o Worker roda em UTC; o aviso vale pelo dia de Brasília

// Texto do aviso de uma pessoa: só contagens, sem nomes de contas nem valores (passa pelos servidores da Apple/Google).
// Retorna null se não há nada para avisar.
export function pushMessageFor(entries, payments, userId, now) {
  const alerts = dueAlerts(upcomingDues(entries, payments, userId, now));
  if (alerts.level === 'none') return null;
  return { title: '⏰ Contas para conferir', body: alertSummary(alerts.items), url: '/' };
}

function vapidFrom(env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return null;
  return { subject: env.VAPID_SUBJECT || 'https://example.com', publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
}

// Envia a mensagem a um aparelho. Retorna 'ok' | 'gone' (inscrição morta, apagar) | 'fail'.
export async function sendToSub(env, sub, message, fetchFn = fetch) {
  const vapid = vapidFrom(env);
  if (!vapid) return 'fail';
  try {
    const payload = await buildPushPayload(
      { data: JSON.stringify(message), options: { ttl: 6 * 3600, urgency: 'normal' } },
      { endpoint: sub.endpoint, expirationTime: null, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      vapid,
    );
    const res = await fetchFn(sub.endpoint, payload);
    if (res.status === 404 || res.status === 410) return 'gone';
    return res.ok ? 'ok' : 'fail';
  } catch (e) {
    console.error('Falha no push:', e && e.message ? e.message : e);
    return 'fail';
  }
}

const isOwner = (env, u) => String(env.ALLOWED_EMAILS || '').split(',')[0].trim().toLowerCase() === String(u.username).toLowerCase();

// Rodada diária: avisa cada pessoa com vencimentos, no máximo uma vez por dia.
export async function sendDailyPush(env, now = new Date(), fetchFn = fetch) {
  if (!vapidFrom(env)) return { skipped: 'sem chaves VAPID' };
  const brt = new Date(now.getTime() - BRT_OFFSET_MS); // componentes UTC deste objeto = data/hora de Brasília
  const local = new Date(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate());
  const today = `${brt.getUTCFullYear()}-${String(brt.getUTCMonth() + 1).padStart(2, '0')}-${String(brt.getUTCDate()).padStart(2, '0')}`;

  const { results: users } = await env.DB.prepare('SELECT id, username, push_notified_on FROM users').all();
  const { results: all } = await env.DB.prepare(
    `SELECT e.id, e.kind, e.description, e.amount_cents, e.start_month, e.months, e.start_installment, e.is_private, e.split_pct, e.due_day, e.partner_only,
            e.created_by AS owner_id FROM entries e`,
  ).all();
  const { results: payments } = await env.DB.prepare('SELECT entry_id, month, user_id, status, paid_cents FROM payments').all();

  const out = { sent: 0, removed: 0 };
  for (const u of users) {
    if (u.push_notified_on === today) continue;
    const visible = all.filter((e) => e.is_private === 0 || isOwner(env, u));
    const message = pushMessageFor(visible, payments, u.id, local);
    if (!message) continue;
    const { results: subs } = await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subs WHERE user_id = ?').bind(u.id).all();
    let delivered = false;
    for (const s of subs) {
      const r = await sendToSub(env, s, message, fetchFn);
      if (r === 'ok') { delivered = true; out.sent += 1; }
      if (r === 'gone') { await env.DB.prepare('DELETE FROM push_subs WHERE id = ?').bind(s.id).run(); out.removed += 1; }
    }
    if (delivered) await env.DB.prepare('UPDATE users SET push_notified_on = ? WHERE id = ?').bind(today, u.id).run();
  }
  return out;
}

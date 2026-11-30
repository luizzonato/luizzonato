import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { pushMessageFor, sendDailyPush, sendToSub } from '../src/push.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');

async function newVapid() {
  const kp = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = await webcrypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { VAPID_PUBLIC_KEY: b64u(pub), VAPID_PRIVATE_KEY: jwk.d, VAPID_SUBJECT: 'https://exemplo.test' };
}

// inscrição de aparelho "de mentira" com chaves reais (para a criptografia do payload funcionar)
async function newSub(endpoint) {
  const kp = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = Buffer.from(await webcrypto.subtle.exportKey('raw', kp.publicKey));
  return { id: 1, endpoint, p256dh: b64u(raw), auth: b64u(webcrypto.getRandomValues(new Uint8Array(16))) };
}

const base = { kind: 'fixed', amount_cents: 10000, start_month: '2026-11', months: null, is_private: 0, split_pct: null, partner_only: 0, owner_id: 1 };
const entries = [
  { ...base, id: 1, description: 'Aluguel', due_day: 17 }, // atrasada em 20/11
  { ...base, id: 2, description: 'Internet', due_day: 22 }, // vence em 2 dias
  { ...base, id: 3, description: 'Segredo', due_day: 17, is_private: 1 },
];
const now = new Date(2026, 10, 20); // 20/11/2026

test('texto do aviso: só contagens, sem nomes nem valores', () => {
  const m = pushMessageFor(entries.slice(0, 2), [], 1, now);
  assert.equal(m.body, '1 atrasada · 1 vence em breve');
  assert.ok(!/Aluguel|Internet|R\$|100/.test(JSON.stringify(m)));
  assert.equal(pushMessageFor(entries.slice(0, 2), [{ entry_id: 1, month: '2026-11', user_id: 1 }, { entry_id: 2, month: '2026-11', user_id: 1 }], 1, now), null);
  assert.equal(pushMessageFor(entries.slice(0, 2), [], 2, now), null); // a outra pessoa não tem parte nelas
});

function fakeDb({ users, entries: ents, subs }) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async all() {
          if (sql.includes('FROM users')) return { results: users };
          if (sql.includes('FROM entries')) return { results: ents };
          if (sql.includes('FROM payments')) return { results: [] };
          if (sql.includes('FROM push_subs')) return { results: subs.filter((s) => s.user_id === args[0]) };
          return { results: [] };
        },
        async run() { calls.push({ sql, args }); return {}; },
      };
      return stmt;
    },
  };
}

test('rodada diária: avisa uma vez por dia, apaga inscrição morta e não vaza privado', async () => {
  const keys = await newVapid();
  const good = { ...(await newSub('https://push.exemplo.test/ok')), id: 10, user_id: 1 };
  const dead = { ...(await newSub('https://push.exemplo.test/morto')), id: 11, user_id: 1 };
  const users = [{ id: 1, username: 'a@x.com', push_notified_on: null }, { id: 2, username: 'b@x.com', push_notified_on: null }];
  const db = fakeDb({ users, entries, subs: [good, dead] });
  const env = { ...keys, DB: db, ALLOWED_EMAILS: 'a@x.com,b@x.com' };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({ url, init });
    return { ok: url.endsWith('/ok'), status: url.endsWith('/morto') ? 410 : 201 };
  };
  // 20/11/2026 11:00 UTC = 08:00 em Brasília
  const r = await sendDailyPush(env, new Date(Date.UTC(2026, 10, 20, 11, 0)), fetchFn);
  assert.equal(r.sent, 1);
  assert.equal(r.removed, 1);
  assert.equal(sent.length, 2);
  assert.ok(sent[0].init.headers.authorization.startsWith('vapid t='));
  assert.ok(db.calls.some((c) => c.sql.includes('DELETE FROM push_subs') && c.args[0] === 11));
  const marked = db.calls.find((c) => c.sql.includes('push_notified_on'));
  assert.deepEqual(marked.args, ['2026-11-20', 1]);

  // já avisado hoje: não envia de novo
  users[0].push_notified_on = '2026-11-20';
  sent.length = 0;
  await sendDailyPush(env, new Date(Date.UTC(2026, 10, 20, 11, 0)), fetchFn);
  assert.equal(sent.length, 0);
});

test('sem chaves VAPID a rodada não faz nada', async () => {
  const r = await sendDailyPush({ DB: fakeDb({ users: [], entries: [], subs: [] }) }, new Date(), async () => { throw new Error('não deveria enviar'); });
  assert.ok(r.skipped);
  assert.equal(await sendToSub({}, { endpoint: 'https://x.test', p256dh: 'a', auth: 'b' }, {}), 'fail');
});

// Edla Finanças - API (Cloudflare Workers + D1).
// Os arquivos estáticos (HTML/CSS/JS) são servidos pelo binding "assets";
// este Worker só atende /api/*.
import { sendDailyPush, sendToSub } from './push.js';

// As categorias ficam na tabela `categories` (editáveis pelo app).
const KINDS = ['expense', 'installment', 'fixed', 'income'];

const PBKDF2_ITERATIONS = 100000; // máximo permitido pelo runtime do Workers
const ONLINE_WINDOW_S = 75; // sem sinal há mais que isso = offline
const SESSION_TTL_S = 60 * 60 * 24 * 30; // 30 dias
const MAX_BODY_BYTES = 300 * 1024;
const MAX_AVATAR_CHARS = 200 * 1024;
const LOGIN_WINDOW_S = 15 * 60;
const LOGIN_MAX_FAILS = 8;

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- utilidades ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      ...extraHeaders,
    },
  });
}

const b64 = (buf) => {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function pbkdf2(password, saltBytes, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations }, key, 256);
}

function timingSafeEqual(a, b) {
  const x = a instanceof Uint8Array ? a : new Uint8Array(a);
  const y = b instanceof Uint8Array ? b : new Uint8Array(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return { pass_hash: b64(hash), salt: b64(salt), iterations: PBKDF2_ITERATIONS };
}

async function verifyPassword(password, user) {
  const hash = await pbkdf2(password, unb64(user.salt), user.iterations);
  return timingSafeEqual(hash, unb64(user.pass_hash));
}

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function cookieName(url) {
  return url.protocol === 'https:' ? '__Host-sid' : 'sid';
}

function sessionCookie(url, value, maxAge) {
  const secure = url.protocol === 'https:';
  return `${cookieName(url)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

async function readJson(request) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Conteúdo inválido.');
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY_BYTES) throw new HttpError(413, 'Requisição grande demais.');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'Requisição grande demais.');
  try {
    const data = JSON.parse(text);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
}

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'local';
}

// ---------- validação ----------

function str(value, field, { min = 0, max = 100 } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, `Campo inválido: ${field}.`);
  const v = value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (v.length < min || v.length > max) throw new HttpError(400, `Campo inválido: ${field}.`);
  return v;
}

function validateMonth(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new HttpError(400, 'Mês inválido.');
  }
  const year = Number(value.slice(0, 4));
  if (year < 2000 || year > 2100) throw new HttpError(400, 'Mês inválido.');
  return value;
}

function validateEntry(body) {
  const kind = body.kind;
  if (!KINDS.includes(kind)) throw new HttpError(400, 'Tipo inválido.');
  const description = str(body.description, 'descrição', { min: 1, max: 80 });
  const amount = body.amount_cents;
  if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000_000) {
    throw new HttpError(400, 'Valor inválido.');
  }
  const method = str(body.method ?? '', 'forma de pagamento', { max: 40 });
  const category = str(body.category ?? 'Outros', 'categoria', { min: 1, max: 30 });
  const start_month = validateMonth(body.start_month);
  const note = str(body.note ?? '', 'observação', { max: 200 });

  let months = body.months ?? null;
  let start_installment = 1;
  if (kind === 'expense') {
    months = 1;
  } else if (kind === 'installment') {
    if (!Number.isInteger(months) || months < 2 || months > 120) throw new HttpError(400, 'Número de parcelas inválido.');
    if (body.start_installment !== undefined && body.start_installment !== null) {
      if (!Number.isInteger(body.start_installment) || body.start_installment < 1 || body.start_installment > months) {
        throw new HttpError(400, 'Parcela inicial inválida.');
      }
      start_installment = body.start_installment;
    }
  } else if (months !== null && (!Number.isInteger(months) || months < 1 || months > 600)) {
    throw new HttpError(400, 'Duração inválida.');
  }
  let split_pct = body.split_pct ?? null;
  if (split_pct !== null && (!Number.isInteger(split_pct) || split_pct < 1 || split_pct > 99)) throw new HttpError(400, 'Divisão inválida.');
  const partner_only = body.partner_only === true ? 1 : 0; // lançado só para a outra pessoa
  const is_private = partner_only ? 0 : (body.is_private === true || body.is_private === 1 ? 1 : 0);
  if (kind === 'income' || is_private || partner_only) split_pct = null; // renda, privado e "só do outro" não se dividem
  let due_day = body.due_day ?? null;
  if (due_day !== null && (!Number.isInteger(due_day) || due_day < 1 || due_day > 31)) throw new HttpError(400, 'Dia de vencimento inválido.');
  return { kind, description, amount_cents: amount, method, category, start_month, months, start_installment, note, split_pct, is_private, due_day, partner_only };
}

const AVATAR_MAGIC = {
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  webp: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45,
};

async function listCategories(env) {
  const { results } = await env.DB.prepare("SELECT name FROM categories ORDER BY (name = 'Outros'), position, name").all();
  return results.map((r) => r.name);
}

// Nome de categoria nova ou renomeada ("Renda" é reservada às rendas).
function catName(raw) {
  const name = str(raw, 'categoria', { min: 1, max: 30 });
  if (name.toLowerCase() === 'renda') throw new HttpError(400, '"Renda" é um nome reservado.');
  return name;
}

// A categoria do lançamento precisa existir (renda sempre usa "Renda").
async function assertCategory(env, e) {
  if (e.kind === 'income') { e.category = 'Renda'; return; }
  const ok = await env.DB.prepare('SELECT 1 AS x FROM categories WHERE name = ?').bind(e.category).first();
  if (!ok) throw new HttpError(400, 'Categoria inválida.');
}

function validateAvatar(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > MAX_AVATAR_CHARS) throw new HttpError(400, 'Foto inválida ou grande demais.');
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) throw new HttpError(400, 'Foto inválida.');
  let bytes;
  try {
    bytes = unb64(m[2].slice(0, 24).padEnd(Math.ceil(Math.min(m[2].length, 24) / 4) * 4, '='));
  } catch {
    throw new HttpError(400, 'Foto inválida.');
  }
  if (!AVATAR_MAGIC[m[1]](bytes)) throw new HttpError(400, 'Foto inválida.');
  return value;
}

// ---------- sessão ----------

async function currentUser(request, env, url) {
  const token = parseCookies(request.headers.get('Cookie'))[cookieName(url)];
  if (!token || token.length > 100) return null;
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.name, u.username, u.avatar, u.show_online FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  ).bind(hash, Math.floor(Date.now() / 1000)).first();
  return row || null;
}

async function createSession(env, userId) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const expires = Math.floor(Date.now() / 1000) + SESSION_TTL_S;
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), userId, expires).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Math.floor(Date.now() / 1000)).run();
  return token;
}

// O "dono" é o primeiro e-mail da lista ALLOWED_EMAILS: só ele pode marcar lançamentos como privados.
const isOwner = (env, u) => String(env.ALLOWED_EMAILS || '').split(',')[0].trim().toLowerCase() === String(u.username).toLowerCase();
const publicUser = (u, env) => ({ id: u.id, name: u.name, username: u.username, avatar: u.avatar, show_online: u.show_online === undefined ? true : Boolean(u.show_online), owner: env ? isOwner(env, u) : false });

// ---------- rotas ----------

async function handleApi(request, env, url) {
  const { pathname } = url;
  const method = request.method;

  // Verificação do app Android (TWA): faz o APK abrir em tela cheia, sem barra de endereço.
  if (pathname === '/.well-known/assetlinks.json' && (method === 'GET' || method === 'HEAD')) {
    const pkg = env.ANDROID_PACKAGE;
    const sha = env.ANDROID_SHA256;
    if (!/^[a-zA-Z][\w.]{2,100}$/.test(pkg || '') || !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(sha || '')) {
      throw new HttpError(404, 'Não encontrado.');
    }
    return json([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: [sha] },
    }], 200, { 'Cache-Control': 'public, max-age=300' });
  }

  // Login do Google pelo próprio endereço do app: o Safari bloqueia o login quando o Firebase fica em outro site.
  // As páginas /__/auth/* e /__/firebase/* são repassadas ao Firebase Hosting do projeto (sem cookies nem dados do app).
  if (pathname.startsWith('/__/auth/') || pathname.startsWith('/__/firebase/')) {
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') throw new HttpError(405, 'Método não permitido.');
    const projectId = String(env.FIREBASE_PROJECT_ID || '');
    if (!/^[a-z0-9-]{4,40}$/.test(projectId)) throw new HttpError(404, 'Não encontrado.');
    const headers = new Headers();
    for (const k of ['accept', 'accept-language', 'content-type', 'user-agent']) {
      const v = request.headers.get(k);
      if (v) headers.set(k, v);
    }
    return fetch(`https://${projectId}.firebaseapp.com${pathname}${url.search}`, {
      method, headers, body: method === 'POST' ? request.body : undefined, redirect: 'manual',
    });
  }

  // Proteção CSRF: pedidos que alteram dados precisam vir do mesmo site.
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('Origin');
    let originHost = null;
    try { originHost = origin ? new URL(origin).host : null; } catch { /* origem inválida */ }
    if (originHost !== url.host) throw new HttpError(403, 'Origem não permitida.');
  }

  if (pathname === '/api/me' && method === 'GET') {
    const user = await currentUser(request, env, url);
    if (user) return json({ user: publicUser(user, env) });
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    return json({ user: null, firstAccess: n === 0 }, 401);
  }

  if (pathname === '/api/google' && method === 'POST') return googleLogin(request, env, url);

  // Tudo abaixo exige login.
  const user = await currentUser(request, env, url);
  if (!user) throw new HttpError(401, 'Faça login para continuar.');

  // ---- categorias editáveis (as duas pessoas podem criar, renomear e apagar) ----
  if (pathname === '/api/categories' && method === 'POST') {
    const name = catName((await readJson(request)).name);
    const pos = await env.DB.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM categories').first();
    try {
      await env.DB.prepare('INSERT INTO categories (name, position) VALUES (?, ?)').bind(name, pos.p).run();
    } catch (err) {
      if (String(err).includes('UNIQUE')) throw new HttpError(409, 'Essa categoria já existe.');
      throw err;
    }
    return json({ name, categories: await listCategories(env) }, 201);
  }
  if (pathname === '/api/categories/rename' && method === 'POST') {
    const body = await readJson(request);
    const from = str(body.from, 'categoria', { min: 1, max: 30 });
    const to = catName(body.to);
    if (from === 'Outros') throw new HttpError(400, 'A categoria "Outros" é padrão e não pode ser renomeada.');
    const cur = await env.DB.prepare('SELECT name FROM categories WHERE name = ?').bind(from).first();
    if (!cur) throw new HttpError(404, 'Categoria não encontrada.');
    const dup = await env.DB.prepare('SELECT name FROM categories WHERE name = ? AND name != ?').bind(to, from).first();
    if (dup) throw new HttpError(409, 'Já existe uma categoria com esse nome.');
    await env.DB.batch([
      env.DB.prepare('UPDATE categories SET name = ? WHERE name = ?').bind(to, from),
      env.DB.prepare('UPDATE entries SET category = ? WHERE category = ?').bind(to, cur.name),
    ]);
    return json({ categories: await listCategories(env) });
  }
  if (pathname === '/api/categories/delete' && method === 'POST') {
    const body = await readJson(request);
    const name = str(body.name, 'categoria', { min: 1, max: 30 });
    if (name === 'Outros') throw new HttpError(400, 'A categoria "Outros" é padrão e não pode ser apagada.');
    const cur = await env.DB.prepare('SELECT name FROM categories WHERE name = ?').bind(name).first();
    if (!cur) throw new HttpError(404, 'Categoria não encontrada.');
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM entries WHERE category = ?').bind(cur.name).first();
    await env.DB.batch([
      env.DB.prepare("UPDATE entries SET category = 'Outros' WHERE category = ?").bind(cur.name),
      env.DB.prepare('DELETE FROM categories WHERE name = ?').bind(cur.name),
    ]);
    return json({ moved: n, categories: await listCategories(env) });
  }

  // ---- presença: "estou aqui" a cada ~30 s e o estado do outro (só se os dois deixarem aparecer) ----
  if (pathname === '/api/presence' && method === 'POST') {
    const body = await readJson(request);
    const now = Math.floor(Date.now() / 1000);
    const me = await env.DB.prepare('SELECT show_online FROM users WHERE id = ?').bind(user.id).first();
    if (me && me.show_online) {
      // ao sair da tela o app avisa "leaving": marca como offline na hora
      const ts = body.leaving === true ? now - 3600 : now;
      await env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(ts, user.id).run();
    }
    const other = await env.DB.prepare('SELECT name, last_seen, show_online FROM users WHERE id != ? ORDER BY id LIMIT 1').bind(user.id).first();
    const visible = Boolean(me && me.show_online && other && other.show_online);
    return json({
      show_online: Boolean(me && me.show_online),
      partner: visible ? { name: other.name, online: Boolean(other.last_seen && now - other.last_seen < ONLINE_WINDOW_S), last_seen: other.last_seen || null } : null,
    });
  }
  if (pathname === '/api/presence/prefs' && method === 'POST') {
    const body = await readJson(request);
    const on = body.show_online === true ? 1 : 0;
    await env.DB.prepare('UPDATE users SET show_online = ?, last_seen = CASE WHEN ? = 1 THEN last_seen ELSE NULL END WHERE id = ?').bind(on, on, user.id).run();
    return json({ show_online: Boolean(on) });
  }

  // ---- avisos no celular (push) ----
  if (pathname === '/api/push/key' && method === 'GET') return json({ key: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? env.VAPID_PUBLIC_KEY : null });
  if (pathname === '/api/push/subscribe' && method === 'POST') {
    const b = await readJson(request);
    const endpoint = str(b.endpoint, 'endereço', { min: 10, max: 600 });
    if (!/^https:\/\//.test(endpoint)) throw new HttpError(400, 'Endereço de push inválido.');
    const p256dh = str(b.keys && b.keys.p256dh, 'chave', { min: 10, max: 200 });
    const auth = str(b.keys && b.keys.auth, 'chave', { min: 10, max: 100 });
    await env.DB.prepare(
      `INSERT INTO push_subs (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
    ).bind(user.id, endpoint, p256dh, auth).run();
    return json({ ok: true });
  }
  if (pathname === '/api/push/unsubscribe' && method === 'POST') {
    const b = await readJson(request);
    await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').bind(String(b.endpoint || ''), user.id).run();
    return json({ ok: true });
  }
  if (pathname === '/api/push/test' && method === 'POST') {
    const { results: subs } = await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subs WHERE user_id = ?').bind(user.id).all();
    if (!subs.length) throw new HttpError(400, 'Este aparelho ainda não está inscrito.');
    let ok = 0;
    for (const s of subs) {
      const r = await sendToSub(env, s, { title: '✅ Avisos ligados', body: 'Você vai receber os avisos de vencimento por aqui.', url: '/' });
      if (r === 'ok') ok += 1;
      if (r === 'gone') await env.DB.prepare('DELETE FROM push_subs WHERE id = ?').bind(s.id).run();
    }
    if (!ok) throw new HttpError(502, 'Não consegui enviar o aviso de teste.');
    return json({ sent: ok });
  }
  if (pathname === '/api/push/status' && method === 'GET') {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').bind(user.id).first();
    return json({ devices: row.n });
  }

  if (pathname === '/api/logout' && method === 'POST') {
    const token = parseCookies(request.headers.get('Cookie'))[cookieName(url)];
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(url, '', 0) });
  }

  if (pathname === '/api/password' && method === 'POST') {
    const body = await readJson(request);
    const current = typeof body.current === 'string' ? body.current : '';
    const next = str(body.next, 'nova senha', { min: 8, max: 200 });
    const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
    if (!(await verifyPassword(current, row))) throw new HttpError(403, 'Senha atual incorreta.');
    const h = await hashPassword(next);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ?, iterations = ? WHERE id = ?').bind(h.pass_hash, h.salt, h.iterations, user.id),
      // Encerra as outras sessões deste usuário; a atual é recriada abaixo.
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    ]);
    const token = await createSession(env, user.id);
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(url, token, SESSION_TTL_S) });
  }

  if (pathname === '/api/avatar' && method === 'PUT') {
    const body = await readJson(request);
    const avatar = validateAvatar(body.avatar ?? null);
    await env.DB.prepare('UPDATE users SET avatar = ? WHERE id = ?').bind(avatar, user.id).run();
    return json({ ok: true, avatar });
  }

  if (pathname === '/api/settings') {
    if (method === 'GET') return json(await loadSettings(env));
    if (method === 'PUT') {
      const body = await readJson(request);
      const pct = body.limit_pct;
      if (!Number.isInteger(pct) || pct < 10 || pct > 100) throw new HttpError(400, 'Percentual inválido.');
      await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('limit_pct', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(String(pct)).run();
      return json(await loadSettings(env));
    }
  }

  if (pathname === '/api/entries') {
    const owner = isOwner(env, user);
    if (method === 'GET') {
      const { results } = await env.DB.prepare(
        `SELECT e.id, e.kind, e.description, e.amount_cents, e.method, e.category,
                e.start_month, e.months, e.start_installment, e.note, e.created_at, e.is_private, e.split_pct, e.due_day, e.partner_only,
                e.created_by AS owner_id, u.name AS created_by
         FROM entries e LEFT JOIN users u ON u.id = e.created_by
         WHERE (e.is_private = 0 OR ? = 1)
         ORDER BY e.start_month DESC, e.id DESC LIMIT 5000`,
      ).bind(owner ? 1 : 0).all();
      const partner = await env.DB.prepare('SELECT id, name FROM users WHERE id != ? ORDER BY id LIMIT 1').bind(user.id).first();
      const pays = await env.DB.prepare(
        `SELECT p.entry_id, p.month, p.user_id, p.status, p.paid_cents FROM payments p JOIN entries e ON e.id = p.entry_id
         WHERE (e.is_private = 0 OR ? = 1)`,
      ).bind(owner ? 1 : 0).all();
      return json({ entries: results, categories: await listCategories(env), partner: partner || null, payments: pays.results });
    }
    if (method === 'POST') {
      const e = validateEntry(await readJson(request));
      await assertCategory(env, e);
      if (!owner) { e.is_private = 0; }
      const res = await env.DB.prepare(
        `INSERT INTO entries (kind, description, amount_cents, method, category, start_month, months, start_installment, note, created_by, is_private, split_pct, due_day, partner_only)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(e.kind, e.description, e.amount_cents, e.method, e.category, e.start_month, e.months, e.start_installment, e.note, user.id, e.is_private, e.split_pct, e.due_day, e.partner_only).run();
      return json({ ok: true, id: res.meta.last_row_id }, 201);
    }
  }

  if (pathname === '/api/payments' && method === 'POST') {
    const body = await readJson(request);
    const entryId = body.entry_id;
    if (!Number.isInteger(entryId) || entryId < 1) throw new HttpError(400, 'Lançamento inválido.');
    const month = validateMonth(body.month);
    const entry = await env.DB.prepare('SELECT id, created_by, partner_only, split_pct FROM entries WHERE id = ? AND (is_private = 0 OR ? = 1)')
      .bind(entryId, isOwner(env, user) ? 1 : 0).first();
    if (!entry) throw new HttpError(404, 'Lançamento não encontrado.');

    let targetUserId = user.id;
    if (body.for_partner === true) {
      if (entry.created_by !== user.id || (!entry.partner_only && entry.split_pct === null)) {
        throw new HttpError(403, 'Sem permissão para marcar pelo parceiro neste lançamento.');
      }
      const partner = await env.DB.prepare('SELECT id FROM users WHERE id != ? ORDER BY id LIMIT 1').bind(user.id).first();
      if (!partner) throw new HttpError(400, 'Parceiro ainda não entrou no app.');
      targetUserId = partner.id;
    }

    const status = body.status !== undefined ? body.status : (body.paid === true ? 'paid' : 'open');
    if (!['open', 'paid', 'reserved'].includes(status)) throw new HttpError(400, 'Situação inválida.');

    let paidCents = null;
    if (body.paid_cents !== undefined && body.paid_cents !== null) {
      if (!Number.isInteger(body.paid_cents) || body.paid_cents < 1 || body.paid_cents > 1_000_000_000) {
        throw new HttpError(400, 'Valor pago inválido.');
      }
      paidCents = body.paid_cents;
    }

    if (status === 'open') {
      await env.DB.prepare('DELETE FROM payments WHERE entry_id = ? AND month = ? AND user_id = ?').bind(entryId, month, targetUserId).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO payments (entry_id, month, user_id, status, paid_cents) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(entry_id, month, user_id) DO UPDATE SET status = excluded.status, paid_cents = excluded.paid_cents`,
      ).bind(entryId, month, targetUserId, status, status === 'paid' ? paidCents : null).run();
    }
    return json({ ok: true, user_id: targetUserId, status, paid_cents: status === 'paid' ? paidCents : null });
  }

  const m = /^\/api\/entries\/(\d{1,12})$/.exec(pathname);
  if (m) {
    const id = Number(m[1]);
    if (method === 'PUT') {
      const e = validateEntry(await readJson(request));
      await assertCategory(env, e);
      const owner = isOwner(env, user) ? 1 : 0;
      // Quem não é o dono nunca altera a privacidade nem mexe em lançamento privado.
      const res = await env.DB.prepare(
        `UPDATE entries SET kind=?, description=?, amount_cents=?, method=?, category=?, start_month=?, months=?, start_installment=?, note=?,
                split_pct=?, due_day=?, partner_only=?, is_private = CASE WHEN ? = 1 THEN ? ELSE is_private END
         WHERE id = ? AND (is_private = 0 OR ? = 1)`,
      ).bind(e.kind, e.description, e.amount_cents, e.method, e.category, e.start_month, e.months, e.start_installment, e.note, e.split_pct, e.due_day, e.partner_only, owner, e.is_private, id, owner).run();
      if (!res.meta.changes) throw new HttpError(404, 'Lançamento não encontrado.');
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      const res = await env.DB.prepare('DELETE FROM entries WHERE id = ? AND (is_private = 0 OR ? = 1)').bind(id, isOwner(env, user) ? 1 : 0).run();
      if (!res.meta.changes) throw new HttpError(404, 'Lançamento não encontrado.');
      return json({ ok: true });
    }
  }

  throw new HttpError(404, 'Não encontrado.');
}

async function loadSettings(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'limit_pct'").first();
  return { limit_pct: row ? Number(row.value) : 70 };
}

async function register(request, env, url) {
  const body = await readJson(request);
  const ip = clientIp(request);
  await assertNotLocked(env, [`ip:${ip}`]);

  if (!env.INVITE_CODE) throw new HttpError(403, 'Cadastro desativado: configure o INVITE_CODE no Cloudflare.');
  const invite = typeof body.invite === 'string' ? body.invite : '';
  const same = timingSafeEqual(
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(invite))),
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(env.INVITE_CODE))),
  );
  if (!same) {
    await recordFail(env, [`ip:${ip}`]);
    throw new HttpError(403, 'Código de convite incorreto.');
  }

  const name = str(body.name, 'nome', { min: 1, max: 40 });
  const username = str(body.username, 'usuário', { min: 3, max: 30 }).toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(username)) throw new HttpError(400, 'Usuário: use letras, números, ponto, hífen ou _.');
  const password = str(body.password, 'senha', { min: 8, max: 200 });

  const h = await hashPassword(password);
  const maxUsers = Math.max(1, Math.min(10, Number(env.MAX_USERS) || 2));
  // INSERT condicional: evita passar do limite de contas mesmo com pedidos simultâneos.
  const res = await env.DB.prepare(
    `INSERT INTO users (name, username, pass_hash, salt, iterations)
     SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM users) < ?`,
  ).bind(name, username, h.pass_hash, h.salt, h.iterations, maxUsers).run().catch((err) => {
    if (String(err).includes('UNIQUE')) throw new HttpError(409, 'Esse usuário já existe.');
    throw err;
  });
  if (!res.meta.changes) throw new HttpError(403, 'Limite de contas atingido.');

  const token = await createSession(env, res.meta.last_row_id);
  const user = await env.DB.prepare('SELECT id, name, username, avatar FROM users WHERE id = ?').bind(res.meta.last_row_id).first();
  return json({ user: publicUser(user) }, 201, { 'Set-Cookie': sessionCookie(url, token, SESSION_TTL_S) });
}

// ---------- login com Google (Firebase Auth) ----------
// O navegador entrega um ID token do Firebase; aqui conferimos a assinatura, o projeto e se o e-mail está na lista.
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

function b64urlToBytes(v) {
  const s = v.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function verifyFirebaseToken(token, projectId, now = Math.floor(Date.now() / 1000), jwks) {
  const bad = () => new HttpError(401, 'Login com Google inválido.');
  if (typeof token !== 'string' || token.length > 4000 || !projectId) throw bad();
  const parts = token.split('.');
  if (parts.length !== 3) throw bad();
  let header; let claims;
  try {
    header = JSON.parse(dec.decode(b64urlToBytes(parts[0])));
    claims = JSON.parse(dec.decode(b64urlToBytes(parts[1])));
  } catch { throw bad(); }
  if (header.alg !== 'RS256' || !header.kid) throw bad();
  const keys = jwks || (await (await fetch(JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } })).json()).keys;
  const jwk = (keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw bad();
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const okSig = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!okSig) throw bad();
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) throw bad();
  if (!claims.sub || !(claims.exp > now) || !(claims.iat <= now + 60)) throw bad();
  if (claims.email_verified !== true || claims.firebase?.sign_in_provider !== 'google.com') throw bad();
  return claims;
}

async function googleLogin(request, env, url) {
  const ip = clientIp(request);
  await assertNotLocked(env, [`ip:${ip}`]);
  const body = await readJson(request);
  let claims;
  try {
    claims = await verifyFirebaseToken(body.idToken, env.FIREBASE_PROJECT_ID);
  } catch (err) {
    await recordFail(env, [`ip:${ip}`]);
    throw err;
  }
  const email = String(claims.email || '').toLowerCase();
  const allowed = String(env.ALLOWED_EMAILS || '').toLowerCase().split(',').map((e) => e.trim()).filter(Boolean);
  if (!email || !allowed.includes(email)) {
    await recordFail(env, [`ip:${ip}`]);
    throw new HttpError(403, 'Esta conta Google não tem acesso ao app.');
  }
  let row = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(email).first();
  if (!row) {
    const first = String(claims.name || email.split('@')[0]).trim().split(/\s+/)[0].slice(0, 40) || 'Usuário';
    const h = await hashPassword(b64url(crypto.getRandomValues(new Uint8Array(24)))); // senha aleatória: ninguém entra por senha
    const res = await env.DB.prepare('INSERT INTO users (name, username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?, ?)')
      .bind(first, email, h.pass_hash, h.salt, h.iterations).run();
    row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(res.meta.last_row_id).first();
  }
  const token = await createSession(env, row.id);
  return json({ user: publicUser(row, env) }, 200, { 'Set-Cookie': sessionCookie(url, token, SESSION_TTL_S) });
}

// Hash falso para gastar o mesmo tempo quando o usuário não existe.
const DUMMY_USER = { salt: b64(new Uint8Array(16)), iterations: PBKDF2_ITERATIONS, pass_hash: b64(new Uint8Array(32)) };

async function login(request, env, url) {
  const body = await readJson(request);
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase().slice(0, 30) : '';
  const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';
  const keys = [`ip:${clientIp(request)}`, `u:${username}`];
  await assertNotLocked(env, keys);

  const row = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
  const ok = await verifyPassword(password, row || DUMMY_USER);
  if (!row || !ok) {
    await recordFail(env, keys);
    throw new HttpError(401, 'Usuário ou senha incorretos.');
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(`u:${username}`).run();
  const token = await createSession(env, row.id);
  return json({ user: publicUser(row) }, 200, { 'Set-Cookie': sessionCookie(url, token, SESSION_TTL_S) });
}

async function assertNotLocked(env, keys) {
  const since = Math.floor(Date.now() / 1000) - LOGIN_WINDOW_S;
  for (const key of keys) {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND ts > ?').bind(key, since).first();
    if (n >= LOGIN_MAX_FAILS) throw new HttpError(429, 'Muitas tentativas. Aguarde 15 minutos e tente de novo.');
  }
}

async function recordFail(env, keys) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    ...keys.map((k) => env.DB.prepare('INSERT INTO login_attempts (key, ts) VALUES (?, ?)').bind(k, now)),
    env.DB.prepare('DELETE FROM login_attempts WHERE ts < ?').bind(now - LOGIN_WINDOW_S),
  ]);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      return await handleApi(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error('Erro interno:', err && err.stack ? err.stack : err);
      return json({ error: 'Erro interno. Tente novamente.' }, 500);
    }
  },
  // Cron diário (ver wrangler.jsonc): avisos de vencimento no celular.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sendDailyPush(env).catch((e) => console.error('Erro no push diário:', e && e.stack ? e.stack : e)));
  },
};

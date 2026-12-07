// Regras financeiras do app (sem DOM, testável no Node).

export const KIND_LABEL = {
  expense: 'Gasto',
  installment: 'Parcelado',
  fixed: 'Conta fixa',
  income: 'Renda',
};

export const monthIndex = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;

export function addMonths(m, n) {
  const idx = monthIndex(m) + n;
  const y = Math.floor(idx / 12);
  return `${String(y).padStart(4, '0')}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

export function currentMonth(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(m) {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1);
  return d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
}

// Este lançamento cai no mês `month`? Devolve { n, of } (parcela n de `of`) ou null.
export function occurrence(entry, month) {
  const offset = monthIndex(month) - monthIndex(entry.start_month);
  if (offset < 0) return null;
  const startInst = entry.start_installment || 1;
  const n = startInst + offset;
  if (entry.months !== null && entry.months !== undefined && n > entry.months) return null;
  return { n, of: entry.months ?? null };
}

const isPaidRow = (p) => !p.status || p.status === 'paid';
const isReservedRow = (p) => p.status === 'reserved';

// Quanto do valor do lançamento conta para `userId` (em centavos). A parte do parceiro é o que sobra,
// assim as duas partes sempre somam exatamente o valor total.
export function shareOf(entry, userId) {
  const mine = entry.owner_id === userId;
  if (entry.partner_only) return mine ? 0 : entry.amount_cents; // lançado só para a outra pessoa
  if (entry.kind === 'income') return mine ? entry.amount_cents : 0;
  if (entry.split_pct === null || entry.split_pct === undefined) return mine ? entry.amount_cents : 0;
  const ownerPart = Math.round((entry.amount_cents * entry.split_pct) / 100);
  return mine ? ownerPart : entry.amount_cents - ownerPart;
}

// scope: null/undefined = tudo que está visível (casal); { userId } = só a parte dessa pessoa.
export function summarize(entries, month, scope = null, payments = []) {
  let income = 0;
  let extraIncome = 0;
  let committed = 0;
  let paid = 0; // gastos já pagos (a sua parte, ou a soma das partes pagas no "Casal")
  let reserved = 0; // gastos separados/reservados (ainda não pagos, mas dinheiro guardado)
  let received = 0; // rendas já recebidas
  const payByEntry = new Map(); // id do lançamento -> Map(user_id -> payment row)
  for (const p of payments) {
    if (p.month !== month) continue;
    if (!payByEntry.has(p.entry_id)) payByEntry.set(p.entry_id, new Map());
    payByEntry.get(p.entry_id).set(p.user_id, p);
  }
  const byMethod = new Map();
  const byCategory = new Map();
  const items = [];

  for (const e of entries) {
    const occ = occurrence(e, month);
    if (!occ) continue;
    const pmap = payByEntry.get(e.id) || new Map();
    const who = [];
    const reservedBy = [];
    const paidMap = {};
    for (const [uid, p] of pmap.entries()) {
      paidMap[uid] = { status: p.status || 'paid', paid_cents: p.paid_cents ?? null };
      if (isPaidRow(p)) who.push(uid);
      else if (isReservedRow(p)) reservedBy.push(uid);
    }

    let cents = scope ? shareOf(e, scope.userId) : e.amount_cents;
    let doneCents = 0;
    let resCents = 0;
    if (scope) {
      const myP = pmap.get(scope.userId);
      if (myP && isPaidRow(myP)) {
        const eff = myP.paid_cents ?? cents;
        cents = eff;
        doneCents = eff;
      } else if (myP && isReservedRow(myP)) {
        resCents = cents;
      }
    } else {
      let delta = 0;
      for (const [uid, p] of pmap.entries()) {
        const baseShare = shareOf(e, uid);
        if (isPaidRow(p)) {
          const eff = p.paid_cents ?? baseShare;
          doneCents += eff;
          if (p.paid_cents != null) delta += p.paid_cents - baseShare;
        } else if (isReservedRow(p)) {
          resCents += baseShare;
        }
      }
      cents = Math.max(0, cents + delta);
    }

    items.push({ ...e, occ, share_cents: cents, paid_by: who, reserved_by: reservedBy, paid_map: paidMap });
    if (cents === 0) continue;
    if (e.kind === 'income') {
      received += doneCents;
      income += cents;
      if (isExtraIncome(e)) extraIncome += cents;
      continue;
    }
    paid += doneCents;
    reserved += resCents;
    committed += cents;
    const method = e.method || 'Sem forma definida';
    byMethod.set(method, (byMethod.get(method) || 0) + cents);
    byCategory.set(e.category, (byCategory.get(e.category) || 0) + cents);
  }

  const sortDesc = (map) => [...map.entries()].map(([name, cents]) => ({ name, cents })).sort((a, b) => b.cents - a.cents);
  return {
    income,
    baseIncome: income - extraIncome,
    extraIncome,
    committed,
    paid,
    reserved,
    toPay: Math.max(0, committed - paid),
    uncovered: Math.max(0, committed - paid - reserved),
    received,
    leftover: income - committed,
    pct: income > 0 ? (committed / income) * 100 : null,
    byMethod: sortDesc(byMethod),
    byCategory: sortDesc(byCategory),
    items,
  };
}

// level: none | ok | warn | danger
export function assess(income, committed, limitPct) {
  if (income <= 0) {
    return { level: 'none', title: 'Cadastre sua renda', text: 'Adicione seu salário para eu mostrar quanto da sua renda já está comprometido.' };
  }
  const pct = (committed / income) * 100;
  const limit = (income * limitPct) / 100;
  if (committed > income) {
    return { level: 'danger', title: 'Passou da renda', text: `Você já comprometeu mais do que ganha neste mês (faltam ${formatBRL(committed - income)}). Pare e revise antes de gastar mais.` };
  }
  if (committed > limit) {
    return { level: 'warn', title: 'Acima da sua meta', text: `Você está em ${pct.toFixed(0)}% da renda, acima da meta de ${limitPct}%. Só restam ${formatBRL(income - committed)} livres.` };
  }
  return { level: 'ok', title: 'Dentro da meta', text: `Você está em ${pct.toFixed(0)}% da renda, dentro da meta de ${limitPct}%. Ainda cabem ${formatBRL(limit - committed)} até a meta.` };
}

// "E se eu gastar mais X?"
export function simulate(income, committed, extra, limitPct) {
  const after = committed + extra;
  return { after, leftover: income - after, pct: income > 0 ? (after / income) * 100 : null, assessment: assess(income, after, limitPct) };
}

// Quanto dá para gastar por dia até o fim do mês (só para o mês corrente).
export function dailyBudget(leftover, month, now = new Date()) {
  if (month !== currentMonth(now) || leftover <= 0) return null;
  const y = now.getFullYear();
  const m = now.getMonth();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const daysLeft = daysInMonth - now.getDate() + 1;
  return { perDay: Math.floor(leftover / daysLeft), daysLeft };
}

export function formatBRL(cents) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// Aceita "52,90", "1.234,56", "52.90", "R$ 78", "500". Devolve centavos (inteiro) ou null.
export function parseBRL(text) {
  if (typeof text !== 'string') return null;
  let s = text.replace(/[R$\s]/g, '');
  if (!/^[\d.,]+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    // O último separador é o decimal; o outro é milhar.
    const dec = Math.max(lastComma, lastDot);
    s = s.slice(0, dec).replace(/[.,]/g, '') + '.' + s.slice(dec + 1);
  } else if (lastComma > -1) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (lastDot > -1) {
    const parts = s.split('.');
    const looksThousands = parts.length > 2 || (parts.length === 2 && parts[1].length === 3);
    s = looksThousands ? parts.join('') : s;
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

// Variação percentual contra o período anterior (null se não há base de comparação).
export function deltaPct(cur, prev) {
  if (!prev) return null;
  return ((cur - prev) / prev) * 100;
}

// Categorias: mês atual x mês anterior (na mesma visão), ordenadas pela maior das duas.
export function categoryCompare(entries, month, scope, payments = []) {
  const cur = summarize(entries, month, scope, payments).byCategory;
  const prev = summarize(entries, addMonths(month, -1), scope, payments).byCategory;
  const map = new Map();
  for (const r of cur) map.set(r.name, { name: r.name, cur: r.cents, prev: 0 });
  for (const r of prev) {
    const x = map.get(r.name) || { name: r.name, cur: 0, prev: 0 };
    x.prev = r.cents;
    map.set(r.name, x);
  }
  return [...map.values()].sort((a, b) => Math.max(b.cur, b.prev) - Math.max(a.cur, a.prev));
}

// Parcelas e contas com prazo que terminam nos próximos `horizon` meses: quanto liberam e a partir de quando.
export function endingCommitments(entries, month, scope, horizon = 6) {
  const out = [];
  for (const e of entries) {
    if (e.kind === 'income' || e.kind === 'expense' || e.months === null || e.months === undefined) continue;
    const last = addMonths(e.start_month, e.months - (e.start_installment || 1));
    const d = monthIndex(last) - monthIndex(month);
    if (d < 0 || d > horizon - 1) continue;
    const cents = scope ? shareOf(e, scope.userId) : e.amount_cents;
    if (cents > 0) out.push({ description: e.description, last, free_from: addMonths(last, 1), cents });
  }
  return out.sort((a, b) => monthIndex(a.last) - monthIndex(b.last));
}

// ---------- Análises ----------

// ok | warn | danger conforme o uso da renda e a meta definida.
export function levelOf(pct, limitPct) {
  if (pct === null) return 'none';
  if (pct > 100) return 'danger';
  if (pct > limitPct) return 'warn';
  return 'ok';
}

// Quanto da meta já foi usada: >= 0.8 "perto", >= 1 "estourou".
export function goalAlert(income, committed, limitPct) {
  if (income <= 0) return null;
  const used = committed / ((income * limitPct) / 100);
  if (committed > income) return { level: 'danger', title: 'Passou da renda', used };
  if (used >= 1) return { level: 'warn', title: 'Meta estourada', used };
  if (used >= 0.8) return { level: 'soon', title: 'Perto da meta', used };
  return { level: 'ok', title: 'Folga na meta', used };
}

// Ritmo do mês: quanto do mês já passou x quanto das contas já foi pago. Só faz sentido no mês corrente.
export function paceOfMonth(summary, month, now = new Date()) {
  if (month !== currentMonth(now)) return null;
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const elapsed = now.getDate() / days;
  const paidPct = summary.committed > 0 ? summary.paid / summary.committed : 0;
  let status = 'ontrack';
  if (summary.committed > 0 && summary.toPay <= 0) status = 'done';
  else if (paidPct >= elapsed + 0.15) status = 'ahead';
  else if (paidPct <= elapsed - 0.25) status = 'behind';
  return { elapsed, paidPct, status, daysLeft: days - now.getDate() + 1 };
}

// Linha do tempo: uso da renda mês a mês, meses de risco e onde o aperto alivia.
export function timeline(entries, startMonth, n, scope, payments, limitPct) {
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    const m = addMonths(startMonth, i);
    const sm = summarize(entries, m, scope, payments);
    rows.push({ m, income: sm.income, committed: sm.committed, pct: sm.pct, level: levelOf(sm.pct, limitPct) });
  }
  const risk = rows.filter((r) => r.pct !== null && r.pct >= 90);
  let relief = null;
  for (let i = 1; i < rows.length; i += 1) {
    const drop = rows[i - 1].committed - rows[i].committed;
    if (drop > 0 && (!relief || drop > relief.cents)) relief = { m: rows[i].m, cents: drop };
  }
  return { rows, risk, relief };
}

// Proporção justa: parte de cada um na renda do casal x parte de cada um nas contas.
export function fairness(entries, month, idA, idB, payments = []) {
  const a = summarize(entries, month, { userId: idA }, payments);
  const b = summarize(entries, month, { userId: idB }, payments);
  const inc = a.income + b.income;
  const cost = a.committed + b.committed;
  if (inc <= 0 || cost <= 0) return null;
  const incA = a.income / inc;
  const costA = a.committed / cost;
  return { incA, incB: 1 - incA, costA, costB: 1 - costA, gap: costA - incA, a, b };
}

// Contas divididas deste mês e quanto cada um ainda tem a pagar da própria parte.
export function openSplits(entries, month, payments, idA, idB) {
  const paidBy = new Map();
  for (const p of payments) {
    if (p.month !== month || !isPaidRow(p)) continue;
    if (!paidBy.has(p.entry_id)) paidBy.set(p.entry_id, new Set());
    paidBy.get(p.entry_id).add(p.user_id);
  }
  const rows = [];
  for (const e of entries) {
    if (e.kind === 'income' || e.split_pct === null || e.split_pct === undefined || !occurrence(e, month)) continue;
    const who = paidBy.get(e.id) || new Set();
    rows.push({
      id: e.id, description: e.description,
      a: shareOf(e, idA), b: shareOf(e, idB),
      paidA: who.has(idA), paidB: who.has(idB),
    });
  }
  return rows;
}

// Custos fixos (contas fixas e parcelas) x variáveis (gastos avulsos) na visão escolhida.
export function fixedWeight(entries, month, scope) {
  let fixed = 0;
  let variable = 0;
  let income = 0;
  for (const e of entries) {
    if (!occurrence(e, month)) continue;
    const cents = scope ? shareOf(e, scope.userId) : e.amount_cents;
    if (e.kind === 'income') income += cents;
    else if (e.kind === 'expense') variable += cents;
    else fixed += cents;
  }
  return { fixed, variable, income, fixedPct: income > 0 ? (fixed / income) * 100 : null };
}

// Texto do estado do outro: "online", "visto há 12 min", "visto há 3 h", "visto em 20/11" ou "offline".
export function lastSeenText(lastSeenSec, online, nowSec = Date.now() / 1000) {
  if (online) return 'online';
  if (!lastSeenSec) return 'offline';
  const d = Math.max(0, nowSec - lastSeenSec);
  if (d < 3600) return `visto há ${Math.max(1, Math.round(d / 60))} min`;
  if (d < 86400) return `visto há ${Math.round(d / 3600)} h`;
  const dt = new Date(lastSeenSec * 1000);
  return `visto em ${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

// ---------- Vencimentos ----------

export const DUE_SOON_DAYS = 3; // "vence em breve" = de hoje até 3 dias à frente

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// Data de vencimento do lançamento no mês `month` (dia limitado ao último dia do mês). null = sem vencimento.
export function dueDateOf(entry, month) {
  if (!entry.due_day) return null;
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1;
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(entry.due_day, last));
}

// Estado do vencimento: none | paid | overdue | today | soon | open. days = dias até vencer (negativo = atraso).
export function dueStatus(entry, month, paid, now = new Date()) {
  const due = dueDateOf(entry, month);
  if (!due) return { state: 'none', days: null, due: null };
  const days = Math.round((startOfDay(due) - startOfDay(now)) / 86400000);
  let state = 'open';
  if (paid) state = 'paid';
  else if (days < 0) state = 'overdue';
  else if (days === 0) state = 'today';
  else if (days <= DUE_SOON_DAYS) state = 'soon';
  return { state, days, due };
}

export function dueText(st, income = false) {
  if (!st || st.state === 'none') return '';
  const d = String(st.due.getDate());
  const n = Math.abs(st.days);
  const dias = `${n} dia${n === 1 ? '' : 's'}`;
  if (income) {
    return { paid: `recebido · dia ${d}`, overdue: `era para o dia ${d}`, today: 'cai hoje', soon: `cai em ${dias}`, open: `cai dia ${d}` }[st.state];
  }
  return { paid: `pago · dia ${d}`, overdue: `atrasada há ${dias}`, today: 'vence hoje', soon: `vence em ${dias}`, open: `vence dia ${d}` }[st.state];
}

// Vencimentos de quem ainda não pagou: atrasados (mês anterior e atual) e os dos próximos `horizonDays` dias.
export function upcomingDues(entries, payments, userId, now = new Date(), horizonDays = 14) {
  const cur = currentMonth(now);
  const out = [];
  for (const m of [addMonths(cur, -1), cur, addMonths(cur, 1)]) {
    for (const e of entries) {
      if (e.kind === 'income' || !e.due_day || !occurrence(e, m)) continue;
      const share = shareOf(e, userId);
      if (share <= 0) continue;
      if (payments.some((p) => p.entry_id === e.id && p.month === m && p.user_id === userId && isPaidRow(p))) continue;
      const status = dueStatus(e, m, false, now);
      if (status.state === 'overdue' || status.days <= horizonDays) out.push({ entry: e, month: m, share, status });
    }
  }
  return out.sort((a, b) => a.status.days - b.status.days);
}

// Decide o que merece AVISO a partir da lista de `upcomingDues`.
// Retorna { level: 'none' | 'warn' | 'danger', items: [{ entry, status, share }] } (items já na ordem em que aparecem).
export function dueAlerts(list) {
  // Política: avisa atrasadas (danger), as que vencem hoje e as que vencem em até 3 dias (warn).
  const items = list.filter((d) => ['overdue', 'today', 'soon'].includes(d.status.state));
  const level = items.some((d) => d.status.state === 'overdue') ? 'danger' : items.length ? 'warn' : 'none';
  return { level, items };
}

// Resumo em texto, só com contagens (sem nomes nem valores): "1 atrasada · 2 vencem em breve".
export function alertSummary(items) {
  const count = (st) => items.filter((d) => d.status.state === st).length;
  const late = count('overdue');
  const soon = count('today') + count('soon');
  const parts = [];
  if (late) parts.push(`${late} atrasada${late > 1 ? 's' : ''}`);
  if (soon) parts.push(`${soon} vence${soon > 1 ? 'm' : ''} em breve`);
  return parts.join(' · ');
}

// Calendário do mês: por dia do vencimento, quanto vence (cents), quanto ainda está em aberto e quais contas.
export function calendarDays(entries, payments, month, scope = null) {
  const payers = new Map();
  for (const p of payments) {
    if (p.month !== month || !isPaidRow(p)) continue;
    if (!payers.has(p.entry_id)) payers.set(p.entry_id, []);
    payers.get(p.entry_id).push(p.user_id);
  }
  const out = new Map();
  for (const e of entries) {
    if (e.kind === 'income' || !e.due_day || !occurrence(e, month)) continue;
    const cents = scope ? shareOf(e, scope.userId) : e.amount_cents;
    if (cents === 0) continue;
    const who = payers.get(e.id) || [];
    const done = scope ? (who.includes(scope.userId) ? cents : 0) : who.reduce((t, uid) => t + shareOf(e, uid), 0);
    const day = dueDateOf(e, month).getDate();
    const cur = out.get(day) || { cents: 0, open: 0, items: [] };
    cur.cents += cents;
    cur.open += Math.max(0, cents - done);
    cur.items.push({ description: e.description, cents });
    out.set(day, cur);
  }
  return out;
}

// ---------- Extrato comparativo ----------

// Lista de meses de `from` a `to` (inclusive), no máximo 24.
export function monthsBetween(from, to, max = 24) {
  let a = from;
  let b = to;
  if (monthIndex(a) > monthIndex(b)) [a, b] = [b, a];
  const out = [];
  for (let m = a; monthIndex(m) <= monthIndex(b) && out.length < max; m = addMonths(m, 1)) out.push(m);
  return out;
}

// Totais de vários meses juntos, na visão escolhida (scope null = tudo que está visível).
export function periodSummary(entries, months, scope = null, payments = []) {
  const t = { income: 0, committed: 0, paid: 0, received: 0, byCategory: new Map() };
  for (const m of months) {
    const s = summarize(entries, m, scope, payments);
    t.income += s.income;
    t.committed += s.committed;
    t.paid += s.paid;
    t.received += s.received;
    for (const r of s.byCategory) t.byCategory.set(r.name, (t.byCategory.get(r.name) || 0) + r.cents);
  }
  return t;
}

// Categorias de dois períodos lado a lado, da maior para a menor.
export function compareCategories(curMap, prevMap) {
  const names = new Set([...curMap.keys(), ...prevMap.keys()]);
  return [...names]
    .map((name) => ({ name, cur: curMap.get(name) || 0, prev: prevMap.get(name) || 0 }))
    .sort((a, b) => Math.max(b.cur, b.prev) - Math.max(a.cur, a.prev));
}

// ---------- Acerto do casal e alerta de duplicidade (v1.6) ----------

// Quanto falta acertar entre o casal neste mês (contas lançadas por um que pertencem total ou parcialmente ao outro).
export function coupleSettlement(entries, month, payments, myId, partnerId) {
  const payMap = new Map();
  for (const p of payments) {
    if (p.month !== month) continue;
    payMap.set(`${p.entry_id}:${p.user_id}`, p);
  }
  let partnerOwesMe = 0;
  let iOwePartner = 0;
  const items = [];
  for (const e of entries) {
    if (e.kind === 'income' || e.is_private || !occurrence(e, month)) continue;
    if (e.owner_id === myId) {
      const base = shareOf(e, partnerId);
      if (base <= 0) continue;
      const p = payMap.get(`${e.id}:${partnerId}`);
      const settled = Boolean(p && isPaidRow(p));
      const cents = settled && p.paid_cents != null ? p.paid_cents : base;
      items.push({ entry: e, cents, settled, direction: 'in' });
      if (!settled) partnerOwesMe += cents;
    } else if (e.owner_id === partnerId) {
      const base = shareOf(e, myId);
      if (base <= 0) continue;
      const p = payMap.get(`${e.id}:${myId}`);
      const settled = Boolean(p && isPaidRow(p));
      const cents = settled && p.paid_cents != null ? p.paid_cents : base;
      items.push({ entry: e, cents, settled, direction: 'out' });
      if (!settled) iOwePartner += cents;
    }
  }
  return { partnerOwesMe, iOwePartner, net: partnerOwesMe - iOwePartner, items };
}

const GENERIC_METHODS = new Set([
  'pix', 'dinheiro', 'debito', 'deposito', 'deposito bancario', 'transferencia', 'boleto',
  'sem forma definida', 'outros', 'cartao', 'emprestimo', 'faculdade',
]);

function normText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Identifica renda extra / ajuda pontual (para destacar em cor separada no gráfico).
export function isExtraIncome(e) {
  if (!e || e.kind !== 'income') return false;
  const d = normText(e.description);
  if (d.includes('extra') || d.includes('ajuda') || d.includes('reembolso') || d.includes('bonus')) return true;
  if (d.includes('salario')) return false;
  return e.months === 1;
}

const PRIORITY_CATS = new Set(['cartao', 'emprestimo']);

// Sugere onde aplicar um valor extra recebido agora, priorizando atrasadas, vencimentos mais próximos e cartões/empréstimos.
export function suggestPayoff(entries, month, extraCents, scope, payments = [], now = new Date()) {
  if (!extraCents || extraCents <= 0) return { plan: [], remaining: 0 };
  const s = summarize(entries, month, scope, payments);
  const uid = scope ? scope.userId : null;
  const open = [];
  for (const item of s.items) {
    if (item.kind === 'income' || item.share_cents <= 0) continue;
    const isPaid = uid ? item.paid_by.includes(uid) : item.paid_by.length > 0;
    const isRes = uid ? item.reserved_by.includes(uid) : item.reserved_by.length > 0;
    if (isPaid || isRes) continue;
    const st = dueStatus(item, month, false, now);
    const rank = { overdue: 0, today: 1, soon: 2, open: 3, none: 4 }[st.state] ?? 4;
    const highRisk = PRIORITY_CATS.has(normText(item.category)) ? 0 : 1;
    open.push({ entry: item, share: item.share_cents, st, rank, highRisk, dueDay: item.due_day || 99 });
  }
  open.sort((a, b) => a.rank - b.rank || a.dueDay - b.dueDay || a.highRisk - b.highRisk || a.share - b.share);

  let rem = extraCents;
  const plan = [];
  for (const o of open) {
    if (rem <= 0) break;
    const apply = Math.min(rem, o.share);
    plan.push({ entry: o.entry, share: o.share, apply, full: apply >= o.share, status: o.st });
    rem -= apply;
  }
  return { plan, remaining: rem };
}

function stripCardPrefix(s) {
  return s.replace(/^(cartao|fatura|banco)\s+/, '').trim();
}

// Detecta possível contagem em dobro: uma fatura de cartão (ex.: "Inter" ou "C6 bank")
// no mesmo mês em que há outro gasto avulso/fixo com forma de pagamento igual a esse cartão.
export function duplicateWarnings(entries, month, scope = null) {
  const active = [];
  for (const e of entries) {
    if (e.kind === 'income' || !occurrence(e, month)) continue;
    const cents = scope ? shareOf(e, scope.userId) : e.amount_cents;
    if (cents <= 0) continue;
    active.push({ entry: e, cents, nDesc: normText(e.description), nMethod: normText(e.method) });
  }

  const out = [];
  const seenCardIds = new Set();
  for (const a of active) {
    if (seenCardIds.has(a.entry.id)) continue;
    const cardKey = stripCardPrefix(a.nDesc);
    if (cardKey.length < 2 || GENERIC_METHODS.has(cardKey) || GENERIC_METHODS.has(a.nDesc)) continue;
    // Considera "fatura do cartão" quando a descrição coincide com o próprio método (ex.: Inter / Inter) ou começa com "cartão/fatura".
    const methodKey = stripCardPrefix(a.nMethod);
    const looksLikeBill = (methodKey && (cardKey === methodKey || cardKey.includes(methodKey) || methodKey.includes(cardKey)))
      || /^(cartao|fatura)\s+/.test(a.nDesc);
    if (!looksLikeBill) continue;

    const others = active.filter((b) => {
      if (b.entry.id === a.entry.id) return false;
      const bMethod = stripCardPrefix(b.nMethod);
      if (!bMethod || GENERIC_METHODS.has(bMethod) || GENERIC_METHODS.has(b.nMethod)) return false;
      const sameCard = bMethod === cardKey || (cardKey.length >= 4 && bMethod.includes(cardKey)) || (bMethod.length >= 4 && cardKey.includes(bMethod));
      if (!sameCard) return false;
      // Evita parear duas faturas do mesmo cartão entre si
      const bDesc = stripCardPrefix(b.nDesc);
      return bDesc !== cardKey;
    });
    if (!others.length) continue;
    seenCardIds.add(a.entry.id);
    out.push({
      cardEntry: a.entry,
      cardCents: a.cents,
      items: others.map((x) => ({ entry: x.entry, cents: x.cents })),
      overlapCents: others.reduce((t, x) => t + x.cents, 0),
    });
  }
  return out;
}

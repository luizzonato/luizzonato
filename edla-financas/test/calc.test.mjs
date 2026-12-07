import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, occurrence, summarize, assess, simulate, parseBRL, formatBRL, dailyBudget } from '../public/calc.js';

const e = (o) => ({ id: 1, description: 'x', method: '', category: 'Outros', months: o.kind === 'expense' ? 1 : null, note: '', ...o });

test('addMonths atravessa o ano', () => {
  assert.equal(addMonths('2026-11', 1), '2026-12');
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
});

test('occurrence: parcelas e meses fora do intervalo', () => {
  const p = e({ kind: 'installment', amount_cents: 7800, start_month: '2026-10', months: 3 });
  assert.equal(occurrence(p, '2026-09'), null);
  assert.deepEqual(occurrence(p, '2026-10'), { n: 1, of: 3 });
  assert.deepEqual(occurrence(p, '2026-12'), { n: 3, of: 3 });
  assert.equal(occurrence(p, '2027-01'), null);
  const f = e({ kind: 'fixed', amount_cents: 100, start_month: '2026-01' });
  assert.deepEqual(occurrence(f, '2030-05'), { n: 53, of: null });
});

test('summarize reproduz o exemplo da Edla', () => {
  const entries = [
    e({ kind: 'income', amount_cents: 300000, start_month: '2026-01', description: 'Salário' }),
    e({ kind: 'expense', amount_cents: 50000, start_month: '2026-11', method: 'Nubank', category: 'Cartão' }),
    e({ kind: 'fixed', amount_cents: 17000, start_month: '2026-06', months: 36, method: 'Empréstimo carro', category: 'Empréstimo' }),
    e({ kind: 'expense', amount_cents: 27800, start_month: '2026-11', method: 'Shopee', category: 'Empréstimo' }),
    e({ kind: 'installment', amount_cents: 7800, start_month: '2026-09', months: 10, method: 'Amazon', category: 'Compras' }),
    e({ kind: 'expense', amount_cents: 9999, start_month: '2026-10', method: 'Nubank' }), // outro mês
  ];
  const s = summarize(entries, '2026-11');
  assert.equal(s.income, 300000);
  assert.equal(s.committed, 50000 + 17000 + 27800 + 7800);
  assert.equal(s.leftover, 300000 - 102600);
  assert.ok(Math.abs(s.pct - 34.2) < 0.01);
  assert.equal(s.byMethod[0].name, 'Nubank');
});

test('assess: níveis', () => {
  assert.equal(assess(0, 100, 70).level, 'none');
  assert.equal(assess(100000, 50000, 70).level, 'ok');
  assert.equal(assess(100000, 80000, 70).level, 'warn');
  assert.equal(assess(100000, 120000, 70).level, 'danger');
});

test('simulate soma o gasto extra', () => {
  const r = simulate(100000, 60000, 20000, 70);
  assert.equal(r.after, 80000);
  assert.equal(r.leftover, 20000);
  assert.equal(r.assessment.level, 'warn');
});

test('parseBRL', () => {
  assert.equal(parseBRL('52,90'), 5290);
  assert.equal(parseBRL('1.234,56'), 123456);
  assert.equal(parseBRL('52.90'), 5290);
  assert.equal(parseBRL('R$ 78'), 7800);
  assert.equal(parseBRL('1.000'), 100000);
  assert.equal(parseBRL('1,234.56'), 123456);
  assert.equal(parseBRL('abc'), null);
  assert.equal(parseBRL(''), null);
  assert.equal(parseBRL('1,234'), null);
});

test('formatBRL', () => {
  assert.match(formatBRL(123456), /1\.234,56/);
});

test('dailyBudget só no mês corrente', () => {
  const now = new Date(2026, 10, 27); // 27/nov
  assert.deepEqual(dailyBudget(40000, '2026-11', now), { perDay: 10000, daysLeft: 4 });
  assert.equal(dailyBudget(40000, '2026-10', now), null);
  assert.equal(dailyBudget(-5, '2026-11', now), null);
});

import { shareOf, summarize as sum2 } from '../public/calc.js';
test('divisão: as duas partes somam o total e cada um vê a sua', () => {
  const e = { kind: 'fixed', amount_cents: 10001, start_month: '2026-12', months: 12, category: 'Outros', method: '', owner_id: 1, split_pct: 50 };
  assert.equal(shareOf(e, 1) + shareOf(e, 2), 10001);
  assert.equal(sum2([e], '2026-12', { userId: 1 }).committed, 5001);
  assert.equal(sum2([e], '2026-12', { userId: 2 }).committed, 5000);
  assert.equal(sum2([e], '2026-12').committed, 10001);
});
test('conta sem divisão conta só para quem lançou; renda é pessoal', () => {
  const g = { kind: 'fixed', amount_cents: 20000, start_month: '2026-12', months: null, category: 'Outros', method: '', owner_id: 1, split_pct: null };
  const r = { kind: 'income', amount_cents: 500000, start_month: '2026-12', months: null, category: 'Renda', method: '', owner_id: 2, split_pct: null };
  assert.equal(sum2([g, r], '2026-12', { userId: 2 }).committed, 0);
  assert.equal(sum2([g, r], '2026-12', { userId: 2 }).income, 500000);
  assert.equal(sum2([g, r], '2026-12', { userId: 1 }).income, 0);
});

test('pago: sua parte, soma do casal e recebido', () => {
  const d = { kind: 'fixed', amount_cents: 10000, start_month: '2026-12', months: null, category: 'Outros', method: '', owner_id: 1, split_pct: 50, id: 7 };
  const r = { kind: 'income', amount_cents: 300000, start_month: '2026-12', months: null, category: 'Renda', method: '', owner_id: 1, split_pct: null, id: 8 };
  const pays = [{ entry_id: 7, month: '2026-12', user_id: 1 }, { entry_id: 8, month: '2026-12', user_id: 1 }, { entry_id: 7, month: '2027-01', user_id: 2 }];
  const me = sum2([d, r], '2026-12', { userId: 1 }, pays);
  assert.equal(me.paid, 5000); assert.equal(me.toPay, 0); assert.equal(me.received, 300000);
  const her = sum2([d, r], '2026-12', { userId: 2 }, pays);
  assert.equal(her.paid, 0); assert.equal(her.toPay, 5000);
  const couple = sum2([d, r], '2026-12', null, pays);
  assert.equal(couple.paid, 5000); assert.equal(couple.toPay, 5000);
  assert.equal(sum2([d], '2027-01', { userId: 2 }, pays).toPay, 0); // pago em outro mês não vale
});

import { deltaPct, categoryCompare, endingCommitments } from '../public/calc.js';
test('comparativos: variação, categorias e compromissos que terminam', () => {
  assert.equal(deltaPct(150, 100), 50);
  assert.equal(deltaPct(5, 0), null);
  const base = { method: '', note: '', owner_id: 1, split_pct: null };
  const es = [
    { ...base, id: 1, kind: 'fixed', description: 'Net', amount_cents: 10000, category: 'Casa', start_month: '2026-10', months: null },
    { ...base, id: 2, kind: 'installment', description: 'Sofá', amount_cents: 20000, category: 'Casa', start_month: '2026-11', months: 3 },
    { ...base, id: 3, kind: 'expense', description: 'Pizza', amount_cents: 5000, category: 'Comida', start_month: '2026-12', months: 1 },
  ];
  const cc = categoryCompare(es, '2026-12', { userId: 1 });
  assert.deepEqual(cc.find((r) => r.name === 'Casa'), { name: 'Casa', cur: 30000, prev: 30000 });
  assert.deepEqual(cc.find((r) => r.name === 'Comida'), { name: 'Comida', cur: 5000, prev: 0 });
  const end = endingCommitments(es, '2026-12', { userId: 1 });
  assert.equal(end.length, 1);
  assert.equal(end[0].free_from, '2027-02');
  assert.equal(end[0].cents, 20000);
});

import { goalAlert, paceOfMonth, timeline, fairness, openSplits, fixedWeight } from '../public/calc.js';
test('análises: alerta de meta, ritmo, linha do tempo, equilíbrio, divididas e custos fixos', () => {
  assert.equal(goalAlert(100000, 85000, 100).level, 'soon');
  assert.equal(goalAlert(100000, 105000, 100).level, 'danger');
  assert.equal(goalAlert(0, 10, 70), null);

  const base = { method: '', note: '', category: 'Outros', split_pct: null };
  const es = [
    { ...base, id: 1, owner_id: 1, kind: 'income', description: 'Sal L', amount_cents: 600000, start_month: '2026-12', months: null },
    { ...base, id: 2, owner_id: 2, kind: 'income', description: 'Sal E', amount_cents: 400000, start_month: '2026-12', months: null },
    { ...base, id: 3, owner_id: 1, kind: 'fixed', description: 'Empréstimo', amount_cents: 200000, start_month: '2026-12', months: 2, split_pct: 50 },
    { ...base, id: 4, owner_id: 1, kind: 'expense', description: 'Pizza', amount_cents: 10000, start_month: '2026-12', months: 1 },
  ];
  const t = timeline(es, '2026-12', 3, null, [], 70);
  assert.equal(t.rows.length, 3);
  assert.ok(t.relief && t.relief.m === '2027-02'); // empréstimo termina em jan; some em fev
  const f = fairness(es, '2026-12', 1, 2);
  assert.ok(Math.abs(f.incA - 0.6) < 1e-9);
  const sp = openSplits(es, '2026-12', [{ entry_id: 3, month: '2026-12', user_id: 1 }], 1, 2);
  assert.equal(sp.length, 1); assert.equal(sp[0].a, 100000); assert.equal(sp[0].paidA, true); assert.equal(sp[0].paidB, false);
  const w = fixedWeight(es, '2026-12', { userId: 1 });
  assert.equal(w.fixed, 100000); assert.equal(w.variable, 10000); assert.equal(w.income, 600000);
  const hoje = new Date(2026, 11, 5);
  assert.equal(paceOfMonth({ committed: 100, paid: 0, toPay: 100 }, '2026-12', hoje).status, 'ontrack');
  assert.equal(paceOfMonth({ committed: 100, paid: 100, toPay: 0 }, '2026-12', hoje).status, 'done');
  assert.equal(paceOfMonth({ committed: 100, paid: 0, toPay: 100 }, '2026-11', hoje), null);
});

import { lastSeenText } from '../public/calc.js';
test('presença: texto do último acesso', () => {
  const agora = 1_800_000_000;
  assert.equal(lastSeenText(agora - 5, true, agora), 'online');
  assert.equal(lastSeenText(null, false, agora), 'offline');
  assert.equal(lastSeenText(agora - 600, false, agora), 'visto há 10 min');
  assert.equal(lastSeenText(agora - 7200, false, agora), 'visto há 2 h');
  assert.match(lastSeenText(agora - 3 * 86400, false, agora), /^visto em \d\d\/\d\d$/);
});

import { dueDateOf, dueStatus, dueText, upcomingDues, calendarDays } from '../public/calc.js';
test('vencimentos: data por mês, estados, texto, próximos e calendário', () => {
  const base = { method: '', note: '', category: 'Outros', split_pct: null, owner_id: 1, months: null };
  // dia 31 em fevereiro vira dia 28
  assert.equal(dueDateOf({ due_day: 31 }, '2027-02').getDate(), 28);
  assert.equal(dueDateOf({ due_day: null }, '2027-02'), null);

  const e = { ...base, id: 1, kind: 'fixed', description: 'Internet', amount_cents: 10000, start_month: '2026-10', due_day: 10 };
  const hoje = new Date(2026, 10, 8); // 08/11/2026
  assert.equal(dueStatus(e, '2026-11', false, hoje).state, 'soon');
  assert.equal(dueStatus(e, '2026-11', false, new Date(2026, 10, 10)).state, 'today');
  assert.equal(dueStatus(e, '2026-11', false, new Date(2026, 10, 12)).state, 'overdue');
  assert.equal(dueStatus(e, '2026-11', true, new Date(2026, 10, 12)).state, 'paid');
  assert.equal(dueStatus(e, '2026-11', false, new Date(2026, 10, 1)).state, 'open');
  assert.equal(dueText(dueStatus(e, '2026-11', false, new Date(2026, 10, 12))), 'atrasada há 2 dias');
  assert.equal(dueText(dueStatus(e, '2026-11', false, new Date(2026, 10, 10))), 'vence hoje');

  // próximos: atrasada do mês passado aparece primeiro; paga some; renda não entra
  const e2 = { ...base, id: 2, kind: 'fixed', description: 'Luz', amount_cents: 20000, start_month: '2026-09', due_day: 20 };
  const r = { ...base, id: 3, kind: 'income', description: 'Salário', amount_cents: 500000, start_month: '2026-09', due_day: 5 };
  const lista = upcomingDues([e, e2, r], [{ entry_id: 1, month: '2026-11', user_id: 1 }], 1, new Date(2026, 10, 15), 14);
  assert.ok(lista.every((x) => x.entry.kind !== 'income'));
  assert.equal(lista[0].status.state, 'overdue'); // Internet de outubro (dia 10, não paga)
  assert.ok(!lista.some((x) => x.entry.id === 1 && x.month === '2026-11')); // paga em novembro
  assert.ok(lista.some((x) => x.entry.id === 2 && x.month === '2026-11' && x.status.state === 'open'));

  // calendário: soma por dia e marca o que está em aberto
  const cal = calendarDays([e, e2], [{ entry_id: 1, month: '2026-11', user_id: 1 }], '2026-11', { userId: 1 });
  assert.equal(cal.get(10).cents, 10000);
  assert.equal(cal.get(10).open, 0);
  assert.equal(cal.get(20).open, 20000);
});

test('só para a outra pessoa: quem lançou não paga nada, o outro paga tudo', () => {
  const e = { kind: 'fixed', amount_cents: 20000, start_month: '2026-12', months: null, category: 'Empréstimo', method: '', owner_id: 1, split_pct: null, partner_only: 1 };
  assert.equal(shareOf(e, 1), 0);
  assert.equal(shareOf(e, 2), 20000);
  assert.equal(sum2([e], '2026-12', { userId: 1 }).committed, 0);
  assert.equal(sum2([e], '2026-12', { userId: 2 }).committed, 20000);
  assert.equal(sum2([e], '2026-12').committed, 20000); // no Casal conta uma vez só
  const r = { ...e, kind: 'income', category: 'Renda', amount_cents: 300000 };
  assert.equal(sum2([r], '2026-12', { userId: 2 }).income, 300000); // renda lançada para ela é dela
  assert.equal(sum2([r], '2026-12', { userId: 1 }).income, 0);
});

import { coupleSettlement, duplicateWarnings } from '../public/calc.js';
test('v1.6: parcela inicial no meio (ex.: 2/5)', () => {
  const p = e({ kind: 'installment', amount_cents: 1954, start_month: '2026-12', months: 5, start_installment: 2, owner_id: 1 });
  assert.equal(occurrence(p, '2026-11'), null);
  assert.deepEqual(occurrence(p, '2026-12'), { n: 2, of: 5 });
  assert.deepEqual(occurrence(p, '2027-03'), { n: 5, of: 5 });
  assert.equal(occurrence(p, '2027-04'), null);
  const end = endingCommitments([p], '2026-12', { userId: 1 }, 6);
  assert.equal(end.length, 1);
  assert.equal(end[0].last, '2027-03');
  assert.equal(end[0].free_from, '2027-04');
});

test('v1.6: status reservado e valor real pago na baixa (só naquele mês)', () => {
  const emp = e({ id: 10, kind: 'installment', amount_cents: 34484, start_month: '2026-12', months: 9, owner_id: 1, due_day: 10 });
  const alug = e({ id: 11, kind: 'fixed', amount_cents: 120000, start_month: '2026-12', months: null, owner_id: 1, due_day: 17 });
  const pays = [
    { entry_id: 10, month: '2026-12', user_id: 1, status: 'paid', paid_cents: 34159 },
    { entry_id: 11, month: '2026-12', user_id: 1, status: 'reserved', paid_cents: null },
  ];
  const dez = sum2([emp, alug], '2026-12', { userId: 1 }, pays);
  assert.equal(dez.committed, 34159 + 120000);
  assert.equal(dez.paid, 34159);
  assert.equal(dez.reserved, 120000);
  assert.equal(dez.toPay, 120000);
  assert.equal(dez.uncovered, 0);
  // Mês seguinte continua com o valor original da série (344,84)
  const jan = sum2([emp], '2027-01', { userId: 1 }, pays);
  assert.equal(jan.committed, 34484);
  assert.equal(jan.paid, 0);
  // Conta reservada ainda aparece nos próximos vencimentos para lembrar de transferir
  const dues = upcomingDues([emp, alug], pays, 1, new Date(2026, 11, 10), 14);
  assert.equal(dues.length, 1);
  assert.equal(dues[0].entry.id, 11);
});

test('v1.6: acerto do casal (divididas + só parceiro)', () => {
  const iphone = e({ id: 1, kind: 'installment', description: 'iPhone', amount_cents: 99100, start_month: '2026-12', months: 10, owner_id: 1, split_pct: 50 });
  const amazon = e({ id: 2, kind: 'installment', description: 'Amazon 4x', amount_cents: 8304, start_month: '2026-12', months: 4, owner_id: 1, partner_only: 1 });
  const dela = e({ id: 3, kind: 'expense', description: 'Mercado', amount_cents: 10000, start_month: '2026-12', owner_id: 2, split_pct: 50 });
  const pays = [{ entry_id: 1, month: '2026-12', user_id: 2, status: 'paid' }]; // parceiro já pagou iPhone
  const st = coupleSettlement([iphone, amazon, dela], '2026-12', pays, 1, 2);
  assert.equal(st.partnerOwesMe, 8304);
  assert.equal(st.iOwePartner, 5000);
  assert.equal(st.net, 3304);
  assert.equal(st.items.length, 3);
});

test('v1.6: alerta de possível duplicidade em fatura de cartão', () => {
  const inter = e({ id: 1, kind: 'expense', description: 'Inter', amount_cents: 15724, method: 'Inter', start_month: '2026-12', owner_id: 1 });
  const tp = e({ id: 2, kind: 'fixed', description: 'TotalPass', amount_cents: 8990, method: 'Inter', start_month: '2026-12', owner_id: 1 });
  const pix1 = e({ id: 3, kind: 'expense', description: 'Pix', amount_cents: 5000, method: 'Pix', start_month: '2026-12', owner_id: 1 });
  const pix2 = e({ id: 4, kind: 'expense', description: 'Feira', amount_cents: 3000, method: 'Pix', start_month: '2026-12', owner_id: 1 });
  const warns = duplicateWarnings([inter, tp, pix1, pix2], '2026-12', { userId: 1 });
  assert.equal(warns.length, 1);
  assert.equal(warns[0].cardEntry.id, 1);
  assert.equal(warns[0].overlapCents, 8990);
});

import { isExtraIncome, suggestPayoff } from '../public/calc.js';
test('v1.7: renda extra separada da renda base + sugestão de qual conta pagar', () => {
  const sal = e({ id: 1, kind: 'income', description: 'Salário', amount_cents: 362697, start_month: '2026-12', months: 1, owner_id: 1 });
  const ext = e({ id: 2, kind: 'income', description: 'Renda extra', amount_cents: 35930, start_month: '2026-12', months: 1, owner_id: 1 });
  assert.equal(isExtraIncome(sal), false);
  assert.equal(isExtraIncome(ext), true);
  const s = sum2([sal, ext], '2026-12', { userId: 1 });
  assert.equal(s.baseIncome, 362697);
  assert.equal(s.extraIncome, 35930);

  const tp = e({ id: 3, kind: 'fixed', description: 'TotalPass', amount_cents: 8990, start_month: '2026-12', due_day: 10, owner_id: 1 });
  const age = e({ id: 4, kind: 'fixed', description: 'Age Fibra', amount_cents: 13990, start_month: '2026-12', due_day: 15, owner_id: 1 });
  const alug = e({ id: 5, kind: 'fixed', description: 'Aluguel', amount_cents: 120000, start_month: '2026-12', due_day: 17, owner_id: 1 });
  const c6 = e({ id: 6, kind: 'expense', description: 'C6 bank', amount_cents: 84502, start_month: '2026-12', due_day: 21, owner_id: 1 });
  const pays = [{ entry_id: 5, month: '2026-12', user_id: 1, status: 'reserved' }]; // Aluguel já separado não entra
  const sug = suggestPayoff([tp, age, alug, c6], '2026-12', 25000, { userId: 1 }, pays, new Date(2026, 11, 7));
  assert.equal(sug.plan.length, 3);
  assert.equal(sug.plan[0].entry.id, 3); assert.equal(sug.plan[0].full, true); // TotalPass dia 10 (soon)
  assert.equal(sug.plan[1].entry.id, 4); assert.equal(sug.plan[1].full, true); // Age dia 15
  assert.equal(sug.plan[2].entry.id, 6); assert.equal(sug.plan[2].full, false); assert.equal(sug.plan[2].apply, 25000 - 8990 - 13990);
  assert.equal(sug.remaining, 0);
});

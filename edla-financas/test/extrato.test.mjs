import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import { buildExtrato, extratoFileName } from '../public/extrato.js';
import { monthsBetween, periodSummary, compareCategories } from '../public/calc.js';

const base = { method: '', note: '', due_day: null, is_private: 0, partner_only: 0, split_pct: null, owner_id: 1, created_by: 'Luiz' };
const e = (o) => ({ months: o.kind === 'expense' ? 1 : null, ...base, ...o });
const entries = [
  e({ id: 1, kind: 'installment', description: 'Empréstimo Carro', amount_cents: 34484, category: 'Empréstimo', start_month: '2026-12', months: 9, split_pct: 50 }),
  e({ id: 2, kind: 'installment', description: 'Mounjaro', amount_cents: 14423, category: 'Saúde', start_month: '2026-11', months: 8 }),
  e({ id: 3, kind: 'fixed', description: 'Aluguel', amount_cents: 120000, category: 'Casa', start_month: '2026-12', due_day: 17 }),
  e({ id: 4, kind: 'fixed', description: 'Faculdade', amount_cents: 52476, category: 'Contas', start_month: '2026-12', months: 12 }),
  e({ id: 5, kind: 'fixed', description: 'Internet fibra', amount_cents: 13949, category: 'Contas', start_month: '2026-12' }),
  e({ id: 6, kind: 'expense', description: 'Cartão C6 bank 😀', amount_cents: 60257, category: 'Cartão', start_month: '2026-12', due_day: 19 }),
  e({ id: 7, kind: 'expense', description: 'Shopee', amount_cents: 58265, category: 'Compras', start_month: '2027-01' }),
  e({ id: 8, kind: 'installment', description: 'Cartão Amazon', amount_cents: 1602, category: 'Compras', start_month: '2026-12', months: 3, partner_only: 1 }),
  e({ id: 9, kind: 'income', description: 'Salário', amount_cents: 650000, category: 'Renda', start_month: '2026-11', due_day: 5 }),
  e({ id: 10, kind: 'income', description: 'Salário Édila', amount_cents: 400000, category: 'Renda', start_month: '2026-11', owner_id: 2, created_by: 'Édila' }),
];
const payments = [{ entry_id: 3, month: '2026-12', user_id: 1 }, { entry_id: 9, month: '2026-12', user_id: 1 }];
const user = { id: 1, name: 'Luiz' };
const partner = { id: 2, name: 'Édila' };
const now = new Date(2026, 11, 20, 14, 5);

test('regras do comparativo: meses, totais do período e categorias lado a lado', () => {
  assert.deepEqual(monthsBetween('2026-11', '2027-01'), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(monthsBetween('2027-01', '2026-11'), ['2026-11', '2026-12', '2027-01']); // inverte sozinho
  assert.equal(monthsBetween('2020-01', '2030-12').length, 24); // limite
  const t = periodSummary(entries, ['2026-12'], { userId: 1 }, payments);
  assert.equal(t.income, 650000);
  assert.equal(t.byCategory.get('Casa'), 120000);
  assert.equal(t.byCategory.get('Compras') || 0, 0); // Amazon é só da Édila
  const rows = compareCategories(new Map([['A', 100], ['B', 50]]), new Map([['B', 80], ['C', 300]]));
  assert.deepEqual(rows.map((r) => r.name), ['C', 'A', 'B']);
  assert.equal(rows.find((r) => r.name === 'B').prev, 80);
});

for (const scope of ['me', 'couple']) {
  test(`gera o PDF (${scope}) com comparação, categorias e lançamentos`, () => {
    const doc = buildExtrato(jsPDF, { entries, payments, user, partner, scope, from: '2026-12', to: '2027-02', compare: 'prev', appName: 'Couple Bank', now });
    const buf = Buffer.from(doc.output('arraybuffer'));
    assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(doc.getNumberOfPages() >= 1);
    assert.ok(buf.length > 4000);
    if (process.env.EXTRATO_OUT) writeFileSync(`${process.env.EXTRATO_OUT}-${scope}.pdf`, buf);
  });
}

test('PDF sem comparação e só uma seção; nome do arquivo', () => {
  const doc = buildExtrato(jsPDF, { entries, payments, user, partner: null, scope: 'me', from: '2026-12', to: '2026-12', compare: 'none', sections: { summary: false, categories: true, entries: false }, now });
  assert.ok(Buffer.from(doc.output('arraybuffer')).length > 2000);
  assert.equal(extratoFileName('2026-12', '2026-12', 'Couple Bank'), 'extrato-couple-bank-2026-12.pdf');
  assert.equal(extratoFileName('2026-12', '2027-02', 'Couple Bank'), 'extrato-couple-bank-2026-12_a_2027-02.pdf');
});

test('período vazio não quebra', () => {
  const doc = buildExtrato(jsPDF, { entries: [], payments: [], user, partner, scope: 'couple', from: '2026-12', to: '2026-12', compare: 'prev', now });
  assert.ok(doc.getNumberOfPages() >= 1);
});

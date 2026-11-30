// Extrato comparativo em PDF. Roda no navegador: os dados não saem do aparelho.
// `buildExtrato` recebe a classe jsPDF (carregada sob demanda) e devolve o documento pronto.
import {
  summarize, shareOf, monthLabel, monthsBetween, addMonths, formatBRL, KIND_LABEL,
  periodSummary, compareCategories, dueStatus, deltaPct,
} from './calc.js';

const C = {
  primary: [91, 63, 203], pink: [255, 79, 163], ink: [36, 26, 53], muted: [122, 111, 140],
  line: [226, 220, 240], zebra: [246, 243, 253], head: [233, 227, 250], white: [255, 255, 255],
  ok: [27, 157, 107], bad: [217, 58, 79], warn: [190, 120, 0],
};
const PAGE = { w: 210, h: 297, m: 14 };
const CW = PAGE.w - PAGE.m * 2;

// As fontes padrão do PDF (Helvetica) só têm Latin-1: tira espaços especiais, emojis e símbolos fora dela.
const clean = (s) => String(s ?? '').replace(/[  ]/g, ' ').replace(/[^\x20-\x7E¡-ÿ]/g, '');
const brl = (c) => clean(formatBRL(c));
const sgn = (c) => `${c > 0 ? '+' : c < 0 ? '-' : ''}${brl(Math.abs(c))}`;
const pctTxt = (v) => (v === null || v === undefined ? '-' : `${v > 0 ? '+' : ''}${Math.round(v)}%`);
const two = (n) => String(n).padStart(2, '0');
const fmtDate = (d) => `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
const monthName = (m) => clean(monthLabel(m)).replace(/^./, (c) => c.toUpperCase());
const shortMonth = (m) => `${two(Number(m.slice(5, 7)))}/${m.slice(0, 4)}`;

function fit(doc, text, w) {
  let t = clean(text);
  if (doc.getTextWidth(t) <= w) return t;
  while (t.length > 1 && doc.getTextWidth(`${t}...`) > w) t = t.slice(0, -1);
  return `${t}...`;
}

// Variação colorida: para gastos, subir é ruim; para renda/sobra, subir é bom.
const deltaColor = (delta, goodWhenUp) => (delta === 0 ? C.muted : ((delta > 0) === goodWhenUp ? C.ok : C.bad));

function makeCtx(doc) {
  return { doc, y: PAGE.m };
}

function ensure(ctx, h) {
  if (ctx.y + h > PAGE.h - 18) {
    ctx.doc.addPage();
    ctx.y = PAGE.m + 2;
    return true;
  }
  return false;
}

function sectionTitle(ctx, text, note) {
  const { doc } = ctx;
  ensure(ctx, 16);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...C.primary);
  doc.text(clean(text), PAGE.m, ctx.y + 4);
  if (note) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...C.muted);
    doc.text(clean(note), PAGE.w - PAGE.m, ctx.y + 4, { align: 'right' });
  }
  doc.setDrawColor(...C.pink);
  doc.setLineWidth(0.5);
  doc.line(PAGE.m, ctx.y + 6.2, PAGE.m + 22, ctx.y + 6.2);
  ctx.y += 10;
}

// Tabela com cabeçalho que se repete ao quebrar de página. cols: [{ label, w, align }]; rows: arrays de células.
// Célula: texto ou { text, color, bold, bars: [{ v, color }], max }.
function drawTable(ctx, cols, rows, { rowH = 6.4 } = {}) {
  const { doc } = ctx;
  const xs = [];
  let acc = PAGE.m;
  for (const c of cols) { xs.push(acc); acc += c.w; }

  const header = () => {
    doc.setFillColor(...C.head);
    doc.rect(PAGE.m, ctx.y, CW, rowH, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...C.ink);
    cols.forEach((c, i) => {
      const x = c.align === 'right' ? xs[i] + c.w - 2 : xs[i] + 2;
      doc.text(clean(c.label), x, ctx.y + rowH - 2.1, { align: c.align === 'right' ? 'right' : 'left' });
    });
    ctx.y += rowH;
  };

  ensure(ctx, rowH * 2);
  header();
  rows.forEach((row, ri) => {
    if (ensure(ctx, rowH)) header();
    if (ri % 2 === 1) {
      doc.setFillColor(...C.zebra);
      doc.rect(PAGE.m, ctx.y, CW, rowH, 'F');
    }
    row.forEach((cell, i) => {
      const c = cols[i];
      const o = typeof cell === 'object' && cell !== null ? cell : { text: cell };
      if (o.bars) {
        const bw = c.w - 4;
        o.bars.forEach((b, bi) => {
          const w = o.max > 0 ? Math.max(0, (bw * b.v) / o.max) : 0;
          doc.setFillColor(...b.color);
          if (w > 0) doc.rect(xs[i] + 2, ctx.y + 1.3 + bi * 2.2, w, 1.7, 'F');
        });
        return;
      }
      doc.setFont('helvetica', o.bold ? 'bold' : 'normal');
      doc.setFontSize(8.2);
      doc.setTextColor(...(o.color || C.ink));
      const text = fit(doc, o.text, c.w - 4);
      const x = c.align === 'right' ? xs[i] + c.w - 2 : xs[i] + 2;
      doc.text(text, x, ctx.y + rowH - 2.1, { align: c.align === 'right' ? 'right' : 'left' });
    });
    ctx.y += rowH;
  });
  doc.setDrawColor(...C.line);
  doc.setLineWidth(0.2);
  doc.line(PAGE.m, ctx.y, PAGE.m + CW, ctx.y);
  ctx.y += 5;
}

function kpiCards(ctx, cards) {
  const { doc } = ctx;
  ensure(ctx, 24);
  const gap = 3;
  const w = (CW - gap * (cards.length - 1)) / cards.length;
  cards.forEach((k, i) => {
    const x = PAGE.m + i * (w + gap);
    doc.setFillColor(...C.zebra);
    doc.setDrawColor(...C.line);
    doc.roundedRect(x, ctx.y, w, 20, 2.5, 2.5, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...C.muted);
    doc.text(clean(k.label), x + 3, ctx.y + 5.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...(k.color || C.ink));
    doc.text(fit(doc, k.value, w - 6), x + 3, ctx.y + 12);
    if (k.sub) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(...(k.subColor || C.muted));
      doc.text(fit(doc, k.sub, w - 6), x + 3, ctx.y + 17);
    }
  });
  ctx.y += 25;
}

function situation(e, month, user, scope, now, shareCents) {
  const income = e.kind === 'income';
  let paid;
  let partial = false;
  if (scope) {
    paid = e.paid_by.includes(user.id);
  } else {
    const done = e.paid_by.reduce((t, uid) => t + shareOf(e, uid), 0);
    paid = done >= e.amount_cents && e.amount_cents > 0;
    partial = !paid && done > 0;
  }
  const st = dueStatus(e, month, paid, now);
  if (paid) return { text: income ? 'Recebido' : 'Pago', color: C.ok };
  if (partial) return { text: 'Parcial', color: C.warn };
  if (income) return { text: 'A receber', color: C.muted };
  if (shareCents === 0) return { text: '-', color: C.muted };
  switch (st.state) {
    case 'overdue': return { text: 'Atrasada', color: C.bad };
    case 'today': return { text: 'Vence hoje', color: C.warn };
    case 'soon': return { text: `Vence em ${st.days} d`, color: C.warn };
    default: return { text: 'Em aberto', color: C.muted };
  }
}

/**
 * opts: { entries, payments, user:{id,name}, partner:{id,name}|null, scope:'me'|'couple', from, to,
 *         compare:'prev'|'none', sections:{summary,categories,entries}, appName, now }
 */
export function buildExtrato(JsPDF, opts) {
  const {
    entries, payments = [], user, partner = null, scope = 'me', from, to, compare = 'prev', appName = 'Couple Bank',
  } = opts;
  const sections = { summary: true, categories: true, entries: true, ...(opts.sections || {}) };
  const now = opts.now || new Date();
  const months = monthsBetween(from, to);
  const scopeObj = scope === 'me' ? { userId: user.id } : null;
  const cmp = compare === 'prev';
  const prevMonths = months.map((m) => addMonths(m, -months.length));
  const doc = new JsPDF({ unit: 'mm', format: 'a4' });
  const ctx = makeCtx(doc);

  const first = (n) => String(n || '').trim().split(' ')[0];
  const viewTxt = scope === 'me'
    ? `Visão: ${first(user.name)} (só a sua parte)`
    : `Visão: casal${partner ? ` (${first(user.name)} e ${first(partner.name)})` : ''}`;
  const periodTxt = months.length === 1 ? monthName(months[0]) : `${shortMonth(months[0])} a ${shortMonth(months[months.length - 1])}`;

  // ---- cabeçalho ----
  doc.setFillColor(...C.primary);
  doc.rect(0, 0, PAGE.w, 30, 'F');
  doc.setFillColor(...C.pink);
  doc.rect(0, 30, PAGE.w, 1.4, 'F');
  doc.setTextColor(...C.white);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  doc.text('Extrato comparativo', PAGE.m, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(clean(`${appName}  |  ${viewTxt}  |  Período: ${periodTxt}`), PAGE.m, 21.5);
  doc.setFontSize(8);
  doc.text(clean(cmp ? `Comparado com o período anterior (${shortMonth(prevMonths[0])} a ${shortMonth(prevMonths[prevMonths.length - 1])})` : 'Sem comparação com outro período'), PAGE.m, 26.5);
  doc.text(`Gerado em ${fmtDate(now)} às ${two(now.getHours())}:${two(now.getMinutes())}`, PAGE.w - PAGE.m, 14, { align: 'right' });
  ctx.y = 38;

  const cur = periodSummary(entries, months, scopeObj, payments);
  const prev = cmp ? periodSummary(entries, prevMonths, scopeObj, payments) : null;
  const sobra = cur.income - cur.committed;
  const sobraPrev = prev ? prev.income - prev.committed : 0;
  const usoPct = cur.income > 0 ? (cur.committed / cur.income) * 100 : null;

  // ---- resumo ----
  if (sections.summary) {
    sectionTitle(ctx, 'Resumo do período');
    const sub = (a, b) => (prev && b ? `${pctTxt(deltaPct(a, b))} vs anterior` : '');
    kpiCards(ctx, [
      { label: 'Renda', value: brl(cur.income), sub: sub(cur.income, prev && prev.income), subColor: prev ? deltaColor(cur.income - prev.income, true) : C.muted },
      { label: 'Comprometido', value: brl(cur.committed), sub: sub(cur.committed, prev && prev.committed), subColor: prev ? deltaColor(cur.committed - prev.committed, false) : C.muted },
      { label: sobra < 0 ? 'Faltando' : 'Sobra', value: brl(Math.abs(sobra)), color: sobra < 0 ? C.bad : C.ok, sub: prev ? `${sgn(sobra - sobraPrev)} vs anterior` : '', subColor: prev ? deltaColor(sobra - sobraPrev, true) : C.muted },
      { label: 'Uso da renda', value: usoPct === null ? '-' : `${Math.round(usoPct)}%`, sub: `Pago ${brl(cur.paid)}` },
    ]);

    const rows = months.map((m) => {
      const s = summarize(entries, m, scopeObj, payments);
      const left = s.income - s.committed;
      return [
        monthName(m),
        brl(s.income), brl(s.committed),
        { text: left < 0 ? `-${brl(-left)}` : brl(left), color: left < 0 ? C.bad : C.ok },
        s.pct === null ? '-' : `${Math.round(s.pct)}%`,
        brl(s.paid), brl(s.toPay),
      ];
    });
    rows.push([
      { text: 'Total', bold: true }, { text: brl(cur.income), bold: true }, { text: brl(cur.committed), bold: true },
      { text: sobra < 0 ? `-${brl(-sobra)}` : brl(sobra), bold: true, color: sobra < 0 ? C.bad : C.ok },
      { text: usoPct === null ? '-' : `${Math.round(usoPct)}%`, bold: true }, { text: brl(cur.paid), bold: true }, { text: brl(cur.committed - cur.paid), bold: true },
    ]);
    drawTable(ctx, [
      { label: 'Mês', w: 34 }, { label: 'Renda', w: 27, align: 'right' }, { label: 'Comprometido', w: 30, align: 'right' },
      { label: 'Sobra / falta', w: 28, align: 'right' }, { label: 'Uso', w: 14, align: 'right' }, { label: 'Pago', w: 24, align: 'right' }, { label: 'A pagar', w: 25, align: 'right' },
    ], rows);

    if (prev) {
      sectionTitle(ctx, 'Período atual x período anterior');
      const row = (label, a, b, goodWhenUp) => {
        const d = a - b;
        return [label, brl(a), brl(b), { text: sgn(d), color: deltaColor(d, goodWhenUp) }, { text: pctTxt(deltaPct(a, b)), color: deltaColor(d, goodWhenUp) }];
      };
      drawTable(ctx, [
        { label: 'Indicador', w: 50 }, { label: 'Período atual', w: 34, align: 'right' }, { label: 'Período anterior', w: 36, align: 'right' },
        { label: 'Variação (R$)', w: 34, align: 'right' }, { label: 'Variação (%)', w: 28, align: 'right' },
      ], [
        row('Renda', cur.income, prev.income, true),
        row('Comprometido', cur.committed, prev.committed, false),
        row('Sobra / falta', sobra, sobraPrev, true),
        row('Pago', cur.paid, prev.paid, true),
      ]);
    }
  }

  // ---- categorias ----
  if (sections.categories) {
    sectionTitle(ctx, cmp ? 'Gastos por categoria: período atual x anterior' : 'Gastos por categoria');
    const catRows = compareCategories(cur.byCategory, prev ? prev.byCategory : new Map());
    if (!catRows.length) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...C.muted);
      doc.text('Nenhum gasto no período.', PAGE.m, ctx.y + 3); ctx.y += 9;
    } else if (cmp) {
      const max = Math.max(1, ...catRows.flatMap((r) => [r.cur, r.prev]));
      drawTable(ctx, [
        { label: 'Categoria', w: 40 }, { label: 'Atual', w: 26, align: 'right' }, { label: 'Anterior', w: 26, align: 'right' },
        { label: 'Variação (R$)', w: 30, align: 'right' }, { label: '%', w: 16, align: 'right' }, { label: 'Atual (rosa) x anterior (cinza)', w: 44 },
      ], catRows.map((r) => {
        const d = r.cur - r.prev;
        return [r.name, brl(r.cur), brl(r.prev), { text: sgn(d), color: deltaColor(d, false) },
          { text: r.prev ? pctTxt(deltaPct(r.cur, r.prev)) : (r.cur ? 'novo' : '-'), color: deltaColor(d, false) },
          { bars: [{ v: r.cur, color: C.pink }, { v: r.prev, color: [190, 184, 206] }], max }];
      }));
    } else {
      const max = Math.max(1, ...catRows.map((r) => r.cur));
      const tot = catRows.reduce((t, r) => t + r.cur, 0) || 1;
      drawTable(ctx, [
        { label: 'Categoria', w: 56 }, { label: 'Total', w: 34, align: 'right' }, { label: '% do total', w: 28, align: 'right' }, { label: '', w: 64 },
      ], catRows.map((r) => [r.name, brl(r.cur), `${Math.round((r.cur / tot) * 100)}%`, { bars: [{ v: r.cur, color: C.pink }], max }]));
    }
  }

  // ---- lançamentos, mês a mês ----
  if (sections.entries) {
    sectionTitle(ctx, 'Lançamentos do período', scope === 'me' ? 'valores = a sua parte' : 'valores totais');
    const other = partner ? first(partner.name) : 'o outro';
    for (const m of months) {
      const s = summarize(entries, m, scopeObj, payments);
      const items = s.items
        .filter((e) => (scope === 'me' ? e.share_cents > 0 : true))
        .sort((a, b) => (a.kind === 'income') - (b.kind === 'income') || (a.due_day || 99) - (b.due_day || 99) || b.amount_cents - a.amount_cents);
      ensure(ctx, 22);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...C.ink);
      doc.text(monthName(m), PAGE.m, ctx.y + 3.5);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...C.muted);
      doc.text(clean(`Renda ${brl(s.income)}   |   Comprometido ${brl(s.committed)}   |   A pagar ${brl(s.toPay)}`), PAGE.w - PAGE.m, ctx.y + 3.5, { align: 'right' });
      ctx.y += 6;
      if (!items.length) {
        doc.setFontSize(8.5); doc.text('Sem lançamentos neste mês.', PAGE.m + 2, ctx.y + 3); ctx.y += 9;
        continue;
      }
      drawTable(ctx, [
        { label: 'Descrição', w: 58 }, { label: 'Tipo', w: 24 }, { label: 'Categoria', w: 28 }, { label: 'Vence', w: 15 },
        { label: scope === 'me' ? 'Sua parte' : 'Valor', w: 27, align: 'right' }, { label: 'Situação', w: 30 },
      ], items.map((e) => {
        const cents = scope === 'me' ? e.share_cents : e.amount_cents;
        const income = e.kind === 'income';
        let desc = e.description;
        if (e.partner_only) desc += ` (só ${e.owner_id === user.id ? other : 'sua'})`;
        else if (e.split_pct) desc += ` (${e.split_pct}/${100 - e.split_pct})`;
        let tipo = KIND_LABEL[e.kind] || e.kind;
        if (e.kind === 'installment' && e.occ) tipo += ` ${e.occ.n}/${e.occ.of}`;
        const due = e.due_day ? `${two(Math.min(e.due_day, new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate()))}/${m.slice(5, 7)}` : '-';
        const sit = situation(e, m, user, scopeObj, now, cents);
        return [desc, tipo, income ? 'Renda' : e.category, due, { text: income ? `+${brl(cents)}` : brl(cents), color: income ? C.ok : C.ink }, { text: sit.text, color: sit.color, bold: true }];
      }));
    }
  }

  // ---- nota e rodapé em todas as páginas ----
  ensure(ctx, 14);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...C.muted);
  const nota = scope === 'me'
    ? 'Na visão individual, contas divididas mostram só a sua parte; o que é só do outro não entra. Lançamentos privados de outra pessoa não aparecem.'
    : 'Na visão do casal, as contas aparecem pelo valor total. Lançamentos privados de outra pessoa não aparecem.';
  doc.text(doc.splitTextToSize(clean(nota), CW), PAGE.m, ctx.y + 2);

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(...C.line); doc.setLineWidth(0.2);
    doc.line(PAGE.m, PAGE.h - 12, PAGE.w - PAGE.m, PAGE.h - 12);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...C.muted);
    doc.text(clean(`${appName} - extrato comparativo`), PAGE.m, PAGE.h - 7.5);
    doc.text(`Página ${p} de ${pages}`, PAGE.w - PAGE.m, PAGE.h - 7.5, { align: 'right' });
  }
  return doc;
}

export function extratoFileName(from, to, appName = 'couple-bank') {
  const slug = clean(appName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'extrato';
  return `extrato-${slug}-${from}${to && to !== from ? `_a_${to}` : ''}.pdf`;
}

# Histórico de versões

Formato `1.MENOR.CORREÇÃO`: o MENOR sobe a cada função nova e a CORREÇÃO sobe em consertos.
A versão do app fica em `public/version.js` (e aparece na aba Sobre).

## 1.7.1 — 07/12/2026
- Card de KPIs no topo do desktop agora mostra **Falta arrumar** (já descontando o valor marcado como **Separado**) com o detalhe `🏦 R$ X separado`.

## 1.7.0 — 07/12/2026
- Gráfico **Evolução (renda × comprometido)** agora empilha a **Renda extra** em cor diferente (azul-ciano) sobre a barra verde da renda fixa, deixando claro quanto veio de ajuda/extra no mês.
- Ao lançar uma **Renda extra**, o app sugere automaticamente em quais contas em aberto é melhor aplicar aquele valor (priorizando atrasadas, vencimentos próximos e cartões/empréstimos).

## 1.6.0 — 07/12/2026
- Card **Acerto do casal** no Resumo e em Análises (mostra quem precisa passar quanto para quem no mês e permite marcar como acertado).
- Quem lançou um gasto "só do outro" agora também pode dar baixa/acertar a conta.
- **Valor pago na baixa**: permite informar o valor real pago só naquele mês (ex.: desconto por antecipação) sem alterar as demais parcelas.
- **Parcela inicial**: permite começar parcelamentos no meio (ex.: parcela 2 de 5).
- **Status "Separado / Reservado"**: marca contas com dinheiro já guardado (ex.: aluguel na caixinha) e mostra quanto realmente falta arrumar.
- **Alerta de possível duplicidade** quando há fatura de cartão e gasto avulso no mesmo cartão no mês.

## 1.5.5 — 01/12/2026
- APK Android: passa a pedir a permissão de notificação e entrega os avisos do app (push) pelo Chrome (corrige o aviso das 8h que não chegava no Android, ex.: Poco X). Instalar o APK novo.

## 1.5.4 — 30/11/2026
- Corrige o quadro escuro e desalinhado em "Maiores gastos do mês" no desktop (conflito de nome de classe com o cabeçalho).

## 1.5.3 — 30/11/2026
- Login do Google pelo próprio endereço do app (corrige o loop de login no Safari do iPhone).

## 1.5.2 — 30/11/2026
- Versão passa a aparecer de verdade em Sobre e no APK; histórico neste arquivo.

## 1.5.1 — 30/11/2026
- Corrige a palavra "null" que aparecia no Resumo quando não havia aviso de vencimento.

## 1.5.0 — 30/11/2026
- Avisos no celular (push) às 8h, só com a contagem de contas; interruptor em Perfil.

## 1.4.0 — 30/11/2026
- Banner de avisos no Resumo (atrasadas, hoje e vencendo em até 3 dias).
- Botão "Renda extra" no Resumo (renda de um mês só).

## 1.3.0 — 30/11/2026
- "Quem paga?": só eu, só ela ou dividir.
- Categorias editáveis (criar, renomear, apagar).
- Extrato comparativo em PDF.

## 1.2.0 — 30/11/2026
- Dia de vencimento nos lançamentos, próximos vencimentos, atrasadas e calendário.

## 1.1.0 — 29/11/2026
- Presença: bolinha verde/vermelha mostrando se a outra pessoa está com o app aberto.

## 1.0.0 — 27/11/2026
- Lançamento: login com Google, lançamentos, privado, divisão, pago/recebido, análises, visual GTA VI.

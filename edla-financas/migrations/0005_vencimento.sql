-- due_day: dia do mês em que a conta vence (ou em que a renda costuma cair). NULL = sem vencimento.
ALTER TABLE entries ADD COLUMN due_day INTEGER CHECK (due_day IS NULL OR (due_day BETWEEN 1 AND 31));

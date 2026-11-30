-- partner_only: 1 = o lançamento é só da OUTRA pessoa (quem lançou não paga nada).
-- Resolve o "lançar 100% para ela" sem mexer na regra de divisão (1 a 99 %).
ALTER TABLE entries ADD COLUMN partner_only INTEGER NOT NULL DEFAULT 0 CHECK (partner_only IN (0, 1));

-- v1.6.0: parcela inicial (começar parcelado no meio), status 'reserved' (separado) e valor real na baixa.
ALTER TABLE entries ADD COLUMN start_installment INTEGER NOT NULL DEFAULT 1 CHECK (start_installment >= 1);
ALTER TABLE payments ADD COLUMN status TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'reserved'));
ALTER TABLE payments ADD COLUMN paid_cents INTEGER CHECK (paid_cents IS NULL OR paid_cents > 0);

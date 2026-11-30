-- Categorias editáveis (antes eram uma lista fixa no código). "Renda" fica reservada às rendas e "Outros" é o padrão.
CREATE TABLE categories (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  position INTEGER NOT NULL DEFAULT 0
);
INSERT INTO categories (name, position) VALUES
  ('Mercado', 1), ('Alimentação', 2), ('Transporte', 3), ('Casa', 4), ('Saúde', 5), ('Lazer', 6),
  ('Compras', 7), ('Empréstimo', 8), ('Cartão', 9), ('Contas', 10), ('Outros', 11);

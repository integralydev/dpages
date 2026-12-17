-- Reversió manual (el runner només executa *.up.sql).
ALTER TABLE comanda
  DROP CONSTRAINT comanda_caixes_petites_check,
  DROP COLUMN caixes_auto,
  DROP COLUMN caixes_petites;

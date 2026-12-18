-- Punt 70 (17/12/2026): porcs que es decideixen fer cada setmana, per a la
-- traçabilitat i les inspeccions. Es desa a mà des del Panell Producció.
--
-- Una sola fila per setmana, identificada pel seu dilluns. Si es corregeix,
-- només queda l'últim valor, amb qui i quan.

CREATE TABLE porcs_setmana (
  setmana  DATE PRIMARY KEY CHECK (extract(isodow FROM setmana) = 1),
  porcs    INTEGER NOT NULL CHECK (porcs BETWEEN 1 AND 9999),
  desat_per UUID REFERENCES usuari (id),
  desat_el TIMESTAMPTZ NOT NULL DEFAULT now()
);

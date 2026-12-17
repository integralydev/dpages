-- Punt 61 (Excel d'Ari, confirmat pel client el 17/12/2026): les caixes de
-- la comanda es calculen soles segons els kg demanats (calcularCaixes, a
-- packages/shared), i es distingeix entre grans i petites.
--
-- `bultos` continua sent el total de caixes. `caixes_petites` diu quantes en
-- són de petites (la resta, grans); NULL = no se sap el tipus, que és el cas
-- de totes les comandes anteriors a aquest canvi.
--
-- `caixes_auto`: el sistema les recalcula quan canvien les línies. Queda en
-- false a les comandes que ja hi ha (no es toca el que hi va posar oficina)
-- i quan algú les corregeix a mà. Propietat del sistema (ADR-005).

SET LOCAL lock_timeout = '5s';

ALTER TABLE comanda
  ADD COLUMN caixes_petites INTEGER,
  ADD COLUMN caixes_auto BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT comanda_caixes_petites_check
    CHECK (caixes_petites IS NULL OR (caixes_petites >= 0 AND bultos IS NOT NULL AND caixes_petites <= bultos));

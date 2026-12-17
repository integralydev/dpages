/**
 * Punt 61 (full de l'Ari; regla confirmada pel client el 17/12/2026): caixes
 * d'una comanda segons els kg DEMANATS.
 *
 * - Una caixa gran per cada 20 kg.
 * - El que sobra: si són menys de 8 kg, una caixa petita; si no, una altra
 *   de gran. Per tant, una comanda de menys de 8 kg va en una petita.
 *
 * El càlcul va en grams enters perquè els decimals no facin saltar un límit
 * (8 i 20 kg justos).
 */
export interface Caixes {
  grans: number;
  petites: number;
}

const GRAMS_CAIXA_GRAN = 20_000;
const GRAMS_MINIM_CAIXA_GRAN = 8_000;

/** `null` si no hi ha pes (0 kg, o un valor no vàlid): no es pot calcular. */
export function calcularCaixes(kgDemanats: number): Caixes | null {
  const grams = Math.round(kgDemanats * 1000);
  if (!Number.isFinite(grams) || grams <= 0) return null;
  const plenes = Math.floor(grams / GRAMS_CAIXA_GRAN);
  const resta = grams % GRAMS_CAIXA_GRAN;
  if (resta === 0) return { grans: plenes, petites: 0 };
  return resta < GRAMS_MINIM_CAIXA_GRAN
    ? { grans: plenes, petites: 1 }
    : { grans: plenes + 1, petites: 0 };
}

import { formatNombre } from '@/lib/decimals';

/**
 * Punt 61: tipus de les caixes, p. ex. "2 grans" o "1 gran + 1 petita".
 * `null` si no se sap (comandes anteriors) o si no n'hi ha cap.
 */
export function tipusCaixes(bultos: number | null, petites: number | null): string | null {
  if (bultos === null || petites === null) return null;
  const grans = bultos - petites;
  const parts = [
    grans > 0 && `${formatNombre(grans)} ${grans === 1 ? 'gran' : 'grans'}`,
    petites > 0 && `${formatNombre(petites)} ${petites === 1 ? 'petita' : 'petites'}`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' + ') : null;
}

/** En una sola línia: "2 (1 gran + 1 petita)", "2 grans", "3" o `buit`. */
export function textCaixes(bultos: number | null, petites: number | null, buit: string): string {
  if (bultos === null) return buit;
  const tipus = tipusCaixes(bultos, petites);
  if (tipus === null) return formatNombre(bultos);
  return tipus.includes('+') ? `${formatNombre(bultos)} (${tipus})` : tipus;
}

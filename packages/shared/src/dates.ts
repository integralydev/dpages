/**
 * Punt 38 (full de l'Ari, 17/11/2026): dates per defecte d'una comanda nova,
 * duplicada o que entra per WooCommerce.
 *
 * - Data de producció: el dilluns següent a la data de la comanda; si la
 *   comanda és d'un dilluns, aquell mateix dilluns.
 * - Data d'expedició: el dimarts següent a la data de producció (l'endemà).
 *
 * Són només valors inicials: oficina els pot canviar a mà. Substitueix la
 * regla de la tasca 39 (tall de dimarts a les 16:00) per a les de WooCommerce.
 *
 * Treballa amb dies de calendari "AAAA-MM-DD", sense hora ni zona: qui crida
 * ja ha resolt el dia local (Europe/Madrid) de la comanda.
 */
export interface DatesPerDefecte {
  dataProduccio: string;
  dataExpedicio: string;
}

const PATRO_DIA = /^(\d{4})-(\d{2})-(\d{2})$/;
const UN_DIA_MS = 24 * 60 * 60 * 1000;

function aDia(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Mil·lisegons UTC del dia, o `null` si no és un dia vàlid "AAAA-MM-DD". */
function aMs(diaIso: string): number | null {
  const parts = PATRO_DIA.exec(diaIso);
  if (!parts) return null;
  const ms = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  return aDia(ms) === diaIso ? ms : null;
}

/** `null` si `dataComanda` no és un dia vàlid "AAAA-MM-DD". */
export function calcularDatesPerDefecte(dataComanda: string): DatesPerDefecte | null {
  const ms = aMs(dataComanda);
  if (ms === null) return null;
  // getUTCDay: 0 = diumenge, 1 = dilluns … 6 = dissabte.
  const diesFinsDilluns = (8 - new Date(ms).getUTCDay()) % 7;
  const produccio = ms + diesFinsDilluns * UN_DIA_MS;
  return { dataProduccio: aDia(produccio), dataExpedicio: aDia(produccio + UN_DIA_MS) };
}

/** Punt 70: el dilluns de la setmana (dilluns a diumenge) d'un dia. */
export function dillunsDeLaSetmana(dia: string): string | null {
  const ms = aMs(dia);
  if (ms === null) return null;
  return aDia(ms - ((new Date(ms).getUTCDay() + 6) % 7) * UN_DIA_MS);
}

/**
 * Punt 70: només es desen setmanes des del 2020 fins a final de l'any que
 * ve, perquè un any mal escrit (0202, 2062) no acabi a l'històric.
 */
export function esSetmanaDesable(setmana: string, avui: string): boolean {
  return setmana >= '2020-01-01' && setmana <= `${Number(avui.slice(0, 4)) + 1}-12-31`;
}

/** Punt 70: el diumenge de la setmana que comença aquest dilluns. */
export function diumengeDeLaSetmana(dilluns: string): string | null {
  const ms = aMs(dilluns);
  return ms === null ? null : aDia(ms + 6 * UN_DIA_MS);
}

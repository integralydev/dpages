/**
 * Dates de capçalera que fan de límit a les dates de producció de les
 * línies (regles 4–6 de `validarCoherenciaDatesComanda`, backend):
 * `dataProduccio` és el mínim; `dataExpedicio` i `dataLliurament`, el
 * màxim. `null` = sense límit.
 */
export type DatesLimitCapcalera = {
  dataProduccio: string | null;
  dataExpedicio: string | null;
  dataLliurament: string | null;
};

/**
 * Instant de la data, com el compara el backend (`new Date(...).getTime()`):
 * així les fases decideixen amb el mateix criteri que la validació.
 */
function instant(data: string): number {
  return new Date(data).getTime();
}

/** El mínim menys estricte: `null` (cap mínim) si qualsevol dels dos ho és. */
function minimMesAmple(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  return instant(a) <= instant(b) ? a : b;
}

/** El màxim menys estricte: `null` (cap màxim) si qualsevol dels dos ho és. */
function maximMesAmple(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  return instant(a) >= instant(b) ? a : b;
}

function mateixaData(a: string | null, b: string | null): boolean {
  return a === null || b === null ? a === b : instant(a) === instant(b);
}

/**
 * El backend valida cada crida contra el que JA hi ha guardat: la
 * capçalera contra les línies guardades, i cada línia contra la capçalera
 * guardada. Quan es mou una comanda sencera de setmana (capçalera i
 * línies alhora) cap ordre de dues crides funciona: si van primer les
 * línies xoquen amb l'expedició vella; si va primer la capçalera xoca amb
 * les línies velles.
 *
 * Per això es desa en tres fases:
 * 1. Capçalera amb les dates "més amples" entre la vella i la nova (mínim
 *    més petit, màxims més grans): no pot xocar amb les línies velles ni
 *    amb les noves, perquè les dues caben dins.
 * 2. Línies, que ja caben dins la capçalera de la fase 1.
 * 3. Capçalera amb les dates definitives (només si difereixen de la fase 1).
 *
 * Retorna les dates de la fase 1 i si cal la fase 3.
 */
export function datesCapcaleraEnFases(
  actuals: DatesLimitCapcalera,
  noves: DatesLimitCapcalera,
): { fase1: DatesLimitCapcalera; calFase3: boolean } {
  const fase1: DatesLimitCapcalera = {
    dataProduccio: minimMesAmple(actuals.dataProduccio, noves.dataProduccio),
    dataExpedicio: maximMesAmple(actuals.dataExpedicio, noves.dataExpedicio),
    dataLliurament: maximMesAmple(actuals.dataLliurament, noves.dataLliurament),
  };
  const calFase3 =
    !mateixaData(fase1.dataProduccio, noves.dataProduccio) ||
    !mateixaData(fase1.dataExpedicio, noves.dataExpedicio) ||
    !mateixaData(fase1.dataLliurament, noves.dataLliurament);
  return { fase1, calFase3 };
}

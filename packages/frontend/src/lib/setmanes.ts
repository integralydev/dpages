import {
  calcularDatesPerDefecte,
  dillunsDeLaSetmana,
  diumengeDeLaSetmana,
  esSetmanaDesable,
} from '@dpages/shared';

/**
 * Punt 70: setmanes de dilluns a diumenge, identificades pel seu dilluns
 * ("AAAA-MM-DD").
 */

function avuiMadrid(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
}

/** El dilluns de la setmana d'un dia; `null` si no és vàlid o l'any és absurd. */
export function setmanaPerDesar(dia: string): string | null {
  const setmana = dillunsDeLaSetmana(dia);
  return setmana !== null && esSetmanaDesable(setmana, avuiMadrid()) ? setmana : null;
}

/** "2026-12-21" → "21/12/2026", sense passar per cap zona horària. */
export function formatDia(dia: string): string {
  return dia.split('-').reverse().join('/');
}

/** "21/12/2026 al 27/12/2026" */
export function formatSetmana(dilluns: string): string {
  return `${formatDia(dilluns)} al ${formatDia(diumengeDeLaSetmana(dilluns) ?? dilluns)}`;
}

/**
 * Setmana que es proposa per desar: la mateixa regla que la data de
 * producció (aquest dilluns si avui és dilluns; si no, el següent).
 */
export function setmanaProposada(): string {
  return calcularDatesPerDefecte(avuiMadrid())!.dataProduccio;
}

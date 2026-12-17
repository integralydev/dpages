import { calcularDatesPerDefecte, dillunsDeLaSetmana, diumengeDeLaSetmana } from '@dpages/shared';

/**
 * Punt 70: setmanes de dilluns a diumenge, identificades pel seu dilluns
 * ("AAAA-MM-DD").
 */

export { dillunsDeLaSetmana };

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
  const avui = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
  return calcularDatesPerDefecte(avui)!.dataProduccio;
}

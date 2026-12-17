import { calcularCaixes } from '@dpages/shared';
import type { PoolClient } from 'pg';

/**
 * Punt 61: torna a calcular les caixes d'una comanda amb els kg demanats de
 * les seves línies actives. No fa res si la comanda no té el càlcul
 * automàtic (anterior al punt 61, o corregida a mà).
 *
 * S'ha de cridar DINS de la transacció que canvia les línies, després del
 * canvi. Si cap línia té pes (articles de la web sense resoldre), les caixes
 * queden sense valor fins que oficina completi les línies.
 */
export async function recalcularCaixes(client: PoolClient, comandaUuid: string): Promise<void> {
  // Dues línies editades alhora no poden deixar un total vell. NO KEY: un FOR
  // UPDATE xocaria amb el bloqueig de la clau forana que pren l'INSERT de
  // línia, i dues altes simultànies s'interbloquejarien.
  const comanda = await client.query<{ caixes_auto: boolean }>(
    'SELECT caixes_auto FROM comanda WHERE id = $1 FOR NO KEY UPDATE',
    [comandaUuid],
  );
  if (!comanda.rows[0]?.caixes_auto) return;

  const pes = await client.query<{ kg: string }>(
    `SELECT COALESCE(SUM(pes_calculat_kg), 0) AS kg
     FROM comanda_linia WHERE comanda_id = $1 AND NOT esborrat`,
    [comandaUuid],
  );
  const caixes = calcularCaixes(Number(pes.rows[0]!.kg));
  await client.query('UPDATE comanda SET bultos = $2, caixes_petites = $3 WHERE id = $1', [
    comandaUuid,
    caixes ? caixes.grans + caixes.petites : null,
    caixes ? caixes.petites : null,
  ]);
}

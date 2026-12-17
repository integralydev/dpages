import {
  dillunsDeLaSetmana,
  esSetmanaDesable,
  MAX_PORCS_SETMANA,
  type PorcsSetmanaApi,
} from '@dpages/shared';
import type { FastifyInstance } from 'fastify';
import { pool } from '../../../db/pool.js';
import {
  construirPaginacio,
  crearGuardaModul,
  enviarConflicte,
  enviarNoTrobat,
  enviarValidacio,
  formatearDataApi,
  parsearPaginacio,
} from './comu.js';

/**
 * Punt 70 (17/12/2026): porcs que es decideixen fer cada setmana. Es desa a
 * mà des del Panell Producció (mai en canviar el número) i es consulta a
 * l'històric. Mateix mòdul de permisos que el panell per a tot.
 */
const GUARD = crearGuardaModul('panell-produccio');

const MISSATGE_CONFLICTE =
  'Algú ha canviat els porcs desats d’aquesta setmana. Revisa el valor i torna-ho a provar.';

/**
 * Qui ho ha desat. Un usuari creat sol en entrar per primer cop pot tenir
 * l'email com a nom (resoldre-usuari.ts): llavors només la part d'abans de
 * l'arrova, perquè l'històric s'imprimeix i s'ensenya a tercers.
 */
const SQL_DESAT_PER = `split_part(u.nom, '@', 1)`;

interface FilaPorcsSetmana {
  setmana: string;
  porcs: number;
  desat_per: string | null;
  desat_el: Date;
}

function aApi(fila: FilaPorcsSetmana): PorcsSetmanaApi {
  return {
    setmana: fila.setmana,
    porcs: fila.porcs,
    desatPer: fila.desat_per,
    desatEl: formatearDataApi(fila.desat_el)!,
  };
}

function esPorcsValid(valor: unknown): valor is number {
  return (
    typeof valor === 'number' && Number.isInteger(valor) && valor >= 1 && valor <= MAX_PORCS_SETMANA
  );
}

/** El dilluns de la ruta, o `null` si no és un dia vàlid o no és dilluns. */
function llegirSetmana(params: unknown): string | null {
  const { setmana } = params as { setmana: string };
  return dillunsDeLaSetmana(setmana) === setmana ? setmana : null;
}

export function registrarRutesPorcsSetmana(fastify: FastifyInstance): void {
  fastify.get('/porcs-setmana', { preHandler: GUARD }, async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    const { pagina, mida, offset } = parsearPaginacio(query);

    // Surten les setmanes que tenen algun dia dins del període demanat.
    const condicions: string[] = [];
    const valors: unknown[] = [];
    for (const [camp, condicio] of [
      ['dataDes', 'ps.setmana + 6 >='],
      ['dataFins', 'ps.setmana <='],
    ] as const) {
      const valor = query[camp];
      if (valor === undefined || valor === '') continue;
      if (typeof valor !== 'string' || dillunsDeLaSetmana(valor) === null) {
        return enviarValidacio(reply, `${camp} ha de ser una data vàlida`, [
          { camp, missatge: 'ha de tenir el format AAAA-MM-DD' },
        ]);
      }
      valors.push(valor);
      condicions.push(`${condicio} $${valors.length}::date`);
    }
    const where = condicions.length > 0 ? `WHERE ${condicions.join(' AND ')}` : '';

    const total = await pool.query<{ count: string }>(
      `SELECT count(*) FROM porcs_setmana ps ${where}`,
      valors,
    );
    const files = await pool.query<FilaPorcsSetmana>(
      `SELECT ps.setmana::text AS setmana, ps.porcs, ${SQL_DESAT_PER} AS desat_per, ps.desat_el
       FROM porcs_setmana ps
       LEFT JOIN usuari u ON u.id = ps.desat_per
       ${where}
       ORDER BY ps.setmana DESC
       LIMIT $${valors.length + 1} OFFSET $${valors.length + 2}`,
      [...valors, mida, offset],
    );
    return {
      dades: files.rows.map(aApi),
      paginacio: construirPaginacio(pagina, mida, Number(total.rows[0]?.count ?? 0)),
    };
  });

  /**
   * Desa els porcs d'una setmana. `porcsActuals` és el valor que l'usuari
   * veia desat (`null` = cap): si ja no és aquest, 409. Així mai se
   * sobreescriu sense avís, tampoc si dues persones desen alhora.
   */
  fastify.put('/porcs-setmana/:setmana', { preHandler: GUARD }, async (req, reply) => {
    const setmana = llegirSetmana(req.params);
    if (setmana === null || !esSetmanaDesable(setmana, new Date().toISOString())) {
      return enviarValidacio(reply, 'La setmana no és vàlida', [
        { camp: 'setmana', missatge: "ha de ser un dilluns, del 2020 a final de l'any que ve" },
      ]);
    }
    const cos = (req.body ?? {}) as { porcs?: unknown; porcsActuals?: unknown };
    if (!esPorcsValid(cos.porcs)) {
      return enviarValidacio(reply, 'El nombre de porcs no és vàlid', [
        { camp: 'porcs', missatge: `ha de ser un número enter entre 1 i ${MAX_PORCS_SETMANA}` },
      ]);
    }
    const actuals = cos.porcsActuals ?? null;
    if (actuals !== null && !esPorcsValid(actuals)) {
      return enviarValidacio(reply, 'porcsActuals no és vàlid', [
        { camp: 'porcsActuals', missatge: 'ha de ser un número enter o null' },
      ]);
    }

    const usuariId = req.usuariResolt!.id;
    const desada = await pool.query<FilaPorcsSetmana>(
      `WITH desada AS (
         ${
           actuals === null
             ? `INSERT INTO porcs_setmana (setmana, porcs, desat_per)
                VALUES ($1::date, $2, (SELECT id FROM usuari WHERE id_seq = $3))
                ON CONFLICT (setmana) DO NOTHING
                RETURNING *`
             : `UPDATE porcs_setmana
                SET porcs = $2, desat_el = now(),
                    desat_per = (SELECT id FROM usuari WHERE id_seq = $3)
                WHERE setmana = $1::date AND porcs = $4
                RETURNING *`
         }
       )
       SELECT d.setmana::text AS setmana, d.porcs, ${SQL_DESAT_PER} AS desat_per, d.desat_el
       FROM desada d LEFT JOIN usuari u ON u.id = d.desat_per`,
      actuals === null ? [setmana, cos.porcs, usuariId] : [setmana, cos.porcs, usuariId, actuals],
    );
    if (!desada.rows[0]) {
      return enviarConflicte(reply, MISSATGE_CONFLICTE);
    }
    return aApi(desada.rows[0]);
  });

  /**
   * Elimina una setmana. `?porcsActuals=` és el valor que veia l'usuari: si
   * algú l'ha canviat mentrestant, 409, perquè no esborri el que no ha vist.
   */
  fastify.delete('/porcs-setmana/:setmana', { preHandler: GUARD }, async (req, reply) => {
    const setmana = llegirSetmana(req.params);
    if (setmana === null) return enviarNoTrobat(reply, 'Aquesta setmana no té porcs desats');
    const actuals = Number((req.query as { porcsActuals?: string }).porcsActuals);
    if (!esPorcsValid(actuals)) {
      return enviarValidacio(reply, 'porcsActuals és obligatori', [
        { camp: 'porcsActuals', missatge: 'ha de ser el número de porcs desat' },
      ]);
    }
    const esborrada = await pool.query(
      'DELETE FROM porcs_setmana WHERE setmana = $1::date AND porcs = $2',
      [setmana, actuals],
    );
    if (!esborrada.rowCount) {
      const queda = await pool.query('SELECT 1 FROM porcs_setmana WHERE setmana = $1::date', [
        setmana,
      ]);
      if (!queda.rowCount) return enviarNoTrobat(reply, 'Aquesta setmana no té porcs desats');
      return enviarConflicte(reply, MISSATGE_CONFLICTE);
    }
    reply.code(204);
    return;
  });
}

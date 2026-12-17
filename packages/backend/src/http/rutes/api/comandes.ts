import {
  TIPUS_CLIENT,
  TIPUS_INCIDENCIA_CLIENT,
  TIPUS_INCIDENCIA_SENSE_CLIENT,
  type TipusClient,
} from '@dpages/shared';
import type {
  CaixesEdicioApi,
  ComandaDetallApi,
  ComandaDuplicadaApi,
  ComandaLiniaApi,
  ComandaResumApi,
  IncidenciaComandaApi,
} from '@dpages/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { pool } from '../../../db/pool.js';
import { recalcularCaixes } from '../../../transform/caixes.js';
import { calcularDatesComandaNova, diaMadrid } from '../../../transform/dates-per-defecte.js';
import { resolverProveidorUuid } from './proveidors.js';
import {
  condicioDataFinsInclusiva,
  construirPaginacio,
  crearGuardaModul,
  enviarConflicte,
  enviarNoTrobat,
  enviarValidacio,
  esUnitatsValides,
  formatearDataApi,
  parsearIdPublic,
  parsearPaginacio,
  resolverClientUuid,
  resolverComandaUuid,
  resolverFiltreEntitats,
  resolverTarifaUuid,
  resolverTransportistaUuid,
  sqlImportLinia,
} from './comu.js';

// Guard de módulo (B1): a diferencia de la mayoría de las rutas de negocio,
// "comandes" es el único rol operativo real que lo consume directo (Oficina
// lo tiene junto a panell-oficina) — no necesita la regla de "apoyo" de
// MODULS_OPERATIUS_APOYO (comu.ts), estricto alcanza para los 6 roles
// reales de producción.
const GUARD_COMANDES = crearGuardaModul('comandes');

// Investigación post-B1 (hallazgo de Michelle): Panell Oficina
// (office/[id]/page.tsx) lee GET /comandes/:id en modo estricto de sólo
// lectura, compartiendo la misma ruta que orders/[id]/page.tsx (gestión
// completa, con escritura). Contra los 6 roles reales de hoy esto no
// abre ningún hueco (Oficina ya tiene el módulo 'comandes' además de
// 'panell-oficina'), pero es una red de seguridad para roles futuros:
// un Administrador podría crear en vivo (RoleFormModal) un rol de
// "oficina, sólo lectura" con únicamente panell-oficina, y ese rol debe
// poder ver el detalle sin heredar permisos de escritura sobre pedidos.
// A propósito NO se usa MODULS_OPERATIUS_APOYO (comu.ts): la
// investigación confirmó que sólo panell-oficina consume GET /comandes
// en la práctica, ningún otro panell — una lista de 5 módulos sería de
// más.
const GUARD_COMANDES_LECTURA = crearGuardaModul(['comandes', 'panell-oficina']);

// Únics 6 valors admesos per comanda.estat (mateixa llista que el CHECK
// constraint de la taula, migracions 0003, 0021 i 0023).
const ESTATS_COMANDA_VALIDS = [
  'esborrany',
  'oberta',
  'en_proces',
  'tancada',
  'amb_incidencia',
  'cancellada',
] as const;

// Mateix criteri que CODIS_ORIGEN_ELEGIBLES al frontend (OrderForm.tsx):
// només els 3 canals manuals es poden triar a mà. "manual" és un valor
// històric. "woocommerce" queda BLOQUEJAT en els dos sentits (tasca 11,
// 01/10/2026, reverteix la decisió anterior que el feia triable): només el
// posa la sincronització automàtica, no es pot triar en crear una comanda
// a mà ni canviar-lo en una comanda que ja ve de WooCommerce.
const CODIS_ORIGEN_EDITABLES = ['whatsapp', 'telefon', 'correu'] as const;
const CODI_ORIGEN_WOOCOMMERCE = 'woocommerce';

interface FilaComandaResum {
  id_seq: string;
  num: string;
  num_woo: string | null;
  origen: string;
  estat: string;
  client_id_seq: string | null;
  client_nom: string | null;
  client_poblacio: string | null;
  tarifa_id_seq: string | null;
  tarifa_nom: string | null;
  transportista_id_seq: string | null;
  transportista_nom: string | null;
  poblacio_desti: string | null;
  adreca_lliurament: string | null;
  // string, no Date: DATE (no TIMESTAMPTZ) — ver el comentario en db/pool.ts
  // sobre por qué se registra un parser propio para esta columna.
  data_comanda: string;
  data_produccio: Date | null;
  dates_produccio_linies: Date[];
  data_expedicio: Date | null;
  data_lliurament: Date | null;
  bultos: number | null;
  caixes_petites: number | null;
  caixes_auto: boolean;
  congelat_a: Date | null;
  obs_produccio: string | null;
  obs_lliurament: string | null;
  total_linies: string;
  total_kg: string;
  total_eur: string;
  total_incidencies: string;
  tipus_incidencia: string | null;
  avis_client: boolean;
  calcul_per_pes: boolean;
}

function aApiResum(fila: FilaComandaResum): ComandaResumApi {
  return {
    id: Number(fila.id_seq),
    num: fila.num,
    numWoo: fila.num_woo,
    origen: fila.origen,
    estat: fila.estat,
    client:
      fila.client_id_seq !== null && fila.client_nom !== null
        ? { id: Number(fila.client_id_seq), nom: fila.client_nom, poblacio: fila.client_poblacio }
        : null,
    tarifa:
      fila.tarifa_id_seq !== null && fila.tarifa_nom !== null
        ? { id: Number(fila.tarifa_id_seq), nom: fila.tarifa_nom }
        : null,
    transportista:
      fila.transportista_id_seq !== null && fila.transportista_nom !== null
        ? { id: Number(fila.transportista_id_seq), nom: fila.transportista_nom }
        : null,
    poblacioDesti: fila.poblacio_desti,
    adrecaLliurament: fila.adreca_lliurament,
    dataComanda: formatearDataApi(fila.data_comanda)!,
    dataProduccio: formatearDataApi(fila.data_produccio),
    datesProduccioLinies: fila.dates_produccio_linies.map((d) => formatearDataApi(d)!),
    dataExpedicio: formatearDataApi(fila.data_expedicio),
    dataLliurament: formatearDataApi(fila.data_lliurament),
    bultos: fila.bultos,
    caixesPetites: fila.caixes_petites,
    caixesAuto: fila.caixes_auto,
    totalLinies: Number(fila.total_linies),
    totalKg: fila.total_kg,
    totalEur: fila.total_eur,
    congelada: fila.congelat_a !== null,
    totalIncidencies: Number(fila.total_incidencies),
    tipusIncidencia: fila.tipus_incidencia,
    avisClient: fila.avis_client,
  };
}

// data_comanda (issue #16): YA NO es comanda.creat_en. Es una columna
// propia (DATE, migración 0019), dato de negocio EDITABLE que el usuario
// carga/corrige — distinta de creat_en, que sigue siendo el timestamp real
// e inalterable de auditoría (cuándo entró la fila a la base, nunca
// expuesto en la API).
// tipus_incidencia: sólo se completa cuando TODAS las incidencias de la
// comanda comparten el mismo tipus (min() de un conjunto de un solo valor
// distinto); si hay más de un tipo mezclado, queda null — "resumen liviano",
// el detalle completo por tipo está en GET /comandes/:id (incidencies[]).
/** Lista SQL de constantes fijas del código (nunca valores de la petición). */
function sqlLlista(valors: readonly string[]): string {
  return valors.map((v) => `'${v}'`).join(', ');
}

const SELECT_COMANDA_RESUM = `
  SELECT c.id_seq, c.num, c.num_woo, oc.codi AS origen, c.estat, c.calcul_per_pes,
         cl.id_seq AS client_id_seq, cl.nom AS client_nom, cl.poblacio AS client_poblacio,
         t.id_seq AS tarifa_id_seq, t.nom AS tarifa_nom,
         tr.id_seq AS transportista_id_seq, tr.nom AS transportista_nom,
         c.poblacio_desti, c.adreca_lliurament, c.data_comanda, c.data_produccio,
         COALESCE(dp.dates, '{}') AS dates_produccio_linies, c.data_expedicio,
         c.data_lliurament, c.bultos, c.caixes_petites, c.caixes_auto, c.congelat_a, c.obs_produccio, c.obs_lliurament,
         COALESCE(agg.total_linies, 0) AS total_linies,
         COALESCE(agg.total_kg, 0)::numeric(14,3) AS total_kg,
         COALESCE(agg.total_eur, 0)::numeric(14,2) AS total_eur,
         COALESCE(inc.total_incidencies, 0) AS total_incidencies,
         inc.tipus_incidencia,
         COALESCE(inc.avis_client, false) AS avis_client
  FROM comanda c
  JOIN origen_comanda oc ON oc.id = c.origen_id
  LEFT JOIN client cl ON cl.id = c.client_id
  LEFT JOIN tarifa t ON t.id = c.tarifa_id
  LEFT JOIN transportista tr ON tr.id = c.transportista_id
  LEFT JOIN LATERAL (
    SELECT count(*) AS total_linies, SUM(l.pes_calculat_kg) AS total_kg,
           SUM(${sqlImportLinia('l', 'c')}) AS total_eur
    FROM comanda_linia l WHERE l.comanda_id = c.id AND NOT l.esborrat
  ) agg ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS total_incidencies,
           CASE WHEN count(DISTINCT tipus) = 1 THEN min(tipus) END AS tipus_incidencia,
           -- Valores fijos de packages/shared, no de la petición. Los de
           -- TIPUS_INCIDENCIA_SENSE_CLIENT sólo cuentan si la comanda sigue
           -- sin cliente (oficina puede haberlo puesto a mano).
           bool_or(
             NOT resolta
             AND tipus IN (${sqlLlista(TIPUS_INCIDENCIA_CLIENT)})
             AND (c.client_id IS NULL OR tipus NOT IN (${sqlLlista(TIPUS_INCIDENCIA_SENSE_CLIENT)}))
           ) AS avis_client
    FROM incidencia_comanda WHERE comanda_id = c.id
  ) inc ON true
  -- Fechas de producción DISTINTAS entre las líneas del pedido, ordenadas
  -- — ver ComandaResumApi.datesProduccioLinies.
  LEFT JOIN LATERAL (
    SELECT array_agg(DISTINCT data_produccio ORDER BY data_produccio) AS dates
    FROM comanda_linia
    WHERE comanda_id = c.id AND NOT esborrat AND data_produccio IS NOT NULL
  ) dp ON true
`;

interface FilaComandaLinia {
  id_seq: string;
  ordinal: number;
  producte_id_seq: string | null;
  producte_codi: string | null;
  producte_descripcio: string | null;
  categoria_nom: string | null;
  format: string | null;
  envasat: string | null;
  // NUMERIC(10,2) desde la migración 0016 (antes INTEGER): `pg` siempre
  // devuelve columnas NUMERIC como string, nunca number.
  unitats_demanades: string;
  kg_demanats: string;
  pes_editable: boolean;
  unitats_lliurades: string;
  kg_lliurats: string;
  confirmat_a: Date | null;
  preu_unitari: string;
  total_linia: string;
  data_produccio: Date | null;
  obs_produccio: string | null;
  obs_empaquetat: string | null;
  produir: boolean;
  esborrat: boolean;
  proveidor_id_seq: string | null;
  proveidor_nom: string | null;
}

/** Tasca 57: `produir` és opcional, però si ve ha de ser un booleà. */
function esProduirValid(valor: unknown): boolean {
  return valor === undefined || typeof valor === 'boolean';
}

function aApiLinia(fila: FilaComandaLinia): ComandaLiniaApi {
  return {
    id: Number(fila.id_seq),
    ordinal: fila.ordinal,
    producte:
      fila.producte_id_seq !== null && fila.producte_descripcio !== null
        ? {
            id: Number(fila.producte_id_seq),
            codi: fila.producte_codi,
            descripcio: fila.producte_descripcio,
          }
        : null,
    proveidor:
      fila.proveidor_id_seq !== null && fila.proveidor_nom !== null
        ? { id: Number(fila.proveidor_id_seq), nom: fila.proveidor_nom }
        : null,
    categoria: fila.categoria_nom,
    format: fila.format,
    envasat: fila.envasat,
    unitatsDemanades: fila.unitats_demanades,
    kgDemanats: fila.kg_demanats,
    kgEditable: fila.pes_editable,
    unitatsLliurades: fila.unitats_lliurades,
    kgLliurats: fila.kg_lliurats,
    confirmatA: formatearDataApi(fila.confirmat_a),
    preuUnitari: fila.preu_unitari,
    totalLinia: fila.total_linia,
    dataProduccio: formatearDataApi(fila.data_produccio),
    obsProduccio: fila.obs_produccio,
    obsEmpaquetat: fila.obs_empaquetat,
    produir: fila.produir,
    esborrat: fila.esborrat,
  };
}

const SELECT_COMANDA_LINIA = `
  SELECT cl.id_seq, cl.ordinal, p.id_seq AS producte_id_seq, p.codi AS producte_codi,
         p.descripcio AS producte_descripcio, cat.nom AS categoria_nom, p.format, p.envasat,
         cl.unitats_demanades, cl.pes_calculat_kg AS kg_demanats,
         cl.pes_editable, cl.unitats_lliurades, cl.kg_lliurats, cl.confirmat_a, cl.preu_unitari,
         ${sqlImportLinia('cl', 'c')}::numeric(14,2) AS total_linia,
         cl.data_produccio, cl.obs_produccio, cl.obs_empaquetat, cl.produir, cl.esborrat,
         pv.id_seq AS proveidor_id_seq, pv.nom AS proveidor_nom
  FROM comanda_linia cl
  JOIN comanda c ON c.id = cl.comanda_id
  LEFT JOIN producte p ON p.id = cl.producte_id
  LEFT JOIN categoria_producte cat ON cat.id = p.categoria_id
  LEFT JOIN proveidor pv ON pv.id = cl.proveidor_id
  WHERE cl.comanda_id = $1 AND NOT cl.esborrat
  ORDER BY cl.ordinal ASC
`;

interface FilaIncidenciaComanda {
  id: string;
  tipus: string;
  detall: string;
  creat_en: Date;
  resolta: boolean;
}

function aApiIncidencia(fila: FilaIncidenciaComanda): IncidenciaComandaApi {
  return {
    id: fila.id,
    tipus: fila.tipus,
    detall: fila.detall,
    creatA: formatearDataApi(fila.creat_en)!,
    resolta: fila.resolta,
  };
}

const SELECT_COMANDA_INCIDENCIES = `
  SELECT id, tipus, detall, creat_en, resolta FROM incidencia_comanda
  WHERE comanda_id = $1
  ORDER BY creat_en ASC
`;

/** Detalle completo (cabecera + líneas + incidencias) por UUID interno — usado por GET/POST/PATCH para no repetir la misma consulta tres veces. */
async function carregarDetallPerUuid(comandaUuid: string): Promise<ComandaDetallApi> {
  const cap = await pool.query<FilaComandaResum>(`${SELECT_COMANDA_RESUM} WHERE c.id = $1`, [
    comandaUuid,
  ]);
  const linies = await pool.query<FilaComandaLinia>(SELECT_COMANDA_LINIA, [comandaUuid]);
  const incidencies = await pool.query<FilaIncidenciaComanda>(SELECT_COMANDA_INCIDENCIES, [
    comandaUuid,
  ]);
  const fila = cap.rows[0]!;
  const {
    totalLinies: _totalLinies,
    totalIncidencies: _totalInc,
    tipusIncidencia: _tipusInc,
    avisClient: _avisClient,
    ...resum
  } = aApiResum(fila);
  return {
    ...resum,
    obsProduccio: fila.obs_produccio,
    obsLliurament: fila.obs_lliurament,
    calculPerPes: fila.calcul_per_pes,
    congelatA: formatearDataApi(fila.congelat_a),
    linies: linies.rows.map(aApiLinia),
    incidencies: incidencies.rows.map(aApiIncidencia),
  };
}

/** 409 CONFLICTE si está congelada (contrato, sección 4.5) — se llama antes de cualquier UPDATE/DELETE. */
async function estaCongelada(dbPool: Pool, comandaUuid: string): Promise<boolean> {
  const res = await dbPool.query<{ congelat_a: Date | null }>(
    'SELECT congelat_a FROM comanda WHERE id = $1',
    [comandaUuid],
  );
  return res.rows[0]?.congelat_a !== null && res.rows[0]?.congelat_a !== undefined;
}

/**
 * ADR-026 (08/10/2026): la PRIMERA vez que Oficina modifica una línea de un
 * pedido de WooCommerce (`woo_order_id` no nulo), el pedido queda marcado
 * (`comanda.linies_editades_a`) y, desde entonces, `transformarComanda`
 * (transform/comandes.ts) deja de tocar sus líneas — evita que una
 * sincronización posterior pise la corrección. Un pedido manual
 * (`woo_order_id` nulo) nunca se marca: nada lo sincroniza.
 *
 * Debe llamarse DENTRO de la misma transacción que la modificación de línea
 * que sigue (POST/PATCH/DELETE .../linies) — si esa modificación falla y
 * hace ROLLBACK, la marca tampoco queda. Toma el MISMO advisory lock por
 * `woo_order_id` que usa `transformarComanda` antes de tocar líneas (ver
 * `transform/comandes.ts`, justo antes de `obtenirComandaExistent`): serializa
 * esta edición manual contra una sincronización concurrente del mismo
 * pedido, en vez de que las dos escrituras compitan sin orden definido.
 * `UPDATE ... WHERE linies_editades_a IS NULL` hace que una segunda edición
 * nunca cambie el valor ya fijado (no es un "ON CONFLICT" porque no hay
 * ninguna restricción que lo pida: es un simple guard en el WHERE).
 */
async function protegirLiniesSiEsDeWoocommerce(
  client: PoolClient,
  comandaUuid: string,
): Promise<void> {
  const fila = await client.query<{ woo_order_id: string | null }>(
    'SELECT woo_order_id FROM comanda WHERE id = $1',
    [comandaUuid],
  );
  const wooOrderId = fila.rows[0]?.woo_order_id;
  if (wooOrderId === null || wooOrderId === undefined) return;

  await client.query('SELECT pg_advisory_xact_lock($1)', [Number(wooOrderId)]);
  await client.query(
    `UPDATE comanda SET linies_editades_a = now() WHERE id = $1 AND linies_editades_a IS NULL`,
    [comandaUuid],
  );
}

/** Punt 61: topall raonable de caixes (evita un enter fora de rang). */
const MAX_CAIXES = 9999;

function esCaixesValides(valor: unknown): valor is CaixesEdicioApi {
  if (valor === 'auto') return true;
  if (typeof valor !== 'object' || valor === null) return false;
  const { grans, petites } = valor as { grans?: unknown; petites?: unknown };
  return [grans, petites].every(
    (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_CAIXES,
  );
}

/** Tasca 53: llargada màxima del «Núm. comanda WooCommerce». */
const MAX_NUM_WOO = 50;

/**
 * Tasca 53: normalitza `numWoo` del body. `undefined` = no ve (no es toca);
 * text buit o `null` = sense número (`null`); si no, el text retallat.
 * `false` = no vàlid (ja s'ha enviat el 400).
 */
function llegirNumWoo(reply: FastifyReply, valor: unknown): string | null | undefined | false {
  if (valor === undefined) return undefined;
  if (valor === null) return null;
  if (typeof valor !== 'string' || valor.trim().length > MAX_NUM_WOO) {
    enviarValidacio(reply, `numWoo ha de ser un text de com a màxim ${MAX_NUM_WOO} caràcters`, [
      { camp: 'numWoo', missatge: `com a màxim ${MAX_NUM_WOO} caràcters` },
    ]);
    return false;
  }
  return valor.trim() === '' ? null : valor.trim();
}

/**
 * Cascada de resolución de precio de línia (contrato,
 * `ComandaLiniaApi.preuUnitari`): 1) la tarifa indicada, si tiene precio
 * para este producto; 2) si no, el precio base del producto; 3) si tampoco
 * hay ninguno de los dos, "0.00" — `sensePreu` le indica al llamador que hay
 * que registrar una incidencia, nunca queda una línea con precio
 * silenciosamente en cero.
 *
 * La "tarifa indicada" (`tarifaId`) depende de quién llama, esta función no
 * decide eso:
 * - `POST /comandes`: el `tarifaId` explícito del body si vino, si no la
 *   del cliente (`client.tarifa_id`).
 * - `POST /comandes/:comandaId/linies`: SIEMPRE la del cliente, resuelta
 *   fresca.
 * - `comanda.tarifa_id` editado después vía `PATCH /comandes/:id` NO pasa
 *   nunca por acá — esa edición no recalcula líneas existentes, a propósito
 *   (fuera de alcance, ver docs/contrato-api.md).
 */
async function resolverPreuLinia(
  dbPool: Pool,
  tarifaId: string | null,
  producteUuid: string,
  preuVenda: string | null,
): Promise<{ preuUnitari: string; sensePreu: boolean }> {
  if (tarifaId !== null) {
    const tarifa = await dbPool.query<{ preu: string }>(
      'SELECT preu FROM tarifa_preu WHERE tarifa_id = $1 AND producte_id = $2',
      [tarifaId, producteUuid],
    );
    if (tarifa.rows[0]) return { preuUnitari: tarifa.rows[0].preu, sensePreu: false };
  }
  if (preuVenda !== null) return { preuUnitari: preuVenda, sensePreu: false };
  return { preuUnitari: '0.00', sensePreu: true };
}

/**
 * Recalcula `comanda.total` a partir de las líneas activas, con la MISMA
 * fórmula que ya usa `SELECT_COMANDA_RESUM.agg.total_eur`
 * (`sqlImportLinia`, tasca 40).
 *
 * IMPORTANTE, para quien lea esto después: ningún `GET` lee esta columna.
 * `ComandaResumApi.totalEur`/`ComandaDetallApi.totalEur` SIEMPRE se
 * calculan en vivo desde `comanda_linia` (ver `agg` en
 * `SELECT_COMANDA_RESUM`) — `comanda.total` es un campo espejo que sólo
 * escriben `POST /comandes` (al crear) y el sync de WooCommerce
 * (`transform/comandes.ts`), nunca se vuelve a leer por la API. Se
 * mantiene igual aquí por higiene de datos (que la columna no quede
 * desactualizada), no porque afecte ninguna respuesta visible. Ni
 * `DELETE /comandes/:comandaId/linies/:liniaId` recalcula esta columna —
 * gap preexistente, no se toca acá.
 */
async function recalcularTotalComanda(client: PoolClient, comandaUuid: string): Promise<void> {
  await client.query(
    `UPDATE comanda c SET total = (
       SELECT COALESCE(SUM(${sqlImportLinia('l', 'c')}), 0)::numeric(14,2)
       FROM comanda_linia l WHERE l.comanda_id = c.id AND NOT l.esborrat
     )
     WHERE c.id = $1`,
    [comandaUuid],
  );
}

interface CapcaleraDatesComanda {
  /**
   * Issue #16 — opcional a propòsit: la regla nova (7) que la compara amb
   * dataLliurament només aplica a
   * `POST /comandes` i `PATCH /comandes/:id` (els dos únics llocs on
   * dataComanda es fixa o pot canviar). `POST .../linies` i
   * `PATCH .../linies/:liniaId` no toquen dataComanda ni dataLliurament de
   * capçalera, així que no cal que la passin — s'omet la clau i la regla 7
   * simplement no s'avalua (mateix criteri que "si falta una data, la regla
   * no bloqueja res").
   */
  dataComanda?: string | Date | null;
  dataProduccio: string | Date | null;
  dataExpedicio: string | Date | null;
  dataLliurament: string | Date | null;
}

interface LiniaPerValidarDates {
  /** Identifica la línia dins del `missatge` d'error — un índex del body en alta ("línia 2") o el número públic d'una línia ja existent ("línia núm. 981"). */
  etiqueta: string;
  dataProduccio: string | Date | null | undefined;
}

/**
 * Les 6 regles originals de coherència temporal entre les dates de
 * capçalera d'un pedido i les dates de producció de les seves línies
 * (documentades a `docs/contrato-api.md`, secció 4.5), més la regla 7
 * (issue #16) que compara dataComanda amb dataLliurament. Punt únic de
 * veritat: NO duplicar aquesta comparació als 4 llocs que la criden
 * (`POST /comandes`, `POST .../linies`, `PATCH .../linies/:liniaId`,
 * `PATCH /comandes/:id`).
 *
 * Cada regla només aplica si AMBDUES dates comparades tenen valor — si en
 * falta una, aquesta regla en concret no bloqueja res. "anterior"/
 * "posterior" és ESTRICTE: dates iguals estan permeses (no hi havia una
 * resolució explícita del client sobre aquest cas límit; es documenta a
 * `docs/contrato-api.md` perquè quedi com a criteri explícit, no un
 * misteri).
 *
 * Retorna la PRIMERA violació trobada, o `null` si tot és coherent — no
 * cal acumular-les totes, amb la primera ja n'hi ha prou per al 400.
 */
function validarCoherenciaDatesComanda(
  capcalera: CapcaleraDatesComanda,
  linies: LiniaPerValidarDates[],
): { camp: string; missatge: string } | null {
  // dataComanda ?? null normalitza el cas "no s'ha passat" (undefined) al
  // mateix "no hi ha valor" (null) que ja fan servir les altres 3 dates.
  const dcRaw = capcalera.dataComanda ?? null;
  const dc = dcRaw !== null ? new Date(dcRaw).getTime() : null;
  const dp = capcalera.dataProduccio !== null ? new Date(capcalera.dataProduccio).getTime() : null;
  const de = capcalera.dataExpedicio !== null ? new Date(capcalera.dataExpedicio).getTime() : null;
  const dl =
    capcalera.dataLliurament !== null ? new Date(capcalera.dataLliurament).getTime() : null;

  // Regla 7 (issue #16): dataComanda no pot ser posterior a dataLliurament.
  if (dc !== null && dl !== null && dc > dl) {
    return { camp: 'dataComanda', missatge: 'no pot ser posterior a dataLliurament' };
  }
  // Regla 1: dataLliurament no anterior a dataProduccio (capçalera).
  if (dp !== null && dl !== null && dl < dp) {
    return { camp: 'dataLliurament', missatge: 'no pot ser anterior a dataProduccio' };
  }
  // Regla 2: dataExpedicio no anterior a dataProduccio (capçalera).
  if (dp !== null && de !== null && de < dp) {
    return { camp: 'dataExpedicio', missatge: 'no pot ser anterior a dataProduccio' };
  }
  // Regla 3: dataExpedicio no posterior a dataLliurament.
  if (de !== null && dl !== null && de > dl) {
    return { camp: 'dataExpedicio', missatge: 'no pot ser posterior a dataLliurament' };
  }

  for (const linia of linies) {
    if (linia.dataProduccio === null || linia.dataProduccio === undefined) continue;
    const dLinia = new Date(linia.dataProduccio).getTime();
    // Regla 4: dataProduccio de línia no anterior a dataProduccio de capçalera.
    if (dp !== null && dLinia < dp) {
      return {
        camp: 'linies[].dataProduccio',
        missatge: `${linia.etiqueta}: dataProduccio no pot ser anterior a la dataProduccio de la comanda`,
      };
    }
    // Regla 5: dataProduccio de línia no posterior a dataLliurament.
    if (dl !== null && dLinia > dl) {
      return {
        camp: 'linies[].dataProduccio',
        missatge: `${linia.etiqueta}: dataProduccio no pot ser posterior a dataLliurament`,
      };
    }
    // Regla 6: dataProduccio de línia no posterior a dataExpedicio.
    if (de !== null && dLinia > de) {
      return {
        camp: 'linies[].dataProduccio',
        missatge: `${linia.etiqueta}: dataProduccio no pot ser posterior a dataExpedicio`,
      };
    }
  }

  return null;
}

async function resolverComandaOResponder(
  reply: FastifyReply,
  idParam: string,
): Promise<string | null> {
  const idPublic = parsearIdPublic(idParam);
  if (idPublic === null) {
    enviarNoTrobat(reply, 'Comanda no trobada');
    return null;
  }
  const uuid = await resolverComandaUuid(pool, idPublic);
  if (uuid === null) {
    enviarNoTrobat(reply, 'Comanda no trobada');
    return null;
  }
  return uuid;
}

/** Tarea 17: tope de comandas por petición de duplicado (una página de la lista son 100). */
const MAX_COMANDES_DUPLICAR = 100;

export function registrarRutesComandes(fastify: FastifyInstance): void {
  fastify.get('/comandes', { preHandler: GUARD_COMANDES_LECTURA }, async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    const { pagina, mida, offset } = parsearPaginacio(query);

    const condicions: string[] = [];
    const valors: unknown[] = [];

    if (typeof query.estat === 'string' && query.estat !== '') {
      condicions.push(`c.estat = $${valors.length + 1}`);
      valors.push(query.estat);
    }
    if (typeof query.origen === 'string' && query.origen !== '') {
      condicions.push(`oc.codi = $${valors.length + 1}`);
      valors.push(query.origen);
    }
    // Tasca 35 (Ari, 20/10/2026): `?clientId=` repetible
    // (`?clientId=1&clientId=4`) = comandes de qualsevol d'aquests clients.
    const clientUuids = await resolverFiltreEntitats(reply, query.clientId, 'clientId', (id) =>
      resolverClientUuid(pool, id),
    );
    if (clientUuids === null) return;
    if (clientUuids !== undefined) {
      condicions.push(`c.client_id = ANY($${valors.length + 1}::uuid[])`);
      valors.push(clientUuids);
    }
    // Issue #16: dataDes/dataFins filtran por dataComanda (docs/contrato-api.md
    // § 4.5) — desde la migración 0019 eso es c.data_comanda, ya NO
    // c.creat_en (que ahora divergen: data_comanda es editable por el
    // usuario, creat_en sigue siendo el timestamp real e inalterable de
    // cuándo se guardó la fila).
    if (typeof query.dataDes === 'string' && query.dataDes !== '') {
      condicions.push(`c.data_comanda >= $${valors.length + 1}`);
      valors.push(query.dataDes);
    }
    if (typeof query.dataFins === 'string' && query.dataFins !== '') {
      condicions.push(condicioDataFinsInclusiva('c.data_comanda', valors.length + 1));
      valors.push(query.dataFins);
    }
    // Filtra "el pedido tiene AL MENOS UNA línea cuya dataProduccio cae en
    // el rango" (caso de uso: planificación de obrador). Las dos
    // condiciones van en el MISMO EXISTS para que sea
    // una sola línea la que cumpla ambos extremos a la vez — dos EXISTS
    // separados matchearían igual si una línea cumple sólo "des" y otra
    // distinta cumple sólo "fins", sin que ninguna caiga realmente en el
    // rango pedido.
    const condicionsLiniaProduccio: string[] = [];
    if (typeof query.dataProduccioDes === 'string' && query.dataProduccioDes !== '') {
      condicionsLiniaProduccio.push(`cl2.data_produccio >= $${valors.length + 1}`);
      valors.push(query.dataProduccioDes);
    }
    if (typeof query.dataProduccioFins === 'string' && query.dataProduccioFins !== '') {
      condicionsLiniaProduccio.push(
        condicioDataFinsInclusiva('cl2.data_produccio', valors.length + 1),
      );
      valors.push(query.dataProduccioFins);
    }
    if (condicionsLiniaProduccio.length > 0) {
      condicions.push(
        `EXISTS (SELECT 1 FROM comanda_linia cl2 WHERE cl2.comanda_id = c.id ` +
          `AND NOT cl2.esborrat AND ${condicionsLiniaProduccio.join(' AND ')})`,
      );
    }
    if (typeof query.dataLliuramentDes === 'string' && query.dataLliuramentDes !== '') {
      condicions.push(`c.data_lliurament >= $${valors.length + 1}`);
      valors.push(query.dataLliuramentDes);
    }
    if (typeof query.dataLliuramentFins === 'string' && query.dataLliuramentFins !== '') {
      condicions.push(condicioDataFinsInclusiva('c.data_lliurament', valors.length + 1));
      valors.push(query.dataLliuramentFins);
    }
    // Issue #17 — `cerca` ya buscaba por `c.num`; se AMPLÍA (no se
    // reemplaza) para que también encuentre por nombre de
    // CLIENTE, reemplazando un filtro client-side que daba totales/
    // resultados inconsistentes al filtrar sólo sobre la página ya cargada.
    // Substring (ILIKE), NO exacto — mismo criterio que `cerca` en
    // clients.ts (buscar un pedido por parte del nombre de su cliente sí
    // tiene sentido de negocio, a diferencia de productes.ts/tarifes.ts,
    // regla 3.1). No toca `?clientId=` (filtro exacto, sin cambios).
    if (typeof query.cerca === 'string' && query.cerca.trim() !== '') {
      // Tasca 53: també pel «Núm. comanda WooCommerce».
      condicions.push(
        `(c.num ILIKE $${valors.length + 1} OR c.num_woo ILIKE $${valors.length + 1} OR cl.nom ILIKE $${valors.length + 1})`,
      );
      valors.push(`%${query.cerca.trim()}%`);
    }
    // Punt 35 (18/11/2026): comandes dels clients d'un tipus (fix /
    // esporadic). Una comanda sense client no és de cap tipus: no surt.
    if (query.tipusClient !== undefined && query.tipusClient !== '') {
      if (!TIPUS_CLIENT.includes(query.tipusClient as TipusClient)) {
        return enviarValidacio(reply, 'tipusClient no és vàlid', [
          { camp: 'tipusClient', missatge: `ha de ser ${TIPUS_CLIENT.join(' o ')}` },
        ]);
      }
      condicions.push(`cl.tipus = $${valors.length + 1}`);
      valors.push(query.tipusClient);
    }
    const where = condicions.length > 0 ? `WHERE ${condicions.join(' AND ')}` : '';

    // El count necesita el mismo JOIN a `client` que ya usa SELECT_COMANDA_RESUM
    // (más abajo) porque `where` ahora puede referenciar `cl.nom` — antes
    // bastaba con `origen_comanda` porque ninguna condición tocaba `client`.
    const total = await pool.query<{ count: string }>(
      `SELECT count(*) FROM comanda c
       JOIN origen_comanda oc ON oc.id = c.origen_id
       LEFT JOIN client cl ON cl.id = c.client_id
       ${where}`,
      valors,
    );
    const files = await pool.query<FilaComandaResum>(
      `${SELECT_COMANDA_RESUM} ${where} ORDER BY c.creat_en DESC, c.id_seq ASC LIMIT $${valors.length + 1} OFFSET $${valors.length + 2}`,
      [...valors, mida, offset],
    );

    return {
      dades: files.rows.map(aApiResum),
      paginacio: construirPaginacio(pagina, mida, Number(total.rows[0]?.count ?? 0)),
    };
  });

  fastify.get('/comandes/:id', { preHandler: GUARD_COMANDES_LECTURA }, async (req, reply) => {
    const comandaUuid = await resolverComandaOResponder(reply, (req.params as { id: string }).id);
    if (comandaUuid === null) return;
    return carregarDetallPerUuid(comandaUuid);
  });

  /**
   * ADR-027: oficina marca como revisado un aviso de cliente del pedido
   * («NIF diferent» y los conflictos de identidad). Sólo esos tipos: las
   * demás incidencias tienen su propio flujo (estat, precio, artículo).
   * No toca `estat`. Idempotente: una ya revisada se deja igual.
   */
  fastify.post(
    '/comandes/:id/incidencies/:incidenciaId/revisada',
    { preHandler: GUARD_COMANDES },
    async (req, reply) => {
      const params = req.params as { id: string; incidenciaId: string };
      const comandaUuid = await resolverComandaOResponder(reply, params.id);
      if (comandaUuid === null) return;
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.incidenciaId)
      ) {
        return enviarNoTrobat(reply, 'Incidència no trobada');
      }
      const res = await pool.query(
        `UPDATE incidencia_comanda
         SET resolta = true, resolta_en = COALESCE(resolta_en, now())
         WHERE id = $1 AND comanda_id = $2 AND tipus = ANY($3::text[])`,
        [params.incidenciaId, comandaUuid, [...TIPUS_INCIDENCIA_CLIENT]],
      );
      if ((res.rowCount ?? 0) === 0) return enviarNoTrobat(reply, 'Incidència no trobada');
      return carregarDetallPerUuid(comandaUuid);
    },
  );

  fastify.post('/comandes', { preHandler: GUARD_COMANDES }, async (req, reply) => {
    const cos = req.body as Partial<{
      origen: string;
      clientId: number;
      tarifaId: number;
      dataComanda: string;
      dataLliurament: string;
      transportistaId: number;
      obsLliurament: string;
      numWoo: string;
      linies: {
        producteId: number;
        unitatsDemanades: number;
        proveidorId?: number | null;
        kgDemanats?: string;
        dataProduccio?: string | null;
        obsProduccio?: string | null;
        obsEmpaquetat?: string | null;
        produir?: boolean;
      }[];
    }>;

    const numWoo = llegirNumWoo(reply, cos.numWoo);
    if (numWoo === false) return;

    // Issue #16 — dataComanda/dataLliurament de capçalera passen a ser
    // OBLIGATÒRIES, sense valor per defecte al
    // backend (el frontend precarrega HOY, però qui garanteix que arriba és
    // aquesta validació, no un default silenciós acá). Mateix estil que la
    // resta d'aquest bloc (origen/linies).
    //
    // Issue #21 — dataProduccio de línia deixa de ser obligatòria (revertia
    // una decisió de negoci de l'issue #16): ja no es valida acá.
    const detalls: { camp: string; missatge: string }[] = [];
    if (!cos.origen || cos.origen.trim() === '') {
      detalls.push({ camp: 'origen', missatge: 'és obligatori' });
    }
    if (!cos.dataComanda || cos.dataComanda.trim() === '') {
      detalls.push({ camp: 'dataComanda', missatge: 'és obligatori' });
    }
    if (!cos.dataLliurament || cos.dataLliurament.trim() === '') {
      detalls.push({ camp: 'dataLliurament', missatge: 'és obligatori' });
    }
    if (!cos.linies || cos.linies.length === 0) {
      detalls.push({ camp: 'linies', missatge: 'la comanda ha de tenir com a mínim una línia' });
    }
    if (detalls.length > 0) {
      return enviarValidacio(reply, 'Falten dades obligatòries', detalls);
    }

    // Al crear, la comanda encara no té dataProduccio/dataExpedicio de
    // capçalera (no són camps d'aquest body), així que de les 7 regles,
    // aquí només poden arribar a disparar-se les que depenen de
    // dataLliurament (regla 5 per a cada línia) o de dataComanda (regla 7,
    // issue #16 — dataComanda no pot ser posterior a dataLliurament; ambdues
    // sempre venen al body des que són obligatòries).
    const violacioCreacio = validarCoherenciaDatesComanda(
      {
        dataComanda: cos.dataComanda!,
        dataProduccio: null,
        dataExpedicio: null,
        dataLliurament: cos.dataLliurament!,
      },
      cos.linies!.map((l, i) => ({ etiqueta: `línia ${i + 1}`, dataProduccio: l.dataProduccio })),
    );
    if (violacioCreacio) {
      return enviarValidacio(reply, 'Les dates no són coherents', [violacioCreacio]);
    }

    // Tasca 11: una comanda creada a mà mai pot dir que ve de WooCommerce.
    if (cos.origen === CODI_ORIGEN_WOOCOMMERCE) {
      return enviarValidacio(reply, "L'origen WooCommerce no es pot triar a mà", [
        { camp: 'origen', missatge: 'woocommerce només el posa la sincronització automàtica' },
      ]);
    }

    // origen ja no és un enum fix (migració 0013): és el codi d'una fila
    // d'origen_comanda — es resol igual que clientId/transportistaId més
    // avall.
    const origen = await pool.query<{ id: string }>(
      'SELECT id FROM origen_comanda WHERE codi = $1',
      [cos.origen],
    );
    if (!origen.rows[0]) {
      return enviarValidacio(reply, "L'origen indicat no existeix", [
        { camp: 'origen', missatge: 'no existeix' },
      ]);
    }
    const origenUuid = origen.rows[0].id;

    let clientUuid: string | null = null;
    let clientTarifaId: string | null = null;
    if (cos.clientId !== undefined) {
      clientUuid = await resolverClientUuid(pool, cos.clientId);
      if (clientUuid === null) {
        return enviarValidacio(reply, 'El client indicat no existeix', [
          { camp: 'clientId', missatge: 'no existeix' },
        ]);
      }
      const clientFila = await pool.query<{ tarifa_id: string | null }>(
        'SELECT tarifa_id FROM client WHERE id = $1',
        [clientUuid],
      );
      clientTarifaId = clientFila.rows[0]?.tarifa_id ?? null;
    }
    // tarifaId explícito en el body de creación anula la del cliente SÓLO
    // para resolver el precio de estas líneas, y se guarda en
    // comanda.tarifa_id (columna ya existente, hasta ahora sólo editable
    // vía PATCH y sin efecto real en el precio — ver nota en
    // resolverPreuLinia). Si no viene, comportamiento idéntico al de
    // siempre: se usa clientTarifaId y comanda.tarifa_id queda NULL.
    let tarifaUuid: string | null = null;
    if (cos.tarifaId !== undefined) {
      tarifaUuid = await resolverTarifaUuid(pool, cos.tarifaId);
      if (tarifaUuid === null) {
        return enviarValidacio(reply, 'La tarifa indicada no existeix', [
          { camp: 'tarifaId', missatge: 'no existeix' },
        ]);
      }
    }
    const tarifaEfectivaId = tarifaUuid ?? clientTarifaId;
    let transportistaUuid: string | null = null;
    if (cos.transportistaId !== undefined) {
      transportistaUuid = await resolverTransportistaUuid(pool, cos.transportistaId);
      if (transportistaUuid === null) {
        return enviarValidacio(reply, 'El transportista indicat no existeix', [
          { camp: 'transportistaId', missatge: 'no existeix' },
        ]);
      }
    }

    // Resolver y validar TODAS las líneas antes de escribir nada.
    const liniesResoltes: {
      producteUuid: string;
      producteIdPublic: number;
      unitats: number;
      preuUnitari: string;
      sensePreu: boolean;
      pesFitxaKg: string | null;
      pesCalculatKg: string;
      pesEditable: boolean;
      dataProduccio: string | null;
      obsProduccio: string | null;
      obsEmpaquetat: string | null;
      produir: boolean;
      proveidorUuid: string | null;
    }[] = [];

    for (let i = 0; i < cos.linies!.length; i++) {
      const linia = cos.linies![i]!;
      const camp = `linies[${i}]`;

      if (!esProduirValid(linia.produir)) {
        return enviarValidacio(reply, 'El camp produir ha de ser sí o no', [
          { camp: `${camp}.produir`, missatge: 'ha de ser un booleà' },
        ]);
      }

      // unitats_demanades pasó de INTEGER a NUMERIC(10,2): admite
      // decimales (entregas/pedidos parciales de pieza), hasta 2 decimales.
      if (!esUnitatsValides(linia.unitatsDemanades)) {
        return enviarValidacio(reply, 'Les unitats demanades no poden ser zero', [
          {
            camp: `${camp}.unitatsDemanades`,
            missatge: 'ha de ser més gran que zero, com a màxim 2 decimals',
          },
        ]);
      }

      const producte = await pool.query<{
        id: string;
        pes_kg: string | null;
        preu_venda: string | null;
        proveidor_defecte_id: string | null;
      }>('SELECT id, pes_kg, preu_venda, proveidor_defecte_id FROM producte WHERE id_seq = $1', [
        linia.producteId,
      ]);
      if (!producte.rows[0]) {
        return enviarValidacio(reply, 'Un dels productes indicats no existeix', [
          { camp: `${camp}.producteId`, missatge: 'no existeix' },
        ]);
      }
      const { id: producteUuid, pes_kg: pesFitxaKg, preu_venda: preuVenda } = producte.rows[0];

      // Punt 55: sense proveidorId, el preferit de l'article.
      const proveidorUuid = await resolverProveidorUuid(pool, linia.proveidorId);
      if (proveidorUuid === false) {
        return enviarValidacio(reply, 'El proveïdor indicat no existeix', [
          { camp: `${camp}.proveidorId`, missatge: 'no existeix' },
        ]);
      }

      let pesCalculatKg: string;
      let pesEditable: boolean;
      if (pesFitxaKg !== null) {
        pesCalculatKg = (linia.unitatsDemanades * Number(pesFitxaKg)).toFixed(3);
        pesEditable = false;
      } else {
        const kgDemanats = linia.kgDemanats !== undefined ? Number(linia.kgDemanats) : NaN;
        if (!Number.isFinite(kgDemanats) || kgDemanats <= 0) {
          return enviarValidacio(reply, 'Els kg demanats no poden ser zero', [
            {
              camp: `${camp}.kgDemanats`,
              missatge: 'ha de ser més gran que zero (article a mida)',
            },
          ]);
        }
        pesCalculatKg = kgDemanats.toFixed(3);
        pesEditable = true;
      }

      const { preuUnitari, sensePreu } = await resolverPreuLinia(
        pool,
        tarifaEfectivaId,
        producteUuid,
        preuVenda,
      );

      liniesResoltes.push({
        producteUuid,
        producteIdPublic: linia.producteId,
        unitats: linia.unitatsDemanades,
        preuUnitari,
        sensePreu,
        pesFitxaKg,
        pesCalculatKg,
        pesEditable,
        // Issue #21 — dataProduccio deixa de ser obligatòria: normalitzada a
        // null (mateix criteri que cos.obsLliurament ?? null, més avall) en
        // comptes de deixar passar `undefined` cru al paràmetre de l'INSERT.
        dataProduccio: linia.dataProduccio ?? null,
        // Fix (ver JSDoc de LiniaCreacioApi.obsProduccio en @dpages/shared):
        // mismo criterio de normalización que obsEmpaquetat (buida = sense
        // observació). PATCH .../linies/:liniaId no hace este trim para
        // obsProduccio (sólo `?? null`) — asimetría preexistente que no se
        // toca acá (fuera del alcance de este fix, que es sólo la creación).
        obsProduccio: linia.obsProduccio?.trim() || null,
        // Tasca 7: buida = sense observació.
        obsEmpaquetat: linia.obsEmpaquetat?.trim() || null,
        produir: linia.produir ?? true,
        proveidorUuid:
          proveidorUuid === undefined ? producte.rows[0].proveidor_defecte_id : proveidorUuid,
      });
    }

    const client = await pool.connect();
    let comandaUuid: string;
    try {
      await client.query('BEGIN');

      const totalEur = liniesResoltes
        .reduce((acc, l) => acc + l.unitats * Number(l.preuUnitari), 0)
        .toFixed(2);

      const comanda = await client.query<{ id: string }>(
        `INSERT INTO comanda (origen_id, estat, client_id, tarifa_id, poblacio_desti, total,
                               data_lliurament, transportista_id, obs_lliurament, data_comanda,
                               num_woo, caixes_auto)
         VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8, $9, $10, true)
         RETURNING id`,
        [
          origenUuid,
          // Decisión de negocio confirmada — una línea sin precio resuelto
          // NUNCA queda silenciosa (se registra igual en
          // incidencia_comanda, más abajo), pero ya no fuerza el pedido a
          // amb_incidencia: nace "oberta" siempre, el precio pendiente se
          // completa después sin bloquear el flujo normal.
          'oberta',
          clientUuid,
          tarifaUuid,
          totalEur,
          cos.dataLliurament!,
          transportistaUuid,
          cos.obsLliurament ?? null,
          cos.dataComanda!,
          numWoo ?? null,
        ],
      );
      comandaUuid = comanda.rows[0]!.id;

      for (let i = 0; i < liniesResoltes.length; i++) {
        const l = liniesResoltes[i]!;
        await client.query(
          `INSERT INTO comanda_linia (comanda_id, ordinal, producte_id, unitats_demanades,
                                       preu_unitari, pes_fitxa_kg, pes_calculat_kg, pes_editable,
                                       data_produccio, obs_empaquetat, obs_produccio, produir, proveidor_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            comandaUuid,
            i,
            l.producteUuid,
            l.unitats,
            l.preuUnitari,
            l.pesFitxaKg,
            l.pesCalculatKg,
            l.pesEditable,
            l.dataProduccio,
            l.obsEmpaquetat,
            // Fix (ver JSDoc de LiniaCreacioApi.obsProduccio): columna agregada
            // al FINAL de la lista a propósito — ningún parámetro posicional
            // existente ($1-$10) se desplaza.
            l.obsProduccio,
            l.produir,
            l.proveidorUuid,
          ],
        );
        if (l.sensePreu) {
          await client.query(
            `INSERT INTO incidencia_comanda (comanda_id, tipus, detall) VALUES ($1, 'sense_preu', $2)`,
            [
              comandaUuid,
              `Línia ${i + 1}: el producte ${l.producteIdPublic} no té preu resolt (sense tarifa amb preu ni preu base) — preuUnitari es va deixar en 0.00.`,
            ],
          );
        }
      }
      // Tasca 40: el total provisional d'abans (unitats × preu) es
      // recalcula amb la fórmula de la tarifa ara que hi ha les línies.
      await recalcularTotalComanda(client, comandaUuid);
      await recalcularCaixes(client, comandaUuid);

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    reply.code(201);
    return carregarDetallPerUuid(comandaUuid);
  });

  /**
   * Tarea 17 (03/10/2026): duplicar una o varias comandas. Cada copia nace
   * en `esborrany`, con data_comanda = hoy (Europe/Madrid), producción y
   * expedición por defecto (punt 38, 17/11/2026: el lunes siguiente — hoy si
   * es lunes — y el martes siguiente; la de producción también en las
   * líneas) y data_lliurament en blanco. Se copian cliente, tarifa,
   * transportista, dirección y observaciones de cabecera; de las líneas,
   * producto, unidades y observaciones. No se copia nada de empaquetado
   * (unidades/kg enviados, confirmación) ni la congelación. Las cajas de la
   * copia se calculan solas (punt 61), aunque en la original se corrigieran.
   *
   * Precio y peso se resuelven de nuevo como en POST /comandes (tarifa y
   * peso de ficha actuales), no se copian: una copia es una comanda nueva.
   * Una comanda de WooCommerce se duplica con origen `manual` (tarea 11:
   * woocommerce sólo lo pone el sync). Las líneas sin artículo resuelto no
   * se copian (se informa en `liniesOmeses`). Todo o nada: una transacción.
   */
  fastify.post('/comandes/duplicar', { preHandler: GUARD_COMANDES }, async (req, reply) => {
    const cos = req.body as Partial<{ ids: unknown }>;
    const ids = Array.isArray(cos?.ids) ? cos.ids : [];
    if (
      ids.length === 0 ||
      ids.length > MAX_COMANDES_DUPLICAR ||
      !ids.every((id) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
    ) {
      return enviarValidacio(reply, 'Cal indicar les comandes a duplicar', [
        { camp: 'ids', missatge: `entre 1 i ${MAX_COMANDES_DUPLICAR} identificadors de comanda` },
      ]);
    }
    const idsUnics = [...new Set(ids as number[])];

    const originals = await pool.query<{
      id: string;
      id_seq: string;
      num: string;
      origen_codi: string;
      client_id: string | null;
      tarifa_id: string | null;
      client_tarifa_id: string | null;
    }>(
      `SELECT c.id, c.id_seq, c.num, o.codi AS origen_codi, c.client_id, c.tarifa_id,
              cl.tarifa_id AS client_tarifa_id
       FROM comanda c
       JOIN origen_comanda o ON o.id = c.origen_id
       LEFT JOIN client cl ON cl.id = c.client_id
       WHERE c.id_seq = ANY($1::bigint[])`,
      [idsUnics],
    );
    const perIdSeq = new Map(originals.rows.map((f) => [Number(f.id_seq), f]));
    const noTrobades = idsUnics.filter((id) => !perIdSeq.has(id));
    if (noTrobades.length > 0) {
      return enviarValidacio(reply, 'Alguna de les comandes no existeix', [
        { camp: 'ids', missatge: `no existeixen: ${noTrobades.join(', ')}` },
      ]);
    }

    // Un solo "hoy" para todas las copias de la petición.
    const ara = new Date();
    const avui = diaMadrid(ara);
    const datesNoves = calcularDatesComandaNova(ara);

    const client = await pool.connect();
    const creades: ComandaDuplicadaApi[] = [];
    try {
      await client.query('BEGIN');

      for (const idPublic of idsUnics) {
        const original = perIdSeq.get(idPublic)!;
        const nova = await client.query<{ id: string; id_seq: string; num: string }>(
          `INSERT INTO comanda (origen_id, estat, client_id, tarifa_id, transportista_id,
                                poblacio_desti, adreca_lliurament, obs_lliurament, obs_produccio,
                                data_comanda, data_produccio, data_expedicio, caixes_auto)
           SELECT CASE WHEN o.codi = $2
                       THEN (SELECT id FROM origen_comanda WHERE codi = 'manual')
                       ELSE c.origen_id END,
                  'esborrany', c.client_id, c.tarifa_id, c.transportista_id,
                  c.poblacio_desti, c.adreca_lliurament, c.obs_lliurament, c.obs_produccio,
                  $3::date, $4::timestamptz, $5::timestamptz, true
           FROM comanda c JOIN origen_comanda o ON o.id = c.origen_id
           WHERE c.id = $1
           RETURNING id, id_seq, num`,
          [
            original.id,
            CODI_ORIGEN_WOOCOMMERCE,
            avui,
            datesNoves.dataProduccio,
            datesNoves.dataExpedicio,
          ],
        );
        const novaUuid = nova.rows[0]!.id;

        const linies = await client.query<{
          producte_id: string | null;
          producte_id_seq: string | null;
          unitats_demanades: string;
          pes_calculat_kg: string;
          pes_kg: string | null;
          preu_venda: string | null;
          obs_produccio: string | null;
          obs_empaquetat: string | null;
          produir: boolean;
          proveidor_id: string | null;
        }>(
          `SELECT cl.producte_id, p.id_seq AS producte_id_seq, cl.unitats_demanades,
                  cl.pes_calculat_kg, p.pes_kg, p.preu_venda, cl.obs_produccio, cl.obs_empaquetat,
                  cl.produir, cl.proveidor_id
           FROM comanda_linia cl
           LEFT JOIN producte p ON p.id = cl.producte_id
           WHERE cl.comanda_id = $1 AND NOT cl.esborrat
           ORDER BY cl.ordinal`,
          [original.id],
        );

        const tarifaEfectivaId = original.tarifa_id ?? original.client_tarifa_id;
        let ordinal = 0;
        let liniesOmeses = 0;
        for (const l of linies.rows) {
          if (l.producte_id === null) {
            liniesOmeses++;
            continue;
          }
          const { preuUnitari, sensePreu } = await resolverPreuLinia(
            pool,
            tarifaEfectivaId,
            l.producte_id,
            l.preu_venda,
          );
          // Mismo cálculo que en el alta: con peso de ficha, unidades × peso;
          // a medida, se conservan los kg de la original (editables).
          const pesEditable = l.pes_kg === null;
          const pesCalculatKg = pesEditable
            ? l.pes_calculat_kg
            : (Number(l.unitats_demanades) * Number(l.pes_kg)).toFixed(3);

          await client.query(
            `INSERT INTO comanda_linia (comanda_id, ordinal, producte_id, unitats_demanades,
                                         preu_unitari, pes_fitxa_kg, pes_calculat_kg, pes_editable,
                                         obs_produccio, obs_empaquetat, produir, data_produccio, proveidor_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [
              novaUuid,
              ordinal,
              l.producte_id,
              l.unitats_demanades,
              preuUnitari,
              l.pes_kg,
              pesCalculatKg,
              pesEditable,
              l.obs_produccio,
              l.obs_empaquetat,
              // Tasca 57: la còpia manté si la línia es produeix o no.
              l.produir,
              datesNoves.dataProduccio,
              // Punt 55: la còpia manté el proveïdor de cada línia.
              l.proveidor_id,
            ],
          );
          if (sensePreu) {
            await client.query(
              `INSERT INTO incidencia_comanda (comanda_id, tipus, detall) VALUES ($1, 'sense_preu', $2)`,
              [
                novaUuid,
                `Línia ${ordinal + 1}: el producte ${l.producte_id_seq} no té preu resolt (sense tarifa amb preu ni preu base) — preuUnitari es va deixar en 0.00.`,
              ],
            );
          }
          ordinal++;
        }
        await recalcularTotalComanda(client, novaUuid);
        await recalcularCaixes(client, novaUuid);

        creades.push({
          id: Number(nova.rows[0]!.id_seq),
          num: nova.rows[0]!.num,
          origen: { id: idPublic, num: original.num },
          liniesOmeses,
        });
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    reply.code(201);
    return { comandes: creades };
  });

  fastify.patch('/comandes/:id', { preHandler: GUARD_COMANDES }, async (req, reply) => {
    const comandaUuid = await resolverComandaOResponder(reply, (req.params as { id: string }).id);
    if (comandaUuid === null) return;

    if (await estaCongelada(pool, comandaUuid)) {
      return enviarConflicte(reply, 'La comanda està congelada i ja no admet canvis');
    }

    const cos = req.body as Partial<{
      clientId: number | null;
      tarifaId: number | null;
      transportistaId: number | null;
      dataComanda: string;
      dataProduccio: string | null;
      dataExpedicio: string | null;
      dataLliurament: string | null;
      bultos: number | null;
      caixes: CaixesEdicioApi;
      obsProduccio: string | null;
      obsLliurament: string | null;
      numWoo: string | null;
      poblacioDesti: string | null;
      adrecaLliurament: string | null;
      estat: string;
      detall: string;
      origen: string;
      aplicarDataProduccioALinies: boolean;
    }>;

    // Tasca 44 (canvi massiu, 17/11/2026): amb aquesta marca, la nova
    // dataProduccio de capçalera s'aplica també a totes les línies actives
    // del pedido. Sense ella, la capçalera només és el valor per defecte de
    // les línies noves (tasca 15) i les existents conserven la seva data —
    // que és la que fan servir els panells d'Obrador i Producció.
    const aplicarALinies = cos.aplicarDataProduccioALinies === true;
    // Ni buida: buidar d'un cop la data de totes les línies les trauria dels
    // panells, i el canvi massiu no ho ha de poder fer.
    if (aplicarALinies && !cos.dataProduccio) {
      return enviarValidacio(reply, 'Cal indicar la dataProduccio per aplicar-la a les línies', [
        { camp: 'dataProduccio', missatge: 'és obligatòria amb aplicarDataProduccioALinies' },
      ]);
    }

    const numWoo = llegirNumWoo(reply, cos.numWoo);
    if (numWoo === false) return;

    // Punt 61: 'auto' o grans i petites alhora.
    const caixes = cos.caixes;
    if (caixes !== undefined && !esCaixesValides(caixes)) {
      return enviarValidacio(reply, 'Les caixes indicades no són vàlides', [
        {
          camp: 'caixes',
          missatge: `ha de ser "auto" o grans i petites, enters de 0 a ${MAX_CAIXES}`,
        },
      ]);
    }
    const caixesManuals = caixes !== undefined && caixes !== 'auto' ? caixes : null;

    // Issue #16 — dataComanda SÍ es editable después de creada (a diferencia
    // de producteId/categoriaId en otros endpoints): regla de negocio
    // confirmada. Pero a diferencia de dataProduccio/dataExpedicio/
    // dataLliurament (nullable en la base, se pueden "vaciar" con `null`),
    // dataComanda es NOT NULL — no tiene sentido vaciarla, se rechaza en vez
    // de dejar que el INSERT/UPDATE falle con un error crudo de Postgres.
    if (cos.dataComanda !== undefined && (!cos.dataComanda || cos.dataComanda.trim() === '')) {
      return enviarValidacio(reply, 'dataComanda no pot estar buida', [
        { camp: 'dataComanda', missatge: 'no pot estar buida' },
      ]);
    }

    if (cos.estat !== undefined) {
      if (!ESTATS_COMANDA_VALIDS.includes(cos.estat as (typeof ESTATS_COMANDA_VALIDS)[number])) {
        return enviarValidacio(reply, 'El estat indicat no és vàlid', [
          { camp: 'estat', missatge: `ha de ser un de: ${ESTATS_COMANDA_VALIDS.join(', ')}` },
        ]);
      }
      // Decisión de negocio: transiciones libres entre los 6 estados, sin
      // máquina de estados. Única excepción: pasar a
      // amb_incidencia manualmente exige un motivo (detall), porque a
      // diferencia de las incidencias automáticas (sense_preu, etc.) acá no
      // hay ningún dato del sistema del que derivarlo.
      if (cos.estat === 'amb_incidencia' && (!cos.detall || cos.detall.trim() === '')) {
        return enviarValidacio(reply, 'El detall és obligatori per marcar amb_incidencia', [
          { camp: 'detall', missatge: 'és obligatori quan estat és amb_incidencia' },
        ]);
      }
    }

    // Reassignació d'origen: cap a qualsevol dels 3 canals triables a mà
    // (CODIS_ORIGEN_EDITABLES). Tasca 11: si la comanda ve de WooCommerce,
    // el seu origen ja no es pot canviar (reenviar el mateix valor és un
    // no-op, no un error). Es resol igual que a POST /comandes (codi →
    // UUID), amb el mateix criteri de "no existeix".
    let origenUuid: string | undefined;
    if (cos.origen !== undefined) {
      const origenActual = await pool.query<{ codi: string }>(
        `SELECT oc.codi FROM comanda c JOIN origen_comanda oc ON oc.id = c.origen_id WHERE c.id = $1`,
        [comandaUuid],
      );
      const esWoocommerce = origenActual.rows[0]?.codi === CODI_ORIGEN_WOOCOMMERCE;
      if (esWoocommerce && cos.origen === CODI_ORIGEN_WOOCOMMERCE) {
        cos.origen = undefined;
      } else if (esWoocommerce) {
        return enviarValidacio(reply, "L'origen d'una comanda de WooCommerce no es pot canviar", [
          { camp: 'origen', missatge: 'la comanda ve de WooCommerce' },
        ]);
      }
    }
    if (cos.origen !== undefined) {
      if (!CODIS_ORIGEN_EDITABLES.includes(cos.origen as (typeof CODIS_ORIGEN_EDITABLES)[number])) {
        return enviarValidacio(reply, "L'origen indicat no es pot triar a mà", [
          {
            camp: 'origen',
            missatge: `ha de ser un de: ${CODIS_ORIGEN_EDITABLES.join(', ')}`,
          },
        ]);
      }
      const origenFila = await pool.query<{ id: string }>(
        'SELECT id FROM origen_comanda WHERE codi = $1',
        [cos.origen],
      );
      if (!origenFila.rows[0]) {
        return enviarValidacio(reply, "L'origen indicat no existeix", [
          { camp: 'origen', missatge: 'no existeix' },
        ]);
      }
      origenUuid = origenFila.rows[0].id;
    }

    // El cas delicat: si aquest PATCH canvia alguna de les 3 dates de
    // capçalera, cal calcular l'estat RESULTANT (valor nou si ha vingut,
    // si no el que ja hi havia guardat) i validar-lo no només contra les
    // altres dates de capçalera (regles 1/2/3), sinó també contra TOTES les
    // línies actives del pedido (regles 4/5/6) — encara que cap d'elles
    // s'estigui tocant en aquest request. Un canvi de data de capçalera pot
    // invalidar una línia de la qual ningú s'està ocupant ara mateix.
    //
    // Issue #16 — dataComanda entra al mateix càlcul de "resultant" per la
    // regla 7 (dataComanda no pot ser posterior
    // a dataLliurament): si el PATCH només canvia UNA de les dues (per
    // exemple, només dataComanda), cal comparar-la contra el valor ACTUAL a
    // la base de l'altra — mai contra null ni assumir que la regla no
    // aplica. Per això aquest bloc ara també es dispara quan només ve
    // dataComanda al body (abans només mirava dataProduccio/dataExpedicio/
    // dataLliurament).
    if (
      cos.dataProduccio !== undefined ||
      cos.dataExpedicio !== undefined ||
      cos.dataLliurament !== undefined ||
      cos.dataComanda !== undefined
    ) {
      const actual = await pool.query<{
        data_comanda: string;
        data_produccio: Date | null;
        data_expedicio: Date | null;
        data_lliurament: Date | null;
      }>(
        'SELECT data_comanda, data_produccio, data_expedicio, data_lliurament FROM comanda WHERE id = $1',
        [comandaUuid],
      );
      const filaActual = actual.rows[0]!;
      const dataComandaResultant =
        cos.dataComanda !== undefined ? cos.dataComanda : filaActual.data_comanda;
      const dataProduccioResultant =
        cos.dataProduccio !== undefined ? cos.dataProduccio : filaActual.data_produccio;
      const dataExpedicioResultant =
        cos.dataExpedicio !== undefined ? cos.dataExpedicio : filaActual.data_expedicio;
      const dataLliuramentResultant =
        cos.dataLliurament !== undefined ? cos.dataLliurament : filaActual.data_lliurament;

      const liniesExistents = await pool.query<{ id_seq: string; data_produccio: Date | null }>(
        `SELECT id_seq, data_produccio FROM comanda_linia WHERE comanda_id = $1 AND NOT esborrat`,
        [comandaUuid],
      );

      const violacio = validarCoherenciaDatesComanda(
        {
          dataComanda: dataComandaResultant,
          dataProduccio: dataProduccioResultant,
          dataExpedicio: dataExpedicioResultant,
          dataLliurament: dataLliuramentResultant,
        },
        // Si la data s'aplica també a les línies, es validen amb la data
        // nova (la que tindran després del canvi), no amb la que tenen ara.
        liniesExistents.rows.map((l) => ({
          etiqueta: `línia núm. ${l.id_seq}`,
          dataProduccio: aplicarALinies ? dataProduccioResultant : l.data_produccio,
        })),
      );
      if (violacio) {
        return enviarValidacio(reply, 'Les dates no són coherents', [violacio]);
      }
    }

    let clientUuid: string | null | undefined;
    if (cos.clientId !== undefined) {
      clientUuid = cos.clientId === null ? null : await resolverClientUuid(pool, cos.clientId);
      if (cos.clientId !== null && clientUuid === null) {
        return enviarValidacio(reply, 'El client indicat no existeix', [
          { camp: 'clientId', missatge: 'no existeix' },
        ]);
      }
    }
    let tarifaUuid: string | null | undefined;
    if (cos.tarifaId !== undefined) {
      tarifaUuid = cos.tarifaId === null ? null : await resolverTarifaUuid(pool, cos.tarifaId);
      if (cos.tarifaId !== null && tarifaUuid === null) {
        return enviarValidacio(reply, 'La tarifa indicada no existeix', [
          { camp: 'tarifaId', missatge: 'no existeix' },
        ]);
      }
    }
    let transportistaUuid: string | null | undefined;
    if (cos.transportistaId !== undefined) {
      transportistaUuid =
        cos.transportistaId === null
          ? null
          : await resolverTransportistaUuid(pool, cos.transportistaId);
      if (cos.transportistaId !== null && transportistaUuid === null) {
        return enviarValidacio(reply, 'El transportista indicat no existeix', [
          { camp: 'transportistaId', missatge: 'no existeix' },
        ]);
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `UPDATE comanda SET
           client_id = CASE WHEN $2 THEN $3 ELSE client_id END,
           tarifa_id = CASE WHEN $4 THEN $5 ELSE tarifa_id END,
           transportista_id = CASE WHEN $6 THEN $7 ELSE transportista_id END,
           data_produccio = CASE WHEN $8 THEN $9 ELSE data_produccio END,
           data_expedicio = CASE WHEN $10 THEN $11 ELSE data_expedicio END,
           data_lliurament = CASE WHEN $12 THEN $13 ELSE data_lliurament END,
           -- Punt 61: bultos sol (sense caixes) només l'envien pestanyes
           -- obertes amb la versió anterior, sempre amb un 1 per defecte: no pot
           -- trepitjar les caixes calculades soles.
           bultos = CASE WHEN $32 OR ($14 AND NOT caixes_auto) THEN $15 ELSE bultos END,
           obs_produccio = CASE WHEN $16 THEN $17 ELSE obs_produccio END,
           obs_lliurament = CASE WHEN $18 THEN $19 ELSE obs_lliurament END,
           poblacio_desti = CASE WHEN $20 THEN $21 ELSE poblacio_desti END,
           adreca_lliurament = CASE WHEN $22 THEN $23 ELSE adreca_lliurament END,
           estat = CASE WHEN $24 THEN $25 ELSE estat END,
           data_comanda = CASE WHEN $26 THEN $27 ELSE data_comanda END,
           origen_id = CASE WHEN $28 THEN $29 ELSE origen_id END,
           num_woo = CASE WHEN $30 THEN $31 ELSE num_woo END,
           -- En una comanda posada a mà, un bultos diferent sense el tipus treu
           -- el desglossament; reenviar el mateix valor no canvia res.
           caixes_petites = CASE WHEN $32 THEN $33
                                 WHEN $14 AND NOT caixes_auto
                                      AND bultos IS DISTINCT FROM $15 THEN NULL
                                 ELSE caixes_petites END,
           caixes_auto = CASE WHEN $34 THEN true
                              WHEN $32 THEN false
                              ELSE caixes_auto END
         WHERE id = $1`,
        [
          comandaUuid,
          clientUuid !== undefined,
          clientUuid ?? null,
          tarifaUuid !== undefined,
          tarifaUuid ?? null,
          transportistaUuid !== undefined,
          transportistaUuid ?? null,
          cos.dataProduccio !== undefined,
          cos.dataProduccio ?? null,
          cos.dataExpedicio !== undefined,
          cos.dataExpedicio ?? null,
          cos.dataLliurament !== undefined,
          cos.dataLliurament ?? null,
          // `caixes` mana sobre `bultos` si venen tots dos.
          caixesManuals !== null || (caixes === undefined && cos.bultos !== undefined),
          caixesManuals ? caixesManuals.grans + caixesManuals.petites : (cos.bultos ?? null),
          cos.obsProduccio !== undefined,
          cos.obsProduccio ?? null,
          cos.obsLliurament !== undefined,
          cos.obsLliurament ?? null,
          cos.poblacioDesti !== undefined,
          cos.poblacioDesti ?? null,
          cos.adrecaLliurament !== undefined,
          cos.adrecaLliurament ?? null,
          cos.estat !== undefined,
          cos.estat ?? null,
          cos.dataComanda !== undefined,
          cos.dataComanda ?? null,
          origenUuid !== undefined,
          origenUuid ?? null,
          numWoo !== undefined,
          numWoo ?? null,
          caixesManuals !== null,
          caixesManuals?.petites ?? null,
          caixes === 'auto',
        ],
      );
      if (caixes === 'auto') await recalcularCaixes(client, comandaUuid);

      if (aplicarALinies) {
        // Les dates de línia es guarden a mitjanit UTC ("...T00:00:00Z"),
        // igual que les que crea el formulari (OrderForm, createEmptyLine);
        // la de capçalera arriba com a data sola ("AAAA-MM-DD").
        const dataLinies =
          cos.dataProduccio && /^\d{4}-\d{2}-\d{2}$/.test(cos.dataProduccio)
            ? `${cos.dataProduccio}T00:00:00Z`
            : (cos.dataProduccio ?? null);
        await client.query(
          `UPDATE comanda_linia SET data_produccio = $2 WHERE comanda_id = $1 AND NOT esborrat`,
          [comandaUuid, dataLinies],
        );
      }

      // A diferencia de las incidencias automáticas (sense_preu,
      // article_no_resolt, etc.), ésta la dispara un usuario de oficina a
      // mano, sin que el sistema haya detectado nada por sí solo. Mismo
      // array/tabla (incidencia_comanda), tipus distinto para diferenciarla.
      if (cos.estat === 'amb_incidencia') {
        await client.query(
          `INSERT INTO incidencia_comanda (comanda_id, tipus, detall) VALUES ($1, 'manual', $2)`,
          [comandaUuid, cos.detall],
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return carregarDetallPerUuid(comandaUuid);
  });

  /**
   * Agregar una línea a un pedido YA creado. Hasta ahora sólo se podían
   * cargar líneas embebidas en `POST /comandes` (alta completa) — la única
   * forma de corregir un pedido existente era borrarlo entero y recargarlo
   * de cero, perdiendo el número de pedido original.
   *
   * Precio: MISMA cascada que `POST /comandes` (`resolverPreuLinia`), sin
   * duplicar la lógica. La tarifa que se usa es la del CLIENTE asignado a
   * la comanda (resuelta fresca acá) — OJO: `comanda.tarifa_id` puede tener
   * un valor real (fijado al crear el pedido, o editado después vía
   * `PATCH /comandes/:id`), pero esta ruta NUNCA lo consulta, siempre usa
   * `client.tarifa_id`. No es un descuido, es a propósito.
   *
   * El body acepta `dataProduccio` para la línea nueva. Si viene, se valida
   * contra las fechas de cabecera YA GUARDADAS del pedido (reglas 4/5/6 de
   * `validarCoherenciaDatesComanda`).
   *
   * Issue #21 — dataProduccio deja de ser obligatoria acá (revierte la
   * decisión de issue #16, que la había igualado a `POST /comandes`).
   */
  fastify.post(
    '/comandes/:comandaId/linies',
    { preHandler: GUARD_COMANDES },
    async (req, reply) => {
      const comandaUuid = await resolverComandaOResponder(
        reply,
        (req.params as { comandaId: string }).comandaId,
      );
      if (comandaUuid === null) return;

      if (await estaCongelada(pool, comandaUuid)) {
        return enviarConflicte(reply, 'La comanda està congelada i ja no admet canvis');
      }

      const cos = req.body as Partial<{
        producteId: number;
        unitatsDemanades: number;
        proveidorId: number | null;
        kgDemanats: string;
        dataProduccio: string | null;
        obsProduccio: string | null;
        obsEmpaquetat: string | null;
        produir: boolean;
      }>;

      if (cos.producteId === undefined) {
        return enviarValidacio(reply, 'producteId és obligatori', [
          { camp: 'producteId', missatge: 'és obligatori' },
        ]);
      }
      if (!esProduirValid(cos.produir)) {
        return enviarValidacio(reply, 'El camp produir ha de ser sí o no', [
          { camp: 'produir', missatge: 'ha de ser un booleà' },
        ]);
      }
      // Ver nota equivalente en POST /comandes.
      if (!esUnitatsValides(cos.unitatsDemanades)) {
        return enviarValidacio(reply, 'Les unitats demanades no poden ser zero', [
          {
            camp: 'unitatsDemanades',
            missatge: 'ha de ser més gran que zero, com a màxim 2 decimals',
          },
        ]);
      }

      const producte = await pool.query<{
        id: string;
        pes_kg: string | null;
        preu_venda: string | null;
        proveidor_defecte_id: string | null;
      }>('SELECT id, pes_kg, preu_venda, proveidor_defecte_id FROM producte WHERE id_seq = $1', [
        cos.producteId,
      ]);
      if (!producte.rows[0]) {
        return enviarValidacio(reply, 'El producte indicat no existeix', [
          { camp: 'producteId', missatge: 'no existeix' },
        ]);
      }
      const { id: producteUuid, pes_kg: pesFitxaKg, preu_venda: preuVenda } = producte.rows[0];

      // Punt 55: sense proveidorId, el preferit de l'article.
      const proveidorIndicat = await resolverProveidorUuid(pool, cos.proveidorId);
      if (proveidorIndicat === false) {
        return enviarValidacio(reply, 'El proveïdor indicat no existeix', [
          { camp: 'proveidorId', missatge: 'no existeix' },
        ]);
      }
      const proveidorUuid =
        proveidorIndicat === undefined ? producte.rows[0].proveidor_defecte_id : proveidorIndicat;

      let pesCalculatKg: string;
      let pesEditable: boolean;
      if (pesFitxaKg !== null) {
        pesCalculatKg = (cos.unitatsDemanades * Number(pesFitxaKg)).toFixed(3);
        pesEditable = false;
      } else {
        const kgDemanats = cos.kgDemanats !== undefined ? Number(cos.kgDemanats) : NaN;
        if (!Number.isFinite(kgDemanats) || kgDemanats <= 0) {
          return enviarValidacio(reply, 'Els kg demanats no poden ser zero', [
            { camp: 'kgDemanats', missatge: 'ha de ser més gran que zero (article a mida)' },
          ]);
        }
        pesCalculatKg = kgDemanats.toFixed(3);
        pesEditable = true;
      }

      // Validar la dataProduccio de la línia nova contra les dates de
      // capçalera JA GUARDADES d'aquest pedido, abans d'inserir res.
      // Issue #21 — dataProduccio ja no és obligatòria: si no ve
      // (undefined/null), validarCoherenciaDatesComanda la salta sola (ja
      // tolera aquest cas, ver comu de les 6 regles).
      {
        const capcalera = await pool.query<{
          data_produccio: Date | null;
          data_expedicio: Date | null;
          data_lliurament: Date | null;
        }>('SELECT data_produccio, data_expedicio, data_lliurament FROM comanda WHERE id = $1', [
          comandaUuid,
        ]);
        const fila = capcalera.rows[0]!;
        const violacio = validarCoherenciaDatesComanda(
          {
            dataProduccio: fila.data_produccio,
            dataExpedicio: fila.data_expedicio,
            dataLliurament: fila.data_lliurament,
          },
          [{ etiqueta: 'línia nova', dataProduccio: cos.dataProduccio }],
        );
        if (violacio) {
          return enviarValidacio(reply, 'Les dates no són coherents', [violacio]);
        }
      }

      const clientTarifaFila = await pool.query<{ tarifa_id: string | null }>(
        `SELECT cl.tarifa_id FROM comanda c LEFT JOIN client cl ON cl.id = c.client_id WHERE c.id = $1`,
        [comandaUuid],
      );
      const clientTarifaId = clientTarifaFila.rows[0]?.tarifa_id ?? null;

      const { preuUnitari, sensePreu } = await resolverPreuLinia(
        pool,
        clientTarifaId,
        producteUuid,
        preuVenda,
      );

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await protegirLiniesSiEsDeWoocommerce(client, comandaUuid);

        const ordinalFila = await client.query<{ seguent: number }>(
          `SELECT COALESCE(max(ordinal), -1) + 1 AS seguent FROM comanda_linia WHERE comanda_id = $1`,
          [comandaUuid],
        );
        const ordinal = ordinalFila.rows[0]!.seguent;

        await client.query(
          `INSERT INTO comanda_linia (comanda_id, ordinal, producte_id, unitats_demanades,
                                     preu_unitari, pes_fitxa_kg, pes_calculat_kg, pes_editable,
                                     data_produccio, obs_empaquetat, obs_produccio, produir, proveidor_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            comandaUuid,
            ordinal,
            producteUuid,
            cos.unitatsDemanades,
            preuUnitari,
            pesFitxaKg,
            pesCalculatKg,
            pesEditable,
            // Issue #21 — normalizada a null, mismo patrón que la línea 776
            // (cos.obsLliurament ?? null): dataProduccio ya no es obligatoria,
            // pero el parámetro no debe recibir `undefined` crudo.
            cos.dataProduccio ?? null,
            // Tasca 7: buida = sense observació.
            cos.obsEmpaquetat?.trim() || null,
            // Fix (ver JSDoc de LiniaCreacioApi.obsProduccio en @dpages/shared):
            // columna agregada al FINAL de la lista a propósito — ningún
            // parámetro posicional existente ($1-$10) se desplaza.
            cos.obsProduccio?.trim() || null,
            // Tasca 57: per defecte, sí.
            cos.produir ?? true,
            proveidorUuid,
          ],
        );

        // Decisión de negocio confirmada — mismo criterio que POST
        // /comandes: una línea sin precio resuelto nunca queda
        // silenciosa (se registra igual en incidencia_comanda), pero ya no
        // fuerza el pedido a amb_incidencia — se queda en el estat que ya
        // tenía (oberta, en_proces, tancada...), el precio pendiente se
        // completa después sin bloquear el flujo normal.
        if (sensePreu) {
          await client.query(
            `INSERT INTO incidencia_comanda (comanda_id, tipus, detall) VALUES ($1, 'sense_preu', $2)`,
            [
              comandaUuid,
              `Línia afegida (producte ${cos.producteId}): no té preu resolt (sense tarifa amb preu ni preu base) — preuUnitari es va deixar en 0.00.`,
            ],
          );
        }

        await recalcularTotalComanda(client, comandaUuid);
        await recalcularCaixes(client, comandaUuid);

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      reply.code(201);
      return carregarDetallPerUuid(comandaUuid);
    },
  );

  /**
   * Editar una línea existente (unitats/kg/dataProduccio/obsProduccio).
   * NUNCA re-resuelve `preuUnitari` — sólo recalcula `totalLinia`, y eso ya
   * es automático: `SELECT_COMANDA_LINIA` calcula `totalLinia` en vivo
   * (`unitats_demanades * preu_unitari`), no es una columna guardada.
   * Mientras esta ruta no toque `preu_unitari` (nunca lo hace), cualquier
   * lectura posterior ya sale bien sola.
   *
   * Si `dataProduccio` viene en el body, se valida contra las fechas de
   * cabecera YA GUARDADAS del pedido (reglas 4/5/6 de
   * `validarCoherenciaDatesComanda`) antes de escribir nada.
   */
  fastify.patch(
    '/comandes/:comandaId/linies/:liniaId',
    { preHandler: GUARD_COMANDES },
    async (req, reply) => {
      const params = req.params as { comandaId: string; liniaId: string };
      const comandaUuid = await resolverComandaOResponder(reply, params.comandaId);
      if (comandaUuid === null) return;

      if (await estaCongelada(pool, comandaUuid)) {
        return enviarConflicte(reply, 'La comanda està congelada i ja no admet canvis');
      }

      const liniaIdPublic = parsearIdPublic(params.liniaId);
      if (liniaIdPublic === null) return enviarNoTrobat(reply, 'Línia no trobada');

      const cos = req.body as Partial<{
        unitatsDemanades: number;
        proveidorId: number | null;
        kgDemanats: string;
        dataProduccio: string | null;
        obsProduccio: string | null;
        obsEmpaquetat: string | null;
        produir: boolean;
      }>;

      if (!esProduirValid(cos.produir)) {
        return enviarValidacio(reply, 'El camp produir ha de ser sí o no', [
          { camp: 'produir', missatge: 'ha de ser un booleà' },
        ]);
      }

      // Punt 55: canviar (o treure, amb null) el proveïdor de la línia.
      const proveidorUuid = await resolverProveidorUuid(pool, cos.proveidorId);
      if (proveidorUuid === false) {
        return enviarValidacio(reply, 'El proveïdor indicat no existeix', [
          { camp: 'proveidorId', missatge: 'no existeix' },
        ]);
      }

      // Ver nota equivalente en POST /comandes.
      if (cos.unitatsDemanades !== undefined && !esUnitatsValides(cos.unitatsDemanades)) {
        return enviarValidacio(reply, 'Les unitats demanades no poden ser zero', [
          {
            camp: 'unitatsDemanades',
            missatge: 'ha de ser més gran que zero, com a màxim 2 decimals',
          },
        ]);
      }
      if (cos.kgDemanats !== undefined) {
        const kgNum = Number(cos.kgDemanats);
        if (!Number.isFinite(kgNum) || kgNum <= 0) {
          return enviarValidacio(reply, 'Els kg demanats no poden ser zero', [
            { camp: 'kgDemanats', missatge: 'ha de ser més gran que zero' },
          ]);
        }
      }

      const liniaActual = await pool.query<{
        pes_editable: boolean;
        pes_fitxa_kg: string | null;
      }>(
        `SELECT pes_editable, pes_fitxa_kg FROM comanda_linia WHERE id_seq = $1 AND comanda_id = $2`,
        [liniaIdPublic, comandaUuid],
      );
      if (!liniaActual.rows[0]) return enviarNoTrobat(reply, 'Línia no trobada');
      const { pes_editable: pesEditable, pes_fitxa_kg: pesFitxaKg } = liniaActual.rows[0];

      if (cos.kgDemanats !== undefined && !pesEditable) {
        return enviarValidacio(reply, "El pes d'aquest article no és editable (té fitxa)", [
          { camp: 'kgDemanats', missatge: 'no editable — es calcula des de unitatsDemanades' },
        ]);
      }

      // Si cambian las unidades de un artículo CON fitxa, el peso se
      // recalcula solo (mismo criterio que POST /comandes) — kgDemanats no
      // se acepta en ese caso (ya rechazado arriba). Para un artículo "a
      // medida", el peso es lo que venga en kgDemanats, sin relación con
      // unitatsDemanades.
      let pesCalculatKgNou: string | undefined;
      if (cos.unitatsDemanades !== undefined && pesFitxaKg !== null) {
        pesCalculatKgNou = (cos.unitatsDemanades * Number(pesFitxaKg)).toFixed(3);
      } else if (cos.kgDemanats !== undefined) {
        pesCalculatKgNou = Number(cos.kgDemanats).toFixed(3);
      }

      // Si aquest PATCH canvia dataProduccio de la línia, validar-la contra
      // les dates de capçalera JA GUARDADES d'aquest pedido, abans
      // d'escriure res. Si dataProduccio NO ve al body, no hi ha res nou a
      // validar (ni la línia ni la capçalera van a canviar de valor per això).
      if (cos.dataProduccio !== undefined) {
        const capcalera = await pool.query<{
          data_produccio: Date | null;
          data_expedicio: Date | null;
          data_lliurament: Date | null;
        }>('SELECT data_produccio, data_expedicio, data_lliurament FROM comanda WHERE id = $1', [
          comandaUuid,
        ]);
        const fila = capcalera.rows[0]!;
        const violacio = validarCoherenciaDatesComanda(
          {
            dataProduccio: fila.data_produccio,
            dataExpedicio: fila.data_expedicio,
            dataLliurament: fila.data_lliurament,
          },
          [{ etiqueta: `línia ${liniaIdPublic}`, dataProduccio: cos.dataProduccio }],
        );
        if (violacio) {
          return enviarValidacio(reply, 'Les dates no són coherents', [violacio]);
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Punt 55: si només canvia el proveïdor, no es protegeixen les
        // línies (ADR-026): és una columna del sistema que el sync de
        // WooCommerce no escriu mai, així que no hi ha res a protegir.
        const nomesProveidor = Object.keys(cos ?? {}).every((camp) => camp === 'proveidorId');
        if (!nomesProveidor) await protegirLiniesSiEsDeWoocommerce(client, comandaUuid);

        const resultat = await client.query<{ id: string }>(
          `UPDATE comanda_linia SET
           unitats_demanades = CASE WHEN $3 THEN $4 ELSE unitats_demanades END,
           pes_calculat_kg = CASE WHEN $5 THEN $6 ELSE pes_calculat_kg END,
           data_produccio = CASE WHEN $7 THEN $8 ELSE data_produccio END,
           obs_produccio = CASE WHEN $9 THEN $10 ELSE obs_produccio END,
           obs_empaquetat = CASE WHEN $11 THEN $12 ELSE obs_empaquetat END,
           produir = CASE WHEN $13 THEN $14 ELSE produir END,
           proveidor_id = CASE WHEN $15 THEN $16 ELSE proveidor_id END
         WHERE id_seq = $1 AND comanda_id = $2
         RETURNING id`,
          [
            liniaIdPublic,
            comandaUuid,
            cos.unitatsDemanades !== undefined,
            cos.unitatsDemanades ?? null,
            pesCalculatKgNou !== undefined,
            pesCalculatKgNou ?? null,
            cos.dataProduccio !== undefined,
            cos.dataProduccio ?? null,
            cos.obsProduccio !== undefined,
            cos.obsProduccio ?? null,
            // Tasca 7: buida = sense observació.
            cos.obsEmpaquetat !== undefined,
            cos.obsEmpaquetat?.trim() || null,
            // Tasca 57.
            cos.produir !== undefined,
            cos.produir ?? true,
            proveidorUuid !== undefined,
            proveidorUuid ?? null,
          ],
        );
        if (!resultat.rows[0]) {
          await client.query('ROLLBACK');
          return enviarNoTrobat(reply, 'Línia no trobada');
        }

        await recalcularTotalComanda(client, comandaUuid);
        await recalcularCaixes(client, comandaUuid);

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      return carregarDetallPerUuid(comandaUuid);
    },
  );

  /**
   * Tarea 14 (03/10/2026): eliminar una comanda que no tiene nada generado.
   * Borrado físico (las líneas y las incidencias caen por ON DELETE
   * CASCADE). Sólo si:
   * - no es de WooCommerce: el sync la volvería a crear; se cancela en su
   *   lugar (decisión del cliente);
   * - no está congelada;
   * - ninguna línea (tampoco las borradas) está marcada como hecha en el
   *   Obrador ni tiene nada de empaquetado (unidades/kg enviados o
   *   confirmación).
   * Las condiciones van en el propio DELETE para que sea atómico; si no
   * borra nada, se averigua el motivo para el mensaje.
   */
  fastify.delete('/comandes/:id', { preHandler: GUARD_COMANDES }, async (req, reply) => {
    const comandaUuid = await resolverComandaOResponder(reply, (req.params as { id: string }).id);
    if (comandaUuid === null) return;

    const esborrada = await pool.query(
      `DELETE FROM comanda c
       WHERE c.id = $1
         AND c.woo_order_id IS NULL
         AND c.origen_id <> (SELECT id FROM origen_comanda WHERE codi = $2)
         AND c.congelat_a IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM comanda_linia cl
           WHERE cl.comanda_id = c.id
             AND (cl.treballat_a IS NOT NULL OR cl.confirmat_a IS NOT NULL
                  OR cl.unitats_lliurades <> 0 OR cl.kg_lliurats <> 0)
         )`,
      [comandaUuid, CODI_ORIGEN_WOOCOMMERCE],
    );
    if ((esborrada.rowCount ?? 0) > 0) {
      reply.code(204);
      return;
    }

    const motiu = await pool.query<{ woo: boolean; congelada: boolean }>(
      `SELECT (c.woo_order_id IS NOT NULL OR o.codi = $2) AS woo,
              c.congelat_a IS NOT NULL AS congelada
       FROM comanda c JOIN origen_comanda o ON o.id = c.origen_id
       WHERE c.id = $1`,
      [comandaUuid, CODI_ORIGEN_WOOCOMMERCE],
    );
    const fila = motiu.rows[0];
    if (!fila) return enviarNoTrobat(reply, 'Comanda no trobada');
    if (fila.woo) {
      return enviarConflicte(
        reply,
        "Les comandes de WooCommerce no es poden eliminar: si no s'ha de servir, cancel·la-la",
      );
    }
    if (fila.congelada) {
      return enviarConflicte(reply, 'La comanda està congelada i no es pot eliminar');
    }
    return enviarConflicte(
      reply,
      "La comanda no es pot eliminar: ja té línies fetes a l'Obrador o amb dades d'empaquetat",
    );
  });

  // Tasca 37 (Ari, 20/10/2026): Oficina reordena lliurement les línies
  // (p. ex. posar un afegit de pollastre amb la resta de pollastre). El cos
  // porta TOTS els ids de línia vius en el nou ordre; `ordinal` passa a ser
  // la seva posició. Reordenar és una edició de línies a tots els efectes:
  // mateixa guarda de congelació i mateixa marca ADR-026 (sense ella, el
  // proper sync d'un pedido de WooCommerce tornaria a escriure `ordinal`
  // amb la posició de Woo i desfaria l'ordre).
  fastify.put('/comandes/:id/linies/ordre', { preHandler: GUARD_COMANDES }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const comandaUuid = await resolverComandaOResponder(reply, id);
    if (comandaUuid === null) return;

    const cos = req.body as Partial<{ ids: unknown }>;
    const ids = Array.isArray(cos?.ids) ? cos.ids : null;
    if (
      ids === null ||
      !ids.every((item) => typeof item === 'number' && Number.isSafeInteger(item) && item > 0) ||
      new Set(ids).size !== ids.length
    ) {
      return enviarValidacio(
        reply,
        "ids ha de ser una llista d'identificadors de línia sense repetir",
        [{ camp: 'ids', missatge: "llista d'identificadors de línia sense repetir" }],
      );
    }

    if (await estaCongelada(pool, comandaUuid)) {
      return enviarConflicte(reply, 'La comanda està congelada i ja no admet canvis');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const vives = await client.query<{ id_seq: string }>(
        `SELECT id_seq FROM comanda_linia WHERE comanda_id = $1 AND NOT esborrat
         ORDER BY ordinal, id_seq FOR UPDATE`,
        [comandaUuid],
      );
      const idsVius = new Set(vives.rows.map((fila) => Number(fila.id_seq)));
      if (idsVius.size !== ids.length || !(ids as number[]).every((item) => idsVius.has(item))) {
        await client.query('ROLLBACK');
        return enviarValidacio(reply, 'ids ha de contenir exactament les línies de la comanda', [
          { camp: 'ids', missatge: 'ha de contenir exactament les línies de la comanda' },
        ]);
      }

      // Mateix ordre que ja hi havia (doble clic, una línia que torna al seu
      // lloc): res a fer, i sobretot sense la marca ADR-026, que és irreversible.
      const ordreActual = vives.rows.map((fila) => Number(fila.id_seq));
      if (ordreActual.every((item, index) => item === ids[index])) {
        await client.query('ROLLBACK');
        return carregarDetallPerUuid(comandaUuid);
      }

      await protegirLiniesSiEsDeWoocommerce(client, comandaUuid);
      await client.query(
        `UPDATE comanda_linia cl SET ordinal = nou.posicio - 1
         FROM unnest($2::bigint[]) WITH ORDINALITY AS nou(id_seq, posicio)
         WHERE cl.id_seq = nou.id_seq AND cl.comanda_id = $1`,
        [comandaUuid, ids],
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return carregarDetallPerUuid(comandaUuid);
  });

  fastify.delete(
    '/comandes/:comandaId/linies/:liniaId',
    { preHandler: GUARD_COMANDES },
    async (req, reply) => {
      const params = req.params as { comandaId: string; liniaId: string };
      const comandaUuid = await resolverComandaOResponder(reply, params.comandaId);
      if (comandaUuid === null) return;

      if (await estaCongelada(pool, comandaUuid)) {
        return enviarConflicte(reply, 'La comanda està congelada i ja no admet canvis');
      }

      const liniaIdPublic = parsearIdPublic(params.liniaId);
      if (liniaIdPublic === null) return enviarNoTrobat(reply, 'Línia no trobada');

      // ADR-026: la marca tiene que quedar en la MISMA transacción que el
      // borrado — si el UPDATE no encuentra la línea, el ROLLBACK también
      // deshace la marca (ver protegirLiniesSiEsDeWoocommerce).
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await protegirLiniesSiEsDeWoocommerce(client, comandaUuid);

        const resultat = await client.query(
          `UPDATE comanda_linia SET esborrat = true
         WHERE id_seq = $1 AND comanda_id = $2 RETURNING id`,
          [liniaIdPublic, comandaUuid],
        );
        if (resultat.rowCount === 0) {
          await client.query('ROLLBACK');
          return enviarNoTrobat(reply, 'Línia no trobada');
        }
        await recalcularCaixes(client, comandaUuid);

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      reply.code(204);
    },
  );
}

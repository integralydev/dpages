import type {
  FilaPanellCompresApi,
  FilaPanellEmpaquetatApi,
  FilaPanellObradorAcumulatApi,
  FilaPanellObradorApi,
  FilaPanellOficinaApi,
  PanellCompresApi,
  PanellProduccioFilaApi,
} from '@dpages/shared';
import { ESTATS_COMANDA } from '@dpages/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { pool } from '../../../db/pool.js';
import {
  condicioDataFinsInclusiva,
  construirPaginacio,
  crearGuardaModul,
  enviarValidacio,
  formatearDataApi,
  MODULS_LLIURAMENT,
  parsearIdPublic,
  parsearPaginacio,
  patroComencaPer,
  resolverCategoriaUuid,
  sqlImportLinia,
  resolverClientUuid,
  resolverFiltreEntitat,
  resolverFiltreEntitats,
  resolverTarifaUuid,
  resolverTransportistaUuid,
} from './comu.js';
import { tancarSiTotLliurat } from './estat-automatic.js';

/**
 * Tasca 45 (Ari, 20/10/2026): `?cercaProducte=` filtra mentre s'escriu,
 * igual que el cercador del Catàleg (GET /productes?cerca=): línies amb un
 * producte el codi o la descripció del qual COMENCEN pel text
 * ("botifarra" les troba totes, "bott" les de codi BOTT…).
 * Case-insensitive.
 *
 * Tasca 52 (Ari): repetible, `?cercaProducte=BOTI&cercaProducte=HAMB` =
 * línies dels productes que comencen per BOTI o per HAMB. Un sol valor
 * funciona igual que sempre.
 */
function afegirCercaProducte(valor: unknown, condicions: string[], valors: unknown[]): void {
  const patrons = (Array.isArray(valor) ? valor : [valor])
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => patroComencaPer(item.trim().toLowerCase()));
  if (patrons.length === 0) return;
  // LIKE ANY no admet clàusula ESCAPE, però a PostgreSQL la barra invertida
  // ja és el caràcter d'escapament per defecte (el que fa servir
  // patroComencaPer).
  const n = valors.length + 1;
  condicions.push(
    `(LOWER(p.descripcio) LIKE ANY($${n}::text[]) OR LOWER(p.descripcio_venda) LIKE ANY($${n}::text[]) OR LOWER(p.codi) LIKE ANY($${n}::text[]))`,
  );
  valors.push(patrons);
}

/**
 * `?producte=` repetible (petició del client, 29/09/2026): `?producte=A&
 * producte=B` = línies de A o de B. Fastify ja lliura un array quan la clau
 * es repeteix; un sol valor funciona igual que sempre. Coincidència EXACTA
 * per descripció, case-insensitive (regla 3.1 transversal), mai substring.
 * Afegeix la condició a `condicions`/`valors` si hi ha cap producte.
 */
function afegirFiltreProductes(valor: unknown, condicions: string[], valors: unknown[]): void {
  const productes = (Array.isArray(valor) ? valor : [valor])
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim().toLowerCase());
  if (productes.length > 0) {
    condicions.push(`LOWER(p.descripcio) = ANY($${valors.length + 1}::text[])`);
    valors.push(productes);
  }
}

type AgrupacioRendiment = 'KG' | 'MAGRE' | 'PAQ';
const AGRUPACIONS_RENDIMENT: readonly AgrupacioRendiment[] = ['KG', 'MAGRE', 'PAQ'];

function esAgrupacioRendimentValida(valor: unknown): valor is AgrupacioRendiment {
  return typeof valor === 'string' && AGRUPACIONS_RENDIMENT.includes(valor as AgrupacioRendiment);
}

/**
 * Condicions de GET /panells/obrador, compartides amb l'acció massiva
 * POST /panells/obrador/marcar-fets (treball.ts, tasca 26): així "marcar
 * totes com a fetes" afecta exactament les línies que es veuen amb els
 * mateixos filtres, mai d'altres. Les condicions fan servir els àlies `cl`
 * (comanda_linia), `c` (comanda) i `p` (producte). `null` = resposta 400
 * ja enviada.
 */
export async function construirFiltresObrador(
  reply: FastifyReply,
  query: Record<string, unknown>,
): Promise<{ condicions: string[]; valors: unknown[] } | null> {
  // Fora: comandes cancel·lades (ver /panells/oficina) i esborranys
  // (tasca 33: l'esborrany no compta a Obrador ni Empaquetat). Tasca 57:
  // fora també les línies que no es produeixen (surten d'estoc) — ni a
  // les files ni als totals, ni a «marcar tot com a fet».
  const condicions: string[] = [
    'NOT cl.esborrat',
    `c.estat NOT IN ('cancellada', 'esborrany')`,
    'cl.produir',
  ];
  const valors: unknown[] = [];

  // Punt 55 (18/11/2026): per proveïdor de la línia. `sense` = les que
  // encara no en tenen (per veure què falta assignar).
  if (query.proveidorId !== undefined && query.proveidorId !== '') {
    if (query.proveidorId === 'sense') {
      condicions.push('cl.proveidor_id IS NULL');
    } else {
      const proveidorId =
        typeof query.proveidorId === 'string' ? parsearIdPublic(query.proveidorId) : null;
      if (proveidorId === null) {
        enviarValidacio(reply, "proveidorId ha de ser un id o 'sense'", [
          { camp: 'proveidorId', missatge: "ha de ser un id o 'sense'" },
        ]);
        return null;
      }
      condicions.push(
        `cl.proveidor_id = (SELECT id FROM proveidor WHERE id_seq = $${valors.length + 1})`,
      );
      valors.push(proveidorId);
    }
  }

  // dataProduccio filtra por la fecha de la LÍNEA (cl.data_produccio), no
  // la de la cabecera del pedido — desde que Obrador dejó de ser agregado
  // por producto (contrato, sección 4.7), es la línea la que tiene fecha
  // de producción propia; la de comanda es otro campo (sección 4.5).
  if (typeof query.dataProduccioDes === 'string' && query.dataProduccioDes !== '') {
    condicions.push(`cl.data_produccio >= $${valors.length + 1}`);
    valors.push(query.dataProduccioDes);
  }
  if (typeof query.dataProduccioFins === 'string' && query.dataProduccioFins !== '') {
    condicions.push(condicioDataFinsInclusiva('cl.data_produccio', valors.length + 1));
    valors.push(query.dataProduccioFins);
  }
  // Tasca 50 (Ari, 20/10/2026): `?categoriaId=` repetible = línies de
  // qualsevol d'aquestes categories.
  const categoriaUuids = await resolverFiltreEntitats(
    reply,
    query.categoriaId,
    'categoriaId',
    (id) => resolverCategoriaUuid(pool, id),
  );
  if (categoriaUuids === null) return null;
  if (categoriaUuids !== undefined) {
    condicions.push(`p.categoria_id = ANY($${valors.length + 1}::uuid[])`);
    valors.push(categoriaUuids);
  }
  if (query.tipus === 'simple' || query.tipus === 'variable') {
    condicions.push(`p.tipus = $${valors.length + 1}`);
    valors.push(query.tipus);
  }
  afegirFiltreProductes(query.producte, condicions, valors);
  afegirCercaProducte(query.cercaProducte, condicions, valors);
  // Tasca 29: les línies d'un sol producte (desplegar una fila de la vista
  // acumulada), per id públic.
  if (query.producteId !== undefined && query.producteId !== '') {
    const producteId =
      typeof query.producteId === 'string' ? parsearIdPublic(query.producteId) : null;
    if (producteId === null) {
      enviarValidacio(reply, 'producteId ha de ser un enter');
      return null;
    }
    condicions.push(`p.id_seq = $${valors.length + 1}`);
    valors.push(producteId);
  }
  if (typeof query.format === 'string' && query.format.trim() !== '') {
    condicions.push(`p.format = $${valors.length + 1}`);
    valors.push(query.format.trim());
  }
  if (typeof query.envasat === 'string' && query.envasat.trim() !== '') {
    condicions.push(`p.envasat = $${valors.length + 1}`);
    valors.push(query.envasat.trim());
  }
  // Tasca 25 (01/10/2026): client de la comanda. Punt 64 (Ari, 09/12/2026):
  // `?clientId=` repetible = línies de qualsevol d'aquests clients (mateix
  // mecanisme que categoriaId); un sol valor funciona igual que abans.
  const clientUuids = await resolverFiltreEntitats(reply, query.clientId, 'clientId', (id) =>
    resolverClientUuid(pool, id),
  );
  if (clientUuids === null) return null;
  if (clientUuids !== undefined) {
    condicions.push(`c.client_id = ANY($${valors.length + 1}::uuid[])`);
    valors.push(clientUuids);
  }
  // Tasca 28: una o més agrupacions de producció (OR), repetible igual que
  // ?producte=. Coincidència exacta.
  const agrupacions = (
    Array.isArray(query.agrupacioProduccio) ? query.agrupacioProduccio : [query.agrupacioProduccio]
  ).filter((item): item is string => typeof item === 'string' && item.trim() !== '');
  if (agrupacions.length > 0) {
    condicions.push(`p.agrupacio_produccio = ANY($${valors.length + 1}::text[])`);
    valors.push(agrupacions.map((item) => item.trim()));
  }
  // Tasca 31: amb / sense observacions de producció DE LA LÍNIA (el panell
  // mostra dades de línia; les de capçalera de la comanda no compten).
  const ambObs = `COALESCE(TRIM(cl.obs_produccio), '') <> ''`;
  if (query.observacions === 'si') condicions.push(ambObs);
  else if (query.observacions === 'no') condicions.push(`NOT ${ambObs}`);
  else if (query.observacions !== undefined && query.observacions !== '') {
    enviarValidacio(reply, 'observacions ha de ser si o no', [
      { camp: 'observacions', missatge: 'ha de ser si o no' },
    ]);
    return null;
  }
  // Tasca 26: línies pendents (no marcades com a fetes) o ja fetes.
  if (query.treball === 'pendents') condicions.push('cl.treballat_a IS NULL');
  else if (query.treball === 'fets') condicions.push('cl.treballat_a IS NOT NULL');
  else if (query.treball !== undefined && query.treball !== '') {
    enviarValidacio(reply, 'treball ha de ser pendents o fets', [
      { camp: 'treball', missatge: 'ha de ser pendents o fets' },
    ]);
    return null;
  }
  return { condicions, valors };
}

/**
 * Filtres compartits del Panell Empaquetat (GET /panells/empaquetat) i del
 * Panell de Compres (GET /panells/compres, tasca 41): el segon és la mateixa
 * informació acumulada per client, així que han de filtrar exactament igual.
 * Les condicions fan servir els àlies de `BASE_EMPAQUETAT`. Retorna `null`
 * si ja s'ha respost amb un error de validació.
 */
async function construirFiltresEmpaquetat(
  reply: FastifyReply,
  query: Record<string, unknown>,
): Promise<{ condicions: string[]; valors: unknown[] } | null> {
  // Fora: cancel·lades i esborranys (tasca 33), mateix criteri que Obrador.
  const condicions: string[] = ['NOT cl.esborrat', `c.estat NOT IN ('cancellada', 'esborrany')`];
  const valors: unknown[] = [];

  if (typeof query.dataExpedicioDes === 'string' && query.dataExpedicioDes !== '') {
    condicions.push(`c.data_expedicio >= $${valors.length + 1}`);
    valors.push(query.dataExpedicioDes);
  }
  if (typeof query.dataExpedicioFins === 'string' && query.dataExpedicioFins !== '') {
    condicions.push(condicioDataFinsInclusiva('c.data_expedicio', valors.length + 1));
    valors.push(query.dataExpedicioFins);
  }
  // Mismo criterio que dataExpedicioDes/Fins de arriba, sobre la fecha
  // de entrega del pedido.
  if (typeof query.dataLliuramentDes === 'string' && query.dataLliuramentDes !== '') {
    condicions.push(`c.data_lliurament >= $${valors.length + 1}`);
    valors.push(query.dataLliuramentDes);
  }
  if (typeof query.dataLliuramentFins === 'string' && query.dataLliuramentFins !== '') {
    condicions.push(condicioDataFinsInclusiva('c.data_lliurament', valors.length + 1));
    valors.push(query.dataLliuramentFins);
  }
  // Punt 65 (09/12/2026): data de producció de la LÍNIA, rang des de / fins
  // a, mateix criteri que Obrador. Només la fa servir el Panell de Compres
  // (Empaquetat no mostra el filtre).
  if (typeof query.dataProduccioDes === 'string' && query.dataProduccioDes !== '') {
    condicions.push(`cl.data_produccio >= $${valors.length + 1}`);
    valors.push(query.dataProduccioDes);
  }
  if (typeof query.dataProduccioFins === 'string' && query.dataProduccioFins !== '') {
    condicions.push(condicioDataFinsInclusiva('cl.data_produccio', valors.length + 1));
    valors.push(query.dataProduccioFins);
  }
  // Un o més transportistes (tasca 22): OR entre ells.
  const transportistaUuids = await resolverFiltreEntitats(
    reply,
    query.transportistaId,
    'transportistaId',
    (id) => resolverTransportistaUuid(pool, id),
  );
  if (transportistaUuids === null) return null;
  if (transportistaUuids !== undefined) {
    condicions.push(`c.transportista_id = ANY($${valors.length + 1}::uuid[])`);
    valors.push(transportistaUuids);
  }
  const clientUuid = await resolverFiltreEntitat(reply, query.clientId, 'clientId', (id) =>
    resolverClientUuid(pool, id),
  );
  if (clientUuid === null) return null;
  if (clientUuid !== undefined) {
    condicions.push(`c.client_id = $${valors.length + 1}`);
    valors.push(clientUuid);
  }
  // Tasca 41: comandes sense client assignat (el grup "Sense client" del
  // Panell de Compres demana així el seu detall).
  if (query.senseClient === 'si') condicions.push('c.client_id IS NULL');
  // Tasca 48 (Ari, 20/10/2026): origen de la comanda (`OrigenComandaApi.codi`,
  // coincidència exacta), mateix criteri que `?origen=` a GET /comandes.
  if (typeof query.origen === 'string' && query.origen !== '') {
    condicions.push(`oc.codi = $${valors.length + 1}`);
    valors.push(query.origen);
  }
  afegirFiltreProductes(query.producte, condicions, valors);
  afegirCercaProducte(query.cercaProducte, condicions, valors);
  // Peticions d'Ari (29/09/2026): categoria de l'article (mateix criteri
  // que a /panells/obrador) i línies pendents / ja enviades.
  const categoriaUuid = await resolverFiltreEntitat(reply, query.categoriaId, 'categoriaId', (id) =>
    resolverCategoriaUuid(pool, id),
  );
  if (categoriaUuid === null) return null;
  if (categoriaUuid !== undefined) {
    condicions.push(`p.categoria_id = $${valors.length + 1}`);
    valors.push(categoriaUuid);
  }
  if (query.confirmacio !== undefined && query.confirmacio !== '') {
    if (query.confirmacio === 'pendents') {
      condicions.push('cl.confirmat_a IS NULL');
    } else if (query.confirmacio === 'confirmades') {
      condicions.push('cl.confirmat_a IS NOT NULL');
    } else {
      enviarValidacio(reply, 'confirmacio ha de ser pendents o confirmades', [
        { camp: 'confirmacio', missatge: 'ha de ser pendents o confirmades' },
      ]);
      return null;
    }
  }
  // Tasca 23 (01/10/2026): línies amb / sense observacions d'EMPAQUETAT
  // (camp de línia de la tasca 7).
  const ambObservacions = `COALESCE(TRIM(cl.obs_empaquetat), '') <> ''`;
  if (query.observacions === 'si') condicions.push(ambObservacions);
  else if (query.observacions === 'no') condicions.push(`NOT ${ambObservacions}`);
  else if (query.observacions !== undefined && query.observacions !== '') {
    enviarValidacio(reply, 'observacions ha de ser si o no', [
      { camp: 'observacions', missatge: 'ha de ser si o no' },
    ]);
    return null;
  }
  // Tasca 57: línies que es produeixen / que surten d'estoc.
  if (query.produir === 'si') condicions.push('cl.produir');
  else if (query.produir === 'no') condicions.push('NOT cl.produir');
  else if (query.produir !== undefined && query.produir !== '') {
    enviarValidacio(reply, 'produir ha de ser si o no', [
      { camp: 'produir', missatge: 'ha de ser si o no' },
    ]);
    return null;
  }
  afegirFiltreNumComanda(query.numComanda, condicions, valors);
  return { condicions, valors };
}

/**
 * Tasca 53: `?numComanda=` busca, mentre s'escriu, pel número de la comanda
 * o pel «Núm. comanda WooCommerce» (conté el text, sense distingir
 * majúscules). Compartit per Oficina i Empaquetat (i Compres, que fa servir
 * els filtres d'Empaquetat). Fa servir l'àlies `c` (comanda).
 */
function afegirFiltreNumComanda(valor: unknown, condicions: string[], valors: unknown[]): void {
  if (typeof valor !== 'string' || valor.trim() === '') return;
  const n = valors.length + 1;
  condicions.push(`(c.num ILIKE $${n} ESCAPE '\\' OR c.num_woo ILIKE $${n} ESCAPE '\\')`);
  valors.push(`%${escaparLike(valor.trim())}%`);
}

/** Escapa els comodins de LIKE perquè `%` o `_` escrits es busquin tal qual. */
function escaparLike(text: string): string {
  return text.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);
}

/** FROM + JOINs que acompanyen `construirFiltresEmpaquetat` (sense el WHERE). */
const BASE_EMPAQUETAT = `
  FROM comanda_linia cl
  JOIN comanda c ON c.id = cl.comanda_id
  JOIN origen_comanda oc ON oc.id = c.origen_id
  LEFT JOIN client cli ON cli.id = c.client_id
  LEFT JOIN transportista tr ON tr.id = c.transportista_id
  LEFT JOIN producte p ON p.id = cl.producte_id
  LEFT JOIN categoria_producte cat ON cat.id = p.categoria_id
`;

export function registrarRutesPanells(fastify: FastifyInstance): void {
  // ── 4.6 · Panell Oficina ─────────────────────────────────────────────
  fastify.get(
    '/panells/oficina',
    { preHandler: crearGuardaModul('panell-oficina') },
    async (req, reply) => {
      const query = req.query as Record<string, unknown>;
      const { pagina, mida, offset } = parsearPaginacio(query);

      const condicions: string[] = [];
      const valors: unknown[] = [];

      if (typeof query.dataExpedicioDes === 'string' && query.dataExpedicioDes !== '') {
        condicions.push(`c.data_expedicio >= $${valors.length + 1}`);
        valors.push(query.dataExpedicioDes);
      }
      if (typeof query.dataExpedicioFins === 'string' && query.dataExpedicioFins !== '') {
        condicions.push(condicioDataFinsInclusiva('c.data_expedicio', valors.length + 1));
        valors.push(query.dataExpedicioFins);
      }
      // Mismo criterio que dataExpedicioDes/Fins de arriba, sobre las otras
      // dos fechas de cabecera del pedido. Issue #16: dataComanda ya
      // NO es c.creat_en — es c.data_comanda (columna propia, editable,
      // migración 0019); creat_en sigue siendo sólo el timestamp de auditoría.
      if (typeof query.dataComandaDes === 'string' && query.dataComandaDes !== '') {
        condicions.push(`c.data_comanda >= $${valors.length + 1}`);
        valors.push(query.dataComandaDes);
      }
      if (typeof query.dataComandaFins === 'string' && query.dataComandaFins !== '') {
        condicions.push(condicioDataFinsInclusiva('c.data_comanda', valors.length + 1));
        valors.push(query.dataComandaFins);
      }
      if (typeof query.dataLliuramentDes === 'string' && query.dataLliuramentDes !== '') {
        condicions.push(`c.data_lliurament >= $${valors.length + 1}`);
        valors.push(query.dataLliuramentDes);
      }
      if (typeof query.dataLliuramentFins === 'string' && query.dataLliuramentFins !== '') {
        condicions.push(condicioDataFinsInclusiva('c.data_lliurament', valors.length + 1));
        valors.push(query.dataLliuramentFins);
      }
      // Els pedidos 'cancellada' no compten a cap panell (petició d'Ari,
      // 29/09/2026). Única excepció: aquí, si es filtra explícitament per
      // aquest estat — mai amb "Tots" (sense `estat`).
      if (typeof query.estat === 'string' && query.estat !== '') {
        condicions.push(`c.estat = $${valors.length + 1}`);
        valors.push(query.estat);
      } else {
        condicions.push(`c.estat <> 'cancellada'`);
      }
      const transportistaUuid = await resolverFiltreEntitat(
        reply,
        query.transportistaId,
        'transportistaId',
        (id) => resolverTransportistaUuid(pool, id),
      );
      if (transportistaUuid === null) return;
      if (transportistaUuid !== undefined) {
        condicions.push(`c.transportista_id = $${valors.length + 1}`);
        valors.push(transportistaUuid);
      }
      const clientUuid = await resolverFiltreEntitat(reply, query.clientId, 'clientId', (id) =>
        resolverClientUuid(pool, id),
      );
      if (clientUuid === null) return;
      if (clientUuid !== undefined) {
        condicions.push(`c.client_id = $${valors.length + 1}`);
        valors.push(clientUuid);
      }
      // Mismo patrón que transportistaId/clientId de arriba.
      const tarifaUuid = await resolverFiltreEntitat(reply, query.tarifaId, 'tarifaId', (id) =>
        resolverTarifaUuid(pool, id),
      );
      if (tarifaUuid === null) return;
      if (tarifaUuid !== undefined) {
        condicions.push(`c.tarifa_id = $${valors.length + 1}`);
        valors.push(tarifaUuid);
      }
      // Coincidencia EXACTA, case-insensitive — regla 3.1 transversal (mismo
      // criterio que ?producte= en /panells/obrador).
      if (typeof query.poblacioDesti === 'string' && query.poblacioDesti.trim() !== '') {
        condicions.push(`LOWER(c.poblacio_desti) = LOWER($${valors.length + 1})`);
        valors.push(query.poblacioDesti.trim());
      }
      // Tasca 57: aquest panell va per comanda, no per línia. `si` = comandes
      // amb alguna línia que no es produeix (surt d'estoc); `no` = cap.
      // Els totals de la comanda continuen comptant totes les línies (totes
      // s'envien).
      const ambLiniaSenseProduir = `EXISTS (SELECT 1 FROM comanda_linia lsp
        WHERE lsp.comanda_id = c.id AND NOT lsp.esborrat AND NOT lsp.produir)`;
      if (query.liniesSenseProduir === 'si') condicions.push(ambLiniaSenseProduir);
      else if (query.liniesSenseProduir === 'no') condicions.push(`NOT ${ambLiniaSenseProduir}`);
      else if (query.liniesSenseProduir !== undefined && query.liniesSenseProduir !== '') {
        return enviarValidacio(reply, 'liniesSenseProduir ha de ser si o no', [
          { camp: 'liniesSenseProduir', missatge: 'ha de ser si o no' },
        ]);
      }
      afegirFiltreNumComanda(query.numComanda, condicions, valors);
      const where = condicions.length > 0 ? `WHERE ${condicions.join(' AND ')}` : '';

      // Tasca 54 (Ari, 17/11/2026): `ordre=transportista` ordena per nom del
      // transportista (A-Z, sense distingir majúscules; les comandes sense
      // transportista, al final) i, dins de cada un, amb l'ordre de sempre.
      // Sense `ordre`, l'ordre de sempre. Només dos valors fixos: mai
      // s'interpola res que vingui de la petició.
      const ordreHabitual = 'c.data_expedicio ASC NULLS LAST, c.creat_en ASC';
      let ordre = ordreHabitual;
      if (query.ordre === 'transportista') {
        ordre = `LOWER(tr.nom) ASC NULLS LAST, ${ordreHabitual}`;
      } else if (query.ordre !== undefined && query.ordre !== '') {
        return enviarValidacio(reply, 'ordre només pot ser transportista', [
          { camp: 'ordre', missatge: 'ha de ser transportista' },
        ]);
      }

      const base = `
      FROM comanda c
      LEFT JOIN client cl ON cl.id = c.client_id
      LEFT JOIN tarifa t ON t.id = c.tarifa_id
      LEFT JOIN transportista tr ON tr.id = c.transportista_id
      LEFT JOIN LATERAL (
        SELECT count(*) AS linies, SUM(l.pes_calculat_kg) AS total_kg,
               SUM(${sqlImportLinia('l', 'c')}) AS total_eur
        FROM comanda_linia l WHERE l.comanda_id = c.id AND NOT l.esborrat
      ) agg ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS total_incidencies,
               CASE WHEN count(DISTINCT tipus) = 1 THEN min(tipus) END AS tipus_incidencia
        FROM incidencia_comanda WHERE comanda_id = c.id
      ) inc ON true
      ${where}
    `;

      const totals = await pool.query<{
        comandes: string;
        linies: string;
        total_kg: string;
        total_eur: string;
      }>(
        `SELECT count(*) AS comandes, COALESCE(SUM(agg.linies), 0) AS linies,
              COALESCE(SUM(agg.total_kg), 0)::numeric(14,3) AS total_kg,
              COALESCE(SUM(agg.total_eur), 0)::numeric(14,2) AS total_eur
       ${base}`,
        valors,
      );

      const files = await pool.query<{
        id_seq: string;
        num: string;
        num_woo: string | null;
        client_nom: string | null;
        poblacio_desti: string | null;
        tarifa_nom: string | null;
        transportista_nom: string | null;
        estat: string;
        // string, no Date: DATE (no TIMESTAMPTZ) — ver el comentario en
        // db/pool.ts sobre el parser propio para esta columna.
        data_comanda: string;
        data_expedicio: Date | null;
        data_lliurament: Date | null;
        bultos: number | null;
        caixes_petites: number | null;
        linies: string;
        total_kg: string;
        total_eur: string;
        te_obs_produccio: boolean;
        obs_lliurament: string | null;
        total_incidencies: string;
        tipus_incidencia: string | null;
      }>(
        `SELECT c.id_seq, c.num, c.num_woo, cl.nom AS client_nom, c.poblacio_desti, t.nom AS tarifa_nom,
              tr.nom AS transportista_nom, c.estat, c.data_comanda, c.data_expedicio,
              c.data_lliurament, c.bultos, c.caixes_petites, COALESCE(agg.linies, 0) AS linies,
              COALESCE(agg.total_kg, 0)::numeric(14,3) AS total_kg,
              COALESCE(agg.total_eur, 0)::numeric(14,2) AS total_eur,
              (
                (c.obs_produccio IS NOT NULL AND c.obs_produccio <> '')
                OR EXISTS (
                  SELECT 1 FROM comanda_linia cl2
                  WHERE cl2.comanda_id = c.id AND NOT cl2.esborrat
                    AND cl2.obs_produccio IS NOT NULL AND cl2.obs_produccio <> ''
                )
              ) AS te_obs_produccio,
              c.obs_lliurament,
              COALESCE(inc.total_incidencies, 0) AS total_incidencies, inc.tipus_incidencia
       ${base}
       ORDER BY ${ordre}
       LIMIT $${valors.length + 1} OFFSET $${valors.length + 2}`,
        [...valors, mida, offset],
      );

      const dades: FilaPanellOficinaApi[] = files.rows.map((f) => ({
        comandaId: Number(f.id_seq),
        num: f.num,
        numWoo: f.num_woo,
        client: f.client_nom,
        poblacioDesti: f.poblacio_desti,
        tarifa: f.tarifa_nom,
        transportista: f.transportista_nom,
        estat: f.estat,
        dataComanda: formatearDataApi(f.data_comanda)!,
        dataExpedicio: formatearDataApi(f.data_expedicio),
        dataLliurament: formatearDataApi(f.data_lliurament),
        bultos: f.bultos,
        caixesPetites: f.caixes_petites,
        linies: Number(f.linies),
        totalKg: f.total_kg,
        totalEur: f.total_eur,
        obsProduccio: f.te_obs_produccio,
        obsLliurament: f.obs_lliurament,
        totalIncidencies: Number(f.total_incidencies),
        tipusIncidencia: f.tipus_incidencia,
      }));

      return {
        totals: {
          comandes: Number(totals.rows[0]?.comandes ?? 0),
          linies: Number(totals.rows[0]?.linies ?? 0),
          totalKg: totals.rows[0]?.total_kg ?? '0.000',
          totalEur: totals.rows[0]?.total_eur ?? '0.00',
        },
        dades,
        paginacio: construirPaginacio(pagina, mida, Number(totals.rows[0]?.comandes ?? 0)),
      };
    },
  );

  // ── 4.7 · Panell Obrador (líneas de pedido individuales, no agregado) ──
  fastify.get(
    '/panells/obrador',
    { preHandler: crearGuardaModul('panell-obrador') },
    async (req, reply) => {
      const query = req.query as Record<string, unknown>;
      const { pagina, mida, offset } = parsearPaginacio(query);

      const filtres = await construirFiltresObrador(reply, query);
      if (filtres === null) return;
      const { condicions, valors } = filtres;
      const where = `WHERE ${condicions.join(' AND ')}`;

      // INNER JOIN a producte: una línia sin artículo resuelto (producte_id
      // nulo — ver migración 0005) no tiene nada que mostrar acá y queda
      // fuera.
      const base = `
      FROM comanda_linia cl
      JOIN comanda c ON c.id = cl.comanda_id
      JOIN producte p ON p.id = cl.producte_id
      LEFT JOIN categoria_producte cat ON cat.id = p.categoria_id
      LEFT JOIN client cli ON cli.id = c.client_id
      LEFT JOIN usuari tu ON tu.id = cl.treballat_per
      ${where}
    `;

      const totals = await pool.query<{
        linies: string;
        total_unitats: string;
        total_kg: string;
        linies_fetes: string;
      }>(
        // unitats_demanades ahora es NUMERIC(10,2) (antes INTEGER): el total
        // agregado gana el mismo cast explícito que totalKg (mismo criterio,
        // mismo riesgo de precisión que evitar sumar en JS).
        `SELECT count(*) AS linies,
              COALESCE(SUM(cl.unitats_demanades), 0)::numeric(10,2) AS total_unitats,
              COALESCE(SUM(cl.pes_calculat_kg), 0)::numeric(14,3) AS total_kg,
              count(*) FILTER (WHERE cl.treballat_a IS NOT NULL) AS linies_fetes
       ${base}`,
        valors,
      );

      const files = await pool.query<{
        linia_id_seq: string;
        comanda_id_seq: string;
        producte_id_seq: string;
        producte_codi: string | null;
        producte_descripcio: string;
        categoria_nom: string | null;
        agrupacio_produccio: string | null;
        format: string | null;
        envasat: string | null;
        client_nom: string | null;
        data_produccio: Date | null;
        unitats: string;
        kg: string;
        obs_produccio: string | null;
        treballat_a: Date | null;
        treballat_per_id_seq: string | null;
        treballat_per_nom: string | null;
      }>(
        `SELECT cl.id_seq AS linia_id_seq, c.id_seq AS comanda_id_seq,
              p.id_seq AS producte_id_seq, p.codi AS producte_codi, p.descripcio AS producte_descripcio,
              cat.nom AS categoria_nom, p.agrupacio_produccio, p.format, p.envasat, cli.nom AS client_nom,
              cl.data_produccio, cl.unitats_demanades AS unitats, cl.pes_calculat_kg AS kg,
              cl.obs_produccio, cl.treballat_a,
              tu.id_seq AS treballat_per_id_seq, tu.nom AS treballat_per_nom
       ${base}
       -- Pendents primer, per defecte (no és un parametre opcional): amb
       -- paginacio real de 20/50 files, una pagina podria mostrar nomes
       -- linies ja treballades si les pendents queien en una altra pagina.
       -- (cl.treballat_a IS NOT NULL) val false per a
       -- pendents i true per a treballades — ASC posa false (pendents)
       -- primer. La resta de l'ordre (data_produccio, num, ordinal) es
       -- exactament el mateix que ja hi havia, sense tocar.
       ORDER BY (cl.treballat_a IS NOT NULL) ASC,
                cl.data_produccio ASC NULLS LAST, c.num ASC, cl.ordinal ASC
       LIMIT $${valors.length + 1} OFFSET $${valors.length + 2}`,
        [...valors, mida, offset],
      );

      const dades: FilaPanellObradorApi[] = files.rows.map((f) => ({
        liniaId: Number(f.linia_id_seq),
        comandaId: Number(f.comanda_id_seq),
        producte: {
          id: Number(f.producte_id_seq),
          codi: f.producte_codi,
          descripcio: f.producte_descripcio,
        },
        agrupacioProduccio: f.agrupacio_produccio,
        categoria: f.categoria_nom,
        format: f.format,
        envasat: f.envasat,
        client: f.client_nom,
        dataProduccio: formatearDataApi(f.data_produccio),
        unitats: f.unitats,
        kg: f.kg,
        obsProduccio: f.obs_produccio,
        // Ver PATCH /comandes/:comandaId/linies/:liniaId/treball.
        treballatA: formatearDataApi(f.treballat_a),
        treballatPer:
          f.treballat_per_id_seq !== null && f.treballat_per_nom !== null
            ? { id: Number(f.treballat_per_id_seq), nom: f.treballat_per_nom }
            : null,
      }));

      return {
        totals: {
          linies: Number(totals.rows[0]?.linies ?? 0),
          // String desde ahora (ver nota en el SELECT de arriba).
          totalUnitats: totals.rows[0]?.total_unitats ?? '0.00',
          totalKg: totals.rows[0]?.total_kg ?? '0.000',
          // Tasca 26: per al botó "marcar totes com a fetes".
          liniesFetes: Number(totals.rows[0]?.linies_fetes ?? 0),
          liniesPendents:
            Number(totals.rows[0]?.linies ?? 0) - Number(totals.rows[0]?.linies_fetes ?? 0),
        },
        dades,
        paginacio: construirPaginacio(pagina, mida, Number(totals.rows[0]?.linies ?? 0)),
      };
    },
  );

  // Tasca 29 (03/10/2026): vista per defecte de l'Obrador, una fila per
  // producte amb la suma de les línies que compleixen els filtres. Mateixos
  // filtres i mateixos totals que GET /panells/obrador; sense paginar (com
  // a molt, una fila per article del catàleg).
  fastify.get(
    '/panells/obrador/acumulat',
    { preHandler: crearGuardaModul('panell-obrador') },
    async (req, reply) => {
      const filtres = await construirFiltresObrador(reply, req.query as Record<string, unknown>);
      if (filtres === null) return;
      const { condicions, valors } = filtres;

      const files = await pool.query<{
        producte_id_seq: string;
        producte_codi: string | null;
        producte_descripcio: string;
        agrupacio_produccio: string | null;
        unitats: string;
        kg: string;
        linies: string;
        linies_fetes: string;
      }>(
        `SELECT p.id_seq AS producte_id_seq, p.codi AS producte_codi,
                p.descripcio AS producte_descripcio, p.agrupacio_produccio,
                SUM(cl.unitats_demanades)::numeric(10,2) AS unitats,
                SUM(cl.pes_calculat_kg)::numeric(14,3) AS kg,
                count(*) AS linies,
                count(*) FILTER (WHERE cl.treballat_a IS NOT NULL) AS linies_fetes
         FROM comanda_linia cl
         JOIN comanda c ON c.id = cl.comanda_id
         JOIN producte p ON p.id = cl.producte_id
         WHERE ${condicions.join(' AND ')}
         GROUP BY p.id
         ORDER BY p.agrupacio_produccio ASC NULLS LAST, p.descripcio ASC`,
        valors,
      );

      const dades: FilaPanellObradorAcumulatApi[] = files.rows.map((f) => ({
        producte: {
          id: Number(f.producte_id_seq),
          codi: f.producte_codi,
          descripcio: f.producte_descripcio,
        },
        agrupacioProduccio: f.agrupacio_produccio,
        unitats: f.unitats,
        kg: f.kg,
        linies: Number(f.linies),
        liniesFetes: Number(f.linies_fetes),
      }));

      // Els totals surten de les mateixes files (mateixos filtres).
      const linies = dades.reduce((total, fila) => total + fila.linies, 0);
      const liniesFetes = dades.reduce((total, fila) => total + fila.liniesFetes, 0);
      const totals = await pool.query<{ total_unitats: string; total_kg: string }>(
        `SELECT COALESCE(SUM(cl.unitats_demanades), 0)::numeric(10,2) AS total_unitats,
                COALESCE(SUM(cl.pes_calculat_kg), 0)::numeric(14,3) AS total_kg
         FROM comanda_linia cl
         JOIN comanda c ON c.id = cl.comanda_id
         JOIN producte p ON p.id = cl.producte_id
         WHERE ${condicions.join(' AND ')}`,
        valors,
      );

      return {
        totals: {
          linies,
          totalUnitats: totals.rows[0]?.total_unitats ?? '0.00',
          totalKg: totals.rows[0]?.total_kg ?? '0.000',
          liniesFetes,
          liniesPendents: linies - liniesFetes,
        },
        dades,
      };
    },
  );

  // Tasca 51 (Ari, 17/11/2026): «Marcar tot com a lliurat». Mateix criteri
  // que «marcar totes com a fetes» d'Obrador (tasca 26): totes les línies
  // PENDENTS que compleixen els filtres actius del panell (els mateixos
  // paràmetres que GET /panells/empaquetat, construïts per la mateixa
  // funció), no només les de la pàgina visible. Cada línia queda confirmada
  // amb el que es va demanar (unitats i kg demanats), igual que si es desés
  // una per una amb aquests valors: confirmat_a/confirmat_per i el tancament
  // automàtic de la comanda. La confirmació explícita la fa el diàleg del
  // frontend, un sol cop per a totes. Les línies de comandes congelades no
  // es toquen i es compten a part. El Panell de Compres (25/11/2026, la
  // vedella s'envia des d'allà) fa servir el mateix endpoint amb els
  // mateixos filtres: per això n'hi ha prou amb qualsevol dels dos mòduls,
  // igual que el PATCH de lliurament d'una sola línia.
  fastify.post(
    '/panells/empaquetat/marcar-lliurades',
    { preHandler: crearGuardaModul(MODULS_LLIURAMENT) },
    async (req, reply) => {
      const filtres = await construirFiltresEmpaquetat(reply, req.query as Record<string, unknown>);
      if (filtres === null) return;
      const { condicions, valors } = filtres;
      const where = [...condicions, 'cl.confirmat_a IS NULL'].join(' AND ');

      // Recompte de congelades, marcatge i tancament de comandes, tot dins
      // d'una sola transacció: si alguna cosa falla, no queden línies
      // confirmades amb la comanda encara oberta.
      const client = await pool.connect();
      let marcades: { comanda_id: string }[];
      let congeladesOmeses: number;
      try {
        await client.query('BEGIN');
        const congelades = await client.query<{ n: string }>(
          `SELECT count(*) AS n ${BASE_EMPAQUETAT} WHERE ${where} AND c.congelat_a IS NOT NULL`,
          valors,
        );
        congeladesOmeses = Number(congelades.rows[0]?.n ?? 0);
        const resultat = await client.query<{ comanda_id: string }>(
          `UPDATE comanda_linia AS lin SET
             unitats_lliurades = lin.unitats_demanades,
             kg_lliurats = lin.pes_calculat_kg,
             confirmat_a = now(),
             confirmat_per = $${valors.length + 1}
           WHERE lin.id IN (
             SELECT cl.id ${BASE_EMPAQUETAT} WHERE ${where} AND c.congelat_a IS NULL
           )
           RETURNING lin.comanda_id`,
          [...valors, req.usuari!.uid],
        );
        marcades = resultat.rows;
        // Mateix tancament automàtic que la confirmació d'una sola línia.
        for (const comandaUuid of new Set(marcades.map((m) => m.comanda_id))) {
          await tancarSiTotLliurat(client, comandaUuid);
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }

      return { marcades: marcades.length, congeladesOmeses };
    },
  );

  // ── 4.8 · Panell Empaquetat (GET es sólo lectura, PATCH en lliurament.ts) ──
  // También lo lee el Panell de Compres (tasca 41) para el detalle de cada
  // cliente: por eso basta con cualquiera de los dos módulos.
  fastify.get(
    '/panells/empaquetat',
    { preHandler: crearGuardaModul(MODULS_LLIURAMENT) },
    async (req, reply) => {
      const query = req.query as Record<string, unknown>;
      const { pagina, mida, offset } = parsearPaginacio(query);

      const filtres = await construirFiltresEmpaquetat(reply, query);
      if (filtres === null) return;
      const { condicions, valors } = filtres;
      const base = `${BASE_EMPAQUETAT} WHERE ${condicions.join(' AND ')}`;
      // Tasca 41: `?ordre=comanda` (detall d'un client al Panell de Compres)
      // manté les línies de cada comanda juntes i en el seu ordre, sense
      // "pendents primer": una línia no canvia de lloc en desar-la.
      const ordrePerComanda = query.ordre === 'comanda';

      const totals = await pool.query<{
        linies: string;
        unitats_demanades: string;
        unitats_lliurades: string;
        kg_demanats: string;
        kg_lliurats: string;
        linies_confirmades: string;
      }>(
        // unitats_demanades/unitats_lliurades ahora son NUMERIC(10,2) (antes
        // INTEGER): mismos casts explícitos que ya tenían kg_demanades/
        // kg_lliurats, por el mismo motivo (evitar sumar en JS con floats).
        `SELECT count(*) AS linies,
              COALESCE(SUM(cl.unitats_demanades), 0)::numeric(10,2) AS unitats_demanades,
              COALESCE(SUM(cl.unitats_lliurades), 0)::numeric(10,2) AS unitats_lliurades,
              COALESCE(SUM(cl.pes_calculat_kg), 0)::numeric(14,3) AS kg_demanats,
              COALESCE(SUM(cl.kg_lliurats), 0)::numeric(14,3) AS kg_lliurats,
              count(*) FILTER (WHERE cl.confirmat_a IS NOT NULL) AS linies_confirmades
       ${base}`,
        valors,
      );

      const files = await pool.query<{
        id_seq: string;
        comanda_id_seq: string;
        num: string;
        num_woo: string | null;
        data_expedicio: Date | null;
        data_lliurament: Date | null;
        transportista_nom: string | null;
        client_nom: string | null;
        client_id_seq: string | null;
        categoria_nom: string | null;
        codi: string | null;
        descripcio: string | null;
        unitats_demanades: string;
        kg_demanats: string;
        unitats_lliurades: string;
        kg_lliurats: string;
        confirmat_a: Date | null;
        confirmat_per: string | null;
        obs_empaquetat: string | null;
        produir: boolean;
      }>(
        `SELECT cl.id_seq, c.id_seq AS comanda_id_seq, c.num, c.num_woo, c.data_expedicio, c.data_lliurament,
              tr.nom AS transportista_nom, cli.nom AS client_nom, cli.id_seq AS client_id_seq,
              cat.nom AS categoria_nom, p.codi, p.descripcio,
              cl.unitats_demanades, cl.pes_calculat_kg AS kg_demanats, cl.unitats_lliurades,
              cl.kg_lliurats, cl.confirmat_a, cl.confirmat_per, cl.obs_empaquetat, cl.produir
       ${base}
       -- Mismo criterio que /panells/obrador (ver comentario ahí): pendents
       -- (confirmat_a IS NULL) primer, per defecte, sense tocar la resta de
       -- l'ordre existent.
       ORDER BY ${ordrePerComanda ? '' : '(cl.confirmat_a IS NOT NULL) ASC,'}
                c.data_expedicio ASC NULLS LAST, c.num ASC, cl.ordinal ASC
       LIMIT $${valors.length + 1} OFFSET $${valors.length + 2}`,
        [...valors, mida, offset],
      );

      const totalLinies = Number(totals.rows[0]?.linies ?? 0);
      const liniesConfirmades = Number(totals.rows[0]?.linies_confirmades ?? 0);

      const dades: FilaPanellEmpaquetatApi[] = files.rows.map((f) => ({
        liniaId: Number(f.id_seq),
        comandaId: Number(f.comanda_id_seq),
        num: f.num,
        numWoo: f.num_woo,
        dataExpedicio: formatearDataApi(f.data_expedicio),
        dataLliurament: formatearDataApi(f.data_lliurament),
        transportista: f.transportista_nom,
        client: f.client_nom,
        clientId: f.client_id_seq === null ? null : Number(f.client_id_seq),
        categoria: f.categoria_nom,
        codi: f.codi,
        producte: f.descripcio ?? '',
        unitatsDemanades: f.unitats_demanades,
        kgDemanats: f.kg_demanats,
        unitatsLliurades: f.unitats_lliurades,
        kgLliurats: f.kg_lliurats,
        confirmatA: formatearDataApi(f.confirmat_a),
        // Sin tabla de usuarios todavía: se muestra el uid real de Firebase
        // (o el marcador de desarrollo con AUTH_DISABLED),
        // no un nombre — no hay ningún directorio del que sacarlo.
        confirmatPer: f.confirmat_per,
        obsEmpaquetat: f.obs_empaquetat,
        produir: f.produir,
      }));

      return {
        totals: {
          linies: totalLinies,
          // String desde ahora (ver nota en el SELECT de arriba).
          unitatsDemanades: totals.rows[0]?.unitats_demanades ?? '0.00',
          unitatsLliurades: totals.rows[0]?.unitats_lliurades ?? '0.00',
          kgDemanats: totals.rows[0]?.kg_demanats ?? '0.000',
          kgLliurats: totals.rows[0]?.kg_lliurats ?? '0.000',
          liniesConfirmades,
          liniesPendents: totalLinies - liniesConfirmades,
        },
        dades,
        paginacio: construirPaginacio(pagina, mida, totalLinies),
      };
    },
  );

  // ── 4.8 bis · Panell de Compres (tasca 41) ───────────────────────────
  // La mateixa informació que Empaquetat (mateixos filtres, mateixes
  // exclusions de cancel·lades i esborranys) acumulada per client: una fila
  // per client amb la suma de les seves línies. El detall d'un client és
  // GET /panells/empaquetat amb `clientId` (o `senseClient=si`), i s'edita
  // amb el mateix PATCH de lliurament. Paginat per clients: a diferència de
  // l'acumulat d'Obrador (com a molt una fila per article), el nombre de
  // clients no té sostre.
  fastify.get(
    '/panells/compres',
    { preHandler: crearGuardaModul('panell-compres') },
    async (req, reply) => {
      const query = req.query as Record<string, unknown>;
      const { pagina, mida, offset } = parsearPaginacio(query);

      const filtres = await construirFiltresEmpaquetat(reply, query);
      if (filtres === null) return;
      const { condicions, valors } = filtres;
      const base = `${BASE_EMPAQUETAT} WHERE ${condicions.join(' AND ')}`;

      const sumes = `
              COALESCE(SUM(cl.unitats_demanades), 0)::numeric(10,2) AS unitats_demanades,
              COALESCE(SUM(cl.unitats_lliurades), 0)::numeric(10,2) AS unitats_lliurades,
              COALESCE(SUM(cl.pes_calculat_kg), 0)::numeric(14,3) AS kg_demanats,
              COALESCE(SUM(cl.kg_lliurats), 0)::numeric(14,3) AS kg_lliurats,
              count(DISTINCT c.id) AS comandes,
              count(*) AS linies,
              count(*) FILTER (WHERE cl.confirmat_a IS NOT NULL) AS linies_confirmades`;
      interface Sumes {
        unitats_demanades: string;
        unitats_lliurades: string;
        kg_demanats: string;
        kg_lliurats: string;
        comandes: string;
        linies: string;
        linies_confirmades: string;
      }

      // Les comandes sense client fan un sol grup ("Sense client").
      const totals = await pool.query<Sumes & { clients: string }>(
        `SELECT ${sumes},
              (count(DISTINCT c.client_id)
                + COALESCE(bool_or(c.client_id IS NULL), false)::int) AS clients
       ${base}`,
        valors,
      );

      const files = await pool.query<
        Sumes & {
          client_id_seq: string | null;
          client_codi: string | null;
          client_nom: string | null;
        }
      >(
        `SELECT cli.id_seq AS client_id_seq, cli.codi AS client_codi, cli.nom AS client_nom,
              ${sumes}
       ${base}
       GROUP BY cli.id
       -- Per nom, i "Sense client" al final. A propòsit NO "pendents primer"
       -- com a Empaquetat: en desar l'última línia pendent d'un client, la
       -- seva fila saltaria al final de la llista mentre s'hi està treballant.
       ORDER BY (cli.id IS NULL) ASC, LOWER(cli.nom) ASC NULLS LAST, cli.id_seq ASC
       LIMIT $${valors.length + 1} OFFSET $${valors.length + 2}`,
        [...valors, mida, offset],
      );

      const dades: FilaPanellCompresApi[] = files.rows.map((f) => ({
        client:
          f.client_id_seq === null
            ? null
            : { id: Number(f.client_id_seq), codi: f.client_codi, nom: f.client_nom },
        comandes: Number(f.comandes),
        linies: Number(f.linies),
        liniesConfirmades: Number(f.linies_confirmades),
        unitatsDemanades: f.unitats_demanades,
        unitatsLliurades: f.unitats_lliurades,
        kgDemanats: f.kg_demanats,
        kgLliurats: f.kg_lliurats,
      }));

      const t = totals.rows[0];
      const totalLinies = Number(t?.linies ?? 0);
      const liniesConfirmades = Number(t?.linies_confirmades ?? 0);
      const totalClients = Number(t?.clients ?? 0);
      return {
        totals: {
          clients: totalClients,
          comandes: Number(t?.comandes ?? 0),
          linies: totalLinies,
          unitatsDemanades: t?.unitats_demanades ?? '0.00',
          unitatsLliurades: t?.unitats_lliurades ?? '0.00',
          kgDemanats: t?.kg_demanats ?? '0.000',
          kgLliurats: t?.kg_lliurats ?? '0.000',
          liniesConfirmades,
          liniesPendents: totalLinies - liniesConfirmades,
        },
        dades,
        paginacio: construirPaginacio(pagina, mida, totalClients),
      } satisfies PanellCompresApi;
    },
  );

  // ── 4.10 · Panell Producció ──────────────────────────────────────────
  fastify.get(
    '/panells/produccio',
    { preHandler: crearGuardaModul('panell-produccio') },
    async (req, reply) => {
      const query = req.query as Record<string, unknown>;
      const { pagina, mida, offset } = parsearPaginacio(query);

      // Calculadora interactiva: sin nombrePorcs no hay nada que calcular —
      // un default silencioso podría hacer pensar al usuario que un número
      // inventado es el resultado real. Se exige explícito, siempre.
      const nombrePorcs = typeof query.nombrePorcs === 'string' ? Number(query.nombrePorcs) : NaN;
      if (!Number.isFinite(nombrePorcs) || nombrePorcs <= 0) {
        return enviarValidacio(reply, 'nombrePorcs és obligatori i ha de ser més gran que zero', [
          { camp: 'nombrePorcs', missatge: 'és obligatori i ha de ser més gran que zero' },
        ]);
      }

      if (
        query.agrupacioRendiment !== undefined &&
        query.agrupacioRendiment !== '' &&
        !esAgrupacioRendimentValida(query.agrupacioRendiment)
      ) {
        return enviarValidacio(
          reply,
          `agrupacioRendiment ha de ser ${AGRUPACIONS_RENDIMENT.join(', ')}`,
        );
      }

      // Pregunta 2 d'Ari (21/12/2026): les comandes tancades han de seguir
      // sortint, per poder tornar a mirar els valors d'una setmana ja
      // enviada. Abans només comptaven oberta i esborrany, i en confirmar
      // Empaquetat l'última línia la comanda passava a tancada i
      // desapareixia d'aquí. Ara compten tots els estats menys cancellada
      // (petició d'Ari, 29/09/2026: cap panell les compta), i `?estat=`
      // en tria un. Aplica igual a la taula, als totals i a canals.
      const estatsPermesos = ESTATS_COMANDA.filter((estat) => estat !== 'cancellada');
      let estatFiltre: string | null = null;
      if (typeof query.estat === 'string' && query.estat !== '') {
        if (!(estatsPermesos as readonly string[]).includes(query.estat)) {
          return enviarValidacio(reply, `estat ha de ser ${estatsPermesos.join(', ')}`, [
            { camp: 'estat', missatge: `ha de ser ${estatsPermesos.join(', ')}` },
          ]);
        }
        estatFiltre = query.estat;
      }

      const condicions: string[] = [
        `c.estat <> 'cancellada'`,
        'cat.elaborat_porc = true',
        'NOT cl.esborrat',
        // Tasca 57: les línies que surten d'estoc no es produeixen.
        'cl.produir',
        // agrupacioProduccio/agrupacioRendiment son NO nulables en
        // PanellProduccioFilaApi (contrato) — una línia cuyo producte no
        // tiene agrupació de producció, o cuya categoria no tiene agrupació
        // de rendiment, no tiene con qué rellenar esos campos. Mismo
        // criterio que rendiments-porcs.ts: queda fuera en vez de romper el
        // contrato con un null donde no lo admite.
        'p.agrupacio_produccio IS NOT NULL',
        'cat.agrupacio_rendiment IS NOT NULL',
      ];
      const valors: unknown[] = [];
      if (estatFiltre !== null) {
        condicions.push(`c.estat = $${valors.length + 1}`);
        valors.push(estatFiltre);
      }

      // Principio confirmado por el cliente: "sin datos = todos los datos",
      // para TODOS los filtros del sistema. Acá
      // significa que sin dataDes NI dataFins no se agrega NINGUNA condición
      // de fecha (antes se sustituía por un rango oculto interno, mañana a
      // +7 días, vía dataIsoAmbOffset — eso ocultaba líneas elegibles fuera de
      // ese rango sin que el usuario lo pidiera). Si viene sólo uno de los
      // dos, se aplica sólo esa mitad — mismo patrón condicional que el resto
      // de filtros de este archivo (agrupacioRendiment/producte, más abajo).
      // ::date descarta la hora — dataDes/dataFins son fechas, no instantes, y
      // así funciona sin importar si vienen como "YYYY-MM-DD" o un timestamp
      // completo.
      if (typeof query.dataDes === 'string' && query.dataDes !== '') {
        condicions.push(`cl.data_produccio::date >= $${valors.length + 1}::date`);
        valors.push(query.dataDes);
      }
      if (typeof query.dataFins === 'string' && query.dataFins !== '') {
        condicions.push(`cl.data_produccio::date <= $${valors.length + 1}::date`);
        valors.push(query.dataFins);
      }

      if (query.agrupacioRendiment !== undefined && query.agrupacioRendiment !== '') {
        condicions.push(`cat.agrupacio_rendiment = $${valors.length + 1}`);
        valors.push(query.agrupacioRendiment);
      }
      if (typeof query.producte === 'string' && query.producte.trim() !== '') {
        // Coincidencia EXACTA por descripción, no substring — mismo criterio
        // corregido en rendiments-porcs.ts.
        condicions.push(`LOWER(p.descripcio) = LOWER($${valors.length + 1})`);
        valors.push(query.producte.trim());
      }
      const where = `WHERE ${condicions.join(' AND ')}`;

      // Agrupado por agrupacio_produccio + agrupacio_rendiment (no por
      // producte_id): varios artículos pueden compartir una misma agrupación
      // de producción — por eso `producte` YA NO viaja en la respuesta (ver
      // PanellProduccioFilaApi, BREAKING). `categoria_nom`
      // sigue sin estar en el GROUP BY (que es por agrupacio_produccio, no por
      // categoria_id) y sigue necesitando un array_agg — issues #3/#4 no
      // tocaron esto, cat.nom es constante dentro del grupo por la misma
      // invariante de negocio (un agrupacio_produccio no cruza categorías),
      // pero Postgres no puede inferirlo, sigue exigiendo un agregado.
      //
      // unitats_per_porc/kg_per_unitat SÍ cambiaron (issues #3/#4): el join
      // ahora es categoria_id + agrupacio_produccio, la MISMA UNIQUE de
      // rendiments_porcs — como mucho una fila de rp por grupo, así que
      // MAX() alcanza (nunca hay más de un valor no-nulo que desempatar,
      // a diferencia del array_agg(...)[1] ORDER BY p.id_seq de antes, que
      // elegía un producte arbitrario cuando varios del grupo competían por
      // la única fila de rp que existiera).
      const filas = await pool.query<{
        agrupacio_produccio: string;
        agrupacio_rendiment: AgrupacioRendiment;
        categoria_nom: string;
        unitats_per_porc: string | null;
        kg_per_unitat: string | null;
        kg_a_elaborar: string;
        paq_pedido: string;
      }>(
        `SELECT p.agrupacio_produccio, cat.agrupacio_rendiment,
              (array_agg(cat.nom ORDER BY p.id_seq))[1] AS categoria_nom,
              MAX(rp.unitats_per_porc) AS unitats_per_porc,
              MAX(rp.kg_per_unitat) AS kg_per_unitat,
              SUM(cl.pes_calculat_kg)::numeric(14,3) AS kg_a_elaborar,
              -- Punt 69: en unitats, no en paquets (GALTES i PEUS, 2 per
              -- paquet). Sense fila de rendiment, 1.
              SUM(cl.unitats_demanades) * COALESCE(MAX(rp.unitats_per_paquet), 1) AS paq_pedido
       FROM comanda_linia cl
       JOIN comanda c ON c.id = cl.comanda_id
       JOIN producte p ON p.id = cl.producte_id
       JOIN categoria_producte cat ON cat.id = p.categoria_id
       LEFT JOIN rendiments_porcs rp
         ON rp.categoria_id = p.categoria_id AND rp.agrupacio_produccio = p.agrupacio_produccio
       ${where}
       GROUP BY p.agrupacio_produccio, cat.agrupacio_rendiment
       ORDER BY p.agrupacio_produccio ASC`,
        valors,
      );

      // Sumatorio de CANALS — completamente independiente del resto del
      // panel: CANALS tiene elaborat_porc=false A PROPÓSITO, así que queda
      // fuera de `condicions`/`filas` de arriba (esa
      // query exige elaborat_porc=true, agrupacio_produccio y
      // agrupacio_rendiment no nulos — los productos de CANALS no cumplen
      // ninguna de las tres). Por eso es una query aparte, no una variante de
      // la de arriba. Únicos filtros que comparte con el resto del panel:
      // dataDes/dataFins (mismo criterio "sin fecha = todas", issue #18) y
      // `estat` (pregunta 2 d'Ari, 21/12/2026) — ni
      // agrupacioRendiment ni producte ni la categoria de la tabla principal
      // le aplican.
      // Tasca 36 (03/10/2026): les mitges canals tenen la seva pròpia
      // categoria ("MITJES CANALS") i el seu propi total, amb exactament el
      // mateix càlcul que CANALS.
      const sumarCategoriaCanals = async (
        nomCategoria: string,
      ): Promise<{ unitats: string; kg: string }> => {
        const condicionsCanals: string[] = [
          `cat.nom = $1`,
          'NOT cl.esborrat',
          // Mateixos estats que les files del panell (veure `estatFiltre`).
          `c.estat <> 'cancellada'`,
          // Tasca 57: mateix criteri que les files del panell.
          'cl.produir',
        ];
        const valorsCanals: unknown[] = [nomCategoria];
        if (estatFiltre !== null) {
          condicionsCanals.push(`c.estat = $${valorsCanals.length + 1}`);
          valorsCanals.push(estatFiltre);
        }
        if (typeof query.dataDes === 'string' && query.dataDes !== '') {
          condicionsCanals.push(`cl.data_produccio::date >= $${valorsCanals.length + 1}::date`);
          valorsCanals.push(query.dataDes);
        }
        if (typeof query.dataFins === 'string' && query.dataFins !== '') {
          condicionsCanals.push(`cl.data_produccio::date <= $${valorsCanals.length + 1}::date`);
          valorsCanals.push(query.dataFins);
        }
        const canals = await pool.query<{ unitats: string | null; kg: string | null }>(
          `SELECT SUM(cl.unitats_demanades) AS unitats, SUM(cl.pes_calculat_kg)::numeric(14,3) AS kg
         FROM comanda_linia cl
         JOIN comanda c ON c.id = cl.comanda_id
         JOIN producte p ON p.id = cl.producte_id
         JOIN categoria_producte cat ON cat.id = p.categoria_id
         WHERE ${condicionsCanals.join(' AND ')}`,
          valorsCanals,
        );
        // Sin líneas que matcheen: SUM() de Postgres da NULL, no 0 — se
        // normaliza acá para que el contrato nunca traiga null (mismo criterio
        // que el resto de los totales de este panel, todos string siempre).
        return {
          unitats: canals.rows[0]?.unitats ?? '0',
          kg: canals.rows[0]?.kg ?? '0',
        };
      };
      const totalsCanals = await sumarCategoriaCanals('CANALS');
      const totalsMitgesCanals = await sumarCategoriaCanals('MITJES CANALS');

      let totalKgAElaborarNum = 0;
      const dadesCompletes: PanellProduccioFilaApi[] = filas.rows.map((f) => {
        const unitatsPerPorc = f.unitats_per_porc !== null ? Number(f.unitats_per_porc) : null;
        const kgPerUnitat = f.kg_per_unitat !== null ? Number(f.kg_per_unitat) : null;

        if (f.agrupacio_rendiment === 'PAQ') {
          let rendiment: string | null = null;
          let diferencia: string | null = null;
          if (unitatsPerPorc !== null) {
            const rendimentNum = unitatsPerPorc * nombrePorcs;
            rendiment = rendimentNum.toFixed(2);
            diferencia = (rendimentNum - Number(f.paq_pedido)).toFixed(2);
          }
          return {
            agrupacioRendiment: f.agrupacio_rendiment,
            categoria: f.categoria_nom,
            agrupacioProduccio: f.agrupacio_produccio,
            paqPedido: Number(f.paq_pedido).toFixed(2),
            kgAElaborar: null,
            rendiment,
            diferencia,
          };
        }

        let rendiment: string | null = null;
        let diferencia: string | null = null;
        if (f.agrupacio_rendiment === 'KG') {
          if (unitatsPerPorc !== null && kgPerUnitat !== null) {
            const rendimentNum = unitatsPerPorc * kgPerUnitat * nombrePorcs;
            rendiment = rendimentNum.toFixed(3);
            diferencia = (rendimentNum - Number(f.kg_a_elaborar)).toFixed(3);
          }
        } else {
          // MAGRE: no hay cálculo por fila (rendiment/diferencia quedan
          // null): el magro disponible se compara en conjunto, en
          // "Total Kg Magre" (`rendimentMagre`, más abajo).
          //
          // ADVERTENCIA — "Total Kg a elaborar" (la tarjeta que se compara
          // contra "Total Kg Magre"/"Diferència") suma EXCLUSIVAMENTE MAGRE,
          // nunca KG. Si se acumula más arriba, fuera de este if/else, para
          // KG+MAGRE juntas, el bug sólo se nota con "Totes" o "KG"
          // seleccionados (con agrupacioRendiment=MAGRE explícito ya da bien,
          // porque `filas` sólo trae MAGRE en ese caso) — fácil de no
          // detectar en una prueba superficial. La columna "Kg a Elaborar" de
          // CADA FILA (`kgAElaborar` más abajo, `f.kg_a_elaborar` crudo) es
          // un campo completamente aparte — sigue igual para KG y MAGRE, sin
          // tocar.
          totalKgAElaborarNum += Number(f.kg_a_elaborar);
        }

        return {
          agrupacioRendiment: f.agrupacio_rendiment,
          categoria: f.categoria_nom,
          agrupacioProduccio: f.agrupacio_produccio,
          paqPedido: null,
          kgAElaborar: f.kg_a_elaborar,
          rendiment,
          diferencia,
        };
      });

      const dades = dadesCompletes.slice(offset, offset + mida);

      // Punt 67 (confirmado por el cliente el 17/12/2026): el magro que dan
      // los cerdos sale de Rendiments Porcs, una cifra por agrupación. Antes
      // eran tres tasas fijas (12 + 6 + 7 = 25 kg por cerdo) que el propio
      // cliente había pedido no conectar a esa tabla; ahora quiere que sí.
      // Query aparte de `filas`: aquélla sólo trae agrupaciones con demanda,
      // y el magro disponible no depende de los pedidos ni de los filtros.
      const magrePerPorc = await pool.query<{ agrupacio_produccio: string; kg: string }>(
        `SELECT rp.agrupacio_produccio,
                SUM(rp.unitats_per_porc * rp.kg_per_unitat) AS kg
         FROM rendiments_porcs rp
         JOIN categoria_producte cat ON cat.id = rp.categoria_id
         WHERE cat.agrupacio_rendiment = 'MAGRE' AND cat.elaborat_porc = true
         GROUP BY rp.agrupacio_produccio
         ORDER BY rp.agrupacio_produccio ASC`,
      );
      const rendimentMagre = magrePerPorc.rows.map((f) => ({
        agrupacioProduccio: f.agrupacio_produccio,
        kgNum: Number(f.kg) * nombrePorcs,
      }));
      const totalKgMagroNum = rendimentMagre.reduce((acc, f) => acc + f.kgNum, 0);

      return {
        totals: {
          totalKgAElaborar: totalKgAElaborarNum.toFixed(3),
          totalKgMagro: totalKgMagroNum.toFixed(3),
          diferencia: (totalKgMagroNum - totalKgAElaborarNum).toFixed(3),
          rendimentMagre: rendimentMagre.map((f) => ({
            agrupacioProduccio: f.agrupacioProduccio,
            kg: f.kgNum.toFixed(3),
          })),
          canals: totalsCanals,
          mitgesCanals: totalsMitgesCanals,
        },
        dades,
        paginacio: construirPaginacio(pagina, mida, dadesCompletes.length),
      };
    },
  );
}

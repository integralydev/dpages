/**
 * Formas de request/response de la API de negocio (docs/contrato-api.md) —
 * lo que consume el frontend. Deliberadamente DISTINTAS de los tipos de
 * dominio en catalog.ts/comanda.ts/client.ts: esos reflejan filas de la
 * base (UUID, snake_case implícito vía nombres de columna); estos reflejan
 * el JSON exacto del contrato (enteros secuenciales, camelCase, decimales
 * como string).
 *
 * Por qué los `id` son `number` y no `string`: el contrato usa enteros
 * pequeños en todos sus ejemplos ("id": 12, "id": 142...), que el frontend
 * copia tal cual a sus mocks. Las claves primarias internas siguen siendo
 * UUID (no cambia nada del sync ni de las FK); cada tabla expuesta por API
 * tiene además una columna `id_seq` de sólo lectura para esto (ver
 * migración 0008 y ADR-019).
 */

export interface Paginacio {
  pagina: number;
  mida: number;
  total: number;
  totalPagines: number;
}

export interface RespostaPaginada<T> {
  dades: T[];
  paginacio: Paginacio;
}

/** Referencia liviana a otra entidad ({id, nom}) — usada dentro de otra respuesta, no en el listado propio de esa entidad. */
export interface ReferenciaApi {
  id: number;
  nom: string;
}

export type CodiErrorApi =
  'VALIDACIO' | 'NO_AUTENTICAT' | 'SENSE_PERMIS' | 'NO_TROBAT' | 'CONFLICTE' | 'ERROR_INTERN';

export interface DetallErrorApi {
  camp: string;
  missatge: string;
}

export interface CosErrorApi {
  error: {
    codi: CodiErrorApi;
    missatge: string;
    detalls?: DetallErrorApi[];
  };
}

// ── 4.1 · Categories ────────────────────────────────────────────────────

export interface CategoriaApi {
  id: number;
  nom: string;
  elaboratPorc: boolean;
  /** `null` sólo cuando `elaboratPorc` es `false` — regla de negocio, no falta de dato. */
  agrupacioRendiment: 'KG' | 'MAGRE' | 'PAQ' | null;
}

// ── 4.2 · Catàleg de productes ──────────────────────────────────────────

export interface CategoriaResumApi {
  id: number;
  nom: string;
}

export interface ProducteApi {
  id: number;
  codi: string | null;
  descripcio: string;
  descripcioVenda: string | null;
  tipus: 'simple' | 'variable';
  /** Null = artículo "a medida" (sin peso de ficha) — funcional, no un error. */
  pesKg: string | null;
  preuVenda: string | null;
  actiu: boolean;
  categoria: CategoriaResumApi | null;
  /** Texto libre: agrupa varios códigos bajo una misma familia lógica de producción. Null si no aplica. */
  agrupacioProduccio: string | null;
  format: 'SENCER' | 'TALLAT' | 'LLESCAT' | null;
  envasat: 'NORMAL' | 'NORMAL (pes)' | 'NORMAL (web)' | 'ESPECIAL' | null;
  /** Punt 55: proveïdor preferit de l'article (opcional). */
  proveidorDefecte: ReferenciaApi | null;
}

/**
 * Punt 55 (18/11/2026): proveïdor. De moment només el nom (únic). Es pot
 * esborrar (`DELETE /proveidors/:id`) només si cap article ni cap línia no
 * el fa servir.
 */
export interface ProveidorApi {
  id: number;
  nom: string;
}

export interface ProveidorEntradaApi {
  nom: string;
}

// ── 4.2b · Rendiments Porcs ──────────────────────────────────────────────

/**
 * Ficha de rendimiento por grupo (categoria + agrupacioProduccio, issues
 * #3/#4): cuántas unidades salen de un cerdo y cuánto pesa cada una — la
 * base del cálculo del Panell Producció (KG, PAQ, MAGRE). `agrupacioRendiment`
 * y `categoria` son de sólo lectura acá: se derivan de la categoria
 * asociada, no se editan en este CRUD.
 *
 * BREAKING: ya no trae `producte` — esa columna se sacó de la pantalla
 * (con datos reales, no aporta nada que `agrupacioProduccio` no diga
 * mejor). El campo de ENTRADA del alta (`POST /rendiments-porcs`,
 * ver `RendimentPorcEntradaApi` más abajo) es `categoriaId` +
 * `agrupacioProduccio` — `producteId` no existe ni como entrada ni como
 * salida desde la migración de issues #3/#4.
 */
export interface RendimentPorcApi {
  id: number;
  /** Derivado de categoria.agrupacioRendiment — sólo lectura. */
  agrupacioRendiment: string;
  /** Derivado de categoria.nom — sólo lectura. */
  categoria: string;
  /**
   * Migración a clave por agrupació (issues #3/#4): ya no se
   * deriva de un producte concreto — es el identificador del grupo junto
   * con categoriaId, guardado directo en rendiments_porcs. Nunca null
   * (a diferencia de ProducteApi.agrupacioProduccio): el grupo es la
   * identidad misma del registro, no puede faltar.
   */
  agrupacioProduccio: string;
  /** NUMERIC como string, mismo criterio que pesKg. */
  unitatsPerPorc: string;
  kgPerUnitat: string;
  /**
   * Punt 69: peces que porta cada paquet que es demana (GALTES i PEUS: 2;
   * per defecte 1). El Panell de Producció multiplica els paquets demanats
   * per aquest valor per comparar-los, en unitats, amb el rendiment.
   */
  unitatsPerPaquet: string;
  /** Calculado = unitatsPerPorc × kgPerUnitat. */
  pesTotal: string;
}

/**
 * Migración a clave por agrupació (issues #3/#4): identifica el
 * registro por categoriaId (id_seq público) + agrupacioProduccio, no por un
 * producte puntual — el rendimiento de un cerdo se define a nivel de grupo,
 * no de artículo individual. INMUTABLE tras crear el registro (mismo
 * criterio que regía para producteId antes de esta migración).
 */
export interface RendimentPorcEntradaApi {
  categoriaId: number;
  agrupacioProduccio: string;
  unitatsPerPorc: string;
  kgPerUnitat: string;
  /** Punt 69: opcional; si no ve, 1. */
  unitatsPerPaquet?: string;
}

// ── 4.3 · Llistat de tarifes ─────────────────────────────────────────────

export interface FilaMatriuTarifesApi {
  producteId: number;
  codi: string | null;
  descripcio: string;
  /** Claves = id de tarifa en texto. Null = ese artículo no tiene precio en esa tarifa. */
  preus: Record<string, string | null>;
}

/** A diferencia de ReferenciaApi: esto es el listado propio de tarifa, así que trae su codi. */
export interface TarifaResumApi {
  id: number;
  codi: string | null;
  nom: string;
  /**
   * Tasca 40: `true` = l'import de les línies és pes × preu; `false` =
   * unitats × preu. Una comanda pren el de la seva tarifa en crear-se o en
   * canviar-li la tarifa (ver `ComandaDetallApi.calculPerPes`).
   */
  calculPerPes: boolean;
}

export interface MatriuTarifesApi {
  tarifes: TarifaResumApi[];
  dades: FilaMatriuTarifesApi[];
  paginacio: Paginacio;
}

// ── 4.4 · Tarifes per client ─────────────────────────────────────────────

export interface ClientApi {
  id: number;
  /**
   * Autogenerado siempre (`CLI` + `id`, sin padding fijo), tanto para
   * clientes de WooCommerce como para alta manual (`POST /clients`).
   * De sólo lectura para siempre: ningún endpoint lo acepta como entrada
   * editable, ni al crear ni en `PATCH /clients/:id` después. El tipo
   * sigue siendo `string | null` por los clientes cargados antes de que
   * existiera esta autogeneración (backfill ya corrido en
   * local/producción, pero el tipo no fuerza esa garantía histórica).
   */
  codi: string | null;
  nom: string | null;
  nif: string | null;
  email: string | null;
  telefon: string | null;
  poblacio: string | null;
  tarifa: ReferenciaApi | null;
  transportistaDefecte: ReferenciaApi | null;
  actiu: boolean;
  /** Punt 35: tipus de client; per defecte `esporadic`. */
  tipus: TipusClient;
}

/**
 * Punt 35 (18/11/2026): valors de `ClientApi.tipus`. A pantalla: «Fix» i
 * «Esporàdic». Per afegir-ne un, també el CHECK de la columna `client.tipus`.
 */
export const TIPUS_CLIENT = ['fix', 'esporadic'] as const;
export type TipusClient = (typeof TIPUS_CLIENT)[number];

/**
 * `POST /clients` — alta manual (teléfono/WhatsApp no traen cliente de
 * WooCommerce que resolver).
 *
 * `codi` NO va acá — se autogenera siempre (`CLI` + `id`), igual
 * que ya hacía el sync de WooCommerce. Es de sólo lectura
 * para siempre, en los dos orígenes por igual (ver `ClientApi.codi`);
 * ningún endpoint lo acepta como entrada, ni al crear ni después.
 */
export interface ClientCreacioApi {
  nom: string;
  poblacio: string;
  tarifaId?: number;
  email?: string;
  telefon?: string;
  nif?: string;
  tipus?: TipusClient;
}

export interface TransportistaApi {
  id: number;
  /** Texto libre, nemotécnico, definido por el usuario al dar de alta — ej. "TR-DHL". */
  codi: string | null;
  nom: string;
  actiu: boolean;
}

// ── 4.4b · Orígens de comanda ────────────────────────────────────────────

/**
 * `origen_comanda` como tabla mantenible, no un enum fijo — de ahí el CRUD
 * completo. `codi` es el valor que aparece en
 * `ComandaResumApi.origen`/`ComandaDetallApi.origen` (hoy "woocommerce" y
 * "manual"; extensible a futuro sin tocar código, ej. "whatsapp").
 */
export interface OrigenComandaApi {
  id: number;
  codi: string;
  nom: string;
  actiu: boolean;
}

export interface OrigenComandaEntradaApi {
  codi: string;
  nom: string;
  actiu?: boolean;
}

// ── 4.5 · Comandes ───────────────────────────────────────────────────────

export interface ComandaResumApi {
  id: number;
  num: string;
  /**
   * Tasca 53: «Núm. comanda WooCommerce». A les de WooCommerce, per defecte
   * el número de la web; editable. `null` si no en té.
   */
  numWoo: string | null;
  /** `OrigenComandaApi.codi` (hoy "woocommerce" o "manual") — extensible sin tocar código, ver sección 3 del contrato. */
  origen: string;
  estat: string;
  client: { id: number; nom: string; poblacio: string | null } | null;
  tarifa: ReferenciaApi | null;
  transportista: ReferenciaApi | null;
  poblacioDesti: string | null;
  /** Dirección de entrega en texto libre — distinta de poblacioDesti (sólo población/ciudad). */
  adrecaLliurament: string | null;
  dataComanda: string;
  dataProduccio: string | null;
  /**
   * Fechas de producción DISTINTAS entre las líneas del pedido
   * (`comanda_linia.dataProduccio`, ver `ComandaLiniaApi.dataProduccio`),
   * ordenadas cronológicamente, sin nulls. Array vacío si ninguna línea
   * tiene fecha de producción propia. Distinto de `dataProduccio` (arriba,
   * la de la CABECERA del pedido) — un pedido puede mostrar varias fechas
   * acá si sus líneas se producen en días distintos (ej. "2026-08-20,
   * 2026-08-21"). ISO-8601 UTC, igual que el resto de las fechas del
   * contrato — el formateo/unión con coma lo hace el frontend.
   */
  datesProduccioLinies: string[];
  dataExpedicio: string | null;
  dataLliurament: string | null;
  bultos: number | null;
  /**
   * Punt 61: quantes de les caixes de `bultos` són petites (la resta, grans).
   * `null` = no se sap el tipus (comandes anteriors al punt 61).
   */
  caixesPetites: number | null;
  /** Punt 61: les caixes es recalculen soles quan canvien les línies. */
  caixesAuto: boolean;
  totalLinies: number;
  totalKg: string;
  totalEur: string;
  congelada: boolean;
  /** 0 si no tiene ninguna incidencia. Pensado para una tabla con cientos de filas — el detalle completo está en ComandaDetallApi.incidencies. */
  totalIncidencies: number;
  /** El `tipus` cuando todas las incidencias comparten el mismo; `null` si no hay ninguna o si hay de más de un tipo. */
  tipusIncidencia: string | null;
  /**
   * Hay alguna incidencia de `TIPUS_INCIDENCIA_CLIENT` sin revisar (ADR-027);
   * las de `TIPUS_INCIDENCIA_SENSE_CLIENT` sólo si la comanda no tiene cliente.
   */
  avisClient: boolean;
}

export interface ComandaLiniaApi {
  id: number;
  ordinal: number;
  producte: { id: number; codi: string | null; descripcio: string } | null;
  /**
   * Punt 55: proveïdor de la línia (opcional). En crear-la, si no s'indica,
   * el preferit de l'article.
   */
  proveidor: ReferenciaApi | null;
  /**
   * Mismos tres campos que ya devuelve `FilaPanellObradorApi`
   * para esta misma línea (`GET /panells/obrador`), resueltos igual
   * (join contra `producte`/`categoria_producte`): consistencia entre
   * ambos endpoints. `null` cuando `producte` también es `null`.
   */
  categoria: string | null;
  format: string | null;
  envasat: string | null;
  /**
   * BREAKING: pasó de `number` a `string`. La columna
   * (`comanda_linia.unitats_demanades`) cambió de INTEGER a NUMERIC(10,2)
   * (permite entregas/pedidos parciales de pieza, ej. 2.5 unidades) — `pg`
   * siempre devuelve NUMERIC como string, igual que ya pasa con
   * `kgDemanats`/`preuUnitari`. El body de entrada sigue aceptando un JS
   * number normal (`LiniaCreacioApi`/`LiniaEdicioApi`); sólo cambió la
   * salida.
   */
  unitatsDemanades: string;
  kgDemanats: string;
  kgEditable: boolean;
  /** Mismo cambio que unitatsDemanades, misma razón (NUMERIC(10,2)). */
  unitatsLliurades: string;
  kgLliurats: string;
  confirmatA: string | null;
  /**
   * Cascada de resolución de precio, en este orden: 1) la tarifa asignada
   * al cliente del pedido para este producto (`tarifa_preu`); 2) si no
   * hay, el precio base del producto (`ProducteApi.preuVenda`); 3) si
   * tampoco hay ninguno de los dos, queda en `"0.00"` y se registra una
   * incidencia — nunca una línea sin precio silenciosa.
   */
  preuUnitari: string;
  totalLinia: string;
  /** Editable por línea (prototipo /pedidos), distinta de comanda.dataProduccio (cabecera). */
  dataProduccio: string | null;
  obsProduccio: string | null;
  /** Tasca 7 (01/10/2026): observació d'empaquetat de la línia. */
  obsEmpaquetat: string | null;
  /**
   * Tasca 57 (17/11/2026): si la línia s'ha de produir. Per defecte `true`;
   * amb `false` (surt d'estoc) no apareix als panells d'Obrador ni de
   * Producció, però sí a Empaquetat, Compres i Oficina.
   */
  produir: boolean;
  esborrat: boolean;
}

/** Una fila de `incidencia_comanda` — el motivo detrás de `estat: "amb_incidencia"`. */
export interface IncidenciaComandaApi {
  /** UUID de la incidencia — para marcarla revisada (`POST /comandes/:id/incidencies/:incidenciaId/revisada`). */
  id: string;
  tipus: string;
  detall: string;
  creatA: string;
  /** `true` = ya revisada/resuelta (a mano por oficina o sola, cuando el sync vincula el cliente). */
  resolta: boolean;
}

/**
 * Incidencias que piden a oficina revisar el CLIENTE de un pedido de la
 * web (ADR-027): se muestran como aviso en la ficha del pedido y marcan el
 * pedido en el listado mientras sigan abiertas.
 */
export const TIPUS_INCIDENCIA_CLIENT = [
  'nif_diferent',
  'conflicte_identitat_client',
  'sense_dades_client',
] as const;
export type TipusIncidenciaClient = (typeof TIPUS_INCIDENCIA_CLIENT)[number];

/**
 * De `TIPUS_INCIDENCIA_CLIENT`, los que dicen «el pedido no tiene cliente»:
 * sólo cuentan como aviso mientras la comanda siga sin cliente. Si oficina
 * lo pone a mano, el aviso deja de tener sentido aunque la incidencia siga
 * abierta (el sync sólo la cierra cuando vincula él).
 */
export const TIPUS_INCIDENCIA_SENSE_CLIENT = [
  'conflicte_identitat_client',
  'sense_dades_client',
] as const satisfies readonly TipusIncidenciaClient[];

/**
 * Respuesta de `POST /comandes/duplicar` (tarea 17): una entrada por
 * comanda creada, en el mismo orden que los `ids` del body.
 */
export interface ComandaDuplicadaApi {
  id: number;
  num: string;
  origen: { id: number; num: string };
  /** Líneas de la original que no se copiaron por no tener artículo resuelto. */
  liniesOmeses: number;
}

export interface ComandaDetallApi {
  id: number;
  num: string;
  /** Tasca 53 (ver `ComandaResumApi.numWoo`). */
  numWoo: string | null;
  /** `OrigenComandaApi.codi` (hoy "woocommerce" o "manual") — extensible sin tocar código, ver sección 3 del contrato. */
  origen: string;
  estat: string;
  client: { id: number; nom: string; poblacio: string | null } | null;
  tarifa: ReferenciaApi | null;
  transportista: ReferenciaApi | null;
  poblacioDesti: string | null;
  adrecaLliurament: string | null;
  dataComanda: string;
  dataProduccio: string | null;
  dataExpedicio: string | null;
  dataLliurament: string | null;
  bultos: number | null;
  /**
   * Punt 61: quantes de les caixes de `bultos` són petites (la resta, grans).
   * `null` = no se sap el tipus (comandes anteriors al punt 61).
   */
  caixesPetites: number | null;
  /** Punt 61: les caixes es recalculen soles quan canvien les línies. */
  caixesAuto: boolean;
  obsProduccio: string | null;
  obsLliurament: string | null;
  totalKg: string;
  totalEur: string;
  /**
   * Tasca 40: com es calculen els imports d'aquesta comanda — `true`, pes ×
   * preu (kg demanats fins que Empaquetat confirma la línia, després kg
   * lliurats); `false`, unitats × preu. Les comandes d'abans de la tasca 40
   * són totes `false`.
   */
  calculPerPes: boolean;
  congelada: boolean;
  congelatA: string | null;
  linies: ComandaLiniaApi[];
  /** Vacío si `estat` no es `"amb_incidencia"`. Ordenado del más antiguo al más nuevo. */
  incidencies: IncidenciaComandaApi[];
}

export interface LiniaCreacioApi {
  producteId: number;
  unitatsDemanades: number;
  /**
   * Punt 55: sense la clau, el proveïdor preferit de l'article; `null`,
   * sense proveïdor; un id, aquest proveïdor.
   */
  proveidorId?: number | null;
  /** Sólo tiene sentido si el artículo es "a medida" — se ignora si tiene peso de ficha. */
  kgDemanats?: string;
  /**
   * Issue #21 — vuelve a ser opcional (revierte el BREAKING de issue #16,
   * que la había hecho obligatoria sin valor por defecto). Si viene, se
   * sigue validando contra las fechas de cabecera del pedido (las 6 reglas
   * de coherencia temporal, ver docs/contrato-api.md § 4.5) — en
   * `POST /comandes` sólo contra `dataLliurament` (única fecha de cabecera
   * que existe en ese body). Si falta, esas reglas simplemente no se
   * evalúan para esa línea (mismo criterio que cualquier otra fecha
   * opcional del contrato).
   */
  dataProduccio?: string | null;
  /**
   * Fix (pérdida de datos real, previa a los cambios de Integraly): este
   * campo nunca viajó en el camino de creación pese a existir desde antes
   * en `LiniaEdicioApi` — las observaciones de producción de una línia
   * nueva se perdían en silencio al crear un pedido (quedaban en `null`),
   * aunque sí se guardaban al editar la línea después. Mismo shape que
   * `LiniaEdicioApi.obsProduccio`.
   */
  obsProduccio?: string | null;
  /** Tasca 7 (01/10/2026): observació d'empaquetat de la línia. */
  obsEmpaquetat?: string | null;
  /** Tasca 57: per defecte `true` si no ve. */
  produir?: boolean;
}

export interface ComandaCreacioApi {
  origen: string;
  clientId?: number;
  /**
   * Si viene, anula la tarifa del cliente SÓLO para resolver el
   * precio de las líneas de esta alta — se guarda en `comanda.tarifaId`.
   * Editarlo después vía `PATCH /comandes/:id` NO recalcula estas líneas.
   */
  tarifaId?: number;
  /**
   * Issue #16 — nuevo, OBLIGATORIO. Fecha de negocio editable
   * (columna `comanda.dataComanda`, DATE), distinta de `creat_en` (timestamp
   * real e inalterable de cuándo se guardó la fila, nunca expuesto en la
   * API). El frontend la precarga con HOY por defecto, pero es editable
   * antes de enviar — por eso viaja en el body, no se deriva sola.
   */
  dataComanda: string;
  /**
   * Issue #16 — BREAKING: pasó de opcional a OBLIGATORIA (regla
   * de negocio confirmada). El frontend la precarga con HOY por defecto,
   * igual que dataComanda.
   */
  dataLliurament: string;
  transportistaId?: number;
  obsLliurament?: string;
  /** Tasca 53: opcional, buit = sense número. */
  numWoo?: string;
  linies: LiniaCreacioApi[];
}

/**
 * `POST /comandes/:comandaId/linies` (agregar línea a un pedido
 * ya creado). Mismo shape que `LiniaCreacioApi` para producteId/
 * unitatsDemanades/kgDemanats — la resolución de precio usa la misma
 * cascada que al crear el pedido (tarifa del cliente → precio de catálogo →
 * "0.00" + incidencia).
 *
 * Dejó de ser un simple alias de `LiniaCreacioApi` cuando el issue #16
 * original hizo `dataProduccio` obligatoria sólo en `POST /comandes`, dejando
 * este endpoint (agregar línea a un pedido ya existente) sin tocar — el
 * mismo criterio se confirmó después que aplica acá también.
 * Issue #21 la revierte a opcional en ambas interfaces por igual, mismo
 * shape que `LiniaCreacioApi.dataProduccio`. Se mantiene como interfaz
 * propia (no se vuelve a alias-ear) porque el resto de la forma (sin
 * `producteId` como parte de un array, endpoint distinto) sigue siendo
 * conceptualmente independiente.
 */
export interface LiniaAfegidaApi {
  producteId: number;
  unitatsDemanades: number;
  kgDemanats?: string;
  dataProduccio?: string | null;
  /** Tasca 57: per defecte `true` si no ve. */
  produir?: boolean;
}

/**
 * `PATCH /comandes/:comandaId/linies/:liniaId` (editar línea
 * existente). Todos opcionales, actualiza sólo lo que venga. NO incluye
 * `preuUnitari`: editar cantidades nunca re-resuelve el precio, sólo
 * recalcula `totalLinia` con el `preuUnitari` ya asignado — si hace falta
 * re-resolver precio a propósito, es una acción separada.
 */
export interface LiniaEdicioApi {
  unitatsDemanades?: number;
  /** Punt 55: `null` el treu. */
  proveidorId?: number | null;
  /** Sólo aceptado si el artículo es "a medida" (`kgEditable: true`) — rechaza si el artículo tiene ficha de peso. */
  kgDemanats?: string;
  dataProduccio?: string | null;
  obsProduccio?: string | null;
  /** Tasca 7 (01/10/2026). */
  obsEmpaquetat?: string | null;
  /** Tasca 57. */
  produir?: boolean;
}

// ── 5 · Empaquetado ──────────────────────────────────────────────────────

export interface LliuramentBodyApi {
  /** Entrada: sigue siendo un JS number normal, admite hasta 2 decimales. */
  unitatsLliurades: number;
  kgLliurats: string;
}

export interface LliuramentRespostaApi {
  liniaId: number;
  comandaId: number;
  /** BREAKING: pasó de `number` a `string`, ver ComandaLiniaApi.unitatsDemanades. */
  unitatsLliurades: string;
  kgLliurats: string;
  confirmatA: string;
  /**
   * Usuario real que confirmó la entrega, resuelto por `resoldre-usuari.ts`
   * a partir del uid de Firebase autenticado (ADR-021) — nunca un valor
   * fijo del contrato. La fila de `usuari` se auto-provisiona la primera
   * vez que se ve un uid nuevo (rol 'General' por defecto), así que
   * `id`/`nom` siempre corresponden a una fila real, incluso para un
   * usuario recién provisionado. En desarrollo local con
   * `AUTH_DISABLED=true` el uid autenticado es el fijo 'dev-sense-auth' —
   * `id`/`nom` terminan siendo los de ESE usuario auto-provisionado (`nom`
   * cae al email sintético `dev-sense-auth@dpages.local`), una
   * particularidad del modo desarrollo, no del contrato.
   */
  confirmatPer: { id: number; nom: string };
}

/**
 * Issue #19 — `PATCH /comandes/:comandaId/linies/:liniaId/lliurament/desfer`.
 * Sin body: siempre resetea confirmatA/confirmatPer a null y nunca toca
 * unitatsLliurades/kgLliurats (se mantienen tal cual quedaron).
 */
export interface LliuramentDesferRespostaApi {
  liniaId: number;
  comandaId: number;
  confirmatA: null;
  confirmatPer: null;
}

// ── Treball (Panell Obrador) ─────────────────────────────────────────────

export interface TreballBodyApi {
  marcat: boolean;
}

/**
 * `PATCH /comandes/:comandaId/linies/:liniaId/treball`. A
 * diferencia de `LliuramentRespostaApi.confirmatPer` (uid de Firebase en
 * texto, diseñado antes de que existiera la tabla `usuari`), `treballatPer`
 * es un FK real — se resuelve con un JOIN, mismo shape `{id, nom}` que
 * cualquier otra referencia del contrato (`ReferenciaApi`). La respuesta
 * siempre se relee de la base después de escribir, nunca ecoa el body.
 */
export interface TreballLiniaRespostaApi {
  liniaId: number;
  comandaId: number;
  treballatA: string | null;
  treballatPer: ReferenciaApi | null;
}

// ── 4.6 · Panell Oficina ─────────────────────────────────────────────────

export interface TotalsPanellOficinaApi {
  comandes: number;
  linies: number;
  totalKg: string;
  totalEur: string;
}

export interface FilaPanellOficinaApi {
  comandaId: number;
  num: string;
  /** Tasca 53 (ver `ComandaResumApi.numWoo`). */
  numWoo: string | null;
  client: string | null;
  poblacioDesti: string | null;
  tarifa: string | null;
  transportista: string | null;
  estat: string;
  dataComanda: string;
  dataExpedicio: string | null;
  dataLliurament: string | null;
  bultos: number | null;
  /**
   * Punt 61: quantes de les caixes de `bultos` són petites (la resta, grans).
   * `null` = no se sap el tipus (comandes anteriors al punt 61).
   */
  caixesPetites: number | null;
  linies: number;
  totalKg: string;
  totalEur: string;
  /**
   * BREAKING: antes era el texto de `comanda.obsProduccio`
   * (`string | null`); ahora es un booleano ("¿hay algo que ver?", para el
   * checkbox del panel) que sale `true` si la cabecera tiene contenido O
   * alguna línea activa (no esborrada) tiene `obsProduccio` propio — antes
   * una observación cargada sólo en una línea era invisible acá.
   */
  obsProduccio: boolean;
  /**
   * Sin cambios: sigue siendo el texto de `comanda.obsLliurament`.
   * `comanda_linia` no tiene una columna `obsLliurament` a nivel de línea —
   * no hay nada más que revisar acá.
   */
  obsLliurament: string | null;
  /** Mismo criterio que ComandaResumApi — resumen liviano, no el detalle completo. */
  totalIncidencies: number;
  tipusIncidencia: string | null;
}

export interface PanellOficinaApi {
  totals: TotalsPanellOficinaApi;
  dades: FilaPanellOficinaApi[];
  paginacio: Paginacio;
}

// ── 4.7 · Panell Obrador ─────────────────────────────────────────────────

export interface TotalsPanellObradorApi {
  linies: number;
  /** Línies amb `treballatA` (tasca 26, 01/10/2026). */
  liniesFetes: number;
  liniesPendents: number;
  /** BREAKING: pasó de `number` a `string`, mismo motivo/criterio que `totalKg` (SUM de NUMERIC(10,2), ver ComandaLiniaApi.unitatsDemanades). */
  totalUnitats: string;
  totalKg: string;
}

/**
 * Confirmado con el cliente: Obrador muestra líneas de pedido INDIVIDUALES,
 * sin agrupar por producto —
 * reemplaza la forma agregada anterior. `TotalsPanellObradorApi` no
 * cambia: linies/totalUnitats/totalKg siguen siendo válidos sobre líneas
 * individuales.
 */
export interface FilaPanellObradorApi {
  liniaId: number;
  comandaId: number;
  producte: { id: number; codi: string | null; descripcio: string };
  /** `producte.agrupacio_produccio` (01/10/2026); `null` si el producte no en té. */
  agrupacioProduccio: string | null;
  categoria: string | null;
  format: string | null;
  envasat: string | null;
  client: string | null;
  dataProduccio: string | null;
  /** BREAKING: pasó de `number` a `string` (`comanda_linia.unitats_demanades`, ver ComandaLiniaApi.unitatsDemanades). */
  unitats: string;
  kg: string;
  obsProduccio: string | null;
  /** Ver TreballLiniaRespostaApi. `null` si nadie marcó la línea como trabajada (o se desmarcó). */
  treballatA: string | null;
  treballatPer: ReferenciaApi | null;
}

/**
 * Tasca 29 (03/10/2026): una fila per producte a `GET /panells/obrador/acumulat`,
 * amb la suma de les línies que compleixen els filtres (els mateixos de
 * `GET /panells/obrador`). El detall es demana a `GET /panells/obrador`
 * amb `producteId`.
 */
export interface FilaPanellObradorAcumulatApi {
  producte: { id: number; codi: string | null; descripcio: string };
  agrupacioProduccio: string | null;
  /** SUM de `unitats_demanades`, NUMERIC(10,2) com a string. */
  unitats: string;
  /** SUM de `pes_calculat_kg`, NUMERIC(14,3) com a string. */
  kg: string;
  linies: number;
  liniesFetes: number;
}

export interface PanellObradorAcumulatApi {
  totals: TotalsPanellObradorApi;
  /** Sense paginar: com a molt, una fila per article del catàleg. */
  dades: FilaPanellObradorAcumulatApi[];
}

export interface PanellObradorApi {
  totals: TotalsPanellObradorApi;
  dades: FilaPanellObradorApi[];
  paginacio: Paginacio;
}

// ── 4.8 · Panell Empaquetat ──────────────────────────────────────────────

export interface TotalsPanellEmpaquetatApi {
  linies: number;
  /** BREAKING: pasó de `number` a `string`, mismo motivo/criterio que `kgDemanats` (SUM de NUMERIC(10,2), ver ComandaLiniaApi.unitatsDemanades). */
  unitatsDemanades: string;
  /** BREAKING: mismo cambio que unitatsDemanades. */
  unitatsLliurades: string;
  kgDemanats: string;
  kgLliurats: string;
  liniesConfirmades: number;
  liniesPendents: number;
}

export interface FilaPanellEmpaquetatApi {
  liniaId: number;
  comandaId: number;
  num: string;
  /** Tasca 53 (ver `ComandaResumApi.numWoo`). */
  numWoo: string | null;
  dataExpedicio: string | null;
  dataLliurament: string | null;
  transportista: string | null;
  client: string | null;
  /**
   * Id públic del client (`null` = comanda sense client). Per agrupar les
   * línies per client al PDF del Panell de Compres (25/11/2026).
   */
  clientId: number | null;
  /** Nombre de la categoría del artículo; `null` si no tiene (petición de Ari, 29/09/2026). */
  categoria: string | null;
  codi: string | null;
  producte: string;
  /** BREAKING: pasó de `number` a `string` (ver ComandaLiniaApi.unitatsDemanades). */
  unitatsDemanades: string;
  kgDemanats: string;
  /** BREAKING: mismo cambio que unitatsDemanades. */
  unitatsLliurades: string;
  kgLliurats: string;
  confirmatA: string | null;
  confirmatPer: string | null;
  /** Tasca 7 (01/10/2026): observació d'empaquetat de la línia. */
  obsEmpaquetat: string | null;
  /** Tasca 57: `false` = surt d'estoc, no es produeix (però s'envia). */
  produir: boolean;
}

export interface PanellEmpaquetatApi {
  totals: TotalsPanellEmpaquetatApi;
  dades: FilaPanellEmpaquetatApi[];
  paginacio: Paginacio;
}

// ── 4.8 bis · Panell de Compres (tasca 41) ───────────────────────────────

/** Els mateixos totals que Empaquetat, més quants clients i comandes hi ha. */
export interface TotalsPanellCompresApi extends TotalsPanellEmpaquetatApi {
  clients: number;
  comandes: number;
}

/**
 * Una fila per client a `GET /panells/compres`, amb la suma de les seves
 * línies que compleixen els filtres (els mateixos de `GET /panells/empaquetat`).
 * El detall es demana a `GET /panells/empaquetat` amb `clientId` (o
 * `senseClient=si` quan `client` és `null`).
 */
export interface FilaPanellCompresApi {
  /** `null` = comandes sense client assignat (un sol grup). */
  client: { id: number; codi: string | null; nom: string | null } | null;
  comandes: number;
  linies: number;
  liniesConfirmades: number;
  /** SUM de NUMERIC(10,2) com a string. */
  unitatsDemanades: string;
  unitatsLliurades: string;
  /** SUM de NUMERIC(14,3) com a string. */
  kgDemanats: string;
  kgLliurats: string;
}

export interface PanellCompresApi {
  totals: TotalsPanellCompresApi;
  dades: FilaPanellCompresApi[];
  /** Paginat per clients (`total` = nombre de clients). */
  paginacio: Paginacio;
}

// ── 4.9 · Panell Producció ────────────────────────────────────────────────

/**
 * Una fila por producto con demanda en el rango filtrado. Las tres
 * fórmulas (KG, PAQ, MAGRE) conviven en la misma tabla — por eso varios
 * campos son excluyentes entre sí según `agrupacioRendiment`, ver
 * docs/contrato-api.md ("Panell Producció") para los ejemplos numéricos
 * verificados contra el prototipo:
 * - `agrupacioRendiment: "KG"` → sólo `kgAElaborar` (paqPedido null).
 * - `agrupacioRendiment: "PAQ"` → sólo `paqPedido` (kgAElaborar null).
 * - `agrupacioRendiment: "MAGRE"` → `rendiment`/`diferencia` van al total
 *   global de `PanellProduccioApi.totals`, no por línea (ambos null acá).
 *
 * BREAKING: ya no trae `producte` — cada fila es una AGRUPACIÓN
 * de producción, que puede tener varios artículos asociados; mostrar sólo
 * uno (el de `id` más chico, elegido de forma determinística) confundía
 * más de lo que ayudaba con datos reales. El filtro `?producte=` de
 * `GET /panells/produccio` sigue existiendo —
 * esto sólo afecta la RESPUESTA, no la capacidad de filtrar por artículo.
 */
export interface PanellProduccioFilaApi {
  agrupacioRendiment: string;
  categoria: string;
  agrupacioProduccio: string;
  /**
   * Null cuando la agrupación es KG o MAGRE (no aplica). Punt 69: en
   * UNIDADES, no en paquetes — paquetes pedidos × `unitatsPerPaquet` de
   * Rendiments Porcs (1 si la agrupación no tiene rendimiento). El nombre
   * del campo se mantiene por compatibilidad.
   */
  paqPedido: string | null;
  /** Null cuando la agrupación es PAQ. */
  kgAElaborar: string | null;
  /** Null en filas MAGRE (van al total global, no por línea). */
  rendiment: string | null;
  /** Mismo criterio que rendiment. */
  diferencia: string | null;
}

export interface PanellProduccioApi {
  totals: {
    totalKgAElaborar: string;
    totalKgMagro: string;
    diferencia: string;
    /**
     * Punt 67: magro que dan los cerdos, una entrada por agrupación de
     * producción con rendimiento de tipo MAGRE en Rendiments Porcs
     * (`unitatsPerPorc × kgPerUnitat × nombrePorcs`), por orden alfabético.
     * `totalKgMagro` es la suma. No depende de las fechas ni de los demás
     * filtros; vacío si no hay ningún rendimiento de magro.
     */
    rendimentMagre: { agrupacioProduccio: string; kg: string }[];
    /**
     * Sumatorio de líneas de la categoria CANALS, totalmente independiente
     * del resto de esta tabla y de sus totales:
     * CANALS tiene `elaborat_porc = false` a propósito, por eso nunca
     * aparece en `dades` ni afecta ninguno de los campos de arriba. Sólo
     * responde al mismo filtro de fecha (`dataDes`/`dataFins`) del resto del
     * endpoint — ni `agrupacioRendiment` ni `producte` ni `categoriaId` de
     * la tabla principal lo afectan. "0" (nunca `null`) cuando no hay
     * líneas que matcheen, mismo criterio que el resto de `totals`.
     */
    canals: {
      unitats: string;
      kg: string;
    };
    /**
     * Tasca 36 (03/10/2026): mateix càlcul que `canals`, però de la
     * categoria "MITJES CANALS" (les mitges canals ja no se sumen amb les
     * senceres). "0" si la categoria no existeix o no té línies.
     */
    mitgesCanals: {
      unitats: string;
      kg: string;
    };
  };
  dades: PanellProduccioFilaApi[];
  paginacio: Paginacio;
}

/** Punt 70: màxim de porcs que es poden desar en una setmana. */
export const MAX_PORCS_SETMANA = 9999;

/** Punt 70: porcs que s'ha decidit fer una setmana (una fila per setmana). */
export interface PorcsSetmanaApi {
  /** Dilluns de la setmana, "AAAA-MM-DD". És l'identificador. */
  setmana: string;
  porcs: number;
  /** Nom de qui ho va desar per última vegada. */
  desatPer: string | null;
  desatEl: string;
}

/** Cos de `PUT /porcs-setmana/:setmana`. */
export interface PorcsSetmanaEntradaApi {
  porcs: number;
  /** El valor desat que veia l'usuari; `null` si no n'hi havia cap. */
  porcsActuals: number | null;
}

// ── 6 · Usuaris i rols ────────────────────────────────────────────────────

/**
 * Un rol define qué módulos de la aplicación puede ver el usuario — no
 * restringe acciones dentro de un módulo (ver ADR-021: ningún endpoint de
 * negocio bloquea por rol todavía; `modulsPermesos` es lo que el
 * FRONTEND usa para decidir qué mostrar en el menú).
 */
export interface RolApi {
  id: number;
  nom: string;
  /** Claves de módulo, ej. ["categories", "catalog", "tarifes", "clients", "comandes", "panells", "produccio", "usuaris"]. */
  modulsPermesos: string[];
}

export interface RolEntradaApi {
  nom: string;
  modulsPermesos: string[];
}

export interface UsuariApi {
  id: number;
  /** uid de Firebase Auth — vínculo con el token, ver ADR-021. */
  firebaseUid: string;
  nom: string;
  email: string;
  /**
   * `modulsPermesos` viaja acá (no sólo en RolApi) porque GET /jo es lo
   * primero que llama el frontend al iniciar sesión, y necesita saber
   * qué mostrar sin una segunda llamada a GET /rols/:id.
   */
  rol: { id: number; nom: string; modulsPermesos: string[] };
  actiu: boolean;
}

export interface UsuariEntradaApi {
  firebaseUid: string;
  nom: string;
  email: string;
  rolId: number;
  actiu?: boolean;
}

/**
 * `POST /usuaris` — alta manual por un Administrador. A
 * diferencia de `UsuariEntradaApi`, no lleva `firebaseUid`: lo genera el
 * backend al crear el usuario en Firebase, no lo elige quien da de alta.
 */
export interface UsuariCreacioApi {
  nom: string;
  email: string;
  rolId: number;
}

/**
 * Respuesta de `POST /usuaris`. El backend no envía ningún email — genera
 * `linkEstabliment` (Firebase `generatePasswordResetLink`, de un solo uso)
 * y lo devuelve para que el Administrador se lo comparta a mano por el
 * canal que use (WhatsApp, email personal...).
 */
export interface UsuariCreatRespostaApi {
  usuari: UsuariApi;
  linkEstabliment: string;
}

/**
 * Punt 61: camp `caixes` de `PATCH /comandes/:id`. `'auto'` = tornar al càlcul
 * automàtic; un objecte = corregides a mà (deixen de recalcular-se).
 */
export type CaixesEdicioApi = 'auto' | { grans: number; petites: number };

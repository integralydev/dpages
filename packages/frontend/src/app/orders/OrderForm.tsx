'use client';

import { calcularCaixes, calcularDatesPerDefecte } from '@dpages/shared';
import { ChevronDown, ChevronUp, GripVertical, Plus } from 'lucide-react';
import {
  forwardRef,
  Fragment,
  useEffect,
  useImperativeHandle,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import { AsyncCombobox, type ComboboxOption } from '@/components/ui/AsyncCombobox';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataCard } from '@/components/ui/DataCard';
import { DecimalInput } from '@/components/ui/DecimalInput';
import { IconButton } from '@/components/ui/IconButton';
import { SimpleDropdown } from '@/components/ui/SimpleDropdown';
import { TextField } from '@/components/ui/TextField';
import type { OrderFormValues, OrderLineChanges } from '@/hooks/useOrders';
import { useProveidors } from '@/hooks/useProveidors';
import {
  api,
  type ClientApi,
  type ComandaDetallApi,
  type ComandaLiniaApi,
  type FilaMatriuTarifesApi,
  type LiniaCreacioApi,
  type LiniaEdicioApi,
  type OrigenComandaApi,
  type ProducteApi,
  type ProveidorApi,
  type RespostaPaginada,
  type TarifaResumApi,
  type TransportistaApi,
} from '@/lib/api';
import { ESTAT_LABELS } from '@/lib/comandaEstat';
import { formatDecimal, formatNombre, parseDecimalInput } from '@/lib/decimals';
import { calculateOrderedWeightKg } from '@/lib/orderCalculations';
import { MAX_LOCAL_COMBOBOX_RESULTS, matchesProductQuery } from '@/lib/productSearch';
import { ProveidorLiniaSelect } from './ProveidorLiniaSelect';

const NO_CLIENT = 'Selecciona client...';
const NO_TARIFF = 'Sense tarifa';
const NO_CARRIER = 'Selecciona transportista...';
const NO_PRODUCT = 'Selecciona producte...';
const NO_ORIGIN = 'Selecciona origen...';

// Avís preventiu de preu (ver resolvePriceRisk) — quan hi ha tarifa vigent i
// cal confirmar-ho contra GET /tarifes/matriu, no es dispara una crida per
// cada tecla en triar producte/tarifa; s'espera aquest marge des de l'últim
// canvi rellevant.
const TARIFF_COVERAGE_DEBOUNCE_MS = 300;

// Un pedido puede cargarse/reasignarse manualmente a cualquiera de estos 3
// canales (whatsapp/telefon/correu, ver origen_comanda) — tanto al crear
// uno nuevo como al reasignar el origen de uno existente. "manual" es un
// valor histórico. "woocommerce" queda bloqueado en los dos sentidos (tarea
// 11, 01/10/2026): no se elige a mano y el origen de un pedido de
// WooCommerce no se puede cambiar (ver `origenBloquejat`). Mismo criterio que
// CODIS_ORIGEN_EDITABLES en el backend (comandes.ts).
const CODIS_ORIGEN_ELEGIBLES = ['whatsapp', 'telefon', 'correu'];

// amb_incidencia queda FORA d'aquesta llista a propòsit (decisió de UX
// confirmada): el selector de capçalera només serveix per triar
// lliurement entre els 3 estats que no exigeixen motiu. L'única via cap a
// amb_incidencia és el botó "Marcar com a incidència" (pantalla pare), que
// sí demana `detall`. Si la comanda ja estava amb_incidencia en carregar
// el formulari, es reafegeix dinàmicament a les opcions (ver estatOptions
// més avall) només perquè el <select> mostri l'estat real — mai perquè es
// pugui triar cap a ella des d'acá.
// cancellada (petició d'Ari, 29/09/2026) sí és triable aquí: no demana
// motiu, i treu la comanda de tots els panells.
// esborrany (tasca 33): també triable; en passar-la a oberta entra a
// Obrador i Empaquetat.
const ESTAT_OPTIONS_SELECCIONABLES: string[] = [
  'esborrany',
  'oberta',
  'en_proces',
  'tancada',
  'cancellada',
];

function clientLabel(client: ClientApi) {
  return `${client.codi ?? client.id} · ${client.nom ?? ''}`;
}

function tariffLabel(tariff: TarifaResumApi) {
  return `${tariff.codi ?? tariff.id} · ${tariff.nom}`;
}

// Només el nom (petició del client, 02/10/2026): el codi no aporta res a
// l'hora de triar transportista.
function carrierLabel(carrier: TransportistaApi) {
  return carrier.nom;
}

function productLabel(product: ProducteApi) {
  return `${product.codi ?? product.id} · ${product.descripcio}`;
}

// GET /clients?cerca= es substring case-insensitive real (confirmat amb
// curl real) — a diferència de GET /productes?cerca=, que fa coincidència
// EXACTA a propòsit (regla 3.1: "lomo" no ha de portar "cabeza de lomo").
// Per això Client usa mode servidor (AsyncCombobox pegant a l'API) i
// Producte usa mode local (filtrant l'array `products` ja carregat).
async function loadClientOptions(query: string): Promise<ComboboxOption[]> {
  const resposta = await api.get<RespostaPaginada<ClientApi>>('/clients', {
    cerca: query,
    mida: 8,
  });
  return resposta.dades.map((client) => ({ id: client.id, label: clientLabel(client) }));
}

function loadLocalProductOptions(products: ProducteApi[]) {
  return (query: string): Promise<ComboboxOption[]> =>
    Promise.resolve(
      products
        .filter((product) => matchesProductQuery(product, query))
        .slice(0, MAX_LOCAL_COMBOBOX_RESULTS)
        .map((product) => ({ id: product.id, label: productLabel(product) })),
    );
}

type LineDraft = ComandaLiniaApi;

let tempLineId = -1;

/** `dataProduccio`: la de capçalera (tasca 15), ja amb hora, o null. */
function createEmptyLine(ordinal: number, dataProduccio: string | null): LineDraft {
  return {
    id: tempLineId--,
    ordinal,
    producte: null,
    // Punt 55: s'omple amb el preferit en triar l'article (applyProduct).
    proveidor: null,
    categoria: null,
    format: null,
    envasat: null,
    unitatsDemanades: '0',
    // "0" pla, no "0.000": mateix criteri que unitatsDemanades — evita que
    // el cursor caigui enmig dels decimals en fer clic. Només afecta el
    // default d'una línia nova "a mida" (kgEditable=true) — un producte amb
    // pes de fitxa el
    // sobreescriu de seguida amb el pes real calculat (ver applyProduct).
    kgDemanats: '0',
    kgEditable: true,
    unitatsLliurades: '0',
    kgLliurats: '0.000',
    confirmatA: null,
    // El backend calcula preuUnitari/totalLinia al crear la línia
    // (resolverPreuLinia: cascada tarifa→preu base→incidència) — nunca se
    // precalculan acá, quedan en "0.00" hasta que la respuesta real del
    // backend los complete.
    preuUnitari: '0.00',
    totalLinia: '0.00',
    dataProduccio,
    obsProduccio: '',
    obsEmpaquetat: '',
    produir: true,
    esborrat: false,
  };
}

/**
 * Tasca 57 (17/11/2026): si la línia s'ha de produir. Per defecte sí; es
 * desmarca quan el producte surt d'estoc (no es fabrica, però s'envia).
 * Desmarcada, la línia no surt als panells d'Obrador ni de Producció.
 */
function ProduirCheckbox({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (produir: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-gray-700">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 rounded border-gray-300 text-ink disabled:cursor-not-allowed"
      />
      Es produeix
      {!checked && (
        <span className="text-xs text-gray-500">
          (surt d&apos;estoc: no apareix a Obrador ni a Producció)
        </span>
      )}
    </label>
  );
}

/**
 * Línia nova → shape de POST /comandes (alta completa) i POST
 * /comandes/:comandaId/linies (afegir línia a una comanda ja creada) —
 * mateix `LiniaCreacioApi` als dos casos. `dataProduccio`: abans no
 * existia aquest camp al body de creació, així que el valor que l'usuari
 * carregava a la línia es perdia en silenci en comptes de guardar-se.
 */
function toLiniaCreacio(line: LineDraft): LiniaCreacioApi {
  return {
    producteId: line.producte!.id,
    // LineDraft.unitatsDemanades és string (NUMERIC(10,2) al GET), però el
    // body de POST/PATCH segueix esperant un JS number.
    unitatsDemanades: Number(line.unitatsDemanades),
    kgDemanats: line.kgEditable ? line.kgDemanats : undefined,
    // Punt 55: explícit (el preferit ja l'ha posat applyProduct); null = cap.
    proveidorId: line.proveidor?.id ?? null,
    // Issue #21 — LiniaCreacioApi.dataProduccio torna a admetre null: ja no
    // hi ha cap bloqueig de submit que en garanteixi la presència.
    dataProduccio: line.dataProduccio,
    // Fix (pèrdua de dades real): abans aquest camp no viatjava acá —
    // LiniaCreacioApi no el declarava — i es perdia en silenci en crear un
    // pedido nou o afegir una línia a un ja existent (toLiniaEdicio, més
    // avall, ja l'incloïa des d'abans). Mateix criteri que obsEmpaquetat.
    obsProduccio: line.obsProduccio || null,
    // Tasca 7: observació d'empaquetat de la línia.
    obsEmpaquetat: line.obsEmpaquetat || null,
    // Tasca 57.
    produir: line.produir,
  };
}

/** Línia existent → shape de PATCH .../linies/:liniaId — mai inclou producteId ni preuUnitari. */
function toLiniaEdicio(line: LineDraft): LiniaEdicioApi {
  return {
    unitatsDemanades: Number(line.unitatsDemanades),
    kgDemanats: line.kgEditable ? line.kgDemanats : undefined,
    proveidorId: line.proveidor?.id ?? null,
    dataProduccio: line.dataProduccio,
    obsProduccio: line.obsProduccio || null,
    obsEmpaquetat: line.obsEmpaquetat || null,
    produir: line.produir,
  };
}

/**
 * Compara dues dates "YYYY-MM-DD" — buida a qualsevol banda mai viola res
 * (camps opcionals). ESTRICTE a propòsit (`>`, no `>=`): dates IGUALS
 * estan permeses — mateix criteri confirmat al backend
 * (`validarCoherenciaDatesComanda` a comandes.ts), que documenta
 * explícitament aquest cas límit com a resolt (no com un buit).
 */
function isDateAfter(a: string, b: string): boolean {
  return a !== '' && b !== '' && a > b;
}

/** `ComandaLiniaApi.dataProduccio` viatja amb hora ("...T00:00:00Z"); les dates de capçalera no — normalitza abans de comparar. */
function dateOnly(value: string | null): string {
  return value ? value.slice(0, 10) : '';
}

/** Únic default real dels 3 camps de data obligatoris (issue #16) — cap dels dos (dataComanda/dataLliurament) té default al backend, ver docblock de ComandaCreacioApi a @dpages/shared. */
function today(): string {
  // Dia d'avui a Catalunya, no en UTC: entre les 00:00 i les 01:00/02:00
  // l'UTC encara és el dia anterior (i d'aquest dia surten les dates per
  // defecte del punt 38).
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
}

/**
 * Regles 2/3/7 — validació de client per feedback immediat; el backend les
 * aplica també (POST /comandes, PATCH /comandes/:id i els dos endpoints de
 * línia) com a última paraula, per si aquest formulari deixa passar algun
 * cas (ver `extractComandaErrorMessage` a useOrders.ts).
 *
 * Tasca 15 (01/10/2026): `dataProduccio` de capçalera torna a ser un camp
 * propi (abans anava fusionada amb `dataComanda`), així que tornen les
 * regles 1 i 2 del backend que la fan servir. A més, no pot ser anterior a
 * la Data comanda (només aquí, al formulari: és el que garantia la fusió).
 */
function validateHeaderDates(
  dataComanda: string,
  dataLliurament: string,
  dataExpedicio: string,
  dataProduccio: string,
): { dataComanda?: string; dataExpedicio?: string; dataProduccio?: string } {
  const errors: { dataComanda?: string; dataExpedicio?: string; dataProduccio?: string } = {};
  // Regla 7 (issue #16, ja implementada al backend) — dataComanda no pot
  // ser posterior a dataLliurament.
  if (isDateAfter(dataComanda, dataLliurament)) {
    errors.dataComanda = 'Aquesta data no pot ser posterior a la Data de lliurament.';
  }
  // Regles 1 i 2 del backend + mínim de Data comanda.
  if (isDateAfter(dataComanda, dataProduccio)) {
    errors.dataProduccio = 'Aquesta data no pot ser anterior a la Data de comanda.';
  } else if (isDateAfter(dataProduccio, dataLliurament)) {
    errors.dataProduccio = 'Aquesta data no pot ser posterior a la Data de lliurament.';
  } else if (isDateAfter(dataProduccio, dataExpedicio)) {
    errors.dataProduccio = "Aquesta data no pot ser posterior a la Data d'expedició.";
  }
  if (isDateAfter(dataComanda, dataExpedicio)) {
    errors.dataExpedicio = 'Aquesta data no pot ser anterior a la Data de comanda.';
  } else if (isDateAfter(dataExpedicio, dataLliurament)) {
    errors.dataExpedicio = 'Aquesta data no pot ser posterior a la Data de lliurament.';
  }
  return errors;
}

/**
 * Regles 4-6 — la data de producció d'una línia contra les dates de
 * capçalera ja vigents. Regla 4: no anterior a la data de producció de
 * capçalera (tasca 15); si no n'hi ha, no anterior a la Data comanda.
 */
function validateLineDate(
  lineDataProduccio: string | null,
  headerDataComanda: string,
  headerDataLliurament: string,
  headerDataExpedicio: string,
  headerDataProduccio: string,
): string | undefined {
  const lineDate = dateOnly(lineDataProduccio);
  if (lineDate === '') return undefined;
  if (headerDataProduccio !== '' && isDateAfter(headerDataProduccio, lineDate)) {
    return 'Aquesta data no pot ser anterior a la Data de producció de la comanda.';
  }
  if (isDateAfter(headerDataComanda, lineDate)) {
    return 'Aquesta data no pot ser anterior a la Data de comanda.';
  }
  if (isDateAfter(lineDate, headerDataLliurament)) {
    return 'Aquesta data no pot ser posterior a la Data de lliurament.';
  }
  if (isDateAfter(lineDate, headerDataExpedicio)) {
    return "Aquesta data no pot ser posterior a la Data d'expedició.";
  }
  return undefined;
}

function applyProduct(line: LineDraft, product: ProducteApi | undefined): LineDraft {
  if (!product) {
    return {
      ...line,
      producte: null,
      proveidor: null,
      categoria: null,
      format: null,
      envasat: null,
      kgEditable: true,
    };
  }
  const orderedWeight = calculateOrderedWeightKg(Number(line.unitatsDemanades), product);
  return {
    ...line,
    producte: { id: product.id, codi: product.codi, descripcio: product.descripcio },
    // Punt 55: en triar (o canviar) l'article, el seu proveïdor preferit.
    proveidor: product.proveidorDefecte,
    categoria: product.categoria?.nom ?? null,
    format: product.format,
    envasat: product.envasat,
    kgEditable: product.pesKg === null,
    kgDemanats: orderedWeight.isCalculated ? orderedWeight.value.toFixed(3) : line.kgDemanats,
  };
}

/** null = encara no se sap (petició en curs o pendent de debounce). */
type TariffCoverageStatus = 'covered' | 'not-covered';

function tariffCoverageKey(tarifaId: number, producteId: number): string {
  return `${tarifaId}:${producteId}`;
}

/**
 * Avís preventiu (no bloquejant) del cas que es quedarà sense preu
 * resolt — mirall exacte de la cascada real de `resolverPreuLinia`
 * (comandes.ts): (1) preu de la tarifa vigent, (2) si no n'hi ha,
 * `producte.preuVenda`, (3) si tampoc, es registra la incidència però
 * la comanda es desa igualment (decisió de negoci confirmada — ja no
 * bloqueja ni canvia l'estat de la comanda).
 *
 * Dos casos:
 * - Sense tarifa (`tarifaId === null`): certesa local, no cal cap crida —
 *   si `preuVenda` també és null, els dos passos de la cascada fallen sí o
 *   sí (cas original).
 * - Amb tarifa vigent i `preuVenda === null` (l'únic altre cas on el pas 2
 *   no serveix de xarxa de seguretat): abans es callava perquè el
 *   frontend no tenia manera de saber si aquesta tarifa concreta cobreix
 *   el producte. Ara sí es pot saber, consultant GET /tarifes/matriu
 *   (mateixa font que Llistat de Tarifes) — `tariffCoverage` és la cache
 *   ja resolta per l'efecte de OrderForm, `isChecking: true` mentre
 *   encara no hi ha resposta (no s'afirma res mentrestant, ni true ni
 *   false).
 * - Si `preuVenda` NO és null, el pas 2 sempre és una xarxa de seguretat
 *   vàlida encara que la tarifa no cobreixi el producte — mai hi ha risc
 *   cert acá, per això no cal ni consultar la matriu.
 */
function resolvePriceRisk(
  line: LineDraft,
  tarifaId: number | null,
  products: ProducteApi[],
  tariffCoverage: Map<string, TariffCoverageStatus>,
): { risk: boolean; isChecking: boolean } {
  if (line.producte === null) return { risk: false, isChecking: false };
  const product = products.find((p) => p.id === line.producte!.id);
  if (!product) return { risk: false, isChecking: false };

  if (tarifaId === null) {
    return { risk: product.preuVenda === null, isChecking: false };
  }
  if (product.preuVenda !== null) return { risk: false, isChecking: false };

  const status = tariffCoverage.get(tariffCoverageKey(tarifaId, product.id));
  if (status === undefined) return { risk: false, isChecking: true };
  return { risk: status === 'not-covered', isChecking: false };
}

/**
 * Tasca 37 (Ari, 20/10/2026): moure una línia amunt o avall (p. ex. posar
 * un afegit de pollastre amb la resta de pollastre). Botons petits, un
 * sobre l'altre, per no eixamplar la columna d'accions. Només a les
 * targetes (mòbil), on no es pot arrossegar (18/11/2026).
 */
function MoveLineButtons({
  disabled,
  isFirst,
  isLast,
  onMove,
}: {
  disabled: boolean;
  isFirst: boolean;
  isLast: boolean;
  onMove: (direction: -1 | 1) => void;
}) {
  const className =
    'flex h-5 w-7 items-center justify-center rounded text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:text-gray-300 disabled:hover:bg-transparent';
  return (
    <div className="flex shrink-0 flex-col">
      <button
        type="button"
        aria-label="Moure la línia amunt"
        disabled={disabled || isFirst}
        onClick={() => onMove(-1)}
        className={className}
      >
        <ChevronUp className="h-4 w-4" />
      </button>
      <button
        type="button"
        aria-label="Moure la línia avall"
        disabled={disabled || isLast}
        onClick={() => onMove(1)}
        className={className}
      >
        <ChevronDown className="h-4 w-4" />
      </button>
    </div>
  );
}

function LineFormCard({
  line,
  products,
  proveidors,
  tarifaId,
  tariffCoverage,
  disabled,
  onUpdate,
  onRemove,
  moveButtons,
}: {
  line: LineDraft;
  products: ProducteApi[];
  proveidors: ProveidorApi[];
  tarifaId: number | null;
  tariffCoverage: Map<string, TariffCoverageStatus>;
  disabled: boolean;
  onUpdate: (patch: Partial<LineDraft>) => void;
  onRemove: () => void;
  moveButtons: ReactNode;
}) {
  const product = products.find((p) => p.id === line.producte?.id);
  const { risk: priceRisk } = resolvePriceRisk(line, tarifaId, products, tariffCoverage);
  // Línia ja existent (persistida, id>0): PATCH /comandes/:id/linies/:liniaId
  // no accepta producteId — no hi ha manera de comunicar un canvi de
  // producte al backend en una línia ja creada. Es desactiva el selector
  // perquè triar-ne un altre aquí no es guardaria mai en silenci.
  const productLocked = !disabled && line.id > 0;

  return (
    <DataCard>
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <AsyncCombobox
            value={line.producte?.id ?? null}
            displayValue={line.producte ? productLabel(line.producte as ProducteApi) : ''}
            placeholder={NO_PRODUCT}
            disabled={disabled || productLocked}
            debounceMs={0}
            loadOptions={loadLocalProductOptions(products)}
            onChange={(option) => {
              const selected = option ? products.find((p) => p.id === option.id) : undefined;
              onUpdate(applyProduct({ ...line }, selected));
            }}
          />
          {priceRisk && (
            <p className="mt-1.5 text-xs text-amber-700">
              Aquest producte no té preu assignat. La comanda es desarà igualment — caldrà completar
              el preu més endavant.
            </p>
          )}
          <ProveidorLiniaSelect
            value={line.proveidor}
            proveidors={proveidors}
            disabled={disabled}
            onChange={(proveidor) => onUpdate({ proveidor })}
          />
        </div>
        {moveButtons}
        <IconButton
          variant="delete"
          label="Eliminar línia"
          onClick={onRemove}
          disabled={disabled}
          className="shrink-0"
        />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-gray-500">Unitats demanades</span>
          <DecimalInput
            disabled={disabled}
            value={line.unitatsDemanades}
            onChange={(value) => {
              const recalculated = calculateOrderedWeightKg(Number(value), product);
              onUpdate({
                unitatsDemanades: value,
                kgDemanats:
                  !line.kgEditable && recalculated.isCalculated
                    ? recalculated.value.toFixed(3)
                    : line.kgDemanats,
              });
            }}
            className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-right text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-gray-500">Pes demanat (kg)</span>
          {/* kgEditable es el campo autoritativo del backend (contrato §4.5:
              "no lo deduzcas en el frontend") — no se deriva de si ya se
              pudo calcular el peso localmente, que depende de que el
              catálogo haya terminado de cargar. */}
          {!line.kgEditable ? (
            <input
              type="text"
              value={formatDecimal(line.kgDemanats, 3)}
              disabled
              className="w-full rounded-md border border-gray-200 bg-gray-50 px-2 py-1.5 text-right text-sm text-gray-400"
            />
          ) : (
            <DecimalInput
              disabled={disabled}
              value={line.kgDemanats}
              onChange={(value) => onUpdate({ kgDemanats: value })}
              onBlur={() => onUpdate({ kgDemanats: parseDecimalInput(line.kgDemanats, 3) })}
              className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-right text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
            />
          )}
        </label>
      </div>

      <label className="mt-3 flex flex-col gap-1 text-sm">
        <span className="text-xs text-gray-500">Obs. producció</span>
        <textarea
          value={line.obsProduccio ?? ''}
          disabled={disabled}
          onChange={(event) => onUpdate({ obsProduccio: event.target.value })}
          rows={2}
          className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
        />
      </label>
      <label className="mt-3 flex flex-col gap-1 text-sm">
        <span className="text-xs text-gray-500">Obs. empaquetat</span>
        <textarea
          value={line.obsEmpaquetat ?? ''}
          disabled={disabled}
          onChange={(event) => onUpdate({ obsEmpaquetat: event.target.value })}
          rows={2}
          className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
        />
      </label>
      <div className="mt-3">
        <ProduirCheckbox
          checked={line.produir}
          disabled={disabled}
          onChange={(produir) => onUpdate({ produir })}
        />
      </div>
    </DataCard>
  );
}

/** Punt 61: els dos camps de caixes d'una comanda sense càlcul automàtic. */
function caixesInicials({ bultos, caixesPetites }: ComandaDetallApi) {
  // Sense el tipus (comanda anterior al punt 61), els camps queden buits: no
  // es pot saber si eren grans o petites.
  if (bultos == null || caixesPetites == null) return { grans: '', petites: '' };
  return { grans: String(bultos - caixesPetites), petites: String(caixesPetites) };
}

export type OrderFormHandle = {
  submit: () => void;
};

export const OrderForm = forwardRef<
  OrderFormHandle,
  {
    mode: 'create' | 'edit';
    initialData?: ComandaDetallApi;
    isFrozen?: boolean;
    clients: ClientApi[];
    tariffs: TarifaResumApi[];
    carriers: TransportistaApi[];
    products: ProducteApi[];
    origins: OrigenComandaApi[];
    onSave: (values: OrderFormValues, lineChanges: OrderLineChanges) => Promise<void>;
    onDeleteLine?: (liniaId: number) => Promise<void>;
    /**
     * Notifica al pare cada cop que canvia si hi ha dates en conflicte
     * (regles 1-6), perquè pugui deshabilitar el seu propi botó "Desar" —
     * segona capa independent del `return` anticipat dins `submit()`: no
     * depèn de cap timing de `useImperativeHandle`/ref, és un simple
     * booleà d'estat al pare que es recalcula amb cada render d'acá.
     */
    onDateErrorsChange?: (hasErrors: boolean) => void;
    /**
     * Notifica al pare cada cop que canvia si hi ha canvis sense desar
     * (issue #15) — mateix patró que `onDateErrorsChange`: el pare (viu a
     * NavigationGuardContext) necessita aquest booleà per bloquejar
     * beforeunload/navegació interna, però la font de veritat de "què s'ha
     * tocat" viu acá dins, no té sentit duplicar-la al pare.
     */
    onDirtyChange?: (isDirty: boolean) => void;
  }
>(function OrderForm(
  {
    mode,
    initialData,
    isFrozen = false,
    clients,
    tariffs,
    carriers,
    products,
    origins,
    onSave,
    onDeleteLine,
    onDateErrorsChange,
    onDirtyChange,
  },
  ref,
) {
  // Punt 55: proveïdors per al select de cada línia.
  const { data: proveidors } = useProveidors();
  const [estat, setEstat] = useState<string>(initialData?.estat ?? 'oberta');
  // Creació: cap valor triat encara (null). Edició: arrenca amb l'origen
  // actual del pedido — pot ser "manual" (valor històric, no elegible per
  // triar, ver CODIS_ORIGEN_ELEGIBLES), que igualment s'ha de poder MOSTRAR
  // correctament fins que l'usuari el canviï a mà.
  const [origenCodi, setOrigenCodi] = useState<string | null>(
    mode === 'edit' ? (initialData?.origen ?? null) : null,
  );
  // Mateix patró que tariffTouched/poblacioTouched: `editOrder` (useOrders.ts)
  // només inclou `origen` al PATCH quan l'usuari l'ha triat de veritat —
  // reenviar per defecte l'origen actual d'un pedido en "manual" (l'únic
  // codi que segueix sense poder-se triar) el rebutjaria el backend (400),
  // encara que ningú volgués canviar-lo.
  const [origenTouched, setOrigenTouched] = useState(false);
  const [clientId, setClientId] = useState<number | null>(initialData?.client?.id ?? null);
  const [poblacioDesti, setPoblacioDesti] = useState(initialData?.poblacioDesti ?? '');
  const [tarifaId, setTarifaId] = useState<number | null>(initialData?.tarifa?.id ?? null);
  const [tariffTouched, setTariffTouched] = useState(false);
  // Mateix patró que tariffTouched: un cop l'usuari edita "Població de
  // destí" a mà, cap canvi de client posterior el torna a pisar en aquesta
  // sessió del formulari.
  const [poblacioTouched, setPoblacioTouched] = useState(false);
  const [transportistaId, setTransportistaId] = useState<number | null>(
    initialData?.transportista?.id ?? null,
  );
  // Issue #16 — nova, OBLIGATÒRIA (columna real comanda.dataComanda, NOT
  // NULL). `initialData?.dataComanda` sempre ve informada en mode edició
  // (el tipus ComandaDetallApi.dataComanda ja no és nullable) — el `?? today()`
  // només s'activa en mode creació.
  //
  const [dataComanda, setDataComanda] = useState(initialData?.dataComanda?.slice(0, 10) ?? today());
  // Punt 38 (17/11/2026): en creació, producció i expedició surten
  // precarregades segons la Data comanda (dilluns següent — o aquell
  // mateix dilluns — i el dimarts següent, ver calcularDatesPerDefecte).
  // Es recalculen si canvia la Data comanda, fins que l'usuari toca a mà
  // cadascuna d'elles; en edició no hi ha cap valor per defecte.
  const datesInicials = mode === 'create' ? calcularDatesPerDefecte(dataComanda) : null;
  const [produccioManual, setProduccioManual] = useState(mode !== 'create');
  const [expedicioManual, setExpedicioManual] = useState(mode !== 'create');
  // Tasca 15 (01/10/2026): data de producció de CAPÇALERA, camp propi
  // (abans fusionada amb dataComanda). Fa de valor per defecte de les
  // línies (ver addLine i handleHeaderProductionDateChange) i de mínim de
  // les seves dates. En creació, valor per defecte del punt 38.
  const [dataProduccio, setDataProduccio] = useState(
    initialData?.dataProduccio?.slice(0, 10) ?? datesInicials?.dataProduccio ?? '',
  );
  // Issue #16 — passa a OBLIGATÒRIA només en creació (POST /comandes la
  // rebutja buida); en edició segueix sent nullable de veritat a la base
  // (PATCH la deixa buidar).
  //
  // Sense default d'"avui" (correcció posterior): la migració 0019 i
  // docs/contrato-api.md atribuïen aquest default a una confirmació de
  // negoci que en realitat no es va donar per a aquest camp concret (la
  // documentació es corregeix per separat) — mateix criteri que ja
  // fan servir dataExpedicio i el dataProduccio de cada línia: obligatori,
  // sense cap valor precarregat, l'usuari sempre l'omple a mà.
  const [dataLliurament, setDataLliurament] = useState(
    initialData?.dataLliurament?.slice(0, 10) ?? '',
  );
  const [dataExpedicio, setDataExpedicio] = useState(
    initialData?.dataExpedicio?.slice(0, 10) ?? datesInicials?.dataExpedicio ?? '',
  );
  // Punt 61: caixes grans i petites, calculades soles amb els kg demanats
  // fins que algú les corregeix a mà (o la comanda és anterior a aquest
  // canvi). `caixesManuals` guarda el text dels dos camps; `null` = automàtic.
  const [caixesManuals, setCaixesManuals] = useState<{ grans: string; petites: string } | null>(
    initialData && !initialData.caixesAuto ? caixesInicials(initialData) : null,
  );
  const [caixesTouched, setCaixesTouched] = useState(false);
  const [adrecaLliurament, setAdrecaLliurament] = useState(initialData?.adrecaLliurament ?? '');
  const [obsProduccio, setObsProduccio] = useState(initialData?.obsProduccio ?? '');
  const [obsLliurament, setObsLliurament] = useState(initialData?.obsLliurament ?? '');
  // Tasca 53: «Núm. comanda WooCommerce» (a les de la web, per defecte el
  // número de la web; editable).
  const [numWoo, setNumWoo] = useState(initialData?.numWoo ?? '');
  const [lines, setLines] = useState<LineDraft[]>(initialData?.linies ?? []);
  // Qué líneas tiene "tocadas" el usuario en esta sesión de edición — se
  // marca EXPLÍCITAMENTE en el momento de la acción (updateLine/afegir
  // línia), nunca se infiere comparando valores más tarde. Evita cualquier
  // falso positivo por comparación de tipo/formato: si el id no está acá,
  // el usuario no tocó esa línea, punto.
  const [dirtyLineIds, setDirtyLineIds] = useState<Set<number>>(new Set());
  // Tasca 37: l'usuari ha mogut alguna línia en aquesta sessió (mateix
  // criteri que dirtyLineIds: es marca a l'acció, no comparant després).
  const [lineOrderTouched, setLineOrderTouched] = useState(false);
  // Mateix criteri que dirtyLineIds: es marca EXPLÍCITAMENT a l'acció de
  // l'usuari (cada onChange de capçalera), mai comparant valors contra
  // initialData més tard — evita falsos positius de tipus/format.
  const [headerTouched, setHeaderTouched] = useState(false);
  // Cache de "aquesta tarifa cobreix aquest producte?" (avís preventiu de
  // preu, ver resolvePriceRisk) — clau `${tarifaId}:${producteId}`, mai
  // s'esborra durant la sessió del formulari: si l'usuari torna a una
  // combinació ja consultada (per exemple, canvia de tarifa i torna a la
  // d'abans), es reaprofita sense repetir la crida a GET /tarifes/matriu.
  const [tariffCoverage, setTariffCoverage] = useState<Map<string, TariffCoverageStatus>>(
    new Map(),
  );
  const [error, setError] = useState<string | null>(null);
  const [lineToDelete, setLineToDelete] = useState<LineDraft | null>(null);
  const [lineDeleteError, setLineDeleteError] = useState<string | null>(null);
  const [isDeletingLine, setIsDeletingLine] = useState(false);

  function handleClientChange(id: number | null) {
    setHeaderTouched(true);
    setClientId(id);
    const client = clients.find((item) => item.id === id);
    if (!tariffTouched) {
      setTarifaId(client?.tarifa?.id ?? null);
    }
    // La fitxa del client pot no tenir població informada — en aquest cas
    // es deixa buit, mai undefined/error.
    if (!poblacioTouched) {
      setPoblacioDesti(client?.poblacio ?? '');
    }
  }

  function updateLine(id: number, patch: Partial<LineDraft>) {
    setLines((current) => current.map((line) => (line.id === id ? { ...line, ...patch } : line)));
    setDirtyLineIds((current) => (current.has(id) ? current : new Set(current).add(id)));
  }

  // Tasca 15: en canviar la data de producció de capçalera, s'actualitzen
  // les línies. Tasca 46: des que la fitxa ja no mostra la data de cada
  // línia, s'actualitzen totes (abans es respectaven les canviades a mà),
  // igual que el canvi massiu de la tasca 44: si no, una data de línia fora
  // de rang bloquejaria el desar sense que es pogués corregir des d'aquí.
  function applyHeaderProductionDate(value: string) {
    setDataProduccio(value);
    for (const line of lines) {
      if (dateOnly(line.dataProduccio) !== value) {
        updateLine(line.id, { dataProduccio: value ? `${value}T00:00:00Z` : null });
      }
    }
  }

  function handleHeaderProductionDateChange(value: string) {
    setHeaderTouched(true);
    setProduccioManual(true);
    applyHeaderProductionDate(value);
  }

  // Punt 38: mentre no s'hagin tocat a mà, producció i expedició segueixen
  // la Data comanda.
  function handleDataComandaChange(value: string) {
    setHeaderTouched(true);
    setDataComanda(value);
    const dates = calcularDatesPerDefecte(value);
    if (!dates) return;
    if (!produccioManual) applyHeaderProductionDate(dates.dataProduccio);
    if (!expedicioManual) setDataExpedicio(dates.dataExpedicio);
  }

  // Tasca 37: la línia nova s'afegeix a dalt de tot, no a baix.
  function addLine() {
    const newLine = createEmptyLine(
      lines.length + 1,
      dataProduccio ? `${dataProduccio}T00:00:00Z` : null,
    );
    setLines((current) => [newLine, ...current]);
    setDirtyLineIds((current) => new Set(current).add(newLine.id));
  }

  function moveLine(id: number, direction: -1 | 1) {
    setLines((current) => {
      const index = current.findIndex((line) => line.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
    setLineOrderTouched(true);
  }

  // Tasca 37 (nota de l'Ari): arrossegar la línia amb el ratolí fins on es
  // vulgui. Tenir alhora fletxes amunt/avall i l'asa confonia (Francesc,
  // 18/11/2026): a la taula (escriptori) només l'asa; a les targetes
  // (mòbil), on el drag and drop natiu d'HTML no funciona amb el dit, només
  // les fletxes.
  // La línia arrossegada ocupa el lloc de la línia on es deixa anar.
  const [draggedLineId, setDraggedLineId] = useState<number | null>(null);
  const [dropTargetId, setDropTargetId] = useState<number | null>(null);

  function moveLineTo(id: number, targetId: number) {
    if (id === targetId) return;
    setLines((current) => {
      const from = current.findIndex((line) => line.id === id);
      const to = current.findIndex((line) => line.id === targetId);
      if (from < 0 || to < 0) return current;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved!);
      return next;
    });
    setLineOrderTouched(true);
  }

  function endDrag() {
    setDraggedLineId(null);
    setDropTargetId(null);
  }

  /** Handlers per a qualsevol element d'una línia on es pugui deixar anar. */
  function dropTargetProps(line: LineDraft) {
    return {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (draggedLineId === null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (dropTargetId !== line.id) setDropTargetId(line.id);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (draggedLineId === null) return;
        event.preventDefault();
        moveLineTo(draggedLineId, line.id);
        endDrag();
      },
    };
  }

  /** Classes de la línia mentre s'arrossega: on aniria i la que es mou. */
  function dragClassName(line: LineDraft) {
    if (draggedLineId === null) return '';
    if (line.id === draggedLineId) return 'opacity-50';
    return line.id === dropTargetId ? 'bg-amber-50' : '';
  }

  /** Tasca 37: l'asa (⋮⋮) per arrossegar la línia; no n'hi ha si no es pot moure. */
  function renderMoveButtons(line: LineDraft) {
    if (isFrozen || lines.length < 2) return null;
    return (
      <span
        draggable
        title="Arrossega per moure la línia"
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          // Firefox no arrenca l'arrossegament sense dades.
          event.dataTransfer.setData('text/plain', String(line.id));
          const linia = event.currentTarget.closest('[data-linia-arrossegable]');
          if (linia instanceof HTMLElement) event.dataTransfer.setDragImage(linia, 16, 16);
          setDraggedLineId(line.id);
        }}
        onDragEnd={endDrag}
        className="flex h-10 w-5 cursor-grab items-center justify-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-700 active:cursor-grabbing"
      >
        <GripVertical className="h-4 w-4" aria-hidden />
        <span className="sr-only">Arrossega per moure la línia</span>
      </span>
    );
  }

  /** Tasca 37: fletxes amunt/avall de les targetes (mòbil). */
  function renderCardMoveButtons(line: LineDraft, index: number) {
    if (lines.length < 2) return null;
    return (
      <MoveLineButtons
        disabled={isFrozen}
        isFirst={index === 0}
        isLast={index === lines.length - 1}
        onMove={(direction) => moveLine(line.id, direction)}
      />
    );
  }

  function removeLine(line: LineDraft) {
    // Línia nova (nunca persistida): sólo se saca del borrador local, no
    // hay nada que borrar en el backend.
    if (mode === 'create' || line.id < 0) {
      setLines((current) => current.filter((item) => item.id !== line.id));
      setDirtyLineIds((current) => {
        if (!current.has(line.id)) return current;
        const next = new Set(current);
        next.delete(line.id);
        return next;
      });
      return;
    }
    // Línia existente en modo edición: DELETE real, con confirmación.
    setLineDeleteError(null);
    setLineToDelete(line);
  }

  async function handleConfirmDeleteLine() {
    if (!lineToDelete || !onDeleteLine) return;
    setIsDeletingLine(true);
    setLineDeleteError(null);
    try {
      await onDeleteLine(lineToDelete.id);
      setLines((current) => current.filter((item) => item.id !== lineToDelete.id));
      setLineToDelete(null);
    } catch (caught) {
      setLineDeleteError(
        caught instanceof Error ? caught.message : "No s'ha pogut eliminar la línia.",
      );
    } finally {
      setIsDeletingLine(false);
    }
  }

  const totalOrderedWeightKg = lines.reduce((sum, line) => sum + Number(line.kgDemanats), 0);

  const caixesCalculades = calcularCaixes(totalOrderedWeightKg);
  const caixesVisibles = caixesManuals ?? {
    grans: caixesCalculades ? String(caixesCalculades.grans) : '',
    petites: caixesCalculades ? String(caixesCalculades.petites) : '',
  };

  const caixesBuides = caixesManuals?.grans === '' && caixesManuals.petites === '';
  const caixesSenseMida =
    initialData !== undefined && !initialData.caixesAuto && initialData.caixesPetites == null;

  function handleCaixesChange(camp: 'grans' | 'petites', value: string) {
    setHeaderTouched(true);
    setCaixesTouched(true);
    setCaixesManuals({ ...caixesVisibles, [camp]: value.replace(/\D/g, '').slice(0, 4) });
  }

  function handleRecalcularCaixes() {
    setHeaderTouched(true);
    setCaixesTouched(true);
    setCaixesManuals(null);
  }

  // Regles 1-6, recalculades sencer cada render contra les 3 dates de
  // capçalera vigents (no comparant només la que s'acaba de tocar) — es
  // reflecteix en temps real als TextField/línies de sota via el prop
  // `error`, i és la MATEIXA constant que consulta submit() més avall
  // (no es recalcula per separat — elimina qualsevol possibilitat de
  // desincronització entre el que es pinta i el que es valida).
  const headerDateErrors = validateHeaderDates(
    dataComanda,
    dataLliurament,
    dataExpedicio,
    dataProduccio,
  );
  const hasLineDateErrors = lines.some(
    (line) =>
      validateLineDate(
        line.dataProduccio,
        dataComanda,
        dataLliurament,
        dataExpedicio,
        dataProduccio,
      ) !== undefined,
  );
  const hasDateErrors = Object.keys(headerDateErrors).length > 0 || hasLineDateErrors;

  // Segona capa, independent del return anticipat dins submit(): avisa al
  // pare perquè pugui deshabilitar el seu propi botó "Desar" mentre hi
  // hagi dates en conflicte — així un click ni arriba a disparar submit().
  useEffect(() => {
    onDateErrorsChange?.(hasDateErrors);
  }, [hasDateErrors, onDateErrorsChange]);

  // isDirty = capçalera tocada O alguna línia tocada/afegida/eliminada
  // (dirtyLineIds) — eliminar una línia existent (mode edit) NO hi compta
  // (és un DELETE real i immediat, ver removeLine, no una part pendent de
  // "Desar" que es pugui perdre en navegar).
  const isDirty = headerTouched || dirtyLineIds.size > 0;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // Avís preventiu de preu (ver resolvePriceRisk) — quan hi ha tarifa
  // vigent i el producte d'una línia no té `preuVenda` de respaldo, l'únic
  // cas amb risc cert que encara falta resoldre és si aquesta tarifa
  // concreta cobreix aquest producte concret. Es resol amb GET
  // /tarifes/matriu?cerca=<codi> (mateix endpoint que Llistat de Tarifes).
  // Des de la tasca 18 `cerca` és "comença per", no exacta: poden venir
  // altres productes amb el mateix principi, per això es busca per
  // producteId dins el resultat i `mida` és el màxim (200), perquè el
  // producte buscat no quedi fora de la pàgina.
  useEffect(() => {
    if (tarifaId === null) return;

    const missing = new Map<string, ProducteApi>();
    for (const line of lines) {
      if (line.producte === null) continue;
      const product = products.find((p) => p.id === line.producte!.id);
      if (!product || product.preuVenda !== null) continue;
      const key = tariffCoverageKey(tarifaId, product.id);
      if (!tariffCoverage.has(key)) missing.set(key, product);
    }
    if (missing.size === 0) return;

    let cancelled = false;
    const timeoutId = setTimeout(() => {
      void Promise.all(
        Array.from(missing.entries()).map(async ([key, product]) => {
          try {
            const resposta = await api.get<{ dades: FilaMatriuTarifesApi[] }>('/tarifes/matriu', {
              cerca: product.codi ?? product.descripcio,
              mida: 200,
            });
            const fila = resposta.dades.find((d) => d.producteId === product.id);
            const preu = fila?.preus[String(tarifaId)] ?? null;
            return [key, preu !== null ? ('covered' as const) : ('not-covered' as const)] as const;
          } catch {
            // Error de xarxa: no s'afirma res (la key queda fora de la
            // cache) — el proper efecte que la detecti com a "missing" la
            // tornarà a intentar, en comptes d'assumir "no coberta".
            return null;
          }
        }),
      ).then((results) => {
        if (cancelled) return;
        setTariffCoverage((current) => {
          const next = new Map(current);
          for (const result of results) if (result) next.set(result[0], result[1]);
          return next;
        });
      });
    }, TARIFF_COVERAGE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [lines, tarifaId, products, tariffCoverage]);

  useImperativeHandle(ref, () => ({
    submit: () => {
      if (!clientId) {
        setError('Cal seleccionar un client.');
        return;
      }

      if (mode === 'create' && !origenCodi) {
        setError('Cal seleccionar un origen.');
        return;
      }

      if (hasDateErrors) {
        setError(
          'Hi ha dates inconsistents al formulari — revisa els missatges marcats en vermell abans de desar.',
        );
        return;
      }

      // Issue #16 — dataComanda és obligatòria sempre (POST i PATCH la
      // rebutgen buida); dataLliurament només ho és en creació (PATCH
      // encara la deixa buidar en comandes existents).
      if (!dataComanda) {
        setError('Cal indicar la Data comanda.');
        return;
      }
      if (mode === 'create' && !dataLliurament) {
        setError('Cal indicar la Data lliurament.');
        return;
      }

      setError(null);

      // Fix urgent (pèrdua de dades real) — abans, aquest mateix filtre es
      // deia `validLines` i descartava en silenci qualsevol línia amb
      // producte triat però unitatsDemanades <= 0 (el default d'una línia
      // nova és "0", n'hi ha prou amb triar el producte i no tocar
      // unitats): la línia desapareixia del guardat sense cap avís —
      // l'usuari creia que s'havia guardat. Una línia amb producte triat és
      // una línia que l'usuari ha tocat de veritat; si li falta alguna
      // cosa, s'ha de bloquejar el guardat amb un missatge, mai descartar-la
      // en silenci. Només les línies COMPLETAMENT buides (producte === null,
      // mai tocades — les files de sobra sense usar) es descarten sense
      // avís, tal com ja passava.
      const touchedLines = lines.filter((line) => line.producte !== null);
      if (touchedLines.some((line) => Number(line.unitatsDemanades) <= 0)) {
        setError('Cal indicar les unitats demanades de cada línia abans de desar.');
        return;
      }

      // Issue #21 — dataProduccio de línia ja no és obligatòria (revertia
      // issue #16): `newLines` es manté (es reutilitza més avall per a
      // `lineChanges.novaLinies`), només es treu el bloqueig de submit.
      const newLines =
        mode === 'create'
          ? touchedLines
          : touchedLines.filter((line) => dirtyLineIds.has(line.id) && line.id < 0);

      // En edición, las línias nuevas/editadas se guardan por su propio
      // endpoint (POST/PATCH .../linies), nunca embebidas en el
      // PATCH de cabecera. En creación siguen viajando dentro de
      // ComandaCreacioApi.linies (embed original), lineChanges queda vacío.
      const lineChanges: OrderLineChanges =
        mode === 'edit'
          ? {
              novaLinies: newLines.map(toLiniaCreacio),
              novaLiniesIds: newLines.map((line) => line.id),
              liniesEditades: touchedLines
                .filter((line) => dirtyLineIds.has(line.id) && line.id > 0)
                .map((line) => ({ liniaId: line.id, patch: toLiniaEdicio(line) })),
              // Tasca 37: les línies noves el backend les afegeix al final,
              // així que si n'hi ha cap (o s'ha mogut alguna) es reenvia
              // l'ordre de pantalla sencer. Fora les files buides sense
              // desar; les ja desades hi van sempre (també una de Woo sense
              // producte resolt), si no el backend rebutjaria la llista.
              ordreLinies:
                lineOrderTouched || newLines.length > 0
                  ? lines
                      .filter((line) => line.id > 0 || newLines.includes(line))
                      .map((line) => line.id)
                  : null,
            }
          : { novaLinies: [], novaLiniesIds: [], liniesEditades: [], ordreLinies: null };

      void onSave(
        {
          clientId,
          // Creació: origenCodi ja validat non-null més amunt. Edició: sólo
          // se manda si el usuario lo tocó de verdad (origenTouched) — si
          // no, `null` (ver JSDoc de OrderFormValues.origen en useOrders.ts:
          // editOrder omite la clave del PATCH en ese caso, en vez de
          // reenviar el valor actual, que el backend rechazaría si hoy es
          // "manual").
          origen: mode === 'create' ? origenCodi : origenTouched ? origenCodi : null,
          tarifaId,
          transportistaId,
          // Issue #16 — sempre non-buida en aquest punt (validat a dalt).
          dataComanda: `${dataComanda}T00:00:00Z`,
          dataProduccio: dataProduccio ? `${dataProduccio}T00:00:00Z` : null,
          dataExpedicio: dataExpedicio ? `${dataExpedicio}T00:00:00Z` : null,
          dataLliurament: dataLliurament ? `${dataLliurament}T00:00:00Z` : null,
          // Els dos camps buidats no volen dir zero caixes: es calculen soles,
          // o no es toca res si és una comanda anterior sense la mida.
          caixes:
            !caixesTouched || (caixesBuides && caixesSenseMida)
              ? null
              : caixesManuals && !caixesBuides
                ? { grans: Number(caixesManuals.grans), petites: Number(caixesManuals.petites) }
                : 'auto',
          obsProduccio: obsProduccio || null,
          obsLliurament: obsLliurament || null,
          numWoo: numWoo.trim() || null,
          poblacioDesti: poblacioDesti || null,
          adrecaLliurament: adrecaLliurament || null,
          estat,
          linies: mode === 'create' ? touchedLines.map(toLiniaCreacio) : [],
        },
        lineChanges,
      );
    },
  }));

  const clientDisplayValue = clientId
    ? ((clients.find((item) => item.id === clientId) &&
        clientLabel(clients.find((item) => item.id === clientId)!)) ??
      '')
    : '';

  const tariffOptions = [NO_TARIFF, ...tariffs.map((item) => tariffLabel(item))];
  const tariffValue = tarifaId
    ? ((tariffs.find((item) => item.id === tarifaId) &&
        tariffLabel(tariffs.find((item) => item.id === tarifaId)!)) ??
      NO_TARIFF)
    : NO_TARIFF;

  const carrierOptions = [
    NO_CARRIER,
    ...carriers.map((item) => carrierLabel(item)).sort((a, b) => a.localeCompare(b, 'ca')),
  ];
  const carrierValue = transportistaId
    ? ((carriers.find((item) => item.id === transportistaId) &&
        carrierLabel(carriers.find((item) => item.id === transportistaId)!)) ??
      NO_CARRIER)
    : NO_CARRIER;

  // Manté visible l'estat real quan ja és amb_incidencia (no forma part de
  // ESTAT_OPTIONS_SELECCIONABLES, ver comentari a dalt) — mai s'hi pot
  // TRIAR cap a ella des d'aquest selector, només es mostra si ja hi és.
  const estatOptions = ESTAT_OPTIONS_SELECCIONABLES.includes(estat)
    ? ESTAT_OPTIONS_SELECCIONABLES
    : [estat, ...ESTAT_OPTIONS_SELECCIONABLES];

  // "manual" (valor històric) mai apareix com a opció triable
  // (CODIS_ORIGEN_ELEGIBLES dalt), ni en creació ni en edició — reassignar
  // l'origen d'un pedido ja creat només pot anar cap a un d'aquests 3.
  // Tasca 11: si el pedido ve de WooCommerce, l'origen es mostra però no es
  // pot canviar.
  const origenBloquejat = mode === 'edit' && initialData?.origen === 'woocommerce';
  const eligibleOrigins = origins.filter((origin) => CODIS_ORIGEN_ELEGIBLES.includes(origin.codi));
  // En creació, "Selecciona origen..." és una opció triable més (cap valor
  // inicial real). En edició NO s'ofereix: el pedido sempre té un origen
  // real ja carregat, no té sentit poder "buidar-lo" triant-la.
  const originOptions =
    mode === 'create'
      ? [NO_ORIGIN, ...eligibleOrigins.map((origin) => origin.nom)]
      : eligibleOrigins.map((origin) => origin.nom);
  // `origenCodi` pot ser "manual" en edició (valor històric real però no
  // elegible) — es resol contra el llistat COMPLET `origins`, no
  // només `eligibleOrigins`, perquè SimpleDropdown el pugui MOSTRAR igual
  // encara que no estigui entre les `options` triables (mateix cuidado que
  // Rendiments Porcs: un value que no està a la llista d'opcions no trenca
  // ni es reseteja sol). Si `origins` encara no ha carregat, cau al propi
  // codi cru en comptes de deixar el camp buit.
  const originValue = origenCodi
    ? (origins.find((origin) => origin.codi === origenCodi)?.nom ?? origenCodi)
    : NO_ORIGIN;

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-xl border border-gray-200 bg-white p-6">
        <h2 className="mb-4 text-base font-bold text-gray-900">Capçalera</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <TextField
            label="Núm. comanda"
            value={mode === 'edit' ? (initialData?.num ?? '') : ''}
            placeholder={mode === 'create' ? '(es generarà en desar)' : undefined}
            disabled
          />
          <AsyncCombobox
            label="Client"
            value={clientId}
            displayValue={clientDisplayValue}
            placeholder={NO_CLIENT}
            disabled={isFrozen}
            loadOptions={loadClientOptions}
            onChange={(option) => handleClientChange(option?.id ?? null)}
          />
          {origenBloquejat ? (
            <TextField label="Origen" value={originValue} disabled />
          ) : (
            <SimpleDropdown
              label="Origen"
              options={originOptions}
              value={originValue}
              onChange={(label) => {
                if (isFrozen) return;
                setHeaderTouched(true);
                if (mode === 'edit') setOrigenTouched(true);
                const origin = eligibleOrigins.find((item) => item.nom === label);
                setOrigenCodi(origin?.codi ?? null);
              }}
            />
          )}
          <SimpleDropdown
            label="Estat"
            options={estatOptions.map((value) => ESTAT_LABELS[value]!)}
            value={ESTAT_LABELS[estat] ?? estat}
            onChange={(label) => {
              if (isFrozen) return;
              setHeaderTouched(true);
              const value = estatOptions.find((option) => ESTAT_LABELS[option] === label);
              if (value) setEstat(value);
            }}
          />

          <SimpleDropdown
            label="Tarifa"
            options={tariffOptions}
            value={tariffValue}
            onChange={(label) => {
              if (isFrozen) return;
              setHeaderTouched(true);
              setTariffTouched(true);
              const tariff = tariffs.find((item) => tariffLabel(item) === label);
              setTarifaId(tariff?.id ?? null);
            }}
          />

          <SimpleDropdown
            label="Transportista"
            options={carrierOptions}
            value={carrierValue}
            onChange={(label) => {
              if (isFrozen) return;
              setHeaderTouched(true);
              const carrier = carriers.find((item) => carrierLabel(item) === label);
              setTransportistaId(carrier?.id ?? null);
            }}
          />
          {/* Issue #16 — Data comanda: columna real comanda.dataComanda
              (NOT NULL), distinta de creat_en (mai exposada a l'API).
              Obligatòria: sense default al backend, es precarrega amb avui
              (ver `today()`), editable abans de desar. */}
          <TextField
            label="Data comanda"
            type="date"
            disabled={isFrozen}
            value={dataComanda}
            onChange={(event) => handleDataComandaChange(event.target.value)}
            error={headerDateErrors.dataComanda}
          />
          {/* Tasca 15: es copia per defecte a les línies (cada línia la pot
              canviar, però no a una data anterior). */}
          <TextField
            label="Data producció"
            type="date"
            disabled={isFrozen}
            value={dataProduccio}
            onChange={(event) => handleHeaderProductionDateChange(event.target.value)}
            error={headerDateErrors.dataProduccio}
          />
          <TextField
            label="Data expedició"
            type="date"
            disabled={isFrozen}
            value={dataExpedicio}
            onChange={(event) => {
              setHeaderTouched(true);
              setExpedicioManual(true);
              setDataExpedicio(event.target.value);
            }}
            error={headerDateErrors.dataExpedicio}
          />
          <TextField
            label="Data lliurament"
            type="date"
            disabled={isFrozen}
            value={dataLliurament}
            onChange={(event) => {
              setHeaderTouched(true);
              setDataLliurament(event.target.value);
            }}
          />
          <TextField
            label="Núm. comanda WooCommerce"
            disabled={isFrozen}
            value={numWoo}
            maxLength={50}
            onChange={(event) => {
              setHeaderTouched(true);
              setNumWoo(event.target.value);
            }}
          />
          <div className="flex flex-col gap-1.5">
            <div className="grid grid-cols-2 gap-3">
              <TextField
                label="Caixes grans"
                inputMode="numeric"
                placeholder="—"
                disabled={isFrozen}
                value={caixesVisibles.grans}
                onChange={(event) => handleCaixesChange('grans', event.target.value)}
              />
              <TextField
                label="Caixes petites"
                inputMode="numeric"
                placeholder="—"
                disabled={isFrozen}
                value={caixesVisibles.petites}
                onChange={(event) => handleCaixesChange('petites', event.target.value)}
              />
            </div>
            <p className="text-xs text-gray-500">
              {caixesManuals === null
                ? 'Calculades soles segons els kg demanats.'
                : caixesBuides && caixesSenseMida
                  ? initialData.bultos === null
                    ? 'Comanda sense caixes indicades.'
                    : `Comanda amb ${formatNombre(initialData.bultos)} ${initialData.bultos === 1 ? 'bulto' : 'bultos'}, sense indicar la mida.`
                  : caixesBuides
                    ? 'Es calcularan soles en desar.'
                    : 'Posades a mà: no es recalculen.'}
              {caixesManuals !== null && !isFrozen && (
                <>
                  {' '}
                  <button
                    type="button"
                    onClick={handleRecalcularCaixes}
                    className="font-medium text-ink underline"
                  >
                    Recalcular
                  </button>
                </>
              )}
            </p>
          </div>
          <TextField
            label="Població de destí"
            disabled={isFrozen}
            value={poblacioDesti}
            onChange={(event) => {
              setHeaderTouched(true);
              setPoblacioTouched(true);
              setPoblacioDesti(event.target.value);
            }}
          />
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4">
          <TextField
            label="Adreça de lliurament"
            disabled={isFrozen}
            value={adrecaLliurament}
            onChange={(event) => {
              setHeaderTouched(true);
              setAdrecaLliurament(event.target.value);
            }}
          />
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium text-gray-900">Observacions de producció</span>
            <textarea
              value={obsProduccio}
              disabled={isFrozen}
              onChange={(event) => {
                setHeaderTouched(true);
                setObsProduccio(event.target.value);
              }}
              rows={2}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium text-gray-900">Observacions de lliurament</span>
            <textarea
              value={obsLliurament}
              disabled={isFrozen}
              onChange={(event) => {
                setHeaderTouched(true);
                setObsLliurament(event.target.value);
              }}
              rows={2}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
            />
          </label>
        </div>

        {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-bold text-gray-900">Línies</h2>
          <button
            type="button"
            disabled={isFrozen}
            onClick={addLine}
            className="flex items-center gap-2 rounded-full border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:text-gray-300"
          >
            <Plus className="h-4 w-4" />
            Afegir línia
          </button>
        </div>

        {/* Tasca 46: la data de cada línia ja no es veu a la fitxa. Si alguna
            queda fora de les dates de la comanda, s'avisa aquí (si no, el
            botó de desar es bloquejaria sense saber per què). */}
        {hasLineDateErrors && (
          <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
            Alguna línia té una data de producció fora de les dates de la comanda. Canvia la Data de
            producció de la comanda: s&apos;aplica a totes les línies.
          </p>
        )}

        <div className="flex flex-col gap-3 xl:hidden">
          {lines.map((line, index) => (
            <div key={line.id} className="rounded-xl">
              <LineFormCard
                line={line}
                products={products}
                proveidors={proveidors}
                tarifaId={tarifaId}
                tariffCoverage={tariffCoverage}
                disabled={isFrozen}
                onUpdate={(patch) => updateLine(line.id, patch)}
                onRemove={() => removeLine(line)}
                moveButtons={renderCardMoveButtons(line, index)}
              />
            </div>
          ))}
          <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-right text-sm font-semibold text-gray-900">
            Total pes demanat (kg): {formatNombre(totalOrderedWeightKg, 3)}
          </div>
        </div>

        {/* Sense overflow-x-auto: amb overflow el contenidor fa de "finestra"
            del sticky i els títols no es quedarien fixos respecte de la
            pàgina. La taula és table-fixed w-full, no desborda. */}
        <div className="hidden rounded-lg border border-gray-200 xl:block">
          <table className="w-full table-fixed text-sm">
            {/* Títols fixos en fer scroll, just a sota de la barra fixa de la
                pàgina (--alcada-barra-fixa, ver useAlcadaBarraFixa). La vora
                inferior va amb ombra: una border-b no es queda enganxada. */}
            <thead className="sticky top-[var(--alcada-barra-fixa,0px)] z-10 bg-white shadow-[inset_0_-1px_0_theme(colors.gray.200)]">
              <tr>
                {/* Tasca 46 (17/11/2026, confirmat pel client): per entrar
                    comandes més de pressa, les línies només mostren producte,
                    unitats i pes demanats. Categoria, format, envasat, la data
                    de producció i el que s'ha lliurat continuen al sistema i
                    als panells. */}
                <th className="w-[54%] px-1.5 py-2 text-left font-medium text-gray-500 break-words">
                  Producte
                </th>
                <th className="w-[17%] px-1.5 py-2 text-right font-medium text-gray-500 break-words">
                  Unitats demanades
                </th>
                <th className="w-[17%] px-1.5 py-2 text-right font-medium text-gray-500 break-words">
                  Pes demanat (kg)
                </th>
                <th className="w-[12%] px-1.5 py-2" />
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const product = products.find((p) => p.id === line.producte?.id);
                return (
                  <Fragment key={line.id}>
                    <tr
                      data-linia-arrossegable
                      {...dropTargetProps(line)}
                      className={dragClassName(line)}
                    >
                      <td className="px-1.5 py-2">
                        <AsyncCombobox
                          value={line.producte?.id ?? null}
                          displayValue={
                            line.producte ? productLabel(line.producte as ProducteApi) : ''
                          }
                          placeholder={NO_PRODUCT}
                          disabled={isFrozen || line.id > 0}
                          debounceMs={0}
                          loadOptions={loadLocalProductOptions(products)}
                          onChange={(option) => {
                            const selected = option
                              ? products.find((p) => p.id === option.id)
                              : undefined;
                            updateLine(line.id, applyProduct({ ...line }, selected));
                          }}
                        />
                        {resolvePriceRisk(line, tarifaId, products, tariffCoverage).risk && (
                          <p className="mt-1 text-xs text-amber-700">
                            Sense preu — cal completar més endavant.
                          </p>
                        )}
                        <ProveidorLiniaSelect
                          value={line.proveidor}
                          proveidors={proveidors}
                          disabled={isFrozen}
                          onChange={(proveidor) => updateLine(line.id, { proveidor })}
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        <DecimalInput
                          disabled={isFrozen}
                          value={line.unitatsDemanades}
                          onChange={(value) => {
                            const recalculated = calculateOrderedWeightKg(Number(value), product);
                            updateLine(line.id, {
                              unitatsDemanades: value,
                              kgDemanats:
                                !line.kgEditable && recalculated.isCalculated
                                  ? recalculated.value.toFixed(3)
                                  : line.kgDemanats,
                            });
                          }}
                          className="w-full rounded-md border border-gray-300 px-1.5 py-1 text-right text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        {!line.kgEditable ? (
                          <input
                            type="text"
                            value={formatDecimal(line.kgDemanats, 3)}
                            disabled
                            className="w-full rounded-md border border-gray-200 bg-gray-50 px-1.5 py-1 text-right text-sm text-gray-400"
                          />
                        ) : (
                          <DecimalInput
                            disabled={isFrozen}
                            value={line.kgDemanats}
                            onChange={(value) => updateLine(line.id, { kgDemanats: value })}
                            onBlur={() =>
                              updateLine(line.id, {
                                kgDemanats: parseDecimalInput(line.kgDemanats, 3),
                              })
                            }
                            className="w-full rounded-md border border-gray-300 px-1.5 py-1 text-right text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
                          />
                        )}
                      </td>
                      <td className="px-1.5 py-2">
                        <div className="flex items-center justify-end gap-1">
                          {renderMoveButtons(line)}
                          <IconButton
                            variant="delete"
                            label="Eliminar línia"
                            onClick={() => removeLine(line)}
                            disabled={isFrozen}
                          />
                        </div>
                      </td>
                    </tr>
                    {/* Observacions a la fila de sota, a tota l'amplada (abans
                      eren dues columnes massa estretes). */}
                    <tr
                      {...dropTargetProps(line)}
                      className={`border-b border-gray-100 last:border-0 ${dragClassName(line)}`}
                    >
                      <td colSpan={4} className="px-1.5 pb-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <label className="flex flex-col gap-1">
                            <span className="text-xs font-medium text-gray-500">
                              Obs. producció
                            </span>
                            <textarea
                              value={line.obsProduccio ?? ''}
                              disabled={isFrozen}
                              onChange={(event) =>
                                updateLine(line.id, { obsProduccio: event.target.value })
                              }
                              rows={2}
                              className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
                            />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-xs font-medium text-gray-500">
                              Obs. empaquetat
                            </span>
                            <textarea
                              value={line.obsEmpaquetat ?? ''}
                              disabled={isFrozen}
                              onChange={(event) =>
                                updateLine(line.id, { obsEmpaquetat: event.target.value })
                              }
                              rows={2}
                              className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm text-gray-900 focus:border-brand focus:outline-none disabled:bg-gray-50 disabled:text-gray-400"
                            />
                          </label>
                        </div>
                        <div className="mt-2">
                          <ProduirCheckbox
                            checked={line.produir}
                            disabled={isFrozen}
                            onChange={(produir) => updateLine(line.id, { produir })}
                          />
                        </div>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-gray-200 bg-gray-50">
                <td
                  colSpan={11}
                  className="px-2 py-3 text-right text-sm font-semibold text-gray-900"
                >
                  Total pes demanat (kg): {formatNombre(totalOrderedWeightKg, 3)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <ConfirmDialog
        isOpen={lineToDelete !== null}
        title="Eliminar línia"
        message={
          lineToDelete
            ? `Vols eliminar la línia de "${lineToDelete.producte?.descripcio ?? '—'}"?`
            : ''
        }
        confirmLabel="Eliminar"
        cancelLabel="Cancel·lar"
        errorMessage={lineDeleteError}
        isConfirming={isDeletingLine}
        onConfirm={handleConfirmDeleteLine}
        onCancel={() => {
          setLineToDelete(null);
          setLineDeleteError(null);
        }}
      />
    </div>
  );
});

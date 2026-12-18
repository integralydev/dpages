'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CalendarClock, Copy, FileText, Printer } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { CaixesCell } from '@/components/ui/CaixesCell';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataCard, DataCardActions, DataCardField, DataCardGrid } from '@/components/ui/DataCard';
import { DateInput } from '@/components/ui/DateInput';
import { FilterBar } from '@/components/ui/FilterBar';
import { IconButton } from '@/components/ui/IconButton';
import type { ComboboxOption } from '@/components/ui/AsyncCombobox';
import { MultiCombobox } from '@/components/ui/MultiCombobox';
import { PageHeader } from '@/components/ui/PageHeader';
import { Pagination } from '@/components/ui/Pagination';
import { SearchInput } from '@/components/ui/SearchInput';
import { SimpleDropdown } from '@/components/ui/SimpleDropdown';
import { useFiltrePersistent } from '@/hooks/useFiltrePersistent';
import { useOrders } from '@/hooks/useOrders';
import { useOrigensComanda } from '@/hooks/useOrigensComanda';
import { ESTAT_LABELS, estatBadgeVariant } from '@/lib/comandaEstat';
import { TIPUS_CLIENT_OPTIONS, tipusClientPerLabel } from '@/lib/tipusClient';
import {
  api,
  ApiError,
  obtenirTotesLesPagines,
  type ClientApi,
  type ComandaDetallApi,
  type ComandaDuplicadaApi,
  type ComandaResumApi,
  type RespostaPaginada,
} from '@/lib/api';
import { origenBadgeVariant } from '@/lib/comandaOrigen';
import { formatData } from '@/lib/dates';
import { duplicarComandes } from '@/lib/duplicarComandes';
import { eliminarComanda, potEliminarComanda } from '@/lib/eliminarComanda';
import { descarregarPdfComandes, descarregarPdfLlistatComandes } from '@/lib/ordersPdf';
import { CanviMassiuDialog } from './CanviMassiuDialog';
import { ResultatDuplicatDialog } from './ResultatDuplicatDialog';

const ALL = 'Tots';

// Tasca 35 (Ari, 20/10/2026): mateix cercador de clients que l'Obrador
// (GET /clients?cerca=, mode servidor), aquí amb selecció múltiple.
async function loadClientOptions(query: string): Promise<ComboboxOption[]> {
  const resposta = await api.get<RespostaPaginada<ClientApi>>('/clients', {
    cerca: query,
    mida: 8,
  });
  return resposta.dades.map((client) => ({
    id: client.id,
    label: `${client.codi ?? client.id} · ${client.nom ?? ''}`,
  }));
}

function productionDates(order: ComandaResumApi): string {
  return order.datesProduccioLinies.map((data) => formatData(data, false)).join(', ');
}

/** ADR-027: la comanda té un avís de client sense revisar («NIF diferent»…). */
function AvisClientIcona({ order }: { order: ComandaResumApi }) {
  if (!order.avisClient) return null;
  return (
    <span title="Cal revisar el client" className="ml-1 inline-flex align-text-bottom">
      <AlertTriangle className="h-4 w-4 text-amber-600" aria-label="Cal revisar el client" />
    </span>
  );
}

function OrderCard({
  order,
  originLabel,
  isSelected,
  onToggleSelected,
  onOpen,
  onMarkIncidence,
  onDelete,
}: {
  order: ComandaResumApi;
  originLabel: (codi: string) => string;
  isSelected: boolean;
  onToggleSelected: () => void;
  onOpen: () => void;
  onMarkIncidence: () => void;
  onDelete: () => void;
}) {
  return (
    <DataCard>
      <div className="flex items-start justify-between gap-3">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={onToggleSelected}
            aria-label={`Seleccionar la comanda ${order.num}`}
            className="mt-1 h-4 w-4 accent-ink"
          />
          <span>
            <span className="block font-semibold text-gray-900">{order.num}</span>
            {order.numWoo && (
              <span className="block text-xs text-gray-500">Web {order.numWoo}</span>
            )}
            <span className="block text-sm text-gray-500">
              {order.client?.nom ?? '—'}
              <AvisClientIcona order={order} />
            </span>
          </span>
        </label>
        <div className="flex flex-col items-end gap-1">
          <Badge variant={estatBadgeVariant(order.estat)}>
            {ESTAT_LABELS[order.estat] ?? order.estat}
          </Badge>
          {order.congelada && <Badge variant="neutral">Congelada</Badge>}
        </div>
      </div>

      <div className="mt-3">
        <DataCardGrid>
          <DataCardField label="Origen">
            <Badge variant={origenBadgeVariant(order.origen)}>{originLabel(order.origen)}</Badge>
          </DataCardField>
          <DataCardField label="Tarifa">{order.tarifa?.nom ?? '—'}</DataCardField>
          <DataCardField label="Transportista">{order.transportista?.nom ?? '—'}</DataCardField>
          <DataCardField label="Data comanda">{formatData(order.dataComanda, false)}</DataCardField>
          <DataCardField label="Data producció">{productionDates(order) || '—'}</DataCardField>
          <DataCardField label="Data lliurament">
            {order.dataLliurament ? formatData(order.dataLliurament, false) : '—'}
          </DataCardField>
          <DataCardField label="Bultos">
            <CaixesCell bultos={order.bultos} petites={order.caixesPetites} />
          </DataCardField>
        </DataCardGrid>
      </div>

      <DataCardActions>
        <button
          type="button"
          onClick={onOpen}
          className="flex-1 rounded-full border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Editar
        </button>
        {order.estat !== 'amb_incidencia' && order.estat !== 'cancellada' && (
          <button
            type="button"
            onClick={onMarkIncidence}
            className="flex-1 rounded-full border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
          >
            Marcar incidència
          </button>
        )}
        {potEliminarComanda(order) && (
          <button
            type="button"
            onClick={onDelete}
            className="flex-1 rounded-full border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
          >
            Eliminar
          </button>
        )}
      </DataCardActions>
    </DataCard>
  );
}

export default function OrdersPage() {
  const router = useRouter();

  const [search, setSearch] = useFiltrePersistent('comandes.cerca', '');
  const [selectedClients, setSelectedClients] = useFiltrePersistent<ComboboxOption[]>(
    'comandes.clients',
    [],
  );
  // Punt 35 (18/11/2026): comandes dels clients fixos o dels esporàdics.
  const [tipusClientFilter, setTipusClientFilter] = useFiltrePersistent(
    'comandes.tipusClient',
    ALL,
  );
  const tipusClient = tipusClientPerLabel(tipusClientFilter);
  const [statusFilter, setStatusFilter] = useFiltrePersistent('comandes.estat', ALL);
  // Filtre d'origen: tots els orígens (també WooCommerce i l'històric
  // "manual"), encara que a mà només es puguin triar els 3 canals manuals.
  const { data: origins } = useOrigensComanda();
  const [originFilter, setOriginFilter] = useFiltrePersistent('comandes.origen', ALL);
  const originCode = useMemo(
    () =>
      originFilter !== ALL
        ? origins.find((origin) => origin.nom === originFilter)?.codi
        : undefined,
    [originFilter, origins],
  );
  const [productionDateFilter, setProductionDateFilter] = useFiltrePersistent(
    'comandes.dataProduccio',
    '',
  );
  const [orderDateFilter, setOrderDateFilter] = useFiltrePersistent('comandes.dataComanda', '');
  const [deliveryDateFilter, setDeliveryDateFilter] = useFiltrePersistent(
    'comandes.dataLliurament',
    '',
  );
  const [incidenceTarget, setIncidenceTarget] = useState<ComandaResumApi | null>(null);
  const [incidenceDetall, setIncidenceDetall] = useState('');
  const [incidenceError, setIncidenceError] = useState<string | null>(null);
  const [isMarkingIncidence, setIsMarkingIncidence] = useState(false);

  const statusCode = useMemo(
    () => Object.entries(ESTAT_LABELS).find(([, label]) => label === statusFilter)?.[0],
    [statusFilter],
  );

  // Issue #17 — `cerca` ja és real a GET /comandes
  // (ILIKE sobre `c.num` O `cl.nom`, confirmat contra comandes.ts):
  // reemplaça els dos buscadors separats ("Núm. comanda" i "Client") que
  // hi havia abans, un d'ells (Client) filtrant client-side amb
  // totals/resultats inconsistents (mateix bug que Catàleg). Es fusionen
  // en un sol input perquè el backend ja els tracta com un sol OR, no com
  // dos filtres independents — mai té sentit mandar dos substrings
  // diferents en un mateix `cerca`.
  //
  // LIMITACIÓ NOVA (no hi era abans): el buscador vell també matchejava
  // pel CODI del client (`client.codi`, ex. "CLI213"), creuant contra
  // useClientTariffs(). El `cerca` real del backend NOMÉS cobreix
  // `cl.nom` — no `cl.codi` (confirmat llegint comandes.ts sencer). Buscar
  // un pedido pel codi del seu client ja no funciona; caldria ampliar el
  // OR del backend per recuperar-ho.
  const filters = useMemo(
    () => ({
      ...(selectedClients.length > 0
        ? { clientId: selectedClients.map((client) => client.id) }
        : {}),
      ...(statusCode ? { estat: statusCode } : {}),
      ...(originCode ? { origen: originCode } : {}),
      ...(orderDateFilter ? { dataDes: orderDateFilter, dataFins: orderDateFilter } : {}),
      ...(productionDateFilter
        ? { dataProduccioDes: productionDateFilter, dataProduccioFins: productionDateFilter }
        : {}),
      ...(deliveryDateFilter
        ? { dataLliuramentDes: deliveryDateFilter, dataLliuramentFins: deliveryDateFilter }
        : {}),
      ...(search.trim() ? { cerca: search.trim() } : {}),
      ...(tipusClient ? { tipusClient } : {}),
    }),
    [
      selectedClients,
      tipusClient,
      statusCode,
      originCode,
      orderDateFilter,
      productionDateFilter,
      deliveryDateFilter,
      search,
    ],
  );

  const { data, paginacio, setPagina, isLoading, error, refetch, markIncidence } =
    useOrders(filters);
  const originLabel = useMemo(() => {
    const byCodi = new Map(origins.map((origin) => [origin.codi, origin.nom]));
    return (codi: string) => byCodi.get(codi) ?? codi;
  }, [origins]);

  // Llistat en PDF (petició del client, 29/09/2026): TOTES les comandes
  // que compleixen els filtres actius, no només la pàgina visible —
  // es tornen a demanar totes a GET /comandes amb els mateixos filtres.
  const [isPrinting, setIsPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  const activeFilterLabels = [
    search.trim() && `Cerca: ${search.trim()}`,
    selectedClients.length > 0 &&
      `Client: ${selectedClients.map((client) => client.label).join(', ')}`,
    tipusClient && `Tipus de client: ${tipusClientFilter}`,
    statusFilter !== ALL && `Estat: ${statusFilter}`,
    originFilter !== ALL && `Origen: ${originFilter}`,
    productionDateFilter && `Data producció: ${formatData(productionDateFilter, false)}`,
    orderDateFilter && `Data comanda: ${formatData(orderDateFilter, false)}`,
    deliveryDateFilter && `Data lliurament: ${formatData(deliveryDateFilter, false)}`,
  ].filter((label): label is string => Boolean(label));

  async function handlePrint() {
    setIsPrinting(true);
    setPrintError(null);
    try {
      const comandes = await obtenirTotesLesPagines((pagina) =>
        api.get<RespostaPaginada<ComandaResumApi>>('/comandes', { ...filters, mida: 200, pagina }),
      );
      await descarregarPdfLlistatComandes({
        comandes,
        filtres: activeFilterLabels,
        originLabel,
      });
    } catch (caught) {
      setPrintError(
        caught instanceof ApiError
          ? `No s'ha pogut generar el llistat: ${caught.message}`
          : "No s'ha pogut generar el llistat.",
      );
    } finally {
      setIsPrinting(false);
    }
  }

  // Tasca 17: selecció per duplicar. Només compten les comandes visibles a
  // la pàgina actual (si canvien els filtres o la pàgina, les altres no es
  // dupliquen per sorpresa).
  const [seleccio, setSeleccio] = useState<Set<number>>(() => new Set());
  const seleccionades = data.filter((order) => seleccio.has(order.id));
  const totesSeleccionades = data.length > 0 && seleccionades.length === data.length;
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [duplicades, setDuplicades] = useState<ComandaDuplicadaApi[] | null>(null);

  function toggleSeleccio(id: number) {
    setSeleccio((actual) => {
      const nova = new Set(actual);
      if (nova.has(id)) nova.delete(id);
      else nova.add(id);
      return nova;
    });
  }

  async function handleDuplicate() {
    setIsDuplicating(true);
    setDuplicateError(null);
    try {
      const creades = await duplicarComandes(seleccionades.map((order) => order.id));
      setSeleccio(new Set());
      setDuplicades(creades);
      refetch();
    } catch (caught) {
      setDuplicateError(
        caught instanceof ApiError
          ? `No s'han pogut duplicar les comandes: ${caught.message}`
          : "No s'han pogut duplicar les comandes.",
      );
    } finally {
      setIsDuplicating(false);
    }
  }

  // Tasca 44: canvi massiu d'estat i/o data de producció.
  const [isCanviMassiuOpen, setIsCanviMassiuOpen] = useState(false);

  // Tasca 13: detall de les comandes seleccionades en PDF (una per pàgina).
  const [isPrintingOrders, setIsPrintingOrders] = useState(false);

  async function handlePrintOrders() {
    setIsPrintingOrders(true);
    setPrintError(null);
    try {
      const [comandes, clients] = await Promise.all([
        Promise.all(
          seleccionades.map((order) => api.get<ComandaDetallApi>(`/comandes/${order.id}`)),
        ),
        obtenirTotesLesPagines((pagina) =>
          api.get<RespostaPaginada<ClientApi>>('/clients', { mida: 200, pagina }),
        ),
      ]);
      await descarregarPdfComandes({
        comandes,
        clients: new Map(clients.map((client) => [client.id, client])),
        originLabel,
      });
    } catch (caught) {
      setPrintError(
        caught instanceof ApiError
          ? `No s'han pogut imprimir les comandes: ${caught.message}`
          : "No s'han pogut imprimir les comandes.",
      );
    } finally {
      setIsPrintingOrders(false);
    }
  }

  // Tasca 14: eliminar una comanda des de la llista.
  const [deleteTarget, setDeleteTarget] = useState<ComandaResumApi | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await eliminarComanda(deleteTarget.id);
      setDeleteTarget(null);
      refetch();
    } catch (caught) {
      setDeleteError(
        caught instanceof ApiError ? caught.message : "No s'ha pogut eliminar la comanda.",
      );
    } finally {
      setIsDeleting(false);
    }
  }

  async function handleConfirmIncidence() {
    if (!incidenceTarget) return;
    setIsMarkingIncidence(true);
    setIncidenceError(null);
    try {
      await markIncidence(incidenceTarget.id, incidenceDetall.trim());
      setIncidenceTarget(null);
      setIncidenceDetall('');
    } catch (caught) {
      setIncidenceError(
        caught instanceof ApiError ? caught.message : "No s'ha pogut marcar la incidència.",
      );
    } finally {
      setIsMarkingIncidence(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Comandes"
        subtitle="Manteniment de comandes de venda."
        right={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleDuplicate}
              disabled={isDuplicating || seleccionades.length === 0}
              title={seleccionades.length === 0 ? 'Selecciona les comandes a duplicar' : undefined}
              className="flex items-center gap-2 rounded-full border border-gray-300 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Copy className="h-4 w-4" />
              {isDuplicating
                ? 'Duplicant...'
                : seleccionades.length > 1
                  ? `Duplicar comanda (${seleccionades.length})`
                  : 'Duplicar comanda'}
            </button>
            <button
              type="button"
              onClick={() => setIsCanviMassiuOpen(true)}
              disabled={seleccionades.length === 0}
              title={seleccionades.length === 0 ? 'Selecciona les comandes a canviar' : undefined}
              className="flex items-center gap-2 rounded-full border border-gray-300 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <CalendarClock className="h-4 w-4" />
              {seleccionades.length > 1
                ? `Canviar estat / data (${seleccionades.length})`
                : 'Canviar estat / data'}
            </button>
            <button
              type="button"
              onClick={handlePrintOrders}
              disabled={isPrintingOrders || seleccionades.length === 0}
              title={seleccionades.length === 0 ? 'Selecciona les comandes a imprimir' : undefined}
              className="flex items-center gap-2 rounded-full border border-gray-300 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <FileText className="h-4 w-4" />
              {isPrintingOrders
                ? 'Generant PDF...'
                : seleccionades.length > 1
                  ? `Imprimir comanda (${seleccionades.length})`
                  : 'Imprimir comanda'}
            </button>
            <button
              type="button"
              onClick={handlePrint}
              disabled={isPrinting || isLoading || !paginacio || paginacio.total === 0}
              className="flex items-center gap-2 rounded-full border border-gray-300 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Printer className="h-4 w-4" />
              {isPrinting
                ? 'Generant PDF...'
                : `Imprimir llista de comandes (${paginacio?.total ?? 0})`}
            </button>
            <button
              type="button"
              onClick={() => router.push('/orders/new')}
              className="flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90"
            >
              Nova comanda
            </button>
          </div>
        }
      />
      {printError && <p className="-mt-6 mb-6 text-sm text-red-600">{printError}</p>}
      {duplicateError && <p className="-mt-6 mb-6 text-sm text-red-600">{duplicateError}</p>}

      {/* Punt 35: dues files perquè no quedi tan atapeït — a dalt els
          filtres de text, client, estat i origen; a baix, les tres dates. */}
      <FilterBar>
        <div className="flex w-full flex-wrap gap-4">
          <SearchInput
            label="Cerca (núm. comanda, núm. web o client)"
            value={search}
            onChange={setSearch}
          />
          <MultiCombobox
            label="Clients"
            selected={selectedClients}
            onChange={setSelectedClients}
            placeholder="Cercar client..."
            addMorePlaceholder="Afegir un altre client..."
            loadOptions={loadClientOptions}
          />
          <SimpleDropdown
            label="Tipus de client"
            options={TIPUS_CLIENT_OPTIONS.map((opcio) => opcio.label)}
            value={tipusClientFilter}
            onChange={setTipusClientFilter}
            allLabel={ALL}
          />
          <SimpleDropdown
            label="Estat"
            options={Object.values(ESTAT_LABELS)}
            value={statusFilter}
            onChange={setStatusFilter}
            allLabel={ALL}
          />
          <SimpleDropdown
            label="Origen"
            options={origins.map((origin) => origin.nom)}
            value={originFilter}
            onChange={setOriginFilter}
            allLabel={ALL}
          />
        </div>
        <div className="flex w-full flex-wrap gap-4">
          <DateInput
            label="Data producció"
            value={productionDateFilter}
            onChange={setProductionDateFilter}
          />
          <DateInput label="Data comanda" value={orderDateFilter} onChange={setOrderDateFilter} />
          <DateInput
            label="Data lliurament"
            value={deliveryDateFilter}
            onChange={setDeliveryDateFilter}
          />
        </div>
      </FilterBar>

      {isLoading && <p className="text-sm text-gray-500">Carregant...</p>}
      {error && (
        <div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
          <p className="text-sm text-red-600">
            No s&apos;han pogut carregar les comandes: {error.message}
          </p>
          <button
            type="button"
            onClick={refetch}
            className="shrink-0 rounded-full border border-red-300 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            Torna-ho a provar
          </button>
        </div>
      )}

      {!isLoading && !error && (
        <>
          <div className="flex flex-col gap-3 md:hidden">
            {data.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                originLabel={originLabel}
                isSelected={seleccio.has(order.id)}
                onToggleSelected={() => toggleSeleccio(order.id)}
                onOpen={() => router.push(`/orders/${order.id}`)}
                onMarkIncidence={() => {
                  setIncidenceError(null);
                  setIncidenceDetall('');
                  setIncidenceTarget(order);
                }}
                onDelete={() => {
                  setDeleteError(null);
                  setDeleteTarget(order);
                }}
              />
            ))}
          </div>

          <div className="hidden overflow-x-auto rounded-xl border border-gray-200 bg-white md:block">
            <table className="w-full table-fixed text-sm">
              <thead className="border-b border-gray-200">
                <tr>
                  <th className="w-[4%] px-2 py-2 text-left">
                    <input
                      type="checkbox"
                      checked={totesSeleccionades}
                      onChange={() =>
                        setSeleccio(
                          totesSeleccionades ? new Set() : new Set(data.map((order) => order.id)),
                        )
                      }
                      aria-label="Seleccionar totes les comandes de la pàgina"
                      className="h-4 w-4 accent-ink"
                    />
                  </th>
                  <th className="w-[7%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Núm.
                  </th>
                  <th className="w-[11%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Client
                  </th>
                  <th className="w-[8%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Origen
                  </th>
                  <th className="hidden w-[8%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Tarifa
                  </th>
                  <th className="hidden w-[9%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Data comanda
                  </th>
                  <th className="hidden w-[9%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Data producció
                  </th>
                  <th className="w-[8%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Data lliurament
                  </th>
                  <th className="hidden w-[9%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Transportista
                  </th>
                  <th className="hidden w-[6%] px-2 py-2 text-right font-medium text-gray-500 break-words xl:table-cell">
                    Bultos
                  </th>
                  <th className="w-[8%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Estat
                  </th>
                  <th className="w-[13%] px-2 py-2 text-right font-medium text-gray-500 break-words">
                    Accions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.map((order) => (
                  <tr
                    key={order.id}
                    onClick={() => router.push(`/orders/${order.id}`)}
                    className="cursor-pointer border-b border-gray-100 last:border-0 hover:bg-gray-50"
                  >
                    <td className="px-2 py-3" onClick={(event) => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={seleccio.has(order.id)}
                        onChange={() => toggleSeleccio(order.id)}
                        aria-label={`Seleccionar la comanda ${order.num}`}
                        className="h-4 w-4 accent-ink"
                      />
                    </td>
                    <td className="px-2 py-3 break-words">
                      <span className="font-semibold text-gray-900">{order.num}</span>
                      {order.numWoo && (
                        <span className="block text-xs text-gray-500">Web {order.numWoo}</span>
                      )}
                    </td>
                    <td className="px-2 py-3 break-words text-gray-900">
                      {order.client?.nom ?? '—'}
                      <AvisClientIcona order={order} />
                    </td>
                    <td className="px-2 py-3 break-words">
                      <Badge variant={origenBadgeVariant(order.origen)}>
                        {originLabel(order.origen)}
                      </Badge>
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {order.tarifa?.nom ?? '—'}
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {formatData(order.dataComanda, false)}
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {productionDates(order) || '—'}
                    </td>
                    <td className="px-2 py-3 break-words text-gray-900">
                      {order.dataLliurament ? formatData(order.dataLliurament, false) : '—'}
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {order.transportista?.nom ?? '—'}
                    </td>
                    <td className="hidden px-2 py-3 text-right text-gray-900 xl:table-cell">
                      <CaixesCell bultos={order.bultos} petites={order.caixesPetites} />
                    </td>
                    <td className="px-2 py-3 break-words">
                      <div className="flex flex-col items-start gap-1">
                        <Badge variant={estatBadgeVariant(order.estat)}>
                          {ESTAT_LABELS[order.estat] ?? order.estat}
                        </Badge>
                        {order.congelada && <Badge variant="neutral">Congelada</Badge>}
                      </div>
                    </td>
                    <td className="px-2 py-3 text-right">
                      <div
                        onClick={(event) => event.stopPropagation()}
                        className="flex justify-end gap-1"
                      >
                        <IconButton
                          variant="edit"
                          label="Editar comanda"
                          onClick={() => router.push(`/orders/${order.id}`)}
                        />
                        {potEliminarComanda(order) && (
                          <IconButton
                            variant="delete"
                            label="Eliminar comanda"
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(order);
                            }}
                          />
                        )}
                        {order.estat !== 'amb_incidencia' && order.estat !== 'cancellada' && (
                          <IconButton
                            variant="warning"
                            label="Marcar com a incidència"
                            onClick={() => {
                              setIncidenceError(null);
                              setIncidenceDetall('');
                              setIncidenceTarget(order);
                            }}
                          />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {paginacio && <Pagination paginacio={paginacio} onPageChange={setPagina} />}
        </>
      )}

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title="Eliminar comanda"
        message={`Vols eliminar la comanda ${deleteTarget?.num ?? ''}? S'esborrarà amb totes les seves línies i no es pot desfer.`}
        confirmLabel="Eliminar"
        cancelLabel="Cancel·lar"
        errorMessage={deleteError}
        isConfirming={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
      />

      <CanviMassiuDialog
        comandes={seleccionades}
        isOpen={isCanviMassiuOpen}
        onClose={(hiHaCanvis) => {
          setIsCanviMassiuOpen(false);
          if (hiHaCanvis) {
            setSeleccio(new Set());
            refetch();
          }
        }}
      />

      <ResultatDuplicatDialog
        creades={duplicades}
        onClose={() => setDuplicades(null)}
        onOpen={(id) => router.push(`/orders/${id}`)}
      />

      <ConfirmDialog
        isOpen={incidenceTarget !== null}
        title="Marcar com a incidència"
        message={`Vols marcar la comanda ${incidenceTarget?.num ?? ''} com a incidència?`}
        confirmLabel="Marcar"
        confirmingLabel="Marcant..."
        cancelLabel="Cancel·lar"
        errorMessage={incidenceError}
        isConfirming={isMarkingIncidence}
        detailField={{
          label: 'Motiu',
          value: incidenceDetall,
          onChange: setIncidenceDetall,
          placeholder: 'Explica per què es marca aquesta comanda com a incidència',
        }}
        onConfirm={handleConfirmIncidence}
        onCancel={() => {
          setIncidenceTarget(null);
          setIncidenceError(null);
          setIncidenceDetall('');
        }}
      />
    </div>
  );
}

'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Printer } from 'lucide-react';
import { AsyncCombobox, type ComboboxOption } from '@/components/ui/AsyncCombobox';
import { Badge } from '@/components/ui/Badge';
import { CaixesCell } from '@/components/ui/CaixesCell';
import { DataCard, DataCardField, DataCardGrid } from '@/components/ui/DataCard';
import { DateRangeInput } from '@/components/ui/DateRangeInput';
import { FilterBar } from '@/components/ui/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { Pagination } from '@/components/ui/Pagination';
import { SearchInput } from '@/components/ui/SearchInput';
import { SimpleDropdown } from '@/components/ui/SimpleDropdown';
import { StatCard } from '@/components/ui/StatCard';
import { useCarriers } from '@/hooks/useCarriers';
import { useFiltrePersistent } from '@/hooks/useFiltrePersistent';
import { usePanellOficina } from '@/hooks/usePanellOficina';
import { useRates } from '@/hooks/useRates';
import { ESTAT_LABELS, estatBadgeVariant } from '@/lib/comandaEstat';
import {
  api,
  ApiError,
  obtenirTotesLesPagines,
  type ClientApi,
  type FilaPanellOficinaApi,
  type PanellOficinaApi,
  type RespostaPaginada,
} from '@/lib/api';
import { formatData } from '@/lib/dates';
import { formatDecimal } from '@/lib/decimals';
import { descarregarPdfPanellOficina } from '@/lib/ordersPdf';

// Tasca 57 (17/11/2026): el panell va per comanda; «Amb» = alguna línia que
// surt d'estoc (no es produeix), «Sense» = cap.
const SENSE_PRODUIR_OPTIONS = { Amb: 'si', Sense: 'no' } as const;

const ALL = 'Tots';
const ALL_FEM = 'Totes';

// "Data comanda: 01/09/2026 - 30/09/2026" per al resum de filtres del PDF;
// null si no hi ha cap dels dos extrems.
function rangLabel(label: string, des: string, fins: string): string | null {
  if (!des && !fins) return null;
  const format = (data: string) => (data ? formatData(data, false) : '...');
  return `${label}: ${format(des)} - ${format(fins)}`;
}

function clientLabel(client: ClientApi) {
  return `${client.codi ?? client.id} · ${client.nom ?? ''}`;
}

function OfficeOrderCard({ order, onClick }: { order: FilaPanellOficinaApi; onClick: () => void }) {
  return (
    <DataCard onClick={onClick}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold text-gray-900">{order.num}</p>
          {order.numWoo && <span className="block text-xs text-gray-500">Web {order.numWoo}</span>}
          <p className="text-sm text-gray-500">{order.client ?? '—'}</p>
        </div>
        <Badge variant={estatBadgeVariant(order.estat)}>
          {ESTAT_LABELS[order.estat] ?? order.estat}
        </Badge>
      </div>

      <div className="mt-3">
        <DataCardGrid>
          <DataCardField label="Població de destí">{order.poblacioDesti || '—'}</DataCardField>
          <DataCardField label="Tarifa">{order.tarifa ?? '—'}</DataCardField>
          <DataCardField label="Transportista">{order.transportista ?? '—'}</DataCardField>
          <DataCardField label="Total kg demanats">{formatDecimal(order.totalKg, 3)}</DataCardField>
          <DataCardField label="Núm. bultos">
            <CaixesCell bultos={order.bultos} petites={order.caixesPetites} />
          </DataCardField>
          <DataCardField label="Data comanda">{formatData(order.dataComanda, false)}</DataCardField>
          <DataCardField label="Data expedició">
            {order.dataExpedicio ? formatData(order.dataExpedicio, false) : '—'}
          </DataCardField>
          <DataCardField label="Data lliurament">
            {order.dataLliurament ? formatData(order.dataLliurament, false) : '—'}
          </DataCardField>
        </DataCardGrid>
      </div>

      <div className="mt-3 flex gap-6 border-t border-gray-100 pt-3">
        <label className="flex items-center gap-2 text-sm text-gray-700">
          {/* FilaPanellOficinaApi.obsProduccio ya es boolean acá
              (cabecera O línia activa), el backend ja fa el càlcul. NO és
              string: cap .trim() acá (a diferència del detall, on
              ComandaLiniaApi.obsProduccio segueix sent string | null). */}
          <input
            type="checkbox"
            checked={order.obsProduccio}
            disabled
            className="h-4 w-4 rounded border-gray-300 text-ink"
          />
          Obs. producció
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={(order.obsLliurament ?? '').trim().length > 0}
            disabled
            className="h-4 w-4 rounded border-gray-300 text-ink"
          />
          Obs. lliurament
        </label>
      </div>
    </DataCard>
  );
}

export default function OfficePage() {
  const router = useRouter();
  const { tariffColumns } = useRates();
  const { data: carriers } = useCarriers();

  // Els 8 filtres reals de GET /panells/oficina, tots connectats.
  // Client ja no ve d'un <select> amb els 200 clients carregats de cop
  // (useClientTariffs()) — AsyncCombobox el resol via GET /clients?cerca=,
  // per això acá es guarda l'opció sencera (id+label), no només l'id: no
  // hi ha cap array complet per resoldre l'etiqueta a mostrar després.
  const [selectedClient, setSelectedClient] = useFiltrePersistent<ComboboxOption | null>(
    'oficina.client',
    null,
  );
  const [statusFilter, setStatusFilter] = useFiltrePersistent('oficina.estat', ALL);
  const [carrierFilter, setCarrierFilter] = useFiltrePersistent('oficina.transportista', ALL);
  const [tariffFilter, setTariffFilter] = useFiltrePersistent('oficina.tarifa', ALL_FEM);
  const [destinationFilter, setDestinationFilter] = useFiltrePersistent(
    'oficina.poblacioDesti',
    ALL_FEM,
  );
  const [orderDateFrom, setOrderDateFrom] = useFiltrePersistent('oficina.dataComandaDes', '');
  const [orderDateTo, setOrderDateTo] = useFiltrePersistent('oficina.dataComandaFins', '');
  const [shippingDateFrom, setShippingDateFrom] = useFiltrePersistent(
    'oficina.dataExpedicioDes',
    '',
  );
  const [shippingDateTo, setShippingDateTo] = useFiltrePersistent('oficina.dataExpedicioFins', '');
  const [deliveryDateFrom, setDeliveryDateFrom] = useFiltrePersistent(
    'oficina.dataLliuramentDes',
    '',
  );
  const [deliveryDateTo, setDeliveryDateTo] = useFiltrePersistent('oficina.dataLliuramentFins', '');
  // Tasca 57: comandes amb alguna línia que surt d'estoc (no es produeix).
  const [senseProduirFilter, setSenseProduirFilter] = useFiltrePersistent(
    'oficina.liniesSenseProduir',
    ALL_FEM,
  );
  const liniesSenseProduir =
    SENSE_PRODUIR_OPTIONS[senseProduirFilter as keyof typeof SENSE_PRODUIR_OPTIONS] ?? undefined;
  // Tasca 54 (Ari, 17/11/2026): ordenar per transportista (A-Z) per
  // preparar les caixes; desmarcat, l'ordre de sempre. Es recorda com els filtres.
  const [ordrePerTransportista, setOrdrePerTransportista] = useFiltrePersistent(
    'oficina.ordreTransportista',
    false,
  );

  const statusCode = useMemo(
    () => Object.entries(ESTAT_LABELS).find(([, label]) => label === statusFilter)?.[0],
    [statusFilter],
  );
  const carrierId = useMemo(
    () =>
      carrierFilter !== ALL ? carriers.find((item) => item.nom === carrierFilter)?.id : undefined,
    [carrierFilter, carriers],
  );
  const tariffId = useMemo(
    () =>
      tariffFilter !== ALL_FEM
        ? tariffColumns.find((item) => item.nom === tariffFilter)?.id
        : undefined,
    [tariffFilter, tariffColumns],
  );

  // Tasca 53: cerca pel núm. de comanda o pel de la web, mentre s'escriu.
  const [orderNumberSearch, setOrderNumberSearch] = useState('');

  const filters = useMemo(
    () => ({
      ...(orderNumberSearch.trim() ? { numComanda: orderNumberSearch.trim() } : {}),
      ...(statusCode ? { estat: statusCode } : {}),
      ...(carrierId !== undefined ? { transportistaId: carrierId } : {}),
      ...(selectedClient !== null ? { clientId: selectedClient.id } : {}),
      ...(tariffId !== undefined ? { tarifaId: tariffId } : {}),
      ...(destinationFilter !== ALL_FEM ? { poblacioDesti: destinationFilter } : {}),
      ...(orderDateFrom ? { dataComandaDes: orderDateFrom } : {}),
      ...(orderDateTo ? { dataComandaFins: orderDateTo } : {}),
      ...(shippingDateFrom ? { dataExpedicioDes: shippingDateFrom } : {}),
      ...(shippingDateTo ? { dataExpedicioFins: shippingDateTo } : {}),
      ...(deliveryDateFrom ? { dataLliuramentDes: deliveryDateFrom } : {}),
      ...(deliveryDateTo ? { dataLliuramentFins: deliveryDateTo } : {}),
      ...(liniesSenseProduir !== undefined ? { liniesSenseProduir } : {}),
      ...(ordrePerTransportista ? { ordre: 'transportista' as const } : {}),
    }),
    [
      orderNumberSearch,
      statusCode,
      carrierId,
      selectedClient,
      tariffId,
      destinationFilter,
      orderDateFrom,
      orderDateTo,
      shippingDateFrom,
      shippingDateTo,
      deliveryDateFrom,
      deliveryDateTo,
      liniesSenseProduir,
      ordrePerTransportista,
    ],
  );

  const { data, totals, paginacio, setPagina, isLoading, error, refetch } =
    usePanellOficina(filters);

  // Llistat en PDF (petició del client, 29/09/2026), mateix generador que
  // Comandes: TOTES les comandes que compleixen els filtres actius, no
  // només la pàgina visible.
  const [isPrinting, setIsPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  async function handlePrint() {
    setIsPrinting(true);
    setPrintError(null);
    const filtresActius = [
      selectedClient && `Client: ${selectedClient.label}`,
      statusFilter !== ALL && `Estat: ${statusFilter}`,
      carrierFilter !== ALL && `Transportista: ${carrierFilter}`,
      tariffFilter !== ALL_FEM && `Tarifa: ${tariffFilter}`,
      destinationFilter !== ALL_FEM && `Població de destí: ${destinationFilter}`,
      rangLabel('Data comanda', orderDateFrom, orderDateTo),
      rangLabel('Data expedició', shippingDateFrom, shippingDateTo),
      rangLabel('Data lliurament', deliveryDateFrom, deliveryDateTo),
      ordrePerTransportista && 'Ordenat per transportista',
    ].filter((label): label is string => Boolean(label));
    try {
      const comandes = await obtenirTotesLesPagines<FilaPanellOficinaApi>((pagina) =>
        api.get<PanellOficinaApi>('/panells/oficina', { ...filters, mida: 200, pagina }),
      );
      await descarregarPdfPanellOficina({
        comandes,
        totalKg: totals?.totalKg ?? null,
        filtres: filtresActius,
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

  // Població de destí no té cap catàleg propi (és text lliure a
  // `comanda.poblacio_desti`, no una entitat com client/tarifa/
  // transportista) — les opcions es deriven de `data`, l'únic univers
  // disponible sense un endpoint dedicat. Es descarten els nulls: no hi ha
  // manera de filtrar per "sense població" contra un backend que compara
  // per igualtat exacta de text (enviar-ho literal no matchejaria res).
  // LIMITACIÓ CONEGUDA amb paginació real: només reflecteix
  // les poblacions presents a la pàgina actual (MIDA_PAGINA_LLISTATS comandes), no totes les
  // que existeixen — no hi ha cap fix net possible sense un endpoint nou.
  const destinationOptions = useMemo(
    () =>
      Array.from(
        new Set(
          data
            .map((order) => order.poblacioDesti)
            .filter((value): value is string => value !== null),
        ),
      ),
    [data],
  );

  return (
    <div>
      <PageHeader
        title="Panell d'Oficina"
        subtitle="Vista tabular de totes les comandes. Fes clic en una fila per veure'n les línies."
        right={
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handlePrint}
              disabled={isPrinting || isLoading || !totals || totals.comandes === 0}
              className="flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Printer className="h-4 w-4" />
              {isPrinting ? 'Generant PDF...' : 'Imprimir llista de comandes'}
            </button>
            <StatCard label="COMANDES VISIBLES" value={totals?.comandes ?? 0} />
          </div>
        }
      />
      {printError && <p className="-mt-6 mb-6 text-sm text-red-600">{printError}</p>}

      {error && (
        <div className="mb-4 flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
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

      <FilterBar>
        <div className="flex w-full flex-wrap gap-4">
          <SearchInput
            label="Núm. comanda o web"
            value={orderNumberSearch}
            onChange={setOrderNumberSearch}
          />
          <AsyncCombobox
            label="Client"
            value={selectedClient?.id ?? null}
            displayValue={selectedClient?.label ?? ''}
            placeholder="Cercar client..."
            onChange={setSelectedClient}
            loadOptions={async (query) => {
              const resposta = await api.get<RespostaPaginada<ClientApi>>('/clients', {
                cerca: query,
                mida: 8,
              });
              return resposta.dades.map((client) => ({
                id: client.id,
                label: clientLabel(client),
              }));
            }}
          />
          <SimpleDropdown
            label="Estat"
            options={Object.values(ESTAT_LABELS)}
            value={statusFilter}
            onChange={setStatusFilter}
            allLabel={ALL}
          />
          <SimpleDropdown
            label="Transportista"
            options={carriers.map((item) => item.nom).sort((a, b) => a.localeCompare(b, 'ca'))}
            value={carrierFilter}
            onChange={setCarrierFilter}
            allLabel={ALL}
          />
          <SimpleDropdown
            label="Tarifa"
            options={tariffColumns.map((item) => item.nom)}
            value={tariffFilter}
            onChange={setTariffFilter}
            allLabel={ALL_FEM}
          />
          <SimpleDropdown
            label="Línies sense produir"
            options={Object.keys(SENSE_PRODUIR_OPTIONS)}
            value={senseProduirFilter}
            onChange={setSenseProduirFilter}
            allLabel={ALL_FEM}
          />
          <label className="flex items-center gap-2 self-end pb-2 text-sm font-medium text-gray-900">
            <input
              type="checkbox"
              checked={ordrePerTransportista}
              onChange={(event) => setOrdrePerTransportista(event.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-ink"
            />
            Ordenar per transportista
          </label>
        </div>
        <div className="flex w-full flex-wrap gap-4">
          <SimpleDropdown
            label="Població de destí"
            options={destinationOptions}
            value={destinationFilter}
            onChange={setDestinationFilter}
            allLabel={ALL_FEM}
          />
          <DateRangeInput
            label="Data comanda"
            from={orderDateFrom}
            to={orderDateTo}
            onFromChange={setOrderDateFrom}
            onToChange={setOrderDateTo}
          />
          <DateRangeInput
            label="Data expedició"
            from={shippingDateFrom}
            to={shippingDateTo}
            onFromChange={setShippingDateFrom}
            onToChange={setShippingDateTo}
          />
          <DateRangeInput
            label="Data lliurament"
            from={deliveryDateFrom}
            to={deliveryDateTo}
            onFromChange={setDeliveryDateFrom}
            onToChange={setDeliveryDateTo}
          />
        </div>
      </FilterBar>

      {isLoading && <p className="text-sm text-gray-500">Carregant...</p>}

      {!isLoading && !error && (
        <>
          <div className="flex flex-col gap-3 md:hidden">
            {data.map((order) => (
              <OfficeOrderCard
                key={order.comandaId}
                order={order}
                onClick={() => router.push(`/office/${order.comandaId}`)}
              />
            ))}
          </div>

          <div className="hidden overflow-x-auto rounded-xl border border-gray-200 bg-white md:block">
            <table className="w-full table-fixed text-sm">
              <thead className="border-b border-gray-200">
                <tr>
                  <th className="w-[7%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Núm.
                  </th>
                  <th className="w-[12%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Client
                  </th>
                  <th className="hidden w-[9%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Població de destí
                  </th>
                  <th className="hidden w-[6%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Tarifa
                  </th>
                  <th className="hidden w-[8%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Transportista
                  </th>
                  <th className="w-[8%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Estat
                  </th>
                  <th className="hidden w-[6%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Data comanda
                  </th>
                  <th className="hidden w-[6%] px-2 py-2 text-left font-medium text-gray-500 break-words xl:table-cell">
                    Data expedició
                  </th>
                  <th className="w-[6%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Data lliurament
                  </th>
                  <th className="hidden w-[9%] px-2 py-2 text-right font-medium text-gray-500 break-words xl:table-cell">
                    Total kg demanats
                  </th>
                  <th className="hidden w-[6%] px-2 py-2 text-right font-medium text-gray-500 break-words xl:table-cell">
                    Núm. bultos
                  </th>
                  <th className="hidden w-[8%] px-2 py-2 text-center font-medium text-gray-500 break-words xl:table-cell">
                    Obs. producció
                  </th>
                  <th className="hidden w-[9%] px-2 py-2 text-center font-medium text-gray-500 break-words xl:table-cell">
                    Obs. lliurament
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.map((order) => (
                  <tr
                    key={order.comandaId}
                    onClick={() => router.push(`/office/${order.comandaId}`)}
                    className="cursor-pointer border-b border-gray-100 last:border-0 hover:bg-gray-50"
                  >
                    <td className="px-2 py-3 break-words">
                      <span className="font-semibold text-gray-900">{order.num}</span>
                      {order.numWoo && (
                        <span className="block text-xs text-gray-500">Web {order.numWoo}</span>
                      )}
                    </td>
                    <td className="px-2 py-3 break-words text-gray-900">{order.client ?? '—'}</td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {order.poblacioDesti || '—'}
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {order.tarifa ?? '—'}
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {order.transportista ?? '—'}
                    </td>
                    <td className="px-2 py-3">
                      <Badge variant={estatBadgeVariant(order.estat)}>
                        {ESTAT_LABELS[order.estat] ?? order.estat}
                      </Badge>
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {formatData(order.dataComanda, false)}
                    </td>
                    <td className="hidden px-2 py-3 break-words text-gray-900 xl:table-cell">
                      {order.dataExpedicio ? formatData(order.dataExpedicio, false) : '—'}
                    </td>
                    <td className="px-2 py-3 break-words text-gray-900">
                      {order.dataLliurament ? formatData(order.dataLliurament, false) : '—'}
                    </td>
                    <td className="hidden px-2 py-3 text-right text-gray-900 xl:table-cell">
                      {formatDecimal(order.totalKg, 3)}
                    </td>
                    <td className="hidden px-2 py-3 text-right text-gray-900 xl:table-cell">
                      <CaixesCell bultos={order.bultos} petites={order.caixesPetites} />
                    </td>
                    <td className="hidden px-2 py-3 text-center xl:table-cell">
                      <input
                        type="checkbox"
                        checked={order.obsProduccio}
                        disabled
                        className="h-4 w-4 rounded border-gray-300 text-ink"
                      />
                    </td>
                    <td className="hidden px-2 py-3 text-center xl:table-cell">
                      <input
                        type="checkbox"
                        checked={(order.obsLliurament ?? '').trim().length > 0}
                        disabled
                        className="h-4 w-4 rounded border-gray-300 text-ink"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {paginacio && <Pagination paginacio={paginacio} onPageChange={setPagina} />}
        </>
      )}
    </div>
  );
}

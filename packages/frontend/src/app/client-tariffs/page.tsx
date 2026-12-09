'use client';

import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataCard, DataCardActions, DataCardField, DataCardGrid } from '@/components/ui/DataCard';
import { FilterBar } from '@/components/ui/FilterBar';
import { IconButton } from '@/components/ui/IconButton';
import { PageHeader } from '@/components/ui/PageHeader';
import { Pagination } from '@/components/ui/Pagination';
import { SearchInput } from '@/components/ui/SearchInput';
import { SimpleDropdown } from '@/components/ui/SimpleDropdown';
import { useClientTariffs, type ClientFormValues } from '@/hooks/useClientTariffs';
import { useRates } from '@/hooks/useRates';
import { ApiError, type ClientApi, type TipusClient } from '@/lib/api';
import { ClientFormModal } from './ClientFormModal';
import { TipusClientSelect } from './TipusClientSelect';
import { MIDA_PAGINA_LLISTATS } from '@/lib/paginacio';

const ALL_FEM = 'Totes';

function ClientTariffCard({
  client,
  onEdit,
  onDelete,
  onTipusChange,
}: {
  client: ClientApi;
  onEdit: () => void;
  onDelete: () => void;
  onTipusChange: (id: number, tipus: TipusClient) => Promise<void>;
}) {
  return (
    <DataCard>
      <p className="font-semibold text-gray-900">{client.codi}</p>
      <p className="text-sm text-gray-500">{client.nom}</p>

      <div className="mt-3">
        <DataCardGrid>
          <DataCardField label="Població">{client.poblacio ?? '—'}</DataCardField>
          <DataCardField label="Tarifa assignada">
            {client.tarifa ? <Badge>{client.tarifa.nom}</Badge> : '—'}
          </DataCardField>
          <DataCardField label="Tipus de client">
            <TipusClientSelect client={client} onChange={onTipusChange} />
          </DataCardField>
        </DataCardGrid>
      </div>

      <DataCardActions>
        <button
          type="button"
          onClick={onEdit}
          className="flex-1 rounded-full border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Editar client
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="flex-1 rounded-full border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
        >
          Eliminar
        </button>
      </DataCardActions>
    </DataCard>
  );
}

export default function ClientTariffsPage() {
  const [search, setSearch] = useState('');
  const [tariffFilter, setTariffFilter] = useState(ALL_FEM);
  const [formState, setFormState] = useState<{
    mode: 'create' | 'edit';
    client?: ClientApi;
  } | null>(null);

  // useRates() només per `tariffColumns` (llista completa, no paginada —
  // ver comentari a useRates.ts), no es toca `data` d'acá.
  const { tariffColumns } = useRates();

  const tariffFilterOptions = useMemo(
    () => [ALL_FEM, ...tariffColumns.map((tariff) => tariff.nom)],
    [tariffColumns],
  );
  const tarifaId = useMemo(
    () =>
      tariffFilter !== ALL_FEM
        ? tariffColumns.find((item) => item.nom === tariffFilter)?.id
        : undefined,
    [tariffFilter, tariffColumns],
  );

  // Migració server-side: `tariffFilter` es filtrava client-side sobre
  // `data` (només els 20 clients de la pàgina
  // actual) — `useClientTariffs()` mai detectava el canvi (no formava part
  // de `clientFilters`) i `pagina` no es resetejava mai. Ara viatja com a
  // `tarifaId` real (GET /clients?tarifaId=, confirmat contra clients.ts),
  // mateix criteri que `cerca` (ja server-side des d'abans).
  const clientFilters = useMemo(
    () => ({
      ...(search.trim() ? { cerca: search.trim() } : {}),
      ...(tarifaId !== undefined ? { tarifaId } : {}),
    }),
    [search, tarifaId],
  );
  const {
    data,
    paginacio,
    setPagina,
    isLoading,
    error,
    refetch,
    createClient,
    editClient,
    setClientTipus,
    deleteClient,
  } = useClientTariffs(clientFilters, { mida: MIDA_PAGINA_LLISTATS });

  async function handleSave(values: ClientFormValues) {
    if (formState?.mode === 'edit' && formState.client) {
      await editClient(formState.client.id, values);
    } else {
      await createClient(values);
    }
    setFormState(null);
  }

  // Punt 62: només s'elimina si no té comandes; si en té, el missatge del
  // backend (quantes, i que s'han d'eliminar primer) surt al diàleg.
  const [toDelete, setToDelete] = useState<ClientApi | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  function askDelete(client: ClientApi) {
    setDeleteError(null);
    setToDelete(client);
  }

  async function handleDelete() {
    if (!toDelete) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await deleteClient(toDelete.id);
      setToDelete(null);
    } catch (caught) {
      setDeleteError(
        caught instanceof ApiError ? caught.message : "No s'ha pogut eliminar el client.",
      );
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Fitxes de clients"
        subtitle="Fitxes dels clients"
        action={{
          label: 'Nou client',
          icon: <Plus className="h-4 w-4" />,
          onClick: () => setFormState({ mode: 'create' }),
        }}
      />

      <FilterBar>
        <SearchInput label="Cerca client (codi o nom)" value={search} onChange={setSearch} />
        <SimpleDropdown
          label="Tarifa"
          options={tariffFilterOptions}
          value={tariffFilter}
          onChange={setTariffFilter}
        />
      </FilterBar>

      {isLoading && <p className="text-sm text-gray-500">Carregant...</p>}
      {error && (
        <div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
          <p className="text-sm text-red-600">
            No s&apos;han pogut carregar els clients: {error.message}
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
            {data.map((client) => (
              <ClientTariffCard
                key={client.id}
                client={client}
                onEdit={() => setFormState({ mode: 'edit', client })}
                onDelete={() => askDelete(client)}
                onTipusChange={setClientTipus}
              />
            ))}
          </div>

          <div className="hidden overflow-x-auto rounded-xl border border-gray-200 bg-white md:block">
            <table className="w-full table-fixed text-sm">
              <thead className="border-b border-gray-200">
                <tr>
                  <th className="w-[12%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Codi
                  </th>
                  <th className="w-[26%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Client
                  </th>
                  <th className="w-[18%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Població
                  </th>
                  <th className="w-[18%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Tarifa assignada
                  </th>
                  <th className="w-[14%] px-2 py-2 text-left font-medium text-gray-500 break-words">
                    Tipus de client
                  </th>
                  <th className="w-[12%] px-2 py-2 text-right font-medium text-gray-500 break-words">
                    Accions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.map((client) => (
                  <tr key={client.id} className="border-b border-gray-100 last:border-0">
                    <td className="px-2 py-3 break-words">
                      <span className="font-semibold text-gray-900">{client.codi}</span>
                    </td>
                    <td className="px-2 py-3 break-words text-gray-900">{client.nom}</td>
                    <td className="px-2 py-3 break-words text-gray-900">
                      {client.poblacio ?? '—'}
                    </td>
                    <td className="px-2 py-3 break-words">
                      {client.tarifa ? <Badge>{client.tarifa.nom}</Badge> : '—'}
                    </td>
                    <td className="px-2 py-3">
                      <TipusClientSelect client={client} onChange={setClientTipus} />
                    </td>
                    <td className="px-2 py-3 text-right">
                      <div className="flex justify-end gap-1">
                        <IconButton
                          variant="edit"
                          label="Editar client"
                          onClick={() => setFormState({ mode: 'edit', client })}
                        />
                        <IconButton
                          variant="delete"
                          label="Eliminar client"
                          onClick={() => askDelete(client)}
                        />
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

      <ClientFormModal
        key={formState ? (formState.client?.id ?? 'create') : 'closed'}
        mode={formState?.mode ?? 'create'}
        initialData={formState?.client}
        tariffColumns={tariffColumns}
        isOpen={formState !== null}
        onClose={() => setFormState(null)}
        onSave={handleSave}
      />

      <ConfirmDialog
        isOpen={toDelete !== null}
        title="Eliminar client"
        message={`Segur que vols eliminar «${toDelete?.nom ?? toDelete?.codi ?? ''}»? No es pot desfer. Si té comandes, no s'eliminarà: primer s'han d'eliminar les comandes.`}
        confirmLabel="Eliminar"
        confirmingLabel="Eliminant..."
        onConfirm={handleDelete}
        onCancel={() => setToDelete(null)}
        errorMessage={deleteError}
        isConfirming={isDeleting}
      />
    </div>
  );
}

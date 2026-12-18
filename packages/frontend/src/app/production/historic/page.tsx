'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataCard, DataCardField, DataCardGrid } from '@/components/ui/DataCard';
import { DateInput } from '@/components/ui/DateInput';
import { ClearFiltersButton, FilterBar } from '@/components/ui/FilterBar';
import { IconButton } from '@/components/ui/IconButton';
import { PageHeader } from '@/components/ui/PageHeader';
import { usePorcsSetmana } from '@/hooks/usePorcsSetmana';
import { ApiError, type PorcsSetmanaApi } from '@/lib/api';
import { formatData } from '@/lib/dates';
import { formatNombre } from '@/lib/decimals';
import { descarregarPdfHistoricPorcs } from '@/lib/ordersPdf';
import { formatDia, formatSetmana } from '@/lib/setmanes';

/**
 * Punt 70 (17/12/2026): històric dels porcs decidits cada setmana, per a la
 * traçabilitat i les inspeccions. S'hi arriba des del Panell Producció, que
 * és on es desen.
 */
export default function HistoricPorcsPage() {
  const [dataDes, setDataDes] = useState('');
  const [dataFins, setDataFins] = useState('');
  // Mentre s'escriu l'any, el camp passa per 0002, 0020...: encara no filtra.
  const desEfectiu = dataDes >= '2000' ? dataDes : '';
  const finsEfectiu = dataFins >= '2000' ? dataFins : '';
  const { data, isLoading, error, refetch, eliminar } = usePorcsSetmana({
    dataDes: desEfectiu,
    dataFins: finsEfectiu,
  });

  const [toDelete, setToDelete] = useState<PorcsSetmanaApi | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  // Error que es mostra a la pàgina: del PDF, o en eliminar una fila que ja ha canviat.
  const [pageError, setPageError] = useState<string | null>(null);

  const totalPorcs = data.reduce((suma, fila) => suma + fila.porcs, 0);
  const potImprimir = !isLoading && !error && data.length > 0;

  async function handleDelete() {
    if (!toDelete) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await eliminar(toDelete);
      setToDelete(null);
    } catch (caught) {
      if (
        caught instanceof ApiError &&
        (caught.codi === 'CONFLICTE' || caught.codi === 'NO_TROBAT')
      ) {
        // La fila que es veia ja no és la bona: la llista s'acaba de recarregar.
        setToDelete(null);
        setPageError(caught.message);
        return;
      }
      setDeleteError(
        caught instanceof ApiError ? caught.message : "No s'ha pogut eliminar la setmana.",
      );
    } finally {
      setIsDeleting(false);
    }
  }

  async function handlePrint() {
    setIsPrinting(true);
    setPageError(null);
    try {
      await descarregarPdfHistoricPorcs({
        setmanes: data,
        filtres: [
          ...(desEfectiu ? [`Des del ${formatDia(desEfectiu)}`] : []),
          ...(finsEfectiu ? [`Fins al ${formatDia(finsEfectiu)}`] : []),
        ],
      });
    } catch {
      setPageError("No s'ha pogut generar el PDF.");
    } finally {
      setIsPrinting(false);
    }
  }

  function askDelete(fila: PorcsSetmanaApi) {
    setDeleteError(null);
    setPageError(null);
    setToDelete(fila);
  }

  return (
    <div>
      <Link
        href="/production"
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-gray-500 hover:text-gray-900"
      >
        <ArrowLeft className="h-4 w-4" />
        Panell Producció
      </Link>
      <PageHeader
        title="Històric de porcs"
        subtitle="Porcs que s'ha decidit fer cada setmana."
        right={
          <button
            type="button"
            onClick={handlePrint}
            disabled={!potImprimir || isPrinting}
            className="flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Printer className="h-4 w-4" />
            {isPrinting ? 'Generant...' : 'Imprimir històric'}
          </button>
        }
      />
      {pageError && <p className="mb-4 text-sm text-red-600">{pageError}</p>}

      <FilterBar>
        <DateInput label="Des de" value={dataDes} onChange={setDataDes} />
        <DateInput label="Fins a" value={dataFins} onChange={setDataFins} />
        <ClearFiltersButton
          onClick={() => {
            setDataDes('');
            setDataFins('');
          }}
        />
      </FilterBar>

      {isLoading && <p className="text-sm text-gray-500">Carregant...</p>}
      {error && (
        <div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
          <p className="text-sm text-red-600">
            No s&apos;ha pogut carregar l&apos;històric: {error.message}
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
      {!isLoading && !error && data.length === 0 && (
        <p className="text-sm text-gray-500">
          {desEfectiu || finsEfectiu
            ? 'No hi ha cap setmana guardada en aquest període.'
            : 'Encara no hi ha cap setmana guardada. Es guarden des del Panell Producció.'}
        </p>
      )}

      {!isLoading && !error && data.length > 0 && (
        <>
          <p className="mb-3 text-sm text-gray-600">
            {data.length} {data.length === 1 ? 'setmana' : 'setmanes'} ·{' '}
            <span className="font-bold text-gray-900">{formatNombre(totalPorcs)}</span>{' '}
            {totalPorcs === 1 ? 'porc' : 'porcs'}
          </p>
          <div className="flex flex-col gap-3 md:hidden">
            {data.map((fila) => (
              <DataCard key={fila.setmana}>
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-gray-900">{formatSetmana(fila.setmana)}</p>
                  <IconButton
                    variant="delete"
                    label="Eliminar setmana"
                    onClick={() => askDelete(fila)}
                  />
                </div>
                <div className="mt-2">
                  <DataCardGrid>
                    <DataCardField label="Porcs">{formatNombre(fila.porcs)}</DataCardField>
                    <DataCardField label="Guardat per">{fila.desatPer ?? '—'}</DataCardField>
                    <DataCardField label="Guardat el">
                      {formatData(fila.desatEl, true)}
                    </DataCardField>
                  </DataCardGrid>
                </div>
              </DataCard>
            ))}
          </div>

          <div className="hidden overflow-x-auto rounded-xl border border-gray-200 bg-white md:block">
            <table className="w-full table-fixed text-sm">
              <thead className="border-b border-gray-200">
                <tr className="text-gray-500">
                  <th className="w-[32%] px-3 py-2 text-left font-medium">Setmana</th>
                  <th className="w-[12%] px-3 py-2 text-right font-medium">Porcs</th>
                  <th className="w-[26%] px-3 py-2 text-left font-medium">Guardat per</th>
                  <th className="w-[20%] px-3 py-2 text-left font-medium">Guardat el</th>
                  <th className="w-[10%] px-3 py-2 text-right font-medium">Accions</th>
                </tr>
              </thead>
              <tbody>
                {data.map((fila) => (
                  <tr key={fila.setmana} className="border-b border-gray-100 last:border-0">
                    <td className="px-3 py-3 font-semibold text-gray-900">
                      {formatSetmana(fila.setmana)}
                    </td>
                    <td className="px-3 py-3 text-right font-bold text-gray-900">
                      {formatNombre(fila.porcs)}
                    </td>
                    <td className="px-3 py-3 break-words text-gray-900">{fila.desatPer ?? '—'}</td>
                    <td className="px-3 py-3 text-gray-900">{formatData(fila.desatEl, true)}</td>
                    <td className="px-3 py-3">
                      <div className="flex justify-end">
                        <IconButton
                          variant="delete"
                          label="Eliminar setmana"
                          onClick={() => askDelete(fila)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <ConfirmDialog
        isOpen={toDelete !== null}
        title="Eliminar setmana"
        message={
          toDelete
            ? `Segur que vols eliminar els ${formatNombre(toDelete.porcs)} porcs guardats de la setmana del ${formatSetmana(toDelete.setmana)}? No es pot desfer.`
            : ''
        }
        confirmLabel="Eliminar"
        onConfirm={handleDelete}
        onCancel={() => setToDelete(null)}
        errorMessage={deleteError}
        isConfirming={isDeleting}
      />
    </div>
  );
}

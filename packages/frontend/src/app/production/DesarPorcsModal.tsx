'use client';

import { useState } from 'react';
import { DateInput } from '@/components/ui/DateInput';
import { Modal } from '@/components/ui/Modal';
import { usePorcsSetmana } from '@/hooks/usePorcsSetmana';
import { ApiError } from '@/lib/api';
import { formatNombre } from '@/lib/decimals';
import { formatSetmana, setmanaPerDesar, setmanaProposada } from '@/lib/setmanes';

/**
 * Punt 70: desa els porcs decidits per a una setmana. Es munta només quan
 * s'obre. Si la setmana ja té un número, avisa i el botó passa a «Canviar».
 */
export function DesarPorcsModal({
  porcs,
  onClose,
  onSaved,
}: {
  porcs: number;
  onClose: () => void;
  onSaved: (setmana: string) => void;
}) {
  // Qualsevol dia de la setmana val: es desa amb el seu dilluns.
  const [dia, setDia] = useState(setmanaProposada);
  const [errorDesar, setErrorDesar] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const setmana = setmanaPerDesar(dia);

  // Amb el dia buit (setmana null) es consulten totes: no es fa servir.
  const { data, isLoading, error, refetch, desar } = usePorcsSetmana({
    dataDes: setmana ?? '',
    dataFins: setmana ?? '',
  });
  const desada = data.find((fila) => fila.setmana === setmana) ?? null;
  const jaHiEs = desada?.porcs === porcs;

  async function handleSave() {
    if (!setmana) return;
    setErrorDesar(null);
    setIsSaving(true);
    try {
      await desar(setmana, { porcs, porcsActuals: desada?.porcs ?? null });
      onSaved(setmana);
    } catch (caught) {
      setErrorDesar(
        caught instanceof ApiError ? caught.message : "No s'han pogut desar els porcs.",
      );
      setIsSaving(false);
    }
  }

  return (
    <Modal isOpen onClose={onClose} title="Guardar els porcs de la setmana">
      <p className="text-sm text-gray-600">
        Porcs per elaborar: <span className="font-bold text-gray-900">{formatNombre(porcs)}</span>
      </p>
      <div className="mt-4">
        <DateInput
          label="Setmana (tria'n qualsevol dia)"
          value={dia}
          onChange={(valor) => {
            setDia(valor);
            setErrorDesar(null);
          }}
        />
        <p className="mt-1.5 text-sm text-gray-900">
          {setmana ? `Setmana del ${formatSetmana(setmana)}` : 'Tria un dia vàlid.'}
        </p>
      </div>
      {setmana && !isLoading && desada && (
        <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {jaHiEs
            ? `Aquesta setmana ja té ${formatNombre(desada.porcs)} porcs guardats.`
            : `Aquesta setmana ja té ${formatNombre(desada.porcs)} porcs guardats. Vols canviar-ho per ${formatNombre(porcs)}?`}
        </p>
      )}
      {(errorDesar ?? error) && (
        <p className="mt-3 text-sm text-red-600">
          {errorDesar ?? error?.message}
          {error && (
            <button type="button" onClick={refetch} className="ml-2 font-semibold underline">
              Torna-ho a provar
            </button>
          )}
        </p>
      )}
      <div className="mt-6 flex items-center justify-between">
        <button
          type="button"
          onClick={onClose}
          className="text-sm font-medium text-gray-500 hover:text-gray-700"
        >
          Cancel·lar
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={!setmana || isLoading || error !== null || jaHiEs || isSaving}
          className="rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSaving ? 'Guardant...' : desada ? 'Canviar' : 'Guardar'}
        </button>
      </div>
    </Modal>
  );
}

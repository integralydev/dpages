import { formatNombre } from '@/lib/decimals';
import { tipusCaixes } from '@/lib/caixes';

/** Punt 61: total de caixes i, a sota, quantes són grans i petites. */
export function CaixesCell({ bultos, petites }: { bultos: number | null; petites: number | null }) {
  const tipus = tipusCaixes(bultos, petites);
  return (
    <>
      {bultos === null ? '—' : formatNombre(bultos)}
      {tipus && <span className="block text-xs text-gray-500">{tipus}</span>}
    </>
  );
}

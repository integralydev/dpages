'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  obtenirTotesLesPagines,
  type PorcsSetmanaApi,
  type PorcsSetmanaEntradaApi,
  type RespostaPaginada,
} from '@/lib/api';

/**
 * Punt 70: porcs desats per setmana, dins d'un període (buit = totes).
 * Sense paginar: són unes 52 files l'any.
 */
export function usePorcsSetmana({ dataDes, dataFins }: { dataDes: string; dataFins: string }) {
  const [data, setData] = useState<PorcsSetmanaApi[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // Fetch a un sistema extern (API): mateix patró que la resta de hooks.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsLoading(true);
    setError(null);

    obtenirTotesLesPagines((pagina) =>
      api.get<RespostaPaginada<PorcsSetmanaApi>>('/porcs-setmana', {
        mida: 200,
        pagina,
        ...(dataDes ? { dataDes } : {}),
        ...(dataFins ? { dataFins } : {}),
      }),
    )
      .then((dades) => {
        if (!cancelled) setData(dades);
      })
      .catch((caught) => {
        if (!cancelled) {
          setData([]);
          setError(
            caught instanceof ApiError
              ? caught
              : new ApiError('ERROR_XARXA', 'Error desconegut.', null),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [reloadToken, dataDes, dataFins]);

  const refetch = useCallback(() => setReloadToken((token) => token + 1), []);

  const desar = useCallback(
    async (setmana: string, valors: PorcsSetmanaEntradaApi) => {
      try {
        await api.put<PorcsSetmanaApi>(`/porcs-setmana/${setmana}`, valors);
      } finally {
        // També si falla: un 409 vol dir que algú altre ha canviat el valor.
        refetch();
      }
    },
    [refetch],
  );

  const eliminar = useCallback(
    async ({ setmana, porcs }: PorcsSetmanaApi) => {
      try {
        await api.delete<void>(`/porcs-setmana/${setmana}?porcsActuals=${porcs}`);
      } finally {
        refetch();
      }
    },
    [refetch],
  );

  return { data, isLoading, error, refetch, desar, eliminar };
}

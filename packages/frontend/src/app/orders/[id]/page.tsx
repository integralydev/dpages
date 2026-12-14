'use client';

import { ArrowLeft, Copy, FileText } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { GuardedLink } from '@/components/ui/GuardedLink';
import { useCarriers } from '@/hooks/useCarriers';
import { useCatalog } from '@/hooks/useCatalog';
import { useClientTariffs } from '@/hooks/useClientTariffs';
import { useNavigationGuard } from '@/hooks/useNavigationGuard';
import { extractComandaErrorMessage, type OrderLineChanges, useOrders } from '@/hooks/useOrders';
import { useOrigensComanda } from '@/hooks/useOrigensComanda';
import { useRates } from '@/hooks/useRates';
import { api, ApiError, type ComandaDetallApi, type ComandaDuplicadaApi } from '@/lib/api';
import { datesCapcaleraEnFases } from '@/lib/datesEnFases';
import { duplicarComandes } from '@/lib/duplicarComandes';
import { eliminarComanda, potEliminarComanda } from '@/lib/eliminarComanda';
import { descarregarPdfComandes } from '@/lib/ordersPdf';
import { AvisosClient } from '../AvisosClient';
import { OrderForm, type OrderFormHandle } from '../OrderForm';
import { ResultatDuplicatDialog } from '../ResultatDuplicatDialog';
import { useAlcadaBarraFixa } from '@/hooks/useAlcadaBarraFixa';

// Avís específic quan el "Desar" falla DESPRÉS d'haver-hi hagut algun
// DELETE de línia real i exitós en aquesta sessió d'edició — el pedido
// pot haver quedat a mitges (línia vella ja eliminada, canvis nous no
// guardats). S'afegeix al missatge real de l'error (mai el reemplaça:
// perdre el detall concret del que va fallar seria un pas enrere), no és
// un missatge genèric nou.
const AVIS_LINIA_JA_ELIMINADA =
  "Alguna línia ja s'ha eliminat correctament, però els canvis nous no s'han guardat — revisa la comanda abans de tornar-ho a intentar.";

function ambAvisSiCal(missatge: string, hiHaLiniaEliminada: boolean): string {
  return hiHaLiniaEliminada ? `${missatge} ${AVIS_LINIA_JA_ELIMINADA}` : missatge;
}

export default function OrderDetailPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { editOrder, deleteLine, markIncidence, reviewIncidence, addLine, reorderLines, editLine } =
    useOrders();
  const { data: clients } = useClientTariffs();
  const { tariffColumns } = useRates();
  const { data: carriers } = useCarriers();
  const { data: products } = useCatalog();
  const { data: origins } = useOrigensComanda();
  const formRef = useRef<OrderFormHandle>(null);
  // Alçada de la barra fixa, per als títols fixos de les línies (OrderForm).
  const { mesurar: mesurarBarraFixa, estil: estilBarraFixa } = useAlcadaBarraFixa();
  const { setIsDirty } = useNavigationGuard();
  // Còpia local de l'estat "canvis sense desar" per al botó Duplicar.
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const [order, setOrder] = useState<ComandaDetallApi | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lineWarning, setLineWarning] = useState<string | null>(null);
  // Borrar una línia existent és un DELETE real i immediat (no espera al
  // "Desar" — ver comentari a OrderForm.tsx, removeLine). Si després
  // d'això el "Desar" falla (afegir la línia de recanvi, o qualsevol
  // altra cosa), el pedido queda a mitges: la línia vella ja no hi és,
  // però els canvis nous tampoc s'han guardat. Es trackeja acá (mateix
  // component on viu handleDeleteLine i handleSave) perquè el missatge
  // d'error ho pugui advertir explícitament, en comptes de mostrar el
  // mateix text que qualsevol altre fallo de guardat.
  const [hasDeletedLineThisSession, setHasDeletedLineThisSession] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [hasDateErrors, setHasDateErrors] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [incidenceDetall, setIncidenceDetall] = useState('');
  const [incidenceError, setIncidenceError] = useState<string | null>(null);
  const [isMarkingIncidence, setIsMarkingIncidence] = useState(false);

  // Issue #15 — mateix criteri que orders/new/page.tsx: neteja el flag
  // global en desmuntar-se perquè no quedi bloquejant la resta de l'app.
  useEffect(() => () => setIsDirty(false), [setIsDirty]);

  // Se pide por id directo (GET /comandes/:id), no se busca en una lista ya
  // cargada — mismo criterio que Catàleg. `congelada` viene ya resuelto acá
  // (ComandaDetallApi.congelada/congelatA), así que la pantalla puede
  // deshabilitar la edición desde el arranque, sin esperar a un 409.
  useEffect(() => {
    let cancelled = false;
    // Fetch a un sistema extern (API): el reset síncron d'isLoading/error
    // just abans de cridar-lo és el patró de React per a data fetching en
    // efectes, no un valor derivable durant el render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsLoading(true);
    setLoadError(null);

    api
      .get<ComandaDetallApi>(`/comandes/${params.id}`)
      .then((resposta) => {
        if (!cancelled) setOrder(resposta);
      })
      .catch((caught) => {
        if (!cancelled) {
          setLoadError(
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
  }, [params.id, reloadToken]);

  async function handleSave(
    values: Parameters<typeof editOrder>[1],
    lineChanges: OrderLineChanges,
  ) {
    if (!order) return;
    setSaveError(null);
    setLineWarning(null);
    setIsSaving(true);

    // El backend valida cada crida contra el que JA hi ha guardat (la
    // capçalera contra les línies guardades i cada línia contra la
    // capçalera guardada). Per poder moure capçalera i línies alhora (per
    // exemple, passar una comanda a la setmana vinent) es desa en tres
    // fases: capçalera amb les dates més amples entre les velles i les
    // noves, línies, i capçalera amb les dates definitives. Ver
    // `datesCapcaleraEnFases`.
    const { fase1, calFase3 } = datesCapcaleraEnFases(
      {
        dataProduccio: order.dataProduccio,
        dataExpedicio: order.dataExpedicio,
        dataLliurament: order.dataLliurament,
      },
      {
        dataProduccio: values.dataProduccio,
        dataExpedicio: values.dataExpedicio,
        dataLliurament: values.dataLliurament,
      },
    );

    let headerFailed = false;
    function errorCapcalera(caught: unknown) {
      headerFailed = true;
      setSaveError(
        ambAvisSiCal(
          extractComandaErrorMessage(caught, "No s'ha pogut desar la comanda."),
          hasDeletedLineThisSession,
        ),
      );
    }

    try {
      await editOrder(order.id, { ...values, ...fase1 });
    } catch (caught) {
      errorCapcalera(caught);
    }

    // Una llamada por línia nova/editada (el backend no ofereix un
    // endpoint batch). Cap error interromp les altres: es guarden totes
    // les que es puguin i s'avisa amb el detall de les que han fallat.
    // El cas delicat: editar NOMÉS la capçalera (headerFailed amunt)
    // també pot xocar amb una línia existent que ni tan sols
    // s'estigui tocant en aquest request (ver comentari a comandes.ts,
    // PATCH /comandes/:id) — extractComandaErrorMessage ja inclou quina
    // línia és, encara que aquí no hi hagi cap `lineChanges` que la referenci.
    const lineErrors: string[] = [];
    // Tasca 37: id real de cada línia nova (la que no hi era abans del
    // POST), per poder enviar després l'ordre de pantalla.
    const idsConeguts = new Set(order.linies.map((linia) => linia.id));
    const idReal = new Map<number, number>();
    for (const [index, novaLinia] of lineChanges.novaLinies.entries()) {
      try {
        const actualitzada = await addLine(order.id, novaLinia);
        const creada = actualitzada.linies.find((linia) => !idsConeguts.has(linia.id));
        if (creada) {
          idsConeguts.add(creada.id);
          idReal.set(lineChanges.novaLiniesIds[index]!, creada.id);
        }
      } catch (caught) {
        lineErrors.push(extractComandaErrorMessage(caught, "No s'ha pogut afegir una línia."));
      }
    }
    for (const { liniaId, patch } of lineChanges.liniesEditades) {
      try {
        await editLine(order.id, liniaId, patch);
      } catch (caught) {
        lineErrors.push(extractComandaErrorMessage(caught, "No s'ha pogut editar una línia."));
      }
    }
    // Una línia nova que no s'ha pogut crear no existeix al backend: fora
    // de la llista (si no, la rebutjaria sencera).
    if (lineChanges.ordreLinies) {
      const ids = lineChanges.ordreLinies
        .map((id) => (id < 0 ? idReal.get(id) : id))
        .filter((id): id is number => id !== undefined);
      try {
        await reorderLines(order.id, ids);
      } catch (caught) {
        lineErrors.push(
          extractComandaErrorMessage(caught, "No s'ha pogut desar l'ordre de les línies."),
        );
      }
    }
    if (calFase3 && !headerFailed) {
      try {
        await api.patch<ComandaDetallApi>(`/comandes/${order.id}`, {
          dataProduccio: values.dataProduccio,
          dataExpedicio: values.dataExpedicio,
          dataLliurament: values.dataLliurament,
        });
      } catch (caught) {
        errorCapcalera(caught);
      }
    }
    if (lineErrors.length > 0) {
      setLineWarning(ambAvisSiCal(lineErrors.join(' '), hasDeletedLineThisSession));
    }

    setIsSaving(false);
    if (!headerFailed && lineErrors.length === 0) {
      router.push('/orders');
    } else {
      setReloadToken((token) => token + 1);
    }
  }

  async function handleDeleteLine(liniaId: number) {
    if (!order) return;
    await deleteLine(order.id, liniaId);
    // Si `deleteLine` llença, aquesta línia no s'arriba a executar — només
    // marca el flag quan el DELETE ha estat realment exitós.
    setHasDeletedLineThisSession(true);
    setReloadToken((token) => token + 1);
  }

  // Tasca 17: duplica la comanda tal com està desada (per això cal desar
  // abans si hi ha canvis pendents).
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [duplicades, setDuplicades] = useState<ComandaDuplicadaApi[] | null>(null);

  async function handleDuplicate() {
    if (!order) return;
    setIsDuplicating(true);
    setDuplicateError(null);
    try {
      setDuplicades(await duplicarComandes([order.id]));
    } catch (caught) {
      setDuplicateError(
        caught instanceof ApiError
          ? `No s'ha pogut duplicar la comanda: ${caught.message}`
          : "No s'ha pogut duplicar la comanda.",
      );
    } finally {
      setIsDuplicating(false);
    }
  }

  // Tasca 13: la comanda desada, en PDF.
  const [isPrinting, setIsPrinting] = useState(false);

  async function handlePrint() {
    if (!order) return;
    setIsPrinting(true);
    setDuplicateError(null);
    try {
      await descarregarPdfComandes({
        comandes: [order],
        clients: new Map(clients.map((client) => [client.id, client])),
        originLabel: (codi) => origins.find((origin) => origin.codi === codi)?.nom ?? codi,
      });
    } catch {
      setDuplicateError("No s'ha pogut generar el PDF de la comanda.");
    } finally {
      setIsPrinting(false);
    }
  }

  // Tasca 14: eliminar la comanda (només si no té res generat).
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleConfirmDelete() {
    if (!order) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await eliminarComanda(order.id);
      setIsDirty(false);
      router.push('/orders');
    } catch (caught) {
      setDeleteError(
        caught instanceof ApiError ? caught.message : "No s'ha pogut eliminar la comanda.",
      );
      setIsDeleting(false);
    }
  }

  // ADR-027: només es refresquen les incidències — el formulari pot tenir
  // canvis sense desar i no s'ha de tornar a carregar.
  async function handleReviewIncidence(incidenciaId: string) {
    if (!order) return;
    const actualitzada = await reviewIncidence(order.id, incidenciaId);
    setOrder((anterior) =>
      anterior ? { ...anterior, incidencies: actualitzada.incidencies } : anterior,
    );
  }

  async function handleConfirmIncidence() {
    if (!order) return;
    setIsMarkingIncidence(true);
    setIncidenceError(null);
    try {
      await markIncidence(order.id, incidenceDetall.trim());
      setConfirmOpen(false);
      setIncidenceDetall('');
      setReloadToken((token) => token + 1);
    } catch (caught) {
      setIncidenceError(
        caught instanceof ApiError ? caught.message : "No s'ha pogut marcar la incidència.",
      );
    } finally {
      setIsMarkingIncidence(false);
    }
  }

  return (
    <div style={estilBarraFixa}>
      {/* Issue #15 — mateix patró que orders/new/page.tsx: sticky (no
          fixed), sense marge negatiu, top-14 a mòbil per la barra fixa
          del Sidebar, lg:top-0 en desktop. */}
      <div
        ref={mesurarBarraFixa}
        className="sticky top-14 z-20 mb-8 flex flex-wrap items-center justify-between gap-4 bg-[var(--background)] py-3 lg:top-0"
      >
        <div className="flex items-center gap-4">
          <GuardedLink
            href="/orders"
            className="flex items-center gap-1 text-sm font-medium text-gray-500 hover:text-gray-700"
          >
            <ArrowLeft className="h-4 w-4" />
            Tornar
          </GuardedLink>
          <h1 className="text-2xl font-bold text-gray-900 lg:text-3xl">
            Comanda {order?.num ?? params.id}
          </h1>
          {order?.congelada && <Badge variant="neutral">Congelada</Badge>}
        </div>
        {order && (
          <div className="flex flex-wrap items-center gap-3">
            {potEliminarComanda(order) && (
              <button
                type="button"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteOpen(true);
                }}
                className="rounded-full border border-red-300 px-5 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50"
              >
                Eliminar comanda
              </button>
            )}
            {order.estat !== 'amb_incidencia' &&
              order.estat !== 'cancellada' &&
              !order.congelada && (
                <button
                  type="button"
                  onClick={() => {
                    setIncidenceError(null);
                    setIncidenceDetall('');
                    setConfirmOpen(true);
                  }}
                  className="rounded-full border border-red-300 px-5 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50"
                >
                  Marcar com a incidència
                </button>
              )}
            <button
              type="button"
              onClick={handlePrint}
              disabled={isPrinting || hasUnsavedChanges}
              title={hasUnsavedChanges ? "Desa els canvis abans d'imprimir la comanda" : undefined}
              className="flex items-center gap-2 rounded-full border border-gray-300 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <FileText className="h-4 w-4" />
              {isPrinting ? 'Generant PDF...' : 'Imprimir comanda'}
            </button>
            <button
              type="button"
              onClick={handleDuplicate}
              disabled={isDuplicating || hasUnsavedChanges}
              title={hasUnsavedChanges ? 'Desa els canvis abans de duplicar la comanda' : undefined}
              className="flex items-center gap-2 rounded-full border border-gray-300 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Copy className="h-4 w-4" />
              {isDuplicating ? 'Duplicant...' : 'Duplicar comanda'}
            </button>
            <button
              type="button"
              onClick={() => formRef.current?.submit()}
              disabled={isSaving || order.congelada || hasDateErrors}
              className="rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSaving ? 'Desant...' : 'Desar'}
            </button>
          </div>
        )}
      </div>

      {isLoading && <p className="text-sm text-gray-500">Carregant...</p>}
      {loadError && (
        <div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
          <p className="text-sm text-red-600">
            No s&apos;ha pogut carregar la comanda: {loadError.message}
          </p>
          <button
            type="button"
            onClick={() => setReloadToken((token) => token + 1)}
            className="shrink-0 rounded-full border border-red-300 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            Torna-ho a provar
          </button>
        </div>
      )}

      {saveError && <p className="mb-4 text-sm text-red-600">{saveError}</p>}
      {duplicateError && <p className="mb-4 text-sm text-red-600">{duplicateError}</p>}
      {lineWarning && <p className="mb-4 text-sm text-amber-700">{lineWarning}</p>}

      {order && (
        <AvisosClient
          incidencies={order.incidencies}
          teClient={order.client !== null}
          onRevisar={handleReviewIncidence}
        />
      )}

      {order && (
        <OrderForm
          ref={formRef}
          mode="edit"
          initialData={order}
          isFrozen={order.congelada}
          clients={clients}
          tariffs={tariffColumns}
          carriers={carriers}
          products={products}
          origins={origins}
          onSave={handleSave}
          onDeleteLine={handleDeleteLine}
          onDateErrorsChange={setHasDateErrors}
          onDirtyChange={(dirty) => {
            setIsDirty(dirty);
            setHasUnsavedChanges(dirty);
          }}
        />
      )}

      <ConfirmDialog
        isOpen={deleteOpen}
        title="Eliminar comanda"
        message={`Vols eliminar la comanda ${order?.num ?? ''}? S'esborrarà amb totes les seves línies i no es pot desfer.`}
        confirmLabel="Eliminar"
        cancelLabel="Cancel·lar"
        errorMessage={deleteError}
        isConfirming={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          setDeleteOpen(false);
          setDeleteError(null);
        }}
      />

      <ResultatDuplicatDialog
        creades={duplicades}
        onClose={() => setDuplicades(null)}
        onOpen={(id) => {
          setDuplicades(null);
          router.push(`/orders/${id}`);
        }}
      />

      <ConfirmDialog
        isOpen={confirmOpen}
        title="Marcar com a incidència"
        message={`Vols marcar la comanda ${order?.num ?? ''} com a incidència?`}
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
          setConfirmOpen(false);
          setIncidenceError(null);
          setIncidenceDetall('');
        }}
      />
    </div>
  );
}

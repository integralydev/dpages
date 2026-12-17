import type {
  ComandaDetallApi,
  PanellCompresApi,
  PanellEmpaquetatApi,
  PanellObradorAcumulatApi,
  PanellObradorApi,
  PanellOficinaApi,
} from '@dpages/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { construirServidor as construirServidorType } from '../../servidor.js';
import {
  cuerpoJson,
  type EntornTestApi,
  netejarEntornApi,
  prepararEntornApi,
} from './test-suport.js';

describe('API negoci — /panells (Postgres real, esquema aislado)', () => {
  let entorn: EntornTestApi;
  let construirServidor: typeof construirServidorType;
  let producteId: number;

  beforeAll(async () => {
    entorn = await prepararEntornApi('panells');
    construirServidor = entorn.construirServidor;

    const producte = await entorn.poolTest.query<{ id_seq: string }>(
      `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus)
       VALUES ('LLF01', 'Llom fresc de porc', '1.250', '9.86', 'simple') RETURNING id_seq`,
    );
    producteId = Number(producte.rows[0]!.id_seq);

    const fastify = construirServidor();
    // 3 pedidos con la misma línea — más que la página (mida=2) para
    // verificar que `totals` cubre TODO lo filtrado, no sólo la página.
    for (let i = 0; i < 3; i++) {
      await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 2 }],
        },
      });
    }
    await fastify.close();
  });

  afterAll(() => netejarEntornApi(entorn));

  it('GET /panells/oficina: totals cubre todo lo filtrado, no sólo la página visible', async () => {
    const fastify = construirServidor();
    const res = await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina?mida=2' });

    expect(res.statusCode).toBe(200);
    const cuerpo = cuerpoJson<PanellOficinaApi>(res);
    expect(cuerpo.dades).toHaveLength(2); // página de 2
    expect(cuerpo.totals.comandes).toBe(3); // total real, no la página
    expect(cuerpo.totals.linies).toBe(3);
    expect(cuerpo.paginacio).toEqual({ pagina: 1, mida: 2, total: 3, totalPagines: 2 });

    await fastify.close();
  });

  it('GET /panells/empaquetat: una fila por línea, con liniesPendents/Confirmades correctos', async () => {
    const fastify = construirServidor();
    const abans = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({ method: 'GET', url: '/api/v1/panells/empaquetat' }),
    );
    expect(abans.totals.linies).toBe(3);
    expect(abans.totals.liniesConfirmades).toBe(0);
    expect(abans.totals.liniesPendents).toBe(3);

    const primeraLinia = abans.dades[0]!;
    await fastify.inject({
      method: 'PATCH',
      url: `/api/v1/comandes/${primeraLinia.comandaId}/linies/${primeraLinia.liniaId}/lliurament`,
      payload: { unitatsLliurades: 2, kgLliurats: '2.500' },
    });

    const despres = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({ method: 'GET', url: '/api/v1/panells/empaquetat' }),
    );
    expect(despres.totals.liniesConfirmades).toBe(1);
    expect(despres.totals.liniesPendents).toBe(2);

    await fastify.close();
  });

  it('GET /panells/oficina: resumen liviano de incidencies (capa 10), sin el detalle completo', async () => {
    const fastify = construirServidor();

    const creada = await fastify.inject({
      method: 'POST',
      url: '/api/v1/comandes',
      payload: {
        dataComanda: '2026-08-01',
        dataLliurament: '2026-08-30T00:00:00Z',
        origen: 'manual',
        linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
      },
    });
    const comandaId = cuerpoJson<{ id: number }>(creada).id;
    const comandaUuid = await entorn.poolTest.query<{ id: string }>(
      `SELECT id FROM comanda WHERE id_seq = $1`,
      [comandaId],
    );
    await entorn.poolTest.query(
      `INSERT INTO incidencia_comanda (comanda_id, tipus, detall) VALUES ($1, 'sense_dades_client', 'Sense NIF ni email')`,
      [comandaUuid.rows[0]!.id],
    );

    const cuerpo = cuerpoJson<PanellOficinaApi>(
      await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina' }),
    );
    const fila = cuerpo.dades.find((f) => f.comandaId === comandaId);
    expect(fila?.totalIncidencies).toBe(1);
    expect(fila?.tipusIncidencia).toBe('sense_dades_client');

    await fastify.close();
  });

  // Al final del describe a propósito: crea un pedido más, y los tests
  // anteriores (empaquetat, oficina) asumen totales exactos sobre los 3 del
  // beforeAll — de haber ido antes, los habría roto.
  it('GET /panells/obrador: líneas de pedido individuales (liniaId/comandaId/client reales, no agregado)', async () => {
    const fastify = construirServidor();

    // Cliente real — para verificar que "client" resuelve a un valor real y
    // no queda hardcodeado en null.
    const client = await entorn.poolTest.query<{ id_seq: string }>(
      `INSERT INTO client (nom, poblacio) VALUES ('Restaurant Example', 'Manresa') RETURNING id_seq`,
    );
    const clientId = Number(client.rows[0]!.id_seq);
    const creada = await fastify.inject({
      method: 'POST',
      url: '/api/v1/comandes',
      payload: {
        dataComanda: '2026-08-01',
        dataLliurament: '2026-08-30T00:00:00Z',
        origen: 'manual',
        clientId,
        linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 3 }],
      },
    });
    const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
    const liniaCreada = comandaCreada.linies[0]!;

    const res = await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?mida=200' });

    expect(res.statusCode).toBe(200);
    const cuerpo = cuerpoJson<PanellObradorApi>(res);

    const filaNova = cuerpo.dades.find((f) => f.comandaId === comandaCreada.id);
    expect(filaNova).toBeDefined();
    expect(filaNova?.liniaId).toBe(liniaCreada.id);
    expect(filaNova?.client).toBe('Restaurant Example');
    expect(filaNova?.unitats).toBe('3.00'); // NUMERIC(10,2), string
    expect(filaNova?.kg).toBe('3.750'); // 3 × 1.250

    // Las 3 líneas del beforeAll siguen ahí, sin agrupar y sin cliente —
    // antes de esta reescritura habrían colapsado en una sola fila sumada.
    const filesDelBeforeAll = cuerpo.dades.filter(
      (f) => f.comandaId !== comandaCreada.id && f.unitats === '2.00' && f.client === null,
    );
    expect(filesDelBeforeAll.length).toBeGreaterThanOrEqual(3);

    // Ninguna fila comparte liniaId con otra — son líneas reales, no un agregado.
    expect(new Set(cuerpo.dades.map((f) => f.liniaId)).size).toBe(cuerpo.dades.length);

    await fastify.close();
  });

  // Filtros de Obrador (producte/format/envasat), pedidos por el demo de
  // Lovable. Al final del describe por el mismo motivo que el test
  // anterior: no debe alterar los totales que asumen los tests de
  // oficina/empaquetat de más arriba.
  it('GET /panells/obrador: filtros producte/format/envasat (capa 20)', async () => {
    const fastify = construirServidor();

    const producteFiltrat = await entorn.poolTest.query<{ id_seq: string }>(
      `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus, format, envasat)
       VALUES ('BOT01', 'Botifarra crua', '0.500', '6.20', 'simple', 'TALLAT', 'ESPECIAL')
       RETURNING id_seq`,
    );
    const producteFiltratId = Number(producteFiltrat.rows[0]!.id_seq);
    await fastify.inject({
      method: 'POST',
      url: '/api/v1/comandes',
      payload: {
        dataComanda: '2026-08-01',
        dataLliurament: '2026-08-30T00:00:00Z',
        origen: 'manual',
        linies: [
          {
            dataProduccio: '2026-08-01T00:00:00Z',
            producteId: producteFiltratId,
            unitatsDemanades: 1,
          },
        ],
      },
    });

    // producte: coincidencia EXACTA case-insensitive (regla 3.1 transversal,
    // mismo criterio que /panells/produccio) — no substring.
    const perProducteMayus = cuerpoJson<PanellObradorApi>(
      await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/obrador?producte=BOTIFARRA%20CRUA',
      }),
    );
    expect(perProducteMayus.dades).toHaveLength(1);
    expect(perProducteMayus.dades[0]?.producte.descripcio).toBe('Botifarra crua');

    const perProducteParcial = cuerpoJson<PanellObradorApi>(
      await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?producte=Botifarra' }),
    );
    expect(perProducteParcial.dades).toHaveLength(0); // substring no matchea

    // producte repetible (petició del client, 29/09/2026): OR entre valors.
    const perLlom = cuerpoJson<PanellObradorApi>(
      await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/obrador?producte=Llom%20fresc%20de%20porc',
      }),
    );
    expect(perLlom.totals.linies).toBeGreaterThan(0);
    const perTots2 = cuerpoJson<PanellObradorApi>(
      await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/obrador?producte=Llom%20fresc%20de%20porc&producte=botifarra%20crua&mida=200',
      }),
    );
    expect(perTots2.totals.linies).toBe(perLlom.totals.linies + 1);
    expect(new Set(perTots2.dades.map((f) => f.producte.descripcio))).toEqual(
      new Set(['Llom fresc de porc', 'Botifarra crua']),
    );

    const perProducteSenseMatch = cuerpoJson<PanellObradorApi>(
      await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/obrador?producte=No%20Existeix',
      }),
    );
    expect(perProducteSenseMatch.dades).toEqual([]);
    expect(perProducteSenseMatch.totals.linies).toBe(0);

    // format/envasat: coincidencia exacta.
    const perFormat = cuerpoJson<PanellObradorApi>(
      await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?format=TALLAT' }),
    );
    expect(perFormat.dades.map((f) => f.liniaId)).toContain(perProducteMayus.dades[0]?.liniaId);
    expect(perFormat.dades.every((f) => f.format === 'TALLAT')).toBe(true);

    const perEnvasat = cuerpoJson<PanellObradorApi>(
      await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?envasat=ESPECIAL' }),
    );
    expect(perEnvasat.dades.map((f) => f.liniaId)).toContain(perProducteMayus.dades[0]?.liniaId);
    expect(perEnvasat.dades.every((f) => f.envasat === 'ESPECIAL')).toBe(true);

    const perFormatSenseMatch = cuerpoJson<PanellObradorApi>(
      await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?format=LLESCAT' }),
    );
    expect(perFormatSenseMatch.dades).toEqual([]);

    await fastify.close();
  });

  // Al final del describe por el mismo motivo que los dos anteriores: crea
  // pedidos propios y no debe alterar los totales que asumen los tests de
  // oficina/empaquetat de más arriba.
  describe('capa 35 — obsProduccio (capçalera o línia), 4 filtres nous i bultos a GET /panells/oficina', () => {
    it('obsProduccio: true quan NOMÉS una línia (activa) té contingut, encara que la capçalera estigui buida', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
      expect(comandaCreada.obsProduccio).toBeNull(); // capçalera buida

      await entorn.poolTest.query(
        `UPDATE comanda_linia SET obs_produccio = 'Tallar més fi' WHERE id_seq = $1`,
        [comandaCreada.linies[0]!.id],
      );

      const cuerpo = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina' }),
      );
      const fila = cuerpo.dades.find((f) => f.comandaId === comandaCreada.id);
      expect(fila?.obsProduccio).toBe(true);

      await fastify.close();
    });

    it('obsProduccio: false quan no hi ha cap observació ni a capçalera ni a cap línia activa', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const cuerpo = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina' }),
      );
      const fila = cuerpo.dades.find((f) => f.comandaId === comandaCreada.id);
      expect(fila?.obsProduccio).toBe(false);

      await fastify.close();
    });

    it('obsLliurament NO cambia con esta capa: sigue siendo el texto de la cabecera, sin mirar líneas (comanda_linia no tiene esa columna)', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          obsLliurament: 'Entregar pels matins',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const cuerpo = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina' }),
      );
      const fila = cuerpo.dades.find((f) => f.comandaId === comandaCreada.id);
      expect(fila?.obsLliurament).toBe('Entregar pels matins');

      await fastify.close();
    });

    it('filtre ?tarifaId=: coincidència exacta, sense match → dades: []', async () => {
      const fastify = construirServidor();
      const tarifa = await entorn.poolTest.query<{ id: string; id_seq: string }>(
        `INSERT INTO tarifa (codi, nom) VALUES ('CAP35-TAR', 'Tarifa capa 35') RETURNING id, id_seq`,
      );
      const tarifaIdPublic = Number(tarifa.rows[0]!.id_seq);
      const client = await entorn.poolTest.query<{ id_seq: string }>(
        `INSERT INTO client (nom, poblacio, tarifa_id) VALUES ('Client capa 35', 'Vic', $1) RETURNING id_seq`,
        [tarifa.rows[0]!.id],
      );
      const clientIdPublic = Number(client.rows[0]!.id_seq);
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          clientId: clientIdPublic,
          tarifaId: tarifaIdPublic,
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const perTarifa = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/oficina?tarifaId=${tarifaIdPublic}`,
        }),
      );
      expect(perTarifa.dades.map((f) => f.comandaId)).toContain(comandaCreada.id);
      expect(perTarifa.dades.every((f) => f.tarifa === 'Tarifa capa 35')).toBe(true);

      const senseMatch = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina?tarifaId=999999' }),
      );
      expect(senseMatch.dades).toEqual([]);

      await fastify.close();
    });

    it('filtre ?poblacioDesti=: coincidència exacta case-insensitive, sense match → dades: []', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaCreada.id}`,
        payload: { poblacioDesti: 'Girona Capa 35' },
      });

      const perPoblacio = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?poblacioDesti=GIRONA%20CAPA%2035',
        }),
      );
      expect(perPoblacio.dades.map((f) => f.comandaId)).toContain(comandaCreada.id);

      const senseMatch = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?poblacioDesti=No%20Existeix',
        }),
      );
      expect(senseMatch.dades).toEqual([]);

      await fastify.close();
    });

    it('filtres ?dataComandaDes=/?dataComandaFins=: rang sobre dataComanda, fora de rang → dades: []', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      // Rang ampli que cobreix "ara" — ha de matchejar.
      const dinsDeRang = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?dataComandaDes=2020-01-01&dataComandaFins=2099-12-31',
        }),
      );
      expect(dinsDeRang.dades.map((f) => f.comandaId)).toContain(comandaCreada.id);

      // Rang al futur — cap comanda (ni aquesta ni cap de les del fixture) es
      // va crear amb dataComanda al futur.
      const foraDeRang = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?dataComandaDes=2099-01-01&dataComandaFins=2099-12-31',
        }),
      );
      expect(foraDeRang.dades).toEqual([]);

      await fastify.close();
    });

    it('filtres ?dataLliuramentDes=/?dataLliuramentFins=: rang sobre dataLliurament, fora de rang → dades: []', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          origen: 'manual',
          dataLliurament: '2026-08-20T00:00:00Z',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const dinsDeRang = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?dataLliuramentDes=2026-08-19&dataLliuramentFins=2026-08-21',
        }),
      );
      expect(dinsDeRang.dades.map((f) => f.comandaId)).toContain(comandaCreada.id);

      const foraDeRang = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?dataLliuramentDes=2026-09-01&dataLliuramentFins=2026-09-30',
        }),
      );
      expect(foraDeRang.dades).toEqual([]);

      await fastify.close();
    });

    it('bultos surt a la resposta amb el valor correcte', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
      // Punt 61: calculat sol a partir dels kg demanats.
      expect(comandaCreada.bultos).toBe(1);

      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaCreada.id}`,
        payload: { bultos: 5 },
      });

      const cuerpo = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina' }),
      );
      const fila = cuerpo.dades.find((f) => f.comandaId === comandaCreada.id);
      expect(fila?.bultos).toBe(5);
      // Un total sense tipus no es pot desglossar.
      expect(fila?.caixesPetites).toBeNull();

      await fastify.close();
    });
  });

  // Bug sistémico: "...Fins" se interpretaba como medianoche del día,
  // cortando afuera cualquier registro con hora real dentro de ese mismo
  // día. Al final del describe
  // por el mismo motivo que los bloques anteriores.
  describe('capa 36 — els filtres "...Fins" inclouen el dia complet', () => {
    it('GET /panells/oficina?dataExpedicioDes=&dataExpedicioFins= del MISMO día (con hora real) matchea', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaCreada.id}`,
        payload: { dataExpedicio: '2026-08-28T14:14:00Z' },
      });

      const cuerpo = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?dataExpedicioDes=2026-08-28&dataExpedicioFins=2026-08-28',
        }),
      );
      expect(cuerpo.dades.some((f) => f.comandaId === comandaCreada.id)).toBe(true);

      await fastify.close();
    });

    it('GET /panells/oficina?dataComandaDes=avui&dataComandaFins=avui: un pedido con dataComanda=HOY matchea', async () => {
      // Issue #16 — dataComanda ya NO es comanda.creat_en: se fija explícito
      // con "avui" en el body, no se deriva del momento del INSERT.
      const avui = new Date().toISOString().slice(0, 10);
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: avui,
          // Issue #16 (segona ronda) — regla 7: dataComanda no pot ser
          // posterior a dataLliurament. No es pot fixar dataLliurament amb
          // una data fixa del passat (aquest test compara contra "avui", el
          // rellotge REAL del sistema, que avança), així que cal una data
          // sempre posterior a "avui" — es tria un any llunyà fora de
          // qualsevol rang que altres tests d'aquest fitxer facin servir
          // (tots amb dates fixes de 2026), per no fer-los matchear per
          // accident (els pedidos que crea cada test queden a la mateixa
          // base — no hi ha neteja entre tests d'aquest fitxer).
          dataLliurament: '2030-01-01T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const cuerpo = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/oficina?dataComandaDes=${avui}&dataComandaFins=${avui}`,
        }),
      );
      expect(cuerpo.dades.some((f) => f.comandaId === comandaCreada.id)).toBe(true);

      await fastify.close();
    });

    it('GET /panells/oficina?dataLliuramentDes=&dataLliuramentFins= del MISMO día (con hora real) matchea', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          origen: 'manual',
          dataLliurament: '2026-08-28T14:14:00Z',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const cuerpo = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?dataLliuramentDes=2026-08-28&dataLliuramentFins=2026-08-28',
        }),
      );
      expect(cuerpo.dades.some((f) => f.comandaId === comandaCreada.id)).toBe(true);

      await fastify.close();
    });

    it('GET /panells/obrador?dataProduccioDes=&dataProduccioFins= del MISMO día que la línea (con hora real) matchea', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
      await entorn.poolTest.query(
        `UPDATE comanda_linia SET data_produccio = '2026-08-28T14:14:00Z' WHERE id_seq = $1`,
        [comandaCreada.linies[0]!.id],
      );

      const cuerpo = cuerpoJson<PanellObradorApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/obrador?dataProduccioDes=2026-08-28&dataProduccioFins=2026-08-28',
        }),
      );
      expect(cuerpo.dades.some((f) => f.comandaId === comandaCreada.id)).toBe(true);

      await fastify.close();
    });

    it('GET /panells/empaquetat?dataExpedicioDes=&dataExpedicioFins= del MISMO día (con hora real) matchea', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaCreada.id}`,
        payload: { dataExpedicio: '2026-08-28T14:14:00Z' },
      });

      const cuerpo = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?dataExpedicioDes=2026-08-28&dataExpedicioFins=2026-08-28',
        }),
      );
      expect(cuerpo.dades.some((f) => f.comandaId === comandaCreada.id)).toBe(true);

      await fastify.close();
    });
  });

  // unitatsDemanades/unitatsLliurades pasaron de INTEGER a NUMERIC(10,2)
  // (migración 0016). Al final del describe por el mismo motivo que los
  // bloques anteriores.
  describe('capa 38 — unitatsDemanades/unitatsLliurades com a string (NUMERIC(10,2))', () => {
    it('GET /panells/obrador: el tipus de sortida d’unitats és string, amb decimals reals', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 2.5 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const cuerpo = cuerpoJson<PanellObradorApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?mida=200' }),
      );
      const fila = cuerpo.dades.find((f) => f.comandaId === comandaCreada.id);
      expect(typeof fila?.unitats).toBe('string');
      expect(fila?.unitats).toBe('2.50');

      await fastify.close();
    });

    it('GET /panells/empaquetat: unitatsDemanades/unitatsLliurades (línia i totals) surten com a string', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 2.5 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaCreada.id}/linies/${comandaCreada.linies[0]!.id}/lliurament`,
        payload: { unitatsLliurades: 2.5, kgLliurats: '3.125' },
      });

      const cuerpo = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/empaquetat' }),
      );
      const fila = cuerpo.dades.find((f) => f.comandaId === comandaCreada.id);
      expect(typeof fila?.unitatsDemanades).toBe('string');
      expect(typeof fila?.unitatsLliurades).toBe('string');
      expect(fila?.unitatsDemanades).toBe('2.50');
      expect(fila?.unitatsLliurades).toBe('2.50');
      expect(typeof cuerpo.totals.unitatsDemanades).toBe('string');
      expect(typeof cuerpo.totals.unitatsLliurades).toBe('string');

      await fastify.close();
    });
  });

  // 2 filtros que faltaban en GET /panells/empaquetat. Al final del
  // describe por el mismo motivo que los bloques anteriores: crea pedidos
  // propios y no debe alterar los totales que
  // asumen los tests de oficina/empaquetat de más arriba.
  describe('capa 37 — filtres dataLliuramentDes/Fins i producte a GET /panells/empaquetat', () => {
    it('filtres ?dataLliuramentDes=/?dataLliuramentFins=: rang complet del dia (capa 36), fora de rang → dades: []', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          origen: 'manual',
          dataLliurament: '2026-08-28T14:14:00Z',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaCreada = cuerpoJson<ComandaDetallApi>(creada);

      const dinsDeRang = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?dataLliuramentDes=2026-08-28&dataLliuramentFins=2026-08-28',
        }),
      );
      expect(dinsDeRang.dades.some((f) => f.comandaId === comandaCreada.id)).toBe(true);

      const foraDeRang = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?dataLliuramentDes=2026-09-01&dataLliuramentFins=2026-09-30',
        }),
      );
      expect(foraDeRang.dades).toEqual([]);

      await fastify.close();
    });

    it('filtre ?producte=: coincidència exacta case-insensitive, sense match → dades: []', async () => {
      const fastify = construirServidor();
      const producteFiltrat = await entorn.poolTest.query<{ id_seq: string }>(
        `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus)
         VALUES ('CAP37-BOT', 'Botifarra de capa 37', '0.500', '6.20', 'simple')
         RETURNING id_seq`,
      );
      const producteFiltratId = Number(producteFiltrat.rows[0]!.id_seq);
      await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [
            {
              dataProduccio: '2026-08-01T00:00:00Z',
              producteId: producteFiltratId,
              unitatsDemanades: 1,
            },
          ],
        },
      });

      const perProducteMayus = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?producte=BOTIFARRA%20DE%20CAPA%2037',
        }),
      );
      expect(perProducteMayus.dades.length).toBeGreaterThanOrEqual(1);
      expect(perProducteMayus.dades.every((f) => f.producte === 'Botifarra de capa 37')).toBe(true);

      const perProducteParcial = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?producte=Botifarra',
        }),
      );
      expect(perProducteParcial.dades).toEqual([]); // substring no matchea

      const senseMatch = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?producte=No%20Existeix',
        }),
      );
      expect(senseMatch.dades).toEqual([]);

      await fastify.close();
    });
  });

  describe("peticions d'Ari — categoria i confirmacio a GET /panells/empaquetat", () => {
    it('categoria a cada fila, filtre categoriaId i filtre confirmacio (pendents/confirmades/totes)', async () => {
      const fastify = construirServidor();

      const categoria = await entorn.poolTest.query<{ id: string; id_seq: string }>(
        `INSERT INTO categoria_producte (nom) VALUES ('XAI') RETURNING id, id_seq`,
      );
      const categoriaId = Number(categoria.rows[0]!.id_seq);
      const producte = await entorn.poolTest.query<{ id_seq: string }>(
        `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus, categoria_id)
         VALUES ('XAI01', 'Xai en canal', '10.000', '12.00', 'simple', $1) RETURNING id_seq`,
        [categoria.rows[0]!.id],
      );
      const producteXaiId = Number(producte.rows[0]!.id_seq);
      await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [
            {
              dataProduccio: '2026-08-01T00:00:00Z',
              producteId: producteXaiId,
              unitatsDemanades: 1,
            },
            {
              dataProduccio: '2026-08-01T00:00:00Z',
              producteId: producteXaiId,
              unitatsDemanades: 2,
            },
          ],
        },
      });

      const perCategoria = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/empaquetat?categoriaId=${categoriaId}`,
        }),
      );
      expect(perCategoria.totals.linies).toBe(2);
      expect(perCategoria.dades.every((f) => f.categoria === 'XAI')).toBe(true);

      // Una de les dues passa a enviada.
      const primera = perCategoria.dades[0]!;
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${primera.comandaId}/linies/${primera.liniaId}/lliurament`,
        payload: { unitatsLliurades: 1, kgLliurats: '10.000' },
      });

      const url = `/api/v1/panells/empaquetat?categoriaId=${categoriaId}`;
      const pendents = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({ method: 'GET', url: `${url}&confirmacio=pendents` }),
      );
      expect(pendents.dades.map((f) => f.liniaId)).not.toContain(primera.liniaId);
      expect(pendents.totals.linies).toBe(1);
      expect(pendents.totals.liniesConfirmades).toBe(0);

      const confirmades = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({ method: 'GET', url: `${url}&confirmacio=confirmades` }),
      );
      expect(confirmades.dades.map((f) => f.liniaId)).toEqual([primera.liniaId]);
      expect(confirmades.totals.liniesPendents).toBe(0);

      const totes = cuerpoJson<PanellEmpaquetatApi>(await fastify.inject({ method: 'GET', url }));
      expect(totes.totals.linies).toBe(2);

      // Línies sense categoria (Llom de dalt): categoria null, no trenca res.
      const senseFiltre = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/empaquetat?mida=200' }),
      );
      expect(senseFiltre.dades.some((f) => f.categoria === null)).toBe(true);

      // producte repetible, com a /panells/obrador: OR entre valors.
      const perLlom = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?producte=Llom%20fresc%20de%20porc',
        }),
      );
      const dosProductes = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?producte=Llom%20fresc%20de%20porc&producte=xai%20en%20canal&mida=200',
        }),
      );
      expect(dosProductes.totals.linies).toBe(perLlom.totals.linies + 2);
      expect(new Set(dosProductes.dades.map((f) => f.producte))).toEqual(
        new Set(['Llom fresc de porc', 'Xai en canal']),
      );

      const invalid = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/empaquetat?confirmacio=totes',
      });
      expect(invalid.statusCode).toBe(400);

      await fastify.close();
    });
  });

  describe("tasca 22 — GET /panells/empaquetat amb més d'un transportista", () => {
    it('?transportistaId= repetible: línies de qualsevol dels transportistes indicats', async () => {
      const fastify = construirServidor();

      const transportistes = await entorn.poolTest.query<{ id: string; id_seq: string }>(
        `INSERT INTO transportista (nom) VALUES ('T22-A'), ('T22-B'), ('T22-C') RETURNING id, id_seq`,
      );
      const [tA, tB, tC] = transportistes.rows;
      const comandes: number[] = [];
      for (const t of [tA!, tB!, tC!]) {
        const creada = await fastify.inject({
          method: 'POST',
          url: '/api/v1/comandes',
          payload: {
            dataComanda: '2026-08-01',
            dataLliurament: '2026-08-30T00:00:00Z',
            origen: 'manual',
            linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
          },
        });
        const id = cuerpoJson<{ id: number }>(creada).id;
        comandes.push(id);
        await entorn.poolTest.query(`UPDATE comanda SET transportista_id = $1 WHERE id_seq = $2`, [
          t.id,
          id,
        ]);
      }

      const dos = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/empaquetat?transportistaId=${tA!.id_seq}&transportistaId=${tB!.id_seq}&mida=200`,
        }),
      );
      expect(new Set(dos.dades.map((f) => f.comandaId))).toEqual(
        new Set([comandes[0], comandes[1]]),
      );
      expect(new Set(dos.dades.map((f) => f.transportista))).toEqual(new Set(['T22-A', 'T22-B']));

      // Un sol transportista segueix funcionant igual que abans.
      const un = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/empaquetat?transportistaId=${tC!.id_seq}`,
        }),
      );
      expect(un.dades.map((f) => f.comandaId)).toEqual([comandes[2]]);

      const invalid = await fastify.inject({
        method: 'GET',
        url: `/api/v1/panells/empaquetat?transportistaId=${tA!.id_seq}&transportistaId=abc`,
      });
      expect(invalid.statusCode).toBe(400);

      await fastify.close();
    });
  });

  describe("tasques 23, 25, 26, 28 i 31 — filtres nous d'Obrador i Empaquetat", () => {
    // Escenari propi: 3 comandes d'un client nou, amb un producte d'una
    // agrupació de producció única, perquè cap altre test hi interfereixi.
    let numPreparacio = 0;
    async function preparar(fastify: ReturnType<typeof construirServidor>) {
      // Codi de producte únic per crida (producte.codi té índex únic).
      numPreparacio += 1;
      const client = await entorn.poolTest.query<{ id: string; id_seq: string }>(
        `INSERT INTO client (nom) VALUES ('Client T25') RETURNING id, id_seq`,
      );
      const producte = await entorn.poolTest.query<{ id_seq: string }>(
        `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus, agrupacio_produccio)
         VALUES ($1, $2, '1.000', '5.00', 'simple', 'AGRUP-T28')
         RETURNING id_seq`,
        [`AGR28-${numPreparacio}`, `Producte agrupació T28 ${numPreparacio}`],
      );
      const producteT28 = Number(producte.rows[0]!.id_seq);
      const comandes: number[] = [];
      for (let i = 0; i < 3; i++) {
        const creada = await fastify.inject({
          method: 'POST',
          url: '/api/v1/comandes',
          payload: {
            dataComanda: '2026-08-01',
            dataLliurament: '2026-08-30T00:00:00Z',
            origen: 'manual',
            clientId: Number(client.rows[0]!.id_seq),
            linies: [
              {
                dataProduccio: '2026-08-01T00:00:00Z',
                producteId: producteT28,
                unitatsDemanades: 1,
              },
            ],
          },
        });
        comandes.push(cuerpoJson<{ id: number }>(creada).id);
      }
      // Observacions: la 1a a la línia, la 2a a la capçalera (producció), la 3a cap.
      await entorn.poolTest.query(
        `UPDATE comanda_linia SET obs_produccio = 'Tallar fi'
         WHERE comanda_id = (SELECT id FROM comanda WHERE id_seq = $1)`,
        [comandes[0]],
      );
      await entorn.poolTest.query(`UPDATE comanda SET obs_produccio = 'Urgent' WHERE id_seq = $1`, [
        comandes[1],
      ]);
      return { clientId: Number(client.rows[0]!.id_seq), comandes };
    }

    it('Obrador: client, agrupació repetible, observacions, treball i marcar-fets massiu', async () => {
      const fastify = construirServidor();
      const { clientId, comandes } = await preparar(fastify);
      const base = `/api/v1/panells/obrador?agrupacioProduccio=AGRUP-T28&mida=200`;
      const get = async (q: string) =>
        cuerpoJson<PanellObradorApi>(await fastify.inject({ method: 'GET', url: `${base}${q}` }));

      // 28: agrupació (també repetida amb un valor que no existeix).
      expect((await get('')).totals.linies).toBe(3);
      expect((await get('&agrupacioProduccio=NO-EXISTEIX')).totals.linies).toBe(3);
      // 25: client.
      const perClient = await get(`&clientId=${clientId}`);
      expect(new Set(perClient.dades.map((f) => f.comandaId))).toEqual(new Set(comandes));
      // 31: només les observacions de la LÍNIA (la 2a les té a la capçalera: no compta).
      expect((await get('&observacions=si')).dades.map((f) => f.comandaId)).toEqual([comandes[0]]);
      expect(new Set((await get('&observacions=no')).dades.map((f) => f.comandaId))).toEqual(
        new Set([comandes[1], comandes[2]]),
      );

      // 26: totals de fetes/pendents i acció massiva sobre els filtres actius.
      const abans = await get('');
      expect(abans.totals).toMatchObject({ liniesFetes: 0, liniesPendents: 3 });
      await entorn.poolTest.query(`UPDATE comanda SET congelat_a = now() WHERE id_seq = $1`, [
        comandes[2],
      ]);
      const res = await fastify.inject({
        method: 'POST',
        url: '/api/v1/panells/obrador/marcar-fets?agrupacioProduccio=AGRUP-T28',
      });
      expect(res.statusCode).toBe(200);
      // 2 marcades; la de la comanda congelada s'omet.
      expect(res.json()).toEqual({ marcades: 2, congeladesOmeses: 1 });

      const despres = await get('');
      expect(despres.totals).toMatchObject({ liniesFetes: 2, liniesPendents: 1 });
      expect((await get('&treball=pendents')).dades.map((f) => f.comandaId)).toEqual([comandes[2]]);
      expect((await get('&treball=fets')).totals.linies).toBe(2);
      expect((await get('&treball=fets')).dades.every((f) => f.treballatA !== null)).toBe(true);

      const invalid = await fastify.inject({ method: 'GET', url: `${base}&treball=tots` });
      expect(invalid.statusCode).toBe(400);

      await fastify.close();
    });

    it('Obrador: clientId repetible = línies de qualsevol dels clients (punt 64)', async () => {
      const fastify = construirServidor();
      const a = await preparar(fastify);
      const b = await preparar(fastify);
      const c = await preparar(fastify);
      const get = async (q: string) =>
        cuerpoJson<PanellObradorApi>(
          await fastify.inject({
            method: 'GET',
            url: `/api/v1/panells/obrador?agrupacioProduccio=AGRUP-T28&mida=200${q}`,
          }),
        );

      const dos = await get(`&clientId=${a.clientId}&clientId=${b.clientId}`);
      expect(new Set(dos.dades.map((f) => f.comandaId))).toEqual(
        new Set([...a.comandes, ...b.comandes]),
      );
      expect(dos.dades.some((f) => c.comandes.includes(f.comandaId))).toBe(false);
      // Un sol client, com sempre.
      const un = await get(`&clientId=${c.clientId}`);
      expect(new Set(un.dades.map((f) => f.comandaId))).toEqual(new Set(c.comandes));

      const invalid = await fastify.inject({
        method: 'GET',
        url: `/api/v1/panells/obrador?clientId=${a.clientId}&clientId=abc`,
      });
      expect(invalid.statusCode).toBe(400);

      await fastify.close();
    });

    it("Empaquetat: filtre observacions d'empaquetat (tasques 7 i 23) i columna", async () => {
      const fastify = construirServidor();
      const { clientId, comandes } = await preparar(fastify);
      // La 1a té observació d'empaquetat a la línia; la 2a només de
      // producció (preparar) i la 3a d'entrega: cap de les dues compta.
      await entorn.poolTest.query(
        `UPDATE comanda_linia SET obs_empaquetat = 'Unitat familiar 2'
         WHERE comanda_id = (SELECT id FROM comanda WHERE id_seq = $1)`,
        [comandes[0]],
      );
      await entorn.poolTest.query(
        `UPDATE comanda SET obs_lliurament = 'Deixar a la porta' WHERE id_seq = $1`,
        [comandes[2]],
      );
      const get = async (q: string) =>
        cuerpoJson<PanellEmpaquetatApi>(
          await fastify.inject({
            method: 'GET',
            url: `/api/v1/panells/empaquetat?clientId=${clientId}&mida=200${q}`,
          }),
        );
      const amb = await get('&observacions=si');
      expect(amb.dades.map((f) => f.comandaId)).toEqual([comandes[0]]);
      expect(amb.dades[0]?.obsEmpaquetat).toBe('Unitat familiar 2');
      expect(new Set((await get('&observacions=no')).dades.map((f) => f.comandaId))).toEqual(
        new Set([comandes[1], comandes[2]]),
      );

      await fastify.close();
    });
  });

  describe('tasca 33 — estat esborrany', () => {
    it('no surt a Obrador ni Empaquetat; sí a Oficina (també filtrant per esborrany)', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaId = cuerpoJson<{ id: number }>(creada).id;
      const patch = await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaId}`,
        payload: { estat: 'esborrany' },
      });
      expect(patch.statusCode).toBe(200);
      expect(cuerpoJson<ComandaDetallApi>(patch).estat).toBe('esborrany');

      const obrador = cuerpoJson<PanellObradorApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?mida=200' }),
      );
      expect(obrador.dades.some((f) => f.comandaId === comandaId)).toBe(false);
      const empaquetat = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/empaquetat?mida=200' }),
      );
      expect(empaquetat.dades.some((f) => f.comandaId === comandaId)).toBe(false);
      const oficina = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina?mida=200' }),
      );
      expect(oficina.dades.some((f) => f.comandaId === comandaId)).toBe(true);
      const nomesEsborranys = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?estat=esborrany&mida=200',
        }),
      );
      expect(nomesEsborranys.dades.map((f) => f.comandaId)).toEqual([comandaId]);

      // Tornar-la a oberta: torna a sortir a Obrador.
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaId}`,
        payload: { estat: 'oberta' },
      });
      const obrador2 = cuerpoJson<PanellObradorApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?mida=200' }),
      );
      expect(obrador2.dades.some((f) => f.comandaId === comandaId)).toBe(true);
      // Neteja: tancada (no cancel·lada: el test de sota compta les cancel·lades).
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaId}`,
        payload: { estat: 'tancada' },
      });

      await fastify.close();
    });
  });

  describe('tasca 29 — Obrador acumulat per producte', () => {
    it('suma només les línies que compleixen els filtres, i producteId en desplega el detall', async () => {
      const fastify = construirServidor();
      const productes: number[] = [];
      for (const [codi, descripcio] of [
        ['T29-B', 'T29 Producte B'],
        ['T29-A', 'T29 Producte A'],
      ]) {
        const fila = await entorn.poolTest.query<{ id_seq: string }>(
          `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus, agrupacio_produccio)
           VALUES ($1, $2, '0.500', '5.00', 'simple', 'AGRUP-T29') RETURNING id_seq`,
          [codi, descripcio],
        );
        productes.push(Number(fila.rows[0]!.id_seq));
      }
      const [producteB, producteA] = productes as [number, number];
      // B: dues línies (2 i 3 unitats); A: una línia (4 unitats) d'un altre dia.
      for (const [producteId, unitatsDemanades, dia] of [
        [producteB, 2, '2026-08-11'],
        [producteB, 3, '2026-08-11'],
        [producteA, 4, '2026-08-12'],
      ] as const) {
        await fastify.inject({
          method: 'POST',
          url: '/api/v1/comandes',
          payload: {
            dataComanda: '2026-08-01',
            dataLliurament: '2026-08-30T00:00:00Z',
            origen: 'manual',
            linies: [{ dataProduccio: `${dia}T00:00:00Z`, producteId, unitatsDemanades }],
          },
        });
      }
      // Una línia de B ja feta.
      await entorn.poolTest.query(
        `UPDATE comanda_linia SET treballat_a = now()
         WHERE id = (SELECT cl.id FROM comanda_linia cl JOIN producte p ON p.id = cl.producte_id
                     WHERE p.id_seq = $1 AND cl.unitats_demanades = 2)`,
        [producteB],
      );

      const acumulat = async (q: string) =>
        cuerpoJson<PanellObradorAcumulatApi>(
          await fastify.inject({
            method: 'GET',
            url: `/api/v1/panells/obrador/acumulat?agrupacioProduccio=AGRUP-T29${q}`,
          }),
        );

      const tot = await acumulat('');
      // Ordenat per agrupació i producte: A abans que B.
      expect(tot.dades).toEqual([
        {
          producte: { id: producteA, codi: 'T29-A', descripcio: 'T29 Producte A' },
          agrupacioProduccio: 'AGRUP-T29',
          unitats: '4.00',
          kg: '2.000',
          linies: 1,
          liniesFetes: 0,
        },
        {
          producte: { id: producteB, codi: 'T29-B', descripcio: 'T29 Producte B' },
          agrupacioProduccio: 'AGRUP-T29',
          unitats: '5.00',
          kg: '2.500',
          linies: 2,
          liniesFetes: 1,
        },
      ]);
      expect(tot.totals).toEqual({
        linies: 3,
        totalUnitats: '9.00',
        totalKg: '4.500',
        liniesFetes: 1,
        liniesPendents: 2,
      });

      // Filtres: només les pendents del dia 11 → només B, amb una línia.
      const filtrat = await acumulat(
        '&treball=pendents&dataProduccioDes=2026-08-11&dataProduccioFins=2026-08-11',
      );
      expect(filtrat.dades).toHaveLength(1);
      expect(filtrat.dades[0]).toMatchObject({ unitats: '3.00', linies: 1, liniesFetes: 0 });

      // Desplegar B amb els mateixos filtres: només la línia que els compleix.
      const detall = cuerpoJson<PanellObradorApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/obrador?producteId=${producteB}&treball=pendents`,
        }),
      );
      expect(detall.dades.map((f) => [f.producte.id, f.unitats])).toEqual([[producteB, '3.00']]);

      const invalid = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/obrador/acumulat?producteId=abc',
      });
      expect(invalid.statusCode).toBe(400);

      await fastify.close();
    });
  });

  // Petició d'Ari (29/09/2026). Al final del fitxer a propòsit: el pedido
  // cancel·lat no altera els totals que comproven els tests d'abans.
  describe('estat cancellada — fora de tots els panells', () => {
    it('no surt a Oficina (ni als totals), Obrador ni Empaquetat; a Oficina sí amb ?estat=cancellada', async () => {
      const fastify = construirServidor();

      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [{ dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 }],
        },
      });
      const comandaId = cuerpoJson<{ id: number }>(creada).id;

      const oficinaAbans = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina?mida=200' }),
      );
      expect(oficinaAbans.dades.some((f) => f.comandaId === comandaId)).toBe(true);

      const cancel = await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comandaId}`,
        payload: { estat: 'cancellada' },
      });
      expect(cancel.statusCode).toBe(200);
      expect(cuerpoJson<ComandaDetallApi>(cancel).estat).toBe('cancellada');

      const oficina = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/oficina?mida=200' }),
      );
      expect(oficina.dades.some((f) => f.comandaId === comandaId)).toBe(false);
      expect(oficina.totals.comandes).toBe(oficinaAbans.totals.comandes - 1);

      const nomesCancellades = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?estat=cancellada&mida=200',
        }),
      );
      expect(nomesCancellades.dades.map((f) => f.comandaId)).toEqual([comandaId]);

      const obrador = cuerpoJson<PanellObradorApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?mida=200' }),
      );
      expect(obrador.dades.some((f) => f.comandaId === comandaId)).toBe(false);

      const empaquetat = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/empaquetat?mida=200' }),
      );
      expect(empaquetat.dades.some((f) => f.comandaId === comandaId)).toBe(false);

      await fastify.close();
    });
  });
  it('tasca 50 — GET /panells/obrador?categoriaId= repetible (diverses categories alhora)', async () => {
    const fastify = construirServidor();
    const crearCategoriaAmbProducte = async (nom: string, codi: string) => {
      const categoria = await entorn.poolTest.query<{ id: string; id_seq: string }>(
        `INSERT INTO categoria_producte (nom) VALUES ($1) RETURNING id, id_seq`,
        [nom],
      );
      const producte = await entorn.poolTest.query<{ id_seq: string }>(
        `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus, categoria_id)
         VALUES ($1, $2, '1.000', '5.00', 'simple', $3) RETURNING id_seq`,
        [codi, `Producte ${nom}`, categoria.rows[0]!.id],
      );
      return {
        categoriaId: Number(categoria.rows[0]!.id_seq),
        producteId: Number(producte.rows[0]!.id_seq),
      };
    };
    const a = await crearCategoriaAmbProducte('Tasca50 A', 'T50A');
    const b = await crearCategoriaAmbProducte('Tasca50 B', 'T50B');
    const c = await crearCategoriaAmbProducte('Tasca50 C', 'T50C');
    await fastify.inject({
      method: 'POST',
      url: '/api/v1/comandes',
      payload: {
        dataComanda: '2026-08-01',
        dataLliurament: '2026-08-30T00:00:00Z',
        origen: 'manual',
        linies: [a, b, c].map(({ producteId: id }) => ({
          dataProduccio: '2026-08-01T00:00:00Z',
          producteId: id,
          unitatsDemanades: 1,
        })),
      },
    });

    const dues = cuerpoJson<PanellObradorApi>(
      await fastify.inject({
        method: 'GET',
        url: `/api/v1/panells/obrador?categoriaId=${a.categoriaId}&categoriaId=${b.categoriaId}`,
      }),
    );
    expect(new Set(dues.dades.map((f) => f.producte.descripcio))).toEqual(
      new Set(['Producte Tasca50 A', 'Producte Tasca50 B']),
    );

    // Una sola categoria continua funcionant igual.
    const una = cuerpoJson<PanellObradorApi>(
      await fastify.inject({
        method: 'GET',
        url: `/api/v1/panells/obrador?categoriaId=${c.categoriaId}`,
      }),
    );
    expect(una.dades.map((f) => f.producte.descripcio)).toEqual(['Producte Tasca50 C']);

    const invalid = await fastify.inject({
      method: 'GET',
      url: `/api/v1/panells/obrador?categoriaId=${a.categoriaId}&categoriaId=abc`,
    });
    expect(invalid.statusCode).toBe(400);

    await fastify.close();
  });
  it('tasca 48 — GET /panells/empaquetat?origen= (origen de la comanda, coincidència exacta)', async () => {
    const fastify = construirServidor();
    const producte = await entorn.poolTest.query<{ id_seq: string }>(
      `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus)
       VALUES ('T48', 'Producte Tasca48', '1.000', '5.00', 'simple') RETURNING id_seq`,
    );
    const producteT48 = Number(producte.rows[0]!.id_seq);
    // L'esquema de tests només sembra els orígens "manual"/"woocommerce".
    await entorn.poolTest.query(
      `INSERT INTO origen_comanda (codi, nom)
       VALUES ('whatsapp', 'WhatsApp'), ('telefon', 'Telèfon'), ('correu', 'Correu')
       ON CONFLICT (codi) DO NOTHING`,
    );
    for (const origen of ['telefon', 'whatsapp']) {
      await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen,
          linies: [
            { dataProduccio: '2026-08-01T00:00:00Z', producteId: producteT48, unitatsDemanades: 1 },
          ],
        },
      });
    }
    const url = (origen: string) =>
      `/api/v1/panells/empaquetat?producte=${encodeURIComponent('Producte Tasca48')}&origen=${origen}`;

    const perTelefon = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({ method: 'GET', url: url('telefon') }),
    );
    expect(perTelefon.dades).toHaveLength(1);
    const perWhatsapp = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({ method: 'GET', url: url('whatsapp') }),
    );
    expect(perWhatsapp.dades).toHaveLength(1);
    expect(perWhatsapp.dades[0]?.comandaId).not.toBe(perTelefon.dades[0]?.comandaId);
    const perCorreu = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({ method: 'GET', url: url('correu') }),
    );
    expect(perCorreu.dades).toEqual([]);

    await fastify.close();
  });
  it('tasca 45 — ?cercaProducte= filtra per principi de codi o descripció (Obrador i Empaquetat)', async () => {
    const fastify = construirServidor();
    const ids: number[] = [];
    for (const [codi, descripcio] of [
      ['T45BOTT1', 'Botifarra Tasca45 tallada'],
      ['T45BOTN', 'Botifarra Tasca45 negra'],
      ['T45LLOM', 'Cap de llom Tasca45'],
    ]) {
      const producte = await entorn.poolTest.query<{ id_seq: string }>(
        `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus)
         VALUES ($1, $2, '1.000', '5.00', 'simple') RETURNING id_seq`,
        [codi, descripcio],
      );
      ids.push(Number(producte.rows[0]!.id_seq));
    }
    await fastify.inject({
      method: 'POST',
      url: '/api/v1/comandes',
      payload: {
        dataComanda: '2026-08-01',
        dataLliurament: '2026-08-30T00:00:00Z',
        origen: 'manual',
        linies: ids.map((producteId) => ({
          dataProduccio: '2026-08-01T00:00:00Z',
          producteId,
          unitatsDemanades: 1,
        })),
      },
    });

    for (const panell of ['obrador', 'empaquetat'] as const) {
      const cerca = async (text: string | string[]) => {
        const params = (Array.isArray(text) ? text : [text])
          .map((item) => `cercaProducte=${encodeURIComponent(item)}`)
          .join('&');
        const res = await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/${panell}?${params}&mida=200`,
        });
        expect(res.statusCode).toBe(200);
        const cos = cuerpoJson<{ dades: { producte: { descripcio: string } | string }[] }>(res);
        return cos.dades
          .map((fila) =>
            typeof fila.producte === 'string' ? fila.producte : fila.producte.descripcio,
          )
          .sort();
      };
      // Per descripció, case-insensitive.
      expect(await cerca('BOTIFARRA TASCA45')).toEqual([
        'Botifarra Tasca45 negra',
        'Botifarra Tasca45 tallada',
      ]);
      // Per codi.
      expect(await cerca('t45bott')).toEqual(['Botifarra Tasca45 tallada']);
      // Pel principi, no substring: "llom" no troba "Cap de llom".
      expect(await cerca('llom Tasca45')).toEqual([]);
      // Tasca 52: diverses cerques alhora = OR dels prefixos.
      expect(await cerca(['t45bott', 'CAP DE LLOM TASCA45'])).toEqual([
        'Botifarra Tasca45 tallada',
        'Cap de llom Tasca45',
      ]);
      // Un % o _ escrit per l'usuari és literal, no comodí.
      expect(await cerca(['t45%', 'T45_OTT'])).toEqual([]);
    }

    await fastify.close();
  });

  it('tasca 41 — GET /panells/compres acumula per client i el detall es pot editar', async () => {
    const fastify = construirServidor();
    const producte = await entorn.poolTest.query<{ id_seq: string }>(
      `INSERT INTO producte (codi, descripcio, pes_kg, preu_venda, tipus)
       VALUES ('T41P', 'Producte Tasca41', '2.000', '5.00', 'simple') RETURNING id_seq`,
    );
    const producteT41 = Number(producte.rows[0]!.id_seq);
    const clients: number[] = [];
    for (const nom of ['Tasca41 Bar', 'Tasca41 Alberg']) {
      const client = await entorn.poolTest.query<{ id_seq: string }>(
        `INSERT INTO client (nom, poblacio) VALUES ($1, 'Vic') RETURNING id_seq`,
        [nom],
      );
      clients.push(Number(client.rows[0]!.id_seq));
    }
    const [bar, alberg] = clients as [number, number];

    const crear = async (clientId: number | undefined, unitats: number[]) => {
      const res = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          ...(clientId !== undefined ? { clientId } : {}),
          linies: unitats.map((unitatsDemanades) => ({
            dataProduccio: '2026-08-01T00:00:00Z',
            producteId: producteT41,
            unitatsDemanades,
          })),
        },
      });
      expect(res.statusCode).toBe(201);
      return cuerpoJson<ComandaDetallApi>(res);
    };
    // Bar: dues comandes (3 línies). Alberg: una comanda (1 línia).
    const comandaBar = await crear(bar, [1, 2]);
    await crear(bar, [3]);
    await crear(alberg, [4]);
    // Les comandes creades amb POST neixen en esborrany: s'obren perquè
    // comptin al panell (mateix criteri que Empaquetat).
    await entorn.poolTest.query(
      `UPDATE comanda SET estat = 'oberta'
       WHERE id IN (SELECT comanda_id FROM comanda_linia cl
                    JOIN producte p ON p.id = cl.producte_id WHERE p.codi = 'T41P')`,
    );

    const compres = async (extra = '') => {
      const res = await fastify.inject({
        method: 'GET',
        url: `/api/v1/panells/compres?cercaProducte=T41P${extra}`,
      });
      expect(res.statusCode).toBe(200);
      return cuerpoJson<PanellCompresApi>(res);
    };

    const tot = await compres();
    expect(tot.totals).toMatchObject({
      clients: 2,
      comandes: 3,
      linies: 4,
      unitatsDemanades: '10.00',
      kgDemanats: '20.000',
      liniesConfirmades: 0,
      liniesPendents: 4,
    });
    expect(tot.paginacio.total).toBe(2);
    // Ordenats per nom.
    expect(tot.dades.map((fila) => fila.client?.nom)).toEqual(['Tasca41 Alberg', 'Tasca41 Bar']);
    expect(tot.dades[1]).toMatchObject({
      client: { id: bar },
      comandes: 2,
      linies: 3,
      liniesConfirmades: 0,
      unitatsDemanades: '6.00',
      kgDemanats: '12.000',
      unitatsLliurades: '0.00',
      kgLliurats: '0.000',
    });

    // Paginat per clients.
    const pagina2 = await compres('&mida=1&pagina=2');
    expect(pagina2.dades.map((fila) => fila.client?.nom)).toEqual(['Tasca41 Bar']);
    expect(pagina2.totals.clients).toBe(2);

    // Mateixos filtres que Empaquetat.
    const nomesBar = await compres(`&clientId=${bar}`);
    expect(nomesBar.dades).toHaveLength(1);
    expect(nomesBar.totals.linies).toBe(3);

    // Punt 65: data de producció de la línia (rang, el "fins" inclou el dia
    // sencer). La línia d'Alberg passa al 05/08 amb hora; les de Bar, al 01/08.
    await entorn.poolTest.query(
      `UPDATE comanda_linia SET data_produccio = '2026-08-05T10:30:00Z'
       WHERE comanda_id IN (SELECT id FROM comanda
                            WHERE client_id = (SELECT id FROM client WHERE id_seq = $1))`,
      [alberg],
    );
    const del5 = await compres('&dataProduccioDes=2026-08-05&dataProduccioFins=2026-08-05');
    expect(del5.dades.map((fila) => fila.client?.id)).toEqual([alberg]);
    const finsAl1 = await compres('&dataProduccioFins=2026-08-01');
    expect(finsAl1.dades.map((fila) => fila.client?.id)).toEqual([bar]);
    expect(finsAl1.totals.linies).toBe(3);
    const desDel2 = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/empaquetat?cercaProducte=T41P&dataProduccioDes=2026-08-02',
      }),
    );
    expect(desDel2.dades).toHaveLength(1);

    // El detall d'un client surt de /panells/empaquetat amb clientId.
    const detall = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({
        method: 'GET',
        url: `/api/v1/panells/empaquetat?cercaProducte=T41P&clientId=${bar}`,
      }),
    );
    expect(detall.dades).toHaveLength(3);
    // Cada línia porta l'id del client (per agrupar-les al PDF de Compres).
    expect(detall.dades.every((linia) => linia.clientId === bar)).toBe(true);

    // Editar una línia (unitats i kg lliurats) es reflecteix a l'acumulat.
    const linia = comandaBar.linies[0]!;
    const patch = await fastify.inject({
      method: 'PATCH',
      url: `/api/v1/comandes/${comandaBar.id}/linies/${linia.id}/lliurament`,
      payload: { unitatsLliurades: 1, kgLliurats: '1.850' },
    });
    expect(patch.statusCode).toBe(200);
    const despres = await compres(`&clientId=${bar}`);
    expect(despres.dades[0]).toMatchObject({
      liniesConfirmades: 1,
      unitatsLliurades: '1.00',
      kgLliurats: '1.850',
    });
    expect((await compres('&confirmacio=confirmades')).dades).toHaveLength(1);

    // Amb ordre=comanda la línia desada no salta al final (sense "pendents
    // primer"); per defecte, sí.
    const idsDetall = async (extra: string) =>
      cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/empaquetat?cercaProducte=T41P&clientId=${bar}${extra}`,
        }),
      ).dades.map((fila) => fila.liniaId);
    expect((await idsDetall('&ordre=comanda'))[0]).toBe(linia.id);
    expect((await idsDetall('')).at(-1)).toBe(linia.id);

    // Comandes sense client: un sol grup, i el seu detall amb senseClient=si.
    await crear(undefined, [5]);
    await entorn.poolTest.query(
      `UPDATE comanda SET estat = 'oberta' WHERE client_id IS NULL AND id IN
         (SELECT comanda_id FROM comanda_linia cl
          JOIN producte p ON p.id = cl.producte_id WHERE p.codi = 'T41P')`,
    );
    const ambSenseClient = await compres();
    expect(ambSenseClient.totals.clients).toBe(3);
    expect(ambSenseClient.dades.at(-1)?.client).toBeNull();
    const detallSenseClient = cuerpoJson<PanellEmpaquetatApi>(
      await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/empaquetat?cercaProducte=T41P&senseClient=si',
      }),
    );
    expect(detallSenseClient.dades).toHaveLength(1);

    await fastify.close();
  });

  describe('tasca 57 — línies que no es produeixen (produir = false)', () => {
    it('no surten a Obrador; sí a Empaquetat i Oficina, amb els seus filtres', async () => {
      const fastify = construirServidor();
      const creada = await fastify.inject({
        method: 'POST',
        url: '/api/v1/comandes',
        payload: {
          dataComanda: '2026-08-01',
          dataLliurament: '2026-08-30T00:00:00Z',
          origen: 'manual',
          linies: [
            { dataProduccio: '2026-08-01T00:00:00Z', producteId, unitatsDemanades: 1 },
            {
              dataProduccio: '2026-08-01T00:00:00Z',
              producteId,
              unitatsDemanades: 7,
              produir: false,
            },
          ],
        },
      });
      expect(creada.statusCode).toBe(201);
      const comanda = cuerpoJson<ComandaDetallApi>(creada);
      expect(comanda.linies.map((l) => l.produir)).toEqual([true, false]);
      const [liniaSi, liniaNo] = comanda.linies.map((l) => l.id);

      // Obrador: només la línia que es produeix.
      const obrador = cuerpoJson<PanellObradorApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/obrador?mida=200' }),
      );
      const delPedidoObrador = obrador.dades.filter((f) => f.comandaId === comanda.id);
      expect(delPedidoObrador.map((f) => f.liniaId)).toEqual([liniaSi]);

      // Empaquetat: les dues, amb el camp; i el filtre produir.
      const empaquetat = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/empaquetat?mida=200' }),
      );
      const delPedido = empaquetat.dades.filter((f) => f.comandaId === comanda.id);
      expect(delPedido.map((f) => [f.liniaId, f.produir])).toEqual([
        [liniaSi, true],
        [liniaNo, false],
      ]);
      const nomesNo = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?produir=no&mida=200',
        }),
      );
      expect(nomesNo.dades.map((f) => f.liniaId)).toEqual([liniaNo]);
      const nomesSi = cuerpoJson<PanellEmpaquetatApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/empaquetat?produir=si&mida=200',
        }),
      );
      expect(nomesSi.dades.some((f) => f.liniaId === liniaNo)).toBe(false);
      expect(nomesSi.dades.some((f) => f.liniaId === liniaSi)).toBe(true);
      const invalid = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/empaquetat?produir=potser',
      });
      expect(invalid.statusCode).toBe(400);

      // Compres comparteix els filtres d'Empaquetat.
      const compresNo = cuerpoJson<PanellCompresApi>(
        await fastify.inject({ method: 'GET', url: '/api/v1/panells/compres?produir=no&mida=200' }),
      );
      expect(compresNo.totals.linies).toBe(1);

      // Oficina (per comanda): el filtre liniesSenseProduir, i els totals de
      // la comanda compten totes dues línies (totes s'envien).
      const ambSense = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?liniesSenseProduir=si&mida=200',
        }),
      );
      expect(ambSense.dades.map((f) => f.comandaId)).toEqual([comanda.id]);
      expect(ambSense.dades[0]!.linies).toBe(2);
      const senseCap = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: '/api/v1/panells/oficina?liniesSenseProduir=no&mida=200',
        }),
      );
      expect(senseCap.dades.some((f) => f.comandaId === comanda.id)).toBe(false);
      const oficinaInvalid = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/oficina?liniesSenseProduir=potser',
      });
      expect(oficinaInvalid.statusCode).toBe(400);

      // Neteja: tancada (no cancel·lada: un altre test compta les cancel·lades).
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${comanda.id}`,
        payload: { estat: 'tancada' },
      });
      await fastify.close();
    });
  });

  describe('tasca 51 — POST /panells/empaquetat/marcar-lliurades', () => {
    it('confirma amb el que es va demanar totes les pendents dels filtres; respecta les ja confirmades, les congelades i la resta', async () => {
      const fastify = construirServidor();
      const transportistes = await entorn.poolTest.query<{ nom: string; id_seq: string }>(
        `INSERT INTO transportista (nom) VALUES ('T51-dins'), ('T51-fora') RETURNING nom, id_seq`,
      );
      const id = (nom: string) => Number(transportistes.rows.find((t) => t.nom === nom)!.id_seq);

      async function crear(transportistaId: number, unitats: number[]) {
        const res = await fastify.inject({
          method: 'POST',
          url: '/api/v1/comandes',
          payload: {
            dataComanda: '2026-08-01',
            dataLliurament: '2026-08-30T00:00:00Z',
            origen: 'manual',
            transportistaId,
            linies: unitats.map((unitatsDemanades) => ({ producteId, unitatsDemanades })),
          },
        });
        expect(res.statusCode).toBe(201);
        return cuerpoJson<ComandaDetallApi>(res);
      }

      // A: dues línies pendents → es marquen i la comanda es tanca.
      const a = await crear(id('T51-dins'), [2, 3]);
      // B: una línia ja confirmada amb menys (merma) i una pendent → la
      // confirmada no canvia.
      const b = await crear(id('T51-dins'), [4, 5]);
      const merma = await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/comandes/${b.id}/linies/${b.linies[0]!.id}/lliurament`,
        payload: { unitatsLliurades: 1, kgLliurats: '1.000' },
      });
      expect(merma.statusCode).toBe(200);
      // C: congelada → no es toca, es compta.
      const c = await crear(id('T51-dins'), [6]);
      await entorn.poolTest.query(`UPDATE comanda SET congelat_a = now() WHERE id_seq = $1`, [
        c.id,
      ]);
      // D: un altre transportista → fora del filtre.
      const d = await crear(id('T51-fora'), [7]);

      const res = await fastify.inject({
        method: 'POST',
        url: `/api/v1/panells/empaquetat/marcar-lliurades?transportistaId=${id('T51-dins')}`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ marcades: 3, congeladesOmeses: 1 });

      const linies = async (comandaId: number) =>
        cuerpoJson<ComandaDetallApi>(
          await fastify.inject({ method: 'GET', url: `/api/v1/comandes/${comandaId}` }),
        );

      const aDespres = await linies(a.id);
      expect(aDespres.estat).toBe('tancada');
      expect(
        aDespres.linies.map((l) => [l.unitatsLliurades, l.kgLliurats, l.confirmatA !== null]),
      ).toEqual(a.linies.map((l) => [l.unitatsDemanades, l.kgDemanats, true]));

      const bDespres = await linies(b.id);
      expect(bDespres.linies[0]).toMatchObject({ unitatsLliurades: '1.00', kgLliurats: '1.000' });
      expect(bDespres.linies[1]!.unitatsLliurades).toBe(b.linies[1]!.unitatsDemanades);
      expect(bDespres.estat).toBe('tancada');

      expect((await linies(c.id)).linies[0]!.confirmatA).toBeNull();
      expect((await linies(d.id)).linies[0]!.confirmatA).toBeNull();

      // Un filtre no vàlid no marca res.
      const invalid = await fastify.inject({
        method: 'POST',
        url: '/api/v1/panells/empaquetat/marcar-lliurades?confirmacio=potser',
      });
      expect(invalid.statusCode).toBe(400);

      // Neteja: les que queden obertes, tancades (els altres tests compten).
      for (const comanda of [c, d]) {
        await entorn.poolTest.query(
          `UPDATE comanda SET estat = 'tancada', congelat_a = NULL WHERE id_seq = $1`,
          [comanda.id],
        );
      }
      await fastify.close();
    });
  });

  describe('tasca 53 — filtre numComanda (núm. de comanda o de la web)', () => {
    it('Oficina i Empaquetat només tornen la comanda que coincideix, i mostren el núm. de la web', async () => {
      const fastify = construirServidor();
      async function crear(numWoo?: string) {
        const res = await fastify.inject({
          method: 'POST',
          url: '/api/v1/comandes',
          payload: {
            dataComanda: '2026-08-01',
            dataLliurament: '2026-08-30T00:00:00Z',
            origen: 'manual',
            ...(numWoo ? { numWoo } : {}),
            linies: [{ producteId, unitatsDemanades: 1 }],
          },
        });
        expect(res.statusCode).toBe(201);
        return cuerpoJson<ComandaDetallApi>(res);
      }
      const ambWeb = await crear('WEB-53X');
      const senseWeb = await crear();

      const oficina = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/oficina?numComanda=web-53',
      });
      expect(oficina.statusCode).toBe(200);
      const filesOficina = cuerpoJson<{ dades: { comandaId: number; numWoo: string | null }[] }>(
        oficina,
      ).dades;
      expect(filesOficina).toEqual([
        expect.objectContaining({ comandaId: ambWeb.id, numWoo: 'WEB-53X' }),
      ]);

      // També pel número propi de la comanda.
      const perNum = await fastify.inject({
        method: 'GET',
        url: `/api/v1/panells/oficina?numComanda=${senseWeb.num}`,
      });
      expect(
        cuerpoJson<{ dades: { comandaId: number }[] }>(perNum).dades.map((f) => f.comandaId),
      ).toContain(senseWeb.id);

      const empaquetat = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/empaquetat?numComanda=WEB-53X',
      });
      expect(empaquetat.statusCode).toBe(200);
      const filesEmpaquetat = cuerpoJson<{
        dades: {
          comandaId: number;
          numWoo: string | null;
        }[];
      }>(empaquetat).dades;
      expect(filesEmpaquetat.length).toBeGreaterThan(0);
      expect(
        filesEmpaquetat.every((f) => f.comandaId === ambWeb.id && f.numWoo === 'WEB-53X'),
      ).toBe(true);

      // `%` escrit es busca tal qual, no com a comodí.
      const comodi = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/oficina?numComanda=%25',
      });
      expect(cuerpoJson<{ dades: unknown[] }>(comodi).dades).toEqual([]);

      for (const comanda of [ambWeb, senseWeb]) {
        await entorn.poolTest.query(`UPDATE comanda SET estat = 'tancada' WHERE id_seq = $1`, [
          comanda.id,
        ]);
      }
      await fastify.close();
    });
  });

  describe('tasca 54 — GET /panells/oficina?ordre=transportista', () => {
    it('ordena per transportista A-Z (sense majúscules), sense transportista al final; sense ordre, el de sempre', async () => {
      const fastify = construirServidor();
      const transportistes = await entorn.poolTest.query<{ nom: string; id_seq: string }>(
        `INSERT INTO transportista (nom) VALUES ('T54-zeta'), ('T54-Alfa'), ('T54-beta')
         RETURNING nom, id_seq`,
      );
      const id = (nom: string) => Number(transportistes.rows.find((t) => t.nom === nom)!.id_seq);

      // Creades en aquest ordre (zeta, sense, Alfa, beta), totes amb la
      // mateixa data de comanda pròpia per aïllar-les de la resta del fitxer.
      for (const transportistaId of [id('T54-zeta'), undefined, id('T54-Alfa'), id('T54-beta')]) {
        const res = await fastify.inject({
          method: 'POST',
          url: '/api/v1/comandes',
          payload: {
            dataComanda: '2026-07-15',
            dataLliurament: '2026-07-30T00:00:00Z',
            origen: 'manual',
            ...(transportistaId !== undefined ? { transportistaId } : {}),
            linies: [{ producteId, unitatsDemanades: 1 }],
          },
        });
        expect(res.statusCode).toBe(201);
      }

      const filtre = 'dataComandaDes=2026-07-15&dataComandaFins=2026-07-15&mida=200';
      const perTransportista = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({
          method: 'GET',
          url: `/api/v1/panells/oficina?${filtre}&ordre=transportista`,
        }),
      );
      expect(perTransportista.dades.map((f) => f.transportista)).toEqual([
        'T54-Alfa',
        'T54-beta',
        'T54-zeta',
        null,
      ]);

      // Sense ordre: el de sempre (cap té data d'expedició → per creació).
      const habitual = cuerpoJson<PanellOficinaApi>(
        await fastify.inject({ method: 'GET', url: `/api/v1/panells/oficina?${filtre}` }),
      );
      expect(habitual.dades.map((f) => f.transportista)).toEqual([
        'T54-zeta',
        null,
        'T54-Alfa',
        'T54-beta',
      ]);

      const invalid = await fastify.inject({
        method: 'GET',
        url: '/api/v1/panells/oficina?ordre=client',
      });
      expect(invalid.statusCode).toBe(400);

      await fastify.close();
    });
  });
});

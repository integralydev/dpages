import type { PorcsSetmanaApi, RespostaPaginada } from '@dpages/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { construirServidor as construirServidorType } from '../../servidor.js';
import {
  cuerpoJson,
  type EntornTestApi,
  netejarEntornApi,
  prepararEntornApi,
} from './test-suport.js';

// Punt 70 (17/12/2026): porcs desats per setmana.
describe('API negoci — /porcs-setmana (Postgres real, esquema aislado)', () => {
  let entorn: EntornTestApi;
  let fastify: ReturnType<typeof construirServidorType>;

  beforeAll(async () => {
    entorn = await prepararEntornApi('porcs-setmana');
    fastify = entorn.construirServidor();
    await fastify.inject({ method: 'GET', url: '/api/v1/jo' });
  });
  beforeEach(() => entorn.poolTest.query('DELETE FROM porcs_setmana'));
  afterAll(async () => {
    await fastify.close();
    await netejarEntornApi(entorn);
  });

  const desar = (setmana: string, payload: Record<string, unknown>) =>
    fastify.inject({ method: 'PUT', url: `/api/v1/porcs-setmana/${setmana}`, payload });
  async function llistar(query = ''): Promise<PorcsSetmanaApi[]> {
    const res = await fastify.inject({ method: 'GET', url: `/api/v1/porcs-setmana${query}` });
    expect(res.statusCode).toBe(200);
    return cuerpoJson<RespostaPaginada<PorcsSetmanaApi>>(res).dades;
  }

  it('desa els porcs amb qui i quan, i surten a l’històric de més nova a més antiga', async () => {
    const res = await desar('2026-12-14', { porcs: 14, porcsActuals: null });
    expect(res.statusCode).toBe(200);
    const desada = cuerpoJson<PorcsSetmanaApi>(res);
    expect(desada).toMatchObject({ setmana: '2026-12-14', porcs: 14 });
    expect(desada.desatPer).toBeTruthy();
    expect(desada.desatEl).toMatch(/Z$/);
    await desar('2026-12-21', { porcs: 12, porcsActuals: null });
    expect((await llistar()).map((f) => [f.setmana, f.porcs])).toEqual([
      ['2026-12-21', 12],
      ['2026-12-14', 14],
    ]);
  });

  it('només canvia una setmana desada si el valor que es veia encara és el bo', async () => {
    await desar('2026-12-14', { porcs: 12, porcsActuals: null });
    expect((await desar('2026-12-14', { porcs: 14, porcsActuals: null })).statusCode).toBe(409);
    expect((await desar('2026-12-14', { porcs: 14, porcsActuals: 10 })).statusCode).toBe(409);
    expect((await llistar())[0]?.porcs).toBe(12);
    expect((await desar('2026-12-14', { porcs: 14, porcsActuals: 12 })).statusCode).toBe(200);
    expect((await llistar()).map((f) => f.porcs)).toEqual([14]);
  });

  it('dues persones que desen alhora la mateixa setmana: només en guanya una', async () => {
    const codis = (
      await Promise.all(
        [10, 11, 12, 13].map((porcs) => desar('2026-12-14', { porcs, porcsActuals: null })),
      )
    ).map((r) => r.statusCode);
    expect(codis.sort()).toEqual([200, 409, 409, 409]);
  });

  it.each([0, -1, 2.5, 10000, '12', null, undefined])('rebutja porcs = %s', async (porcs) => {
    expect((await desar('2026-12-14', { porcs, porcsActuals: null })).statusCode).toBe(400);
  });

  it.each(['2026-12-15', '2026-02-30', 'avui', '0202-12-20', '2062-12-18'])(
    'rebutja la setmana %s',
    async (setmana) => {
      expect((await desar(setmana, { porcs: 5, porcsActuals: null })).statusCode).toBe(400);
    },
  );

  it('filtra per les setmanes que toquen el període', async () => {
    for (const setmana of ['2026-12-07', '2026-12-14', '2026-12-21']) {
      await desar(setmana, { porcs: 10, porcsActuals: null });
    }
    const setmanes = async (q: string) => (await llistar(q)).map((f) => f.setmana);
    expect(await setmanes('?dataDes=2026-12-20')).toEqual(['2026-12-21', '2026-12-14']);
    expect(await setmanes('?dataFins=2026-12-14')).toEqual(['2026-12-14', '2026-12-07']);
    expect(await setmanes('?dataDes=2026-12-16&dataFins=2026-12-16')).toEqual(['2026-12-14']);
    const dolent = await fastify.inject({
      method: 'GET',
      url: '/api/v1/porcs-setmana?dataDes=ahir',
    });
    expect(dolent.statusCode).toBe(400);
  });

  it('elimina una setmana; si no hi és, 404', async () => {
    await desar('2026-12-14', { porcs: 10, porcsActuals: null });
    const eliminar = (query: string) =>
      fastify.inject({ method: 'DELETE', url: `/api/v1/porcs-setmana/2026-12-14${query}` });
    // Sense el valor que es veia, o amb un de vell, no s'esborra res.
    expect((await eliminar('')).statusCode).toBe(400);
    expect((await eliminar('?porcsActuals=9')).statusCode).toBe(409);
    expect(await llistar()).toHaveLength(1);
    expect((await eliminar('?porcsActuals=10')).statusCode).toBe(204);
    expect(await llistar()).toEqual([]);
    expect((await eliminar('?porcsActuals=10')).statusCode).toBe(404);
  });

  it('si el nom de l’usuari és el seu email, no en mostra el domini', async () => {
    await entorn.poolTest.query(
      `UPDATE usuari SET nom = 'prova@exemple.test' WHERE firebase_uid = 'dev-sense-auth'`,
    );
    await desar('2026-12-14', { porcs: 10, porcsActuals: null });
    expect((await llistar())[0]?.desatPer).toBe('prova');
  });

  it('sense el mòdul panell-produccio, 403 a tot', async () => {
    await entorn.poolTest.query(
      `INSERT INTO rol (nom, moduls_permesos) VALUES ('Sense produccio', '{comandes}')`,
    );
    const anterior = await entorn.poolTest.query<{ rol_id: string }>(
      `SELECT rol_id FROM usuari WHERE firebase_uid = 'dev-sense-auth'`,
    );
    await entorn.poolTest.query(
      `UPDATE usuari SET rol_id = (SELECT id FROM rol WHERE nom = 'Sense produccio')
       WHERE firebase_uid = 'dev-sense-auth'`,
    );
    try {
      const url = '/api/v1/porcs-setmana';
      expect((await fastify.inject({ method: 'GET', url })).statusCode).toBe(403);
      expect((await desar('2026-12-14', { porcs: 1, porcsActuals: null })).statusCode).toBe(403);
      expect(
        (await fastify.inject({ method: 'DELETE', url: `${url}/2026-12-14` })).statusCode,
      ).toBe(403);
    } finally {
      await entorn.poolTest.query(
        `UPDATE usuari SET rol_id = $1 WHERE firebase_uid = 'dev-sense-auth'`,
        [anterior.rows[0]!.rol_id],
      );
    }
  });
});

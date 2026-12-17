import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WooOrder } from '@dpages/shared';
import { Client, Pool } from 'pg';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../config/env.js';
import { migrarArriba } from '../db/migrate.js';
import {
  construirAdrecaLliurament,
  construirObsLliurament,
  transformarComanda,
  transformarComandes,
} from './comandes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function leerFixture<T>(nombre: string): T {
  return JSON.parse(readFileSync(path.join(__dirname, '../__fixtures__', nombre), 'utf8')) as T;
}

const comandaSimple = leerFixture<WooOrder>('comanda-simple.json'); // 1 línea, SKU LLF01, cantidad 1
const comandaMultilinia = leerFixture<WooOrder>('comanda-multilinia.json'); // 3 líneas: LLF01 x2 (ca), LLF01 x1 (es), BOT01 x3 (variación)

describe('transformarComanda (Postgres real, esquema aislado)', () => {
  const esquema = `test_comandes_${randomUUID().replaceAll('-', '_')}`;
  let poolTest: Pool;
  let producteLlomId: string;

  beforeAll(async () => {
    const setup = new Client({ connectionString: env.DATABASE_URL });
    await setup.connect();
    await setup.query(`CREATE SCHEMA "${esquema}"`);
    await setup.query(`SET search_path TO "${esquema}"`);
    await migrarArriba(setup);
    // Datos de arranque mínimos (ver seed-arranque.ts) que la migración no
    // siembra — desde la migración 0013, comanda.origen_id es NOT NULL y
    // crearComanda() resuelve contra la fila 'woocommerce'.
    await setup.query(
      `INSERT INTO origen_comanda (codi, nom) VALUES ('woocommerce', 'WooCommerce'), ('manual', 'Manual')`,
    );

    // Artículo con peso de ficha, y su alias — para que la línea LLF01 resuelva
    // con kgDemanats calculado (peso conocido, no "a medida").
    const producte = await setup.query<{ id: string }>(
      `INSERT INTO producte (codi, descripcio, pes_kg) VALUES ('LLF01', 'Llom', '1.250') RETURNING id`,
    );
    producteLlomId = producte.rows[0]!.id;
    await setup.query(
      `INSERT INTO alias_producte (producte_id, woo_product_id, woo_variation_id, idioma, codi)
       VALUES ($1, 6245, 0, 'ca', 'LLF01')`,
      [producteLlomId],
    );

    await setup.end();
    poolTest = new Pool({
      connectionString: env.DATABASE_URL,
      options: `-c search_path=${esquema}`,
    });
  });

  afterAll(async () => {
    await poolTest.end();
    const cleanup = new Client({ connectionString: env.DATABASE_URL });
    await cleanup.connect();
    await cleanup.query(`DROP SCHEMA IF EXISTS "${esquema}" CASCADE`);
    await cleanup.end();
  });

  async function conClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await poolTest.connect();
    try {
      await client.query('BEGIN');
      const resultado = await fn(client);
      await client.query('COMMIT');
      return resultado;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  it('crea una comanda nueva con la cabecera y kgDemanats calculado con el peso de ficha', async () => {
    const resultado = await conClient((client) => transformarComanda(client, comandaSimple));

    expect(resultado.actualitzada).toBe(true);
    expect(resultado.liniesNoResoltes).toBe(0);

    const comanda = await poolTest.query(
      `SELECT estat, estat_web, poblacio_desti, total, data_produccio, data_expedicio, tarifa_id
       FROM comanda WHERE id = $1`,
      [resultado.comandaId],
    );
    // Tarea 38: las de WooCommerce nacen en esborrany.
    expect(comanda.rows[0]).toEqual({
      estat: 'esborrany',
      estat_web: comandaSimple.status,
      poblacio_desti: comandaSimple.shipping.city,
      total: comandaSimple.total,
      // Punt 38: creada en dimarts 12/05 a les 10:15 (hora local) → producció
      // el dilluns 18/05 i expedició el dimarts 19/05 (abans, amb el tall de
      // les 16:00 de la tasca 39, quedava sense data).
      data_produccio: new Date('2026-05-18T00:00:00Z'),
      data_expedicio: new Date('2026-05-19T00:00:00Z'),
      // Tarea 42: este esquema no tiene la tarifa 01 → el pedido entra sin
      // tarifa (con aviso en el log), no falla.
      tarifa_id: null,
    });

    const linia = await poolTest.query(
      `SELECT producte_id, unitats_demanades, pes_fitxa_kg, pes_calculat_kg, pes_editable,
              data_produccio, produir
       FROM comanda_linia WHERE comanda_id = $1`,
      [resultado.comandaId],
    );
    expect(linia.rows[0]).toEqual({
      producte_id: producteLlomId,
      unitats_demanades: '1.00', // NUMERIC(10,2), string
      pes_fitxa_kg: '1.250',
      pes_calculat_kg: '1.250',
      pes_editable: false,
      // Punt 38: la línia hereta la producció de la capçalera.
      data_produccio: new Date('2026-05-18T00:00:00Z'),
      // Tasca 57: les línies de la web es produeixen per defecte.
      produir: true,
    });
  });

  it('línea sin artículo resuelto: se guarda con producte_id nulo y la comanda queda con incidencia', async () => {
    const resultado = await conClient((client) => transformarComanda(client, comandaMultilinia));

    // La 3ª línea (BOT01, variación 6415) no tiene ningún alias ni producte cargado.
    expect(resultado.liniesNoResoltes).toBe(1);

    const comanda = await poolTest.query<{ estat: string }>(
      `SELECT estat FROM comanda WHERE id = $1`,
      [resultado.comandaId],
    );
    // Tarea 38: la incidencia se registra, pero sigue en esborrany hasta
    // que oficina la revise.
    expect(comanda.rows[0]?.estat).toBe('esborrany');

    const incidencies = await poolTest.query<{ tipus: string }>(
      `SELECT tipus FROM incidencia_comanda WHERE comanda_id = $1`,
      [resultado.comandaId],
    );
    expect(incidencies.rows.map((r) => r.tipus)).toContain('article_no_resolt');

    // Punt 38: creada en dimecres 03/06 → dilluns 08/06, en todas las líneas.
    const linies = await poolTest.query<{ data_produccio: Date | null }>(
      `SELECT data_produccio FROM comanda_linia WHERE comanda_id = $1`,
      [resultado.comandaId],
    );
    expect(linies.rows.map((l) => l.data_produccio?.toISOString())).toEqual(
      Array(linies.rows.length).fill('2026-06-08T00:00:00.000Z'),
    );
    const capcalera = await poolTest.query<{ data_produccio: Date | null }>(
      `SELECT data_produccio FROM comanda WHERE id = $1`,
      [resultado.comandaId],
    );
    expect(capcalera.rows[0]?.data_produccio?.toISOString()).toBe('2026-06-08T00:00:00.000Z');

    const liniaNoResolta = await poolTest.query(
      `SELECT producte_id, woo_sku, pes_calculat_kg, pes_editable FROM comanda_linia
       WHERE comanda_id = $1 AND woo_sku = 'BOT01'`,
      [resultado.comandaId],
    );
    expect(liniaNoResolta.rows[0]).toEqual({
      producte_id: null,
      woo_sku: 'BOT01',
      pes_calculat_kg: '0.000',
      pes_editable: true,
    });
  });

  it('guardián de versión: una versión no más nueva no toca nada', async () => {
    const primeraVez = await conClient((client) => transformarComanda(client, comandaSimple));

    const antes = await poolTest.query(`SELECT total FROM comanda WHERE id = $1`, [
      primeraVez.comandaId,
    ]);

    // Misma fecha (o más vieja): el guardián de versión descarta.
    const resultado = await conClient((client) => transformarComanda(client, comandaSimple));
    expect(resultado.actualitzada).toBe(false);
    expect(resultado.congelada).toBe(false);

    const despues = await poolTest.query(`SELECT total FROM comanda WHERE id = $1`, [
      primeraVez.comandaId,
    ]);
    expect(despues.rows[0]).toEqual(antes.rows[0]);
  });

  it('propiedad de columnas: los campos operativos sobreviven a una actualización del sync', async () => {
    // Comanda "desde cero", ya en producción, con datos operativos reales
    // cargados por oficina/obrador/empaquetado — nada de esto vino de Woo.
    const transportista = await poolTest.query<{ id: string }>(
      `INSERT INTO transportista (nom) VALUES ('DHL') RETURNING id`,
    );
    const comanda = await poolTest.query<{ id: string }>(
      `INSERT INTO comanda (
         woo_order_id, origen_id, estat, estat_web, poblacio_desti, total, data_modificacio_woo,
         data_comanda, data_produccio, data_expedicio, data_lliurament, transportista_id, obs_produccio
       ) VALUES (
         777001, (SELECT id FROM origen_comanda WHERE codi = 'woocommerce'), 'en_proces', 'processing',
         'Manresa', '10.00', '2026-01-01T00:00:00Z',
         '2026-01-01', '2026-01-05T00:00:00Z', '2026-01-06T00:00:00Z', '2026-01-07T00:00:00Z', $1, 'Tallar més gruixut'
       ) RETURNING id`,
      [transportista.rows[0]?.id],
    );
    const comandaId = comanda.rows[0]!.id;

    const linia = await poolTest.query<{ id: string }>(
      `INSERT INTO comanda_linia (
         comanda_id, ordinal, woo_line_item_id, producte_id,
         unitats_demanades, preu_unitari, pes_calculat_kg,
         unitats_lliurades, kg_lliurats, confirmat_a, confirmat_per
       ) VALUES ($1, 0, 555001, $2, 1, '8.00', '1.250', 1, '1.250', '2026-01-08T09:00:00Z', 'firebase-uid-empaquetat')
       RETURNING id`,
      [comandaId, producteLlomId],
    );

    const wooOrderActualizado: WooOrder = {
      ...comandaSimple,
      id: 777001,
      status: 'completed', // esto SÍ debería actualizarse (estat_web es del sync)
      date_modified_gmt: '2026-08-15T10:00:00', // más nueva que 2026-01-01
      line_items: [{ ...comandaSimple.line_items[0]!, id: 555001 }],
    };

    const resultado = await conClient((client) => transformarComanda(client, wooOrderActualizado));
    expect(resultado.actualitzada).toBe(true);

    const comandaDespues = await poolTest.query<{
      estat_web: string | null;
      data_produccio: Date | null;
      data_expedicio: Date | null;
      data_lliurament: Date | null;
      transportista_id: string | null;
      obs_produccio: string | null;
    }>(
      `SELECT estat_web, data_produccio, data_expedicio, data_lliurament, transportista_id, obs_produccio
       FROM comanda WHERE id = $1`,
      [comandaId],
    );
    expect(comandaDespues.rows[0]?.estat_web).toBe('completed'); // sync-owned: sí cambió
    expect(comandaDespues.rows[0]?.data_produccio?.toISOString()).toBe('2026-01-05T00:00:00.000Z');
    expect(comandaDespues.rows[0]?.data_expedicio?.toISOString()).toBe('2026-01-06T00:00:00.000Z');
    expect(comandaDespues.rows[0]?.data_lliurament?.toISOString()).toBe('2026-01-07T00:00:00.000Z');
    expect(comandaDespues.rows[0]?.transportista_id).toBe(transportista.rows[0]?.id);
    expect(comandaDespues.rows[0]?.obs_produccio).toBe('Tallar més gruixut');

    const liniaDespues = await poolTest.query<{
      unitats_lliurades: string;
      kg_lliurats: string;
      confirmat_a: Date | null;
      confirmat_per: string | null;
      unitats_demanades: string;
    }>(
      `SELECT unitats_lliurades, kg_lliurats, confirmat_a, confirmat_per, unitats_demanades
       FROM comanda_linia WHERE id = $1`,
      [linia.rows[0]?.id],
    );
    // Propiedad del sistema: intactos.
    expect(liniaDespues.rows[0]?.unitats_lliurades).toBe('1.00'); // NUMERIC(10,2), string
    expect(liniaDespues.rows[0]?.kg_lliurats).toBe('1.250');
    expect(liniaDespues.rows[0]?.confirmat_a?.toISOString()).toBe('2026-01-08T09:00:00.000Z');
    expect(liniaDespues.rows[0]?.confirmat_per).toBe('firebase-uid-empaquetat');
    // Propiedad de WooCommerce: si hubiera cambiado, esto sí se actualiza (no cambió en este caso).
    expect(liniaDespues.rows[0]?.unitats_demanades).toBe('1.00');
  });

  it('regla de congelación: no toca cabecera ni líneas, registra incidencia', async () => {
    const primeraVez = await conClient((client) => transformarComanda(client, comandaSimple));
    // Una congelada ya salió de esborrany (oficina la revisó).
    await poolTest.query(`UPDATE comanda SET estat = 'oberta', congelat_a = now() WHERE id = $1`, [
      primeraVez.comandaId,
    ]);

    const antes = await poolTest.query<{ total: string; estat_web: string | null }>(
      `SELECT total, estat_web FROM comanda WHERE id = $1`,
      [primeraVez.comandaId],
    );

    const wooOrderActualizado: WooOrder = {
      ...comandaSimple,
      total: '999.99',
      status: 'cancelled',
      date_modified_gmt: '2026-09-01T00:00:00',
    };
    const resultado = await conClient((client) => transformarComanda(client, wooOrderActualizado));

    expect(resultado.congelada).toBe(true);

    const despues = await poolTest.query<{
      total: string;
      estat_web: string | null;
      estat: string;
    }>(`SELECT total, estat_web, estat FROM comanda WHERE id = $1`, [primeraVez.comandaId]);
    expect(despues.rows[0]?.total).toBe(antes.rows[0]?.total);
    expect(despues.rows[0]?.estat_web).toBe(antes.rows[0]?.estat_web);
    expect(despues.rows[0]?.estat).toBe('amb_incidencia');

    const incidencies = await poolTest.query<{ tipus: string }>(
      `SELECT tipus FROM incidencia_comanda WHERE comanda_id = $1`,
      [primeraVez.comandaId],
    );
    expect(incidencies.rows.map((r) => r.tipus)).toContain('actualitzacio_sobre_congelada');
  });

  it('una comanda cancellada sigue cancellada: la incidencia se registra pero no la reabre', async () => {
    // Id propio: no comparte fila con los demás tests que usan comandaSimple.
    const wooOrder: WooOrder = { ...comandaSimple, id: comandaSimple.id + 900000 };
    const primeraVez = await conClient((client) => transformarComanda(client, wooOrder));
    await poolTest.query(
      `UPDATE comanda SET estat = 'cancellada', congelat_a = now() WHERE id = $1`,
      [primeraVez.comandaId],
    );

    await conClient((client) =>
      transformarComanda(client, { ...wooOrder, date_modified_gmt: '2026-09-01T00:00:00' }),
    );

    const despues = await poolTest.query<{ estat: string }>(
      `SELECT estat FROM comanda WHERE id = $1`,
      [primeraVez.comandaId],
    );
    expect(despues.rows[0]?.estat).toBe('cancellada');
    const incidencies = await poolTest.query<{ tipus: string }>(
      `SELECT tipus FROM incidencia_comanda WHERE comanda_id = $1`,
      [primeraVez.comandaId],
    );
    expect(incidencies.rows.map((r) => r.tipus)).toContain('actualitzacio_sobre_congelada');
  });

  it('emparejamiento por (producte, ordinal) cuando woo_line_item_id cambió, y esborrat para las que ya no vienen', async () => {
    const wooOrderId = 777002;
    const v1: WooOrder = {
      ...comandaSimple,
      id: wooOrderId,
      date_modified_gmt: '2026-02-01T00:00:00',
      line_items: [
        { ...comandaSimple.line_items[0]!, id: 111, quantity: 2 },
        { ...comandaSimple.line_items[0]!, id: 112, quantity: 5 },
      ],
    };
    const primeraVez = await conClient((client) => transformarComanda(client, v1));

    const liniasV1 = await poolTest.query<{
      id: string;
      ordinal: number;
      woo_line_item_id: number;
    }>(
      `SELECT id, ordinal, woo_line_item_id FROM comanda_linia WHERE comanda_id = $1 ORDER BY ordinal`,
      [primeraVez.comandaId],
    );
    const idLineaOrdinal0 = liniasV1.rows[0]!.id;

    // WooCommerce "editó" el pedido: recreó los line_item_id (admin), pero el
    // primer artículo/ordinal sigue siendo el mismo — y se borró la segunda línea.
    const v2: WooOrder = {
      ...comandaSimple,
      id: wooOrderId,
      date_modified_gmt: '2026-02-02T00:00:00',
      line_items: [{ ...comandaSimple.line_items[0]!, id: 999, quantity: 2 }],
    };
    await conClient((client) => transformarComanda(client, v2));

    // woo_line_item_id es BIGINT: pg lo devuelve como string, no como number.
    const liniasV2 = await poolTest.query<{
      id: string;
      woo_line_item_id: string;
      esborrat: boolean;
    }>(
      `SELECT id, woo_line_item_id, esborrat FROM comanda_linia WHERE comanda_id = $1 ORDER BY ordinal`,
      [primeraVez.comandaId],
    );

    // Se actualizó la MISMA fila (mismo id), no se creó una nueva.
    expect(liniasV2.rows[0]?.id).toBe(idLineaOrdinal0);
    expect(liniasV2.rows[0]?.woo_line_item_id).toBe('999');
    expect(liniasV2.rows[0]?.esborrat).toBe(false);

    // La segunda línea (ordinal 1) ya no vino: esborrat, no eliminada.
    expect(liniasV2.rows).toHaveLength(2);
    expect(liniasV2.rows[1]?.esborrat).toBe(true);
  });

  it('crea el cliente y vincula comanda.client_id (ADR-020)', async () => {
    const resultado = await conClient((client) => transformarComanda(client, comandaSimple));

    const comanda = await poolTest.query<{ client_id: string | null }>(
      `SELECT client_id FROM comanda WHERE id = $1`,
      [resultado.comandaId],
    );
    expect(comanda.rows[0]?.client_id).not.toBeNull();

    const clients = await poolTest.query<{ nif: string | null }>(
      `SELECT nif FROM client WHERE id = $1`,
      [comanda.rows[0]!.client_id],
    );
    expect(clients.rows[0]?.nif).toBe('[redactat]');

    const total = await poolTest.query<{ count: string }>(
      `SELECT count(*) FROM client WHERE nif = '[redactat]'`,
    );
    expect(total.rows[0]?.count).toBe('1'); // exactamente un registro nuevo con ese NIF
  });

  it('sin NIF ni email resoluble: client_id queda null y se registra incidencia "sense_dades_client" (ADR-020) — no se duplica al reprocesar', async () => {
    const wooOrderId = 777003;
    const sinDatosCliente: WooOrder = {
      ...comandaSimple,
      id: wooOrderId,
      meta_data: [],
      billing: { ...comandaSimple.billing, email: '' },
    };

    const primeraVez = await conClient((client) => transformarComanda(client, sinDatosCliente));

    const comanda = await poolTest.query<{ client_id: string | null; estat: string }>(
      `SELECT client_id, estat FROM comanda WHERE id = $1`,
      [primeraVez.comandaId],
    );
    expect(comanda.rows[0]?.client_id).toBeNull();
    expect(comanda.rows[0]?.estat).toBe('esborrany'); // Tarea 38: sigue en esborrany, con la incidencia registrada.

    const incidencies = await poolTest.query<{ tipus: string }>(
      `SELECT tipus FROM incidencia_comanda WHERE comanda_id = $1 AND tipus = 'sense_dades_client'`,
      [primeraVez.comandaId],
    );
    expect(incidencies.rows).toHaveLength(1);

    // Reprocesar el mismo pedido sin cambios (guardián de versión lo
    // descarta, pero la resolución de cliente igual se reintenta) no debe
    // acumular una segunda incidencia.
    await conClient((client) => transformarComanda(client, sinDatosCliente));

    const incidenciesDespues = await poolTest.query<{ count: string }>(
      `SELECT count(*) FROM incidencia_comanda WHERE comanda_id = $1 AND tipus = 'sense_dades_client'`,
      [primeraVez.comandaId],
    );
    expect(incidenciesDespues.rows[0]?.count).toBe('1');
  });

  describe('cliente de un pedido web: manda el email (ADR-027) y conflictos que quedan (ADR-023)', () => {
    it('email de un cliente con otro NIF: se asigna a ese cliente, se guarda el NIF nuevo y queda el aviso nif_diferent, sin cambiar el estado', async () => {
      const pedidoBase: WooOrder = {
        ...comandaSimple,
        id: 777201,
        customer_id: 555555,
        meta_data: [{ id: 1, key: 'nif', value: 'NIF-BASE' }],
        billing: { ...comandaSimple.billing, email: 'base@example.com' },
      };
      const base = await conClient((client) => transformarComanda(client, pedidoBase));

      const pedidoNifNou: WooOrder = {
        ...pedidoBase,
        id: 777202,
        customer_id: 666666,
        meta_data: [{ id: 2, key: 'nif', value: 'NIF-NOU' }],
      };
      const resultat = await conClient((client) => transformarComanda(client, pedidoNifNou));

      const comandes = await poolTest.query<{ id: string; client_id: string; estat: string }>(
        'SELECT id, client_id, estat FROM comanda WHERE id = ANY($1)',
        [[base.comandaId, resultat.comandaId]],
      );
      const perId = new Map(comandes.rows.map((f) => [f.id, f]));
      expect(perId.get(resultat.comandaId!)?.client_id).toBe(perId.get(base.comandaId!)?.client_id);
      expect(perId.get(resultat.comandaId!)?.estat).toBe('esborrany');

      const clientFila = await poolTest.query<{ nif: string }>(
        'SELECT nif FROM client WHERE id = $1',
        [perId.get(base.comandaId!)?.client_id],
      );
      expect(clientFila.rows[0]?.nif).toBe('NIF-NOU');

      const incidencies = await poolTest.query<{ tipus: string; detall: string; resolta: boolean }>(
        'SELECT tipus, detall, resolta FROM incidencia_comanda WHERE comanda_id = $1',
        [resultat.comandaId],
      );
      expect(incidencies.rows).toHaveLength(1);
      expect(incidencies.rows[0]).toMatchObject({ tipus: 'nif_diferent', resolta: false });
      expect(incidencies.rows[0]?.detall).toContain('NIF-BASE');
      expect(incidencies.rows[0]?.detall).toContain('NIF-NOU');

      // Reprocesar los dos pedidos (cada ciclo del sync lo hace) no repite
      // el aviso ni devuelve el NIF del pedido viejo al cliente.
      await conClient((client) => transformarComanda(client, pedidoBase));
      await conClient((client) => transformarComanda(client, pedidoNifNou));
      const avisos = await poolTest.query<{ count: string }>(
        `SELECT count(*) FROM incidencia_comanda WHERE tipus = 'nif_diferent' AND comanda_id = ANY($1)`,
        [[base.comandaId, resultat.comandaId]],
      );
      expect(avisos.rows[0]?.count).toBe('1');
      const nifDespres = await poolTest.query<{ nif: string }>(
        'SELECT nif FROM client WHERE id = $1',
        [perId.get(base.comandaId!)?.client_id],
      );
      expect(nifDespres.rows[0]?.nif).toBe('NIF-NOU');
    });

    it('woo_customer_id de otro cliente con email y NIF nuevos: el pedido queda sin cliente, con incidencia, no se pierde', async () => {
      const pedidoBase: WooOrder = {
        ...comandaSimple,
        id: 777203,
        customer_id: 777777,
        meta_data: [{ id: 1, key: 'nif', value: 'NIF-BASE-WOO' }],
        billing: { ...comandaSimple.billing, email: 'base.woo@example.com' },
      };
      await conClient((client) => transformarComanda(client, pedidoBase));

      const pedidoConflicte: WooOrder = {
        ...pedidoBase,
        id: 777204,
        meta_data: [{ id: 2, key: 'nif', value: 'NIF-CONFLICTO-WOO' }],
        billing: { ...comandaSimple.billing, email: 'conflicto.woo@example.com' },
      };
      const resultat = await conClient((client) => transformarComanda(client, pedidoConflicte));

      const comanda = await poolTest.query<{ client_id: string | null; estat: string }>(
        'SELECT client_id, estat FROM comanda WHERE id = $1',
        [resultat.comandaId],
      );
      expect(comanda.rows[0]).toEqual({ client_id: null, estat: 'esborrany' });
      const incidencia = await poolTest.query<{ tipus: string; detall: string }>(
        'SELECT tipus, detall FROM incidencia_comanda WHERE comanda_id = $1',
        [resultat.comandaId],
      );
      expect(incidencia.rows).toHaveLength(1);
      expect(incidencia.rows[0]?.tipus).toBe('conflicte_identitat_client');
      expect(incidencia.rows[0]?.detall).toContain('woo_customer_id');

      // Reprocesar no acumula una segunda incidencia.
      await conClient((client) => transformarComanda(client, pedidoConflicte));
      const despres = await poolTest.query<{ count: string }>(
        `SELECT count(*) FROM incidencia_comanda WHERE comanda_id = $1`,
        [resultat.comandaId],
      );
      expect(despres.rows[0]?.count).toBe('1');

      // Oficina la marca «Revisat» y la comanda ya está oberta: el
      // siguiente sync no la vuelve a crear ni cambia el estat.
      await poolTest.query(
        `UPDATE incidencia_comanda SET resolta = true, resolta_en = now() WHERE comanda_id = $1`,
        [resultat.comandaId],
      );
      await poolTest.query(`UPDATE comanda SET estat = 'oberta' WHERE id = $1`, [
        resultat.comandaId,
      ]);
      await conClient((client) => transformarComanda(client, pedidoConflicte));
      const revisada = await poolTest.query<{ count: string; estat: string }>(
        `SELECT (SELECT count(*) FROM incidencia_comanda WHERE comanda_id = c.id) AS count, c.estat
         FROM comanda c WHERE c.id = $1`,
        [resultat.comandaId],
      );
      expect(revisada.rows[0]).toEqual({ count: '1', estat: 'oberta' });

      // Oficina le pone ese email al cliente: el siguiente sync lo encuentra
      // por email, vincula el pedido y resuelve la incidencia.
      await poolTest.query(
        `UPDATE client SET email = 'conflicto.woo@example.com' WHERE email = 'base.woo@example.com'`,
      );
      await conClient((client) => transformarComanda(client, pedidoConflicte));
      const vinculada = await poolTest.query<{ client_id: string | null }>(
        'SELECT client_id FROM comanda WHERE id = $1',
        [resultat.comandaId],
      );
      expect(vinculada.rows[0]?.client_id).not.toBeNull();
      const resolta = await poolTest.query<{ tipus: string; resolta: boolean }>(
        'SELECT tipus, resolta FROM incidencia_comanda WHERE comanda_id = $1 ORDER BY creat_en',
        [resultat.comandaId],
      );
      // Resuelta la de conflicto; y como se vinculó ahora por primera vez
      // con otro NIF, queda además el aviso nif_diferent para oficina.
      expect(resolta.rows).toEqual([
        { tipus: 'conflicte_identitat_client', resolta: true },
        { tipus: 'nif_diferent', resolta: false },
      ]);
    });
  });

  // Piso de activación (08/10/2026) — ningún pedido CREADO antes de esta
  // fecha entra nunca, aunque WooCommerce lo modifique después. Parámetros
  // inyectables (entornActivacio/pisoActivacioStr) en vez de mutar env.NODE_ENV/
  // process.env: mismo criterio que autenticarTasca (autenticacio-tasques.ts).
  describe('piso de activación (fecha de creación mínima, tarea del 08/10/2026)', () => {
    const PISO = '2026-10-08T00:00:00Z';

    function pedido(id: number, email: string, overrides: Partial<WooOrder> = {}): WooOrder {
      return {
        ...comandaSimple,
        id,
        billing: { ...comandaSimple.billing, email },
        meta_data: [],
        ...overrides,
      };
    }

    it('anterior al piso: no crea comanda ni cliente, sin incidencia', async () => {
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95001, 'anterior-piso@example.com', { date_created_gmt: '2026-10-07T23:59:59Z' }),
          'development',
          PISO,
        ),
      );

      expect(resultado).toEqual({
        comandaId: null,
        congelada: false,
        actualitzada: false,
        liniesNoResoltes: 0,
        omesaPerPisoActivacio: true,
        liniesProtegides: false,
      });
      const comanda = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95001`);
      expect(comanda.rowCount).toBe(0);
      const client = await poolTest.query(
        `SELECT 1 FROM client WHERE email = 'anterior-piso@example.com'`,
      );
      expect(client.rowCount).toBe(0);
      const incidencias = await poolTest.query(`SELECT count(*) FROM incidencia_comanda`);
      // No afirma "0 en total" (otros tests del archivo ya crearon incidencias
      // antes) — sólo que esta operación en particular no agregó ninguna, vía
      // el propio `resultado` de arriba (sin comandaId no hay a qué asociarla).
      void incidencias;
    });

    it('posterior al piso: se crea normalmente', async () => {
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95002, 'posterior-piso@example.com', { date_created_gmt: '2026-10-08T00:00:01Z' }),
          'development',
          PISO,
        ),
      );

      expect(resultado.omesaPerPisoActivacio).toBe(false);
      expect(resultado.comandaId).not.toBeNull();
      const comanda = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95002`);
      expect(comanda.rowCount).toBe(1);
    });

    it('límite exacto: fecha == piso está INCLUIDA (regla "a partir de")', async () => {
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95003, 'limite-piso@example.com', { date_created_gmt: PISO }),
          'development',
          PISO,
        ),
      );

      expect(resultado.omesaPerPisoActivacio).toBe(false);
      expect(resultado.comandaId).not.toBeNull();
    });

    it('date_created_gmt sin "Z": se interpreta como UTC, no como hora local del proceso', async () => {
      // Brecha de 7 días respecto al piso — ninguna zona horaria real (±14h
      // como máximo) puede invertir este resultado si por error se
      // interpretara como hora local en vez de UTC.
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95004, 'sin-z@example.com', { date_created_gmt: '2026-10-15T07:00:00' }),
          'development',
          PISO,
        ),
      );

      expect(resultado.omesaPerPisoActivacio).toBe(false);
      expect(resultado.comandaId).not.toBeNull();
    });

    it('date_created_gmt ausente: se omite con warning, no es un error', async () => {
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95005, 'sin-fecha@example.com', { date_created_gmt: '' }),
          'development',
          PISO,
        ),
      );

      expect(resultado).toMatchObject({ comandaId: null, omesaPerPisoActivacio: true });
      const comanda = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95005`);
      expect(comanda.rowCount).toBe(0);
    });

    it('date_created_gmt inválido: se omite con warning, no es un error', async () => {
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95006, 'fecha-invalida@example.com', { date_created_gmt: 'no-es-una-fecha' }),
          'development',
          PISO,
        ),
      );

      expect(resultado).toMatchObject({ comandaId: null, omesaPerPisoActivacio: true });
      const comanda = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95006`);
      expect(comanda.rowCount).toBe(0);
    });

    it('INGESTA_COMANDES_DES_DE ausente en producción: falla cerrado, no crea nada', async () => {
      await expect(
        conClient((client) =>
          transformarComanda(
            client,
            pedido(95007, 'produccion-sin-piso@example.com'),
            'production',
            undefined,
          ),
        ),
      ).rejects.toThrow(/INGESTA_COMANDES_DES_DE no está configurada en producción/);

      const comanda = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95007`);
      expect(comanda.rowCount).toBe(0);
    });

    it('INGESTA_COMANDES_DES_DE ausente fuera de producción: sin piso, se crea igual (incluso un pedido muy viejo)', async () => {
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95008, 'desarrollo-sin-piso@example.com', {
            date_created_gmt: '2020-01-01T00:00:00Z',
          }),
          'development',
          undefined,
        ),
      );

      expect(resultado.omesaPerPisoActivacio).toBe(false);
      expect(resultado.comandaId).not.toBeNull();
    });

    it('un pedido viejo con una modificación reciente sigue ignorado (el piso mira date_created_gmt, nunca date_modified_gmt)', async () => {
      const resultado = await conClient((client) =>
        transformarComanda(
          client,
          pedido(95009, 'viejo-modificado@example.com', {
            date_created_gmt: '2026-09-01T00:00:00Z',
            date_modified_gmt: '2026-10-08T12:00:00Z', // "modificado" recién, hoy
          }),
          'development',
          PISO,
        ),
      );

      expect(resultado).toMatchObject({ comandaId: null, omesaPerPisoActivacio: true });
      const comanda = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95009`);
      expect(comanda.rowCount).toBe(0);
    });

    it('transformarComandes (polling): filas viejas ya aterrizadas se ignoran, y el contador comandesOmesesPerData las refleja', async () => {
      await poolTest.query(
        `INSERT INTO aterratge_woocommerce (recurs, woo_id, payload, capturat_en)
         VALUES ('orders', 95010, $1, now() - interval '30 days'),
                ('orders', 95011, $2, now())`,
        [
          JSON.stringify(
            pedido(95010, 'lote-viejo@example.com', { date_created_gmt: '2026-01-01T00:00:00Z' }),
          ),
          JSON.stringify(
            pedido(95011, 'lote-nuevo@example.com', { date_created_gmt: '2026-10-09T00:00:00Z' }),
          ),
        ],
      );

      const resultado = await transformarComandes(poolTest, 'development', PISO);

      expect(resultado.comandesOmesesPerData).toBeGreaterThanOrEqual(1);
      expect(resultado.errors).toBe(0);

      const comandaVieja = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95010`);
      expect(comandaVieja.rowCount).toBe(0);
      const comandaNueva = await poolTest.query(`SELECT 1 FROM comanda WHERE woo_order_id = 95011`);
      expect(comandaNueva.rowCount).toBe(1);
    });
  });

  describe('dirección y nota de entrega (ADR-025, tarea del 08/10/2026)', () => {
    const ENVIO_DOMICILIO = [
      { ...comandaSimple.shipping_lines[0]!, method_id: 'flexible_shipping' },
    ];

    it('crea la comanda con adreca_lliurament y obs_lliurament calculados, y una actualización posterior con versión más nueva no los pisa', async () => {
      const original = {
        ...comandaSimple,
        id: 96001,
        shipping: {
          city: 'Manresa',
          address_1: 'Carrer Major 12',
          address_2: '2n 1a',
          postcode: '08241',
        },
        shipping_lines: ENVIO_DOMICILIO,
        customer_note: '  Tocar el timbre dues vegades  ',
      };
      const creado = await conClient((client) => transformarComanda(client, original));

      const despuesDeCrear = await poolTest.query<{
        adreca_lliurament: string | null;
        obs_lliurament: string | null;
      }>(`SELECT adreca_lliurament, obs_lliurament FROM comanda WHERE id = $1`, [creado.comandaId]);
      expect(despuesDeCrear.rows[0]).toEqual({
        adreca_lliurament: 'Carrer Major 12, 2n 1a, 08241',
        obs_lliurament: 'Tocar el timbre dues vegades',
      });

      // Actualización posterior, con una dirección y nota DISTINTAS — si
      // actualitzarCapcaleraSiCorrespon alguna vez las tocara, esto lo
      // detectaría: deben seguir siendo las de la creación (ADR-005/024).
      const actualizado = {
        ...original,
        date_modified_gmt: '2026-08-20T10:00:00',
        shipping: { ...original.shipping, address_1: 'Carrer Nova 99' },
        customer_note: 'Otra nota distinta',
      };
      const resultadoUpdate = await conClient((client) => transformarComanda(client, actualizado));
      expect(resultadoUpdate.actualitzada).toBe(true);

      const despuesDeActualizar = await poolTest.query<{
        adreca_lliurament: string | null;
        obs_lliurament: string | null;
      }>(`SELECT adreca_lliurament, obs_lliurament FROM comanda WHERE id = $1`, [creado.comandaId]);
      expect(despuesDeActualizar.rows[0]).toEqual(despuesDeCrear.rows[0]);
    });

    it('línea agregada a una comanda existente hereda la data_produccio que ya tiene la cabecera', async () => {
      // comandaMultilinia ya probó (test de más arriba) que crea con
      // data_produccio no nula (miércoles → lunes siguiente). Se reutiliza
      // ese mismo pedido para la actualización, con un id propio para no
      // interferir con ese test.
      const original = { ...comandaMultilinia, id: 96002 };
      const creado = await conClient((client) => transformarComanda(client, original));
      const cabecera = await poolTest.query<{ data_produccio: Date | null }>(
        `SELECT data_produccio FROM comanda WHERE id = $1`,
        [creado.comandaId],
      );
      const dataProduccioCabecera = cabecera.rows[0]!.data_produccio;
      expect(dataProduccioCabecera).not.toBeNull();

      const nuevaLineaItem = {
        id: 599999,
        name: 'Nova línia tardana',
        product_id: 6245,
        variation_id: 0,
        sku: 'LLF01',
        quantity: 1,
        price: 8.0,
        meta_data: [],
      };
      const actualizado = {
        ...original,
        date_modified_gmt: '2026-08-20T10:00:00',
        line_items: [...original.line_items, nuevaLineaItem],
      };
      await conClient((client) => transformarComanda(client, actualizado));

      const liniaNueva = await poolTest.query<{ data_produccio: Date | null }>(
        `SELECT data_produccio FROM comanda_linia WHERE comanda_id = $1 AND woo_line_item_id = 599999`,
        [creado.comandaId],
      );
      expect(liniaNueva.rows[0]?.data_produccio?.toISOString()).toBe(
        dataProduccioCabecera?.toISOString(),
      );
    });

    it('línea agregada a una comanda existente con cabecera SIN data_produccio queda en NULL', async () => {
      // Punt 38: toda comanda de WooCommerce nace ya con fecha; oficina
      // puede borrarla a mano después, que es el caso que se reproduce acá.
      const original = { ...comandaSimple, id: 96003, shipping_lines: ENVIO_DOMICILIO };
      const creado = await conClient((client) => transformarComanda(client, original));
      await poolTest.query(`UPDATE comanda SET data_produccio = NULL WHERE id = $1`, [
        creado.comandaId,
      ]);
      const cabecera = await poolTest.query<{ data_produccio: Date | null }>(
        `SELECT data_produccio FROM comanda WHERE id = $1`,
        [creado.comandaId],
      );
      expect(cabecera.rows[0]?.data_produccio).toBeNull();

      const nuevaLineaItem = {
        id: 599998,
        name: 'Nova línia tardana',
        product_id: 6245,
        variation_id: 0,
        sku: 'LLF01',
        quantity: 1,
        price: 8.0,
        meta_data: [],
      };
      const actualizado = {
        ...original,
        date_modified_gmt: '2026-08-20T10:00:00',
        line_items: [...original.line_items, nuevaLineaItem],
      };
      await conClient((client) => transformarComanda(client, actualizado));

      const liniaNueva = await poolTest.query<{ data_produccio: Date | null }>(
        `SELECT data_produccio FROM comanda_linia WHERE comanda_id = $1 AND woo_line_item_id = 599998`,
        [creado.comandaId],
      );
      expect(liniaNueva.rows[0]?.data_produccio).toBeNull();
    });
  });

  describe('núm. comanda WooCommerce (tasca 53, ampliación de ADR-025)', () => {
    it('lo rellena con `number` al crear y una actualización posterior no pisa lo que Oficina haya cambiado', async () => {
      const original = { ...comandaSimple, id: 96010, number: 'W-96010' };
      const creado = await conClient((client) => transformarComanda(client, original));
      const numWoo = async () =>
        (
          await poolTest.query<{ num_woo: string | null }>(
            'SELECT num_woo FROM comanda WHERE id = $1',
            [creado.comandaId],
          )
        ).rows[0]!.num_woo;
      expect(await numWoo()).toBe('W-96010');

      await poolTest.query(`UPDATE comanda SET num_woo = 'CORREGIT' WHERE id = $1`, [
        creado.comandaId,
      ]);
      const actualizado = {
        ...original,
        date_modified_gmt: '2026-08-20T10:00:00',
        number: 'ALTRE',
      };
      const resultado = await conClient((client) => transformarComanda(client, actualizado));
      expect(resultado.actualitzada).toBe(true);
      expect(await numWoo()).toBe('CORREGIT');
    });

    it('sin `number` (payload antiguo), usa el id de la web', async () => {
      const { number: _sinNumber, ...sinNumber } = { ...comandaSimple, id: 96011, number: '' };
      const creado = await conClient((client) =>
        transformarComanda(client, sinNumber as typeof comandaSimple),
      );
      const fila = await poolTest.query<{ num_woo: string | null }>(
        'SELECT num_woo FROM comanda WHERE id = $1',
        [creado.comandaId],
      );
      expect(fila.rows[0]!.num_woo).toBe('96011');
    });
  });

  describe('protección de líneas tras edición de Oficina (ADR-026, tarea del 08/10/2026)', () => {
    async function crearPedidoBase(wooOrderId: number) {
      const original = {
        ...comandaMultilinia,
        id: wooOrderId,
        billing: { ...comandaMultilinia.billing, email: `adr026-${wooOrderId}@example.com` },
        meta_data: [],
        line_items: [
          {
            id: 20,
            name: 'Llom',
            product_id: 6245,
            variation_id: 0,
            sku: 'LLF01',
            quantity: 1,
            price: 8.0,
            meta_data: [],
          },
          {
            id: 21,
            name: 'Desconocido',
            product_id: 999888,
            variation_id: 0,
            sku: '',
            quantity: 1,
            price: 2.0,
            meta_data: [],
          },
        ],
      };
      const creado = await conClient((client) => transformarComanda(client, original));
      return { comandaId: creado.comandaId!, original };
    }

    it('con la marca fijada: no pisa la cantidad editada, no marca esborrat la línea manual, no recrea la borrada ni duplica woo_line_item_id — pero la cabecera sí se actualiza', async () => {
      const { comandaId, original } = await crearPedidoBase(97001);

      // Simula lo que ya dejarían las rutas de Oficina (POST/PATCH/DELETE
      // .../linies, probadas en http/rutes/api/comandes.test.ts): la marca
      // fijada, una línea editada, una borrada y una manual agregada.
      await poolTest.query(`UPDATE comanda SET linies_editades_a = now() WHERE id = $1`, [
        comandaId,
      ]);
      const linia20 = await poolTest.query<{ id: string }>(
        `SELECT id FROM comanda_linia WHERE comanda_id = $1 AND woo_line_item_id = 20`,
        [comandaId],
      );
      await poolTest.query(`UPDATE comanda_linia SET unitats_demanades = 55 WHERE id = $1`, [
        linia20.rows[0]!.id,
      ]);
      const linia21 = await poolTest.query<{ id: string }>(
        `SELECT id FROM comanda_linia WHERE comanda_id = $1 AND woo_line_item_id = 21`,
        [comandaId],
      );
      await poolTest.query(`UPDATE comanda_linia SET esborrat = true WHERE id = $1`, [
        linia21.rows[0]!.id,
      ]);
      const manual = await poolTest.query<{ id: string }>(
        `INSERT INTO comanda_linia (comanda_id, ordinal, producte_id, unitats_demanades, preu_unitari, pes_calculat_kg)
         VALUES ($1, 2, $2, 1, '9.99', '0.500') RETURNING id`,
        [comandaId, producteLlomId],
      );

      // Llega una actualización de la tienda (versión más nueva), con los
      // mismos line_items 20/21 originales — como si la tienda no supiera
      // nada de las correcciones de Oficina.
      const actualizado = {
        ...original,
        date_modified_gmt: '2026-08-20T10:00:00',
        status: 'completed',
      };
      const resultado = await conClient((client) => transformarComanda(client, actualizado));

      expect(resultado).toMatchObject({
        actualitzada: true,
        liniesProtegides: true,
        liniesNoResoltes: 0,
      });

      // Cabecera: SÍ se actualiza, como siempre.
      const cabecera = await poolTest.query<{ estat_web: string }>(
        `SELECT estat_web FROM comanda WHERE id = $1`,
        [comandaId],
      );
      expect(cabecera.rows[0]?.estat_web).toBe('completed');

      // Línea 20: la edición de Oficina (unitats_demanades=55) sobrevive.
      const linia20Despues = await poolTest.query<{ unitats_demanades: string }>(
        `SELECT unitats_demanades FROM comanda_linia WHERE id = $1`,
        [linia20.rows[0]!.id],
      );
      expect(linia20Despues.rows[0]?.unitats_demanades).toBe('55.00');

      // Línea 21: sigue borrada, UNA sola fila con ese woo_line_item_id (no se duplicó).
      const filas21 = await poolTest.query<{ esborrat: boolean }>(
        `SELECT esborrat FROM comanda_linia WHERE comanda_id = $1 AND woo_line_item_id = 21`,
        [comandaId],
      );
      expect(filas21.rows).toHaveLength(1);
      expect(filas21.rows[0]?.esborrat).toBe(true);

      // Línea manual: sigue viva.
      const manualDespues = await poolTest.query<{ esborrat: boolean }>(
        `SELECT esborrat FROM comanda_linia WHERE id = $1`,
        [manual.rows[0]!.id],
      );
      expect(manualDespues.rows[0]?.esborrat).toBe(false);

      // Nunca se registró la incidencia "article_no_resolt" para esta
      // actualización: processarLinies ni corrió.
      const incidenciasNuevas = await poolTest.query(
        `SELECT 1 FROM incidencia_comanda WHERE comanda_id = $1 AND tipus = 'article_no_resolt'`,
        [comandaId],
      );
      expect(incidenciasNuevas.rowCount).toBe(1); // sólo la de la creación original (línea 21 sin SKU), no una segunda.
    });

    it('sin la marca: la misma actualización SÍ pisa la cantidad editada (comportamiento sin cambios)', async () => {
      const { comandaId, original } = await crearPedidoBase(97002);

      const linia20 = await poolTest.query<{ id: string }>(
        `SELECT id FROM comanda_linia WHERE comanda_id = $1 AND woo_line_item_id = 20`,
        [comandaId],
      );
      await poolTest.query(`UPDATE comanda_linia SET unitats_demanades = 55 WHERE id = $1`, [
        linia20.rows[0]!.id,
      ]);
      // A propósito, SIN fijar linies_editades_a esta vez.

      const actualizado = { ...original, date_modified_gmt: '2026-08-20T10:00:00' };
      const resultado = await conClient((client) => transformarComanda(client, actualizado));
      expect(resultado.liniesProtegides).toBe(false);

      const linia20Despues = await poolTest.query<{ unitats_demanades: string }>(
        `SELECT unitats_demanades FROM comanda_linia WHERE id = $1`,
        [linia20.rows[0]!.id],
      );
      // Vuelve al valor de la tienda (quantity: 1) — se pisó, como siempre.
      expect(linia20Despues.rows[0]?.unitats_demanades).toBe('1.00');
    });

    it('transformarComandes (polling): el contador comandesLiniesProtegides refleja los pedidos marcados', async () => {
      const { comandaId } = await crearPedidoBase(97003);
      await poolTest.query(`UPDATE comanda SET linies_editades_a = now() WHERE id = $1`, [
        comandaId,
      ]);

      await poolTest.query(
        `INSERT INTO aterratge_woocommerce (recurs, woo_id, payload, capturat_en)
         VALUES ('orders', 97003, $1, now())`,
        [
          JSON.stringify({
            ...comandaMultilinia,
            id: 97003,
            billing: { ...comandaMultilinia.billing, email: 'adr026-97003@example.com' },
            meta_data: [],
            date_modified_gmt: '2026-08-21T10:00:00',
            line_items: [
              {
                id: 20,
                name: 'Llom',
                product_id: 6245,
                variation_id: 0,
                sku: 'LLF01',
                quantity: 1,
                price: 8.0,
                meta_data: [],
              },
              {
                id: 21,
                name: 'Desconocido',
                product_id: 999888,
                variation_id: 0,
                sku: '',
                quantity: 1,
                price: 2.0,
                meta_data: [],
              },
            ],
          }),
        ],
      );

      const resultado = await transformarComandes(poolTest);
      expect(resultado.comandesLiniesProtegides).toBeGreaterThanOrEqual(1);
      expect(resultado.errors).toBe(0);
    });
  });

  it("punt 55: la línia nova de la web agafa el proveïdor preferit de l'article, i després no es toca", async () => {
    const proveidor = await poolTest.query<{ id: string }>(
      `INSERT INTO proveidor (nom) VALUES ('Proveïdor web') RETURNING id`,
    );
    const proveidorId = proveidor.rows[0]!.id;
    await poolTest.query(`UPDATE producte SET proveidor_defecte_id = $1 WHERE id = $2`, [
      proveidorId,
      producteLlomId,
    ]);
    try {
      const comanda = { ...comandaSimple, id: 96155 };
      const creada = await conClient((client) => transformarComanda(client, comanda));
      const linia = await poolTest.query<{ id: string; proveidor_id: string | null }>(
        `SELECT id, proveidor_id FROM comanda_linia WHERE comanda_id = $1`,
        [creada.comandaId],
      );
      expect(linia.rows[0]?.proveidor_id).toBe(proveidorId);

      // Oficina el treu; una actualització posterior de la web no el torna a posar.
      await poolTest.query(`UPDATE comanda_linia SET proveidor_id = NULL WHERE id = $1`, [
        linia.rows[0]!.id,
      ]);
      await conClient((client) =>
        transformarComanda(client, { ...comanda, date_modified_gmt: '2026-08-21T10:00:00' }),
      );
      const despres = await poolTest.query<{ proveidor_id: string | null }>(
        `SELECT proveidor_id FROM comanda_linia WHERE id = $1`,
        [linia.rows[0]!.id],
      );
      expect(despres.rows[0]?.proveidor_id).toBeNull();
    } finally {
      await poolTest.query(`UPDATE producte SET proveidor_defecte_id = NULL WHERE id = $1`, [
        producteLlomId,
      ]);
    }
  });
});

describe('construirAdrecaLliurament / construirObsLliurament (funciones puras, sin base de datos)', () => {
  const base: WooOrder = {
    ...leerFixture<WooOrder>('comanda-simple.json'),
    shipping_lines: [], // sin recogida local por defecto en estos tests
  };

  it('arma la dirección completa: address_1, address_2 y postcode, separados por ", "', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: {
        city: 'Manresa',
        address_1: 'Carrer Major 12',
        address_2: '2n 1a',
        postcode: '08241',
      },
    });
    expect(resultado).toBe('Carrer Major 12, 2n 1a, 08241');
  });

  it('sin address_2: lo omite sin dejar coma colgando', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: { city: 'Manresa', address_1: 'Carrer Major 12', postcode: '08241' },
    });
    expect(resultado).toBe('Carrer Major 12, 08241');
  });

  it('address_2 vacío (string vacío): se trata igual que ausente', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: {
        city: 'Manresa',
        address_1: 'Carrer Major 12',
        address_2: '   ',
        postcode: '08241',
      },
    });
    expect(resultado).toBe('Carrer Major 12, 08241');
  });

  it('address_1 vacío: NULL', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: { city: 'Manresa', address_1: '   ', postcode: '08241' },
    });
    expect(resultado).toBeNull();
  });

  it('address_1 ausente: NULL', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: { city: 'Manresa', postcode: '08241' },
    });
    expect(resultado).toBeNull();
  });

  it('shipping ausente del todo: NULL, no explota', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: undefined as unknown as WooOrder['shipping'],
    });
    expect(resultado).toBeNull();
  });

  it('local_pickup: NULL aunque la dirección esté completa', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: { city: 'Manresa', address_1: 'Carrer Major 12', postcode: '08241' },
      shipping_lines: [
        { id: 1, method_title: 'Recollida a la botiga', method_id: 'local_pickup', total: '0.00' },
      ],
    });
    expect(resultado).toBeNull();
  });

  it('un método de envío distinto de local_pickup no anula la dirección', () => {
    const resultado = construirAdrecaLliurament({
      ...base,
      shipping: { city: 'Manresa', address_1: 'Carrer Major 12', postcode: '08241' },
      shipping_lines: [
        {
          id: 1,
          method_title: 'Enviament a domicili',
          method_id: 'flexible_shipping',
          total: '0.00',
        },
      ],
    });
    expect(resultado).toBe('Carrer Major 12, 08241');
  });

  it('obs_lliurament: nota con contenido, con trim', () => {
    expect(construirObsLliurament({ ...base, customer_note: '  Tocar el timbre  ' })).toBe(
      'Tocar el timbre',
    );
  });

  it('obs_lliurament: nota vacía (sólo espacios): NULL', () => {
    expect(construirObsLliurament({ ...base, customer_note: '   ' })).toBeNull();
  });

  it('obs_lliurament: nota ausente: NULL', () => {
    expect(construirObsLliurament({ ...base, customer_note: undefined })).toBeNull();
  });
});

describe('tarifa web por defecto (tarea 42, 17/11/2026)', () => {
  const esquema = `test_tarifa_web_${randomUUID().replaceAll('-', '_')}`;
  let poolTest: Pool;
  let tarifa01Id: string;
  let tarifa03Id: string;

  // Variante del fixture con otro pedido y otro cliente: cada test usa su
  // propio woo_order_id, customer_id, NIF y email, así no dependen del orden
  // de ejecución (un customer_id repetido chocaría con el índice único de
  // client.woo_customer_id — ADR-023).
  function pedido(id: number, nif: string, dataModificacio = '2026-05-12T09:02:00'): WooOrder {
    return {
      ...comandaSimple,
      id,
      customer_id: id,
      date_modified_gmt: dataModificacio,
      billing: { ...comandaSimple.billing, email: `client.${nif}@example.com` },
      meta_data: [{ id: 701001, key: 'nif', value: nif }],
    };
  }

  beforeAll(async () => {
    const setup = new Client({ connectionString: env.DATABASE_URL });
    await setup.connect();
    await setup.query(`CREATE SCHEMA "${esquema}"`);
    await setup.query(`SET search_path TO "${esquema}"`);
    await migrarArriba(setup);
    await setup.query(
      `INSERT INTO origen_comanda (codi, nom) VALUES ('woocommerce', 'WooCommerce'), ('manual', 'Manual')`,
    );
    const tarifes = await setup.query<{ id: string; codi: string }>(
      `INSERT INTO tarifa (codi, nom) VALUES ('01', 'Web (Paquet)'), ('03', 'Botigues (A pes)')
       RETURNING id, codi`,
    );
    tarifa01Id = tarifes.rows.find((t) => t.codi === '01')!.id;
    tarifa03Id = tarifes.rows.find((t) => t.codi === '03')!.id;
    await setup.end();
    poolTest = new Pool({
      connectionString: env.DATABASE_URL,
      options: `-c search_path=${esquema}`,
    });
  });

  afterAll(async () => {
    await poolTest.end();
    const cleanup = new Client({ connectionString: env.DATABASE_URL });
    await cleanup.connect();
    await cleanup.query(`DROP SCHEMA IF EXISTS "${esquema}" CASCADE`);
    await cleanup.end();
  });

  async function transformar(wooOrder: WooOrder): Promise<string> {
    const client = await poolTest.connect();
    try {
      await client.query('BEGIN');
      const resultado = await transformarComanda(client, wooOrder);
      await client.query('COMMIT');
      return resultado.comandaId!;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async function tarifes(comandaId: string) {
    const res = await poolTest.query<{ comanda: string | null; client: string | null }>(
      `SELECT c.tarifa_id AS comanda, cl.tarifa_id AS client
       FROM comanda c LEFT JOIN client cl ON cl.id = c.client_id WHERE c.id = $1`,
      [comandaId],
    );
    return res.rows[0];
  }

  it('pedido web de un cliente nuevo: el pedido y el cliente nacen con la tarifa 01', async () => {
    const comandaId = await transformar(pedido(942001, 'NIF-NOU'));
    expect(await tarifes(comandaId)).toEqual({ comanda: tarifa01Id, client: tarifa01Id });
  });

  it('cliente que ya existía con otra tarifa: el pedido lleva la 01 y la tarifa del cliente no cambia', async () => {
    await poolTest.query(
      `INSERT INTO client (nif, nom, tarifa_id) VALUES ('NIF-BOTIGA', 'Botiga', $1)`,
      [tarifa03Id],
    );
    const comandaId = await transformar(pedido(942002, 'NIF-BOTIGA'));
    expect(await tarifes(comandaId)).toEqual({ comanda: tarifa01Id, client: tarifa03Id });
  });

  it('cliente que ya existía sin tarifa: el pedido lleva la 01 y el cliente sigue sin tarifa', async () => {
    await poolTest.query(`INSERT INTO client (nif, nom) VALUES ('NIF-SENSE', 'Sense tarifa')`);
    const comandaId = await transformar(pedido(942003, 'NIF-SENSE'));
    expect(await tarifes(comandaId)).toEqual({ comanda: tarifa01Id, client: null });
  });

  it('una nueva versión del pedido no pisa la tarifa cambiada a mano en Oficina', async () => {
    const comandaId = await transformar(pedido(942004, 'NIF-CANVI'));
    await poolTest.query(`UPDATE comanda SET tarifa_id = $2 WHERE id = $1`, [
      comandaId,
      tarifa03Id,
    ]);

    const mateixaComanda = await transformar(pedido(942004, 'NIF-CANVI', '2026-05-13T10:00:00'));
    expect(mateixaComanda).toBe(comandaId);
    const res = await poolTest.query<{ tarifa_id: string; data_modificacio_woo: Date }>(
      `SELECT tarifa_id, data_modificacio_woo FROM comanda WHERE id = $1`,
      [comandaId],
    );
    // La cabecera sí se actualizó (versión más nueva), pero la tarifa no.
    expect(res.rows[0]!.data_modificacio_woo.toISOString()).toBe('2026-05-13T10:00:00.000Z');
    expect(res.rows[0]!.tarifa_id).toBe(tarifa03Id);
  });

  describe('cajas automáticas (punt 61, 17/12/2026)', () => {
    async function caixes(comandaId: string) {
      const res = await poolTest.query(
        'SELECT bultos, caixes_petites, caixes_auto FROM comanda WHERE id = $1',
        [comandaId],
      );
      return res.rows[0] as unknown;
    }
    /** El artículo del fixture (LLF01), con peso de ficha. */
    function ambUnitats(wooOrder: WooOrder, quantity: number): WooOrder {
      return {
        ...wooOrder,
        line_items: wooOrder.line_items.map((item) => ({ ...item, quantity })),
      };
    }

    it('sin peso conocido quedan sin valor, y el cálculo sigue activo', async () => {
      const comandaId = await transformar(pedido(961001, 'NIF-CAIXES-1'));
      expect(await caixes(comandaId)).toEqual({
        bultos: null,
        caixes_petites: null,
        caixes_auto: true,
      });
    });

    it('se calculan al entrar, siguen al pedido y respetan lo corregido a mano', async () => {
      await poolTest.query(
        `INSERT INTO producte (codi, descripcio, pes_kg, tipus)
         VALUES ('LLF01', 'Llom fresc de porc', '2.000', 'simple')`,
      );
      const id = 961002;
      const nif = 'NIF-CAIXES-2';
      const comandaId = await transformar(ambUnitats(pedido(id, nif), 11));
      expect(await caixes(comandaId)).toEqual({ bultos: 2, caixes_petites: 1, caixes_auto: true });

      await transformar(ambUnitats(pedido(id, nif, '2026-05-13T10:00:00'), 2));
      expect(await caixes(comandaId)).toEqual({ bultos: 1, caixes_petites: 1, caixes_auto: true });

      await poolTest.query(
        'UPDATE comanda SET bultos = 4, caixes_petites = 0, caixes_auto = false WHERE id = $1',
        [comandaId],
      );
      await transformar(ambUnitats(pedido(id, nif, '2026-05-14T10:00:00'), 11));
      expect(await caixes(comandaId)).toEqual({ bultos: 4, caixes_petites: 0, caixes_auto: false });
    });
  });
});

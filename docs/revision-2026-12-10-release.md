# Revisión antes del despliegue de la release del 10/12/2026

Alcance: PR #16 (`release/2026-12-10`), que junta las ramas del 09/12 de los
puntos 59, 60, 62, 63, 64, 65, 66, 69 y la cabecera fija de Rendiments Porcs.
Se revisó a fondo el diff contra `main` (28 archivos), en tres zonas en
paralelo: backend y migración; Obrador, Compres y Empaquetat; clientes,
Rendiments Porcs y Producció.

## 🔴 No sale así

Ninguno en el código.

**Orden de despliegue (obligatorio).** El backend nuevo lee
`rendiments_porcs.unitats_per_paquet` (`rendiments-porcs.ts:76` y
`panells.ts:1216`), y el despliegue no aplica migraciones. Por eso, hasta que
se aplique la `0031`, `GET /rendiments-porcs` y `GET /panells/produccio`
responden 500. Orden: backend, la `0031` en seguida, y después el frontend.
Tras migrar, comprobar que hay exactamente 2 filas con
`unitats_per_paquet = 2` (GALTES y PEUS de PECES NOBLES PAQ): el backfill
depende de esos nombres literales.

## 🟡 Conviene arreglar (no bloquean)

- `rendiments-porcs.ts:27`: un valor de 9 o más cifras enteras en «Unitats
  per paquet» (y en «Unitats per porc», ya pasaba) desborda `NUMERIC(10,2)`
  y responde 500 en vez de 400. Arreglo: limitar la regex a 8 cifras.
- `panells.ts:277-284`: las fechas de producción de Compres no se validan;
  una fecha mal escrita responde 500 y un rango invertido devuelve la lista
  vacía. Es el mismo patrón que los filtros de fecha que ya había.
- `panells.ts:201-209`: si todos los `clientId` llegan vacíos, Obrador sale
  vacío en vez de sin filtrar. Hoy el frontend no los manda así.
- `DateRangeInput.tsx` (Obrador `workshop/page.tsx:844`, Compres
  `PackagingFilters.tsx:354`): con «Des» posterior a «Fins» la lista sale
  vacía sin aviso. Arreglo: `min={from}` en «Fins».
- `ordersPdf.ts:514/565`: en el PDF desglosado de Compres, la columna «Web»
  muestra el número interno cuando el pedido no viene de la web. Arreglo:
  titularla «Núm.».
- Etiquetas distintas para el mismo filtro: «Data producció» en Compres
  (`PackagingFilters.tsx:355`) y «Data de producció» en Obrador
  (`workshop/page.tsx:845`).
- `pig-yields/page.tsx:351-400`: un filtro de agrupación sin rendimientos
  deja sólo la cabecera, sin texto de lista vacía.
- `pig-yields/page.tsx:97/191`: vaciar «Unitats per paquet» en la tabla
  envía 0. El backend lo rechaza bien, pero el error muestra el nombre
  técnico `unitatsPerPaquet`.
- `client-tariffs/page.tsx:286`: con `nom` vacío (`''`), el diálogo de
  borrar diría «Segur que vols eliminar «»?». Es raro. Arreglo: usar el
  código del cliente.
- Punto 60: con el filtro «pendents», al guardar entra una línea de la
  página siguiente y la guardada se queda abajo, así que la página muestra
  una fila de más. Es coherente con lo pedido.

## Comprobado y correcto

- Borrar clientes (punto 62): exige el permiso `tarifes-clients`; con
  pedidos (también cancelados) responde 409 con un mensaje en catalán que
  se ve dentro del diálogo; si hay carrera, la FK `comanda.client_id` la
  convierte en 409; tras borrar se refresca la lista; no hay datos
  personales en los logs.
- Migración `0031`: columna `NOT NULL DEFAULT 1 CHECK (> 0)`, segura con los
  datos existentes; lleva `lock_timeout`; el down la revierte.
- Punto 69: sólo cambian las filas PAQ; KG y MAGRE muestran «—» como
  antes; si no hay fila de rendimiento, el factor es 1.
- Obrador (puntos 59, 63 y 64 en el mismo archivo): no hay conflicto
  semántico. Hay un solo estado de clientes y otro del rango; los dos
  llegan a la lista, a las tres impresiones, a las etiquetas del PDF y a
  «Marcar totes com a fetes».
- Puntos 65–66: el filtro de fecha de producción sólo aparece y se envía
  en Compres, y se aplica también a los totales, a la impresión y a
  «Marcar tot com a lliurat». En el PDF no sale «null».
- Exclusiones de estado intactas: `cancellada` y `esborrany` en Obrador,
  Empaquetat y Compres; Producció sigue igual.
- SQL siempre parametrizado; textos en catalán; cantidades con
  `formatDecimal`/`formatNombre`.
- Automáticas: typecheck de backend y frontend, eslint, los 639 tests del
  backend y el `next build` del frontend, todo en verde. Único conflicto de
  la fusión: `CLAUDE.md`, donde se conservan las dos notas.

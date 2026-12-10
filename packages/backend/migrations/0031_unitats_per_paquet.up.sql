-- Punt 69 (Excel d'Ari, 09/12/2026): al Panell de Producció, la columna de
-- comanda de les files PAQ ha d'anar en unitats, no en paquets. Un paquet
-- de galtes o de peus porta 2 peces, i el rendiment (unitats per porc) ja
-- compta peces: sense aquest factor, «Diferència» restava peces menys
-- paquets.
--
-- El «×2» no queda fix al codi: és una columna de rendiments_porcs,
-- editable a la pantalla de Rendiments Porcs. Per defecte 1 (cap canvi per
-- a la resta d'agrupacions); GALTES i PEUS de PECES NOBLES PAQ, 2.

SET LOCAL lock_timeout = '5s';

ALTER TABLE rendiments_porcs
  ADD COLUMN unitats_per_paquet NUMERIC(10,2) NOT NULL DEFAULT 1
    CHECK (unitats_per_paquet > 0);

UPDATE rendiments_porcs r
   SET unitats_per_paquet = 2
  FROM categoria_producte cat
 WHERE cat.id = r.categoria_id
   AND cat.nom = 'PECES NOBLES PAQ'
   AND r.agrupacio_produccio IN ('GALTES', 'PEUS');

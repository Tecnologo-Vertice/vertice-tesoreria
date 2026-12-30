-- 0069 · Cuentas bancarias: su cuenta contable de Xubio, y la caja y los cheques emitidos sin extracto.
--
-- Solo datos; se puede correr dos veces.
--
-- [1] Ninguna cuenta bancaria tenía cargada su cuenta contable (cuentas_origen.cuenta_contable_id), y sin ella no se puede armar
--     el asiento del día del banco ("La cuenta … no tiene su cuenta contable de Xubio"). El plan de cuentas guarda cada cuenta como
--     "CODIGO nombre" ("BANCO_MACRO BANCO MACRO"): se enlaza la cuenta contable de la misma empresa que se llama igual que la
--     cuenta bancaria, con o sin el código adelante. Solo si hay una sola candidata; las que no tienen quedan como estaban.
-- [2] La caja (tipo de cuenta 1 de Xubio) y las cuentas de cheques emitidos (tipo 4) vinieron del catálogo de Xubio como si fueran
--     cuentas corrientes que piden extracto todos los días: no llevan extracto. La caja pasa además a su clase.

with candidatas as (
  select co.id cuenta, cc.id contable, count(*) over (partition by co.id) n
  from cuentas_origen co
  join cuentas_contables cc
    on cc.empresa_id = co.empresa_id and cc.activa
   and (upper(btrim(cc.nombre)) = upper(btrim(co.nombre))
        or upper(btrim(regexp_replace(cc.nombre, '^[A-Z0-9_]+\s+', ''))) = upper(btrim(co.nombre)))
  where co.cuenta_contable_id is null
)
update cuentas_origen co set cuenta_contable_id = c.contable
from candidatas c
where c.cuenta = co.id and c.n = 1 and co.cuenta_contable_id is null;

update cuentas_origen set requiere_extracto = false where tipo_cuenta in (1, 4) and requiere_extracto;
update cuentas_origen set clase = 'CAJA' where tipo_cuenta = 1 and clase = 'CC';

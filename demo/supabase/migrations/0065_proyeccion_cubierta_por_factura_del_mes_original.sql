-- 0065 · Cambio de mes en el Flujo: la proyección se cubre con la factura de su mes ORIGINAL (regla del controller, 15/12/2026).
--
-- Antes (0046/0047): una factura vencida se mostraba en el día hábil de hoy y consumía proyecciones en el mes de HOY, mientras la
-- proyección del mismo proveedor consume en su mes original. Al cambiar el mes (por ejemplo, proyección del 15/11 y factura del mismo
-- proveedor y fila que vencía el 20/11, sin pagar) la factura se corría a diciembre, la proyección de noviembre ya no la encontraba
-- en su mes y el Flujo contaba las dos (el doble en hoy).
-- Ahora: para decidir qué proyección cubre una factura vencida se usa el mes de su fecha (la ajustada, si la movieron a mano), aunque la
-- línea se siga mostrando en el día hábil de hoy. Es el mismo criterio que 0047 ya usa para el pago cargado vencido.
-- Cambia solo eso, en el pozo de consumo (CTE "pozo"). Lo que se ve en cada línea (fecha, vencido, importe, fecha_calculada) no cambia;
-- solo cambia qué proyección queda cubierta. Dentro de un mismo mes da exactamente lo mismo que 0047 (la factura y la proyección
-- ya caían en el mismo mes). Única excepción: a fin de mes, si el día hábil de hoy cae en el mes siguiente (por ejemplo un sábado 30),
-- la factura vencida de este mes antes consumía en el mes siguiente y ahora consume en este.
-- También cambia: una factura vencida del mes pasado ya no cubre una proyección del mes de hoy (solo cubre las de su mes). La regla vale
-- para facturas; el cheque proyectado vencido y las demás líneas siguen como en 0047. El resto de la función es la de 0064 (0047 más cheque emitido ya debitado y pagos entre cuentas propias): parte de su definición vigente.
-- Ojo, por diseño: el Apps Script (proyeccionesAlMotor_) tiene hoy el criterio anterior; en la semana en paralelo los dos pueden diferir
-- en este caso hasta que se cambie el motor.
-- Datos: no cambia ninguna tabla ni dato. Re-ejecutable.
-- Permisos (0021): mismos revoke y grant que en 0047 y 0064.
-- Va después de la 0064 a propósito: mueve el Flujo y espera la confirmación del controller; la 0064 se puede aplicar sin ella.

create or replace function flujo_lineas_entre(p_desde date default null, p_hasta date default null, p_unidad uuid default null,
                                              p_solo_real boolean default false)
returns table (empresa_id text, unidad_id uuid, fila_id uuid, fila text, seccion text, mueve_caja boolean,
               origen_tipo text, origen_id uuid, ocurrencia text, naturaleza text, fecha date, fecha_calculada date,
               importe numeric, contraparte text, concepto text, vencido boolean, ajustada boolean, editable boolean,
               cuenta_origen_id uuid, afecta_bancos boolean)
language sql stable as $$
with hoy as materialized (
  select hoy_ar() as h, dia_habil_desde(hoy_ar()) as habil,
         -- (0046) Rango fijo del consumo: del primer día del mes de hoy-45 al último día del mes de hoy+180. No depende de p_desde / p_hasta / p_unidad.
         date_trunc('month', hoy_ar() - 45)::date as pd, (date_trunc('month', hoy_ar() + 180) + interval '1 month - 1 day')::date as ph
), reglas as materialized (
  select x.id, x.organizacion_id, x.empresa_id, x.prioridad, x.si_origen, x.si_proveedor_id, x.si_cuenta_norm, x.si_cuenta_origen_id,
         x.si_categoria, x.si_texto_norm, x.si_unidad_id, x.unidad_id, x.fila_id, x.excluir, x.creada_en
  from flujo_reglas x
), pfuera as materialized (
  -- (0034) Pagos que NO entran al Flujo como pago: los de caja (efectivo; impactan por la reposición del fondo) y,
  -- desde el corte del 17/11/2026, los que no están en Xubio (estado SUBIDO, YA_EN_XUBIO o CARGADO_A_MANO; los
  -- cargados en el sistema nuevo cuentan cuando están contabilizados con su id de Xubio). Es el filtro del motor
  -- (ConectorFlujoV2.js). Su débito, si el banco ya lo tiene, sigue entrando por la rama de movimientos.
  select p.id as pago_id
  from pagos p
  where p.estado <> 'ANULADO' and p.importe > 0 and p.medio::text not in ('CHEQUE', 'ECHEQ')
    and not exists (select 1 from cheques_pagos cp where cp.pago_id = p.id)
    and (p.medio::text = 'CAJA'
         or (p.fecha > date '2026-11-17'
             and upper(btrim(coalesce(p.estado_xubio_pago, ''))) not in ('SUBIDO', 'YA_EN_XUBIO', 'CARGADO_A_MANO')
             and not (p.estado_xubio_pago is null and p.gestion = 'SISTEMA'
                      and p.estado in ('CONTABILIZADO', 'CONCILIADO') and p.xubio_id is not null)))
), chq_pareados as materialized (
  -- (0064) Cheques emitidos que ya están en el banco aunque nadie los vinculó: el débito del movimiento (categoría CHEQUE_PAGADO, sin número
  -- de cheque ni pago vinculado) coincide uno a uno con el cheque (misma cuenta, importe con tolerancia de $1: es la misma regla de la vista
  -- movimientos_cheque_sugerido). Ese cheque no se cuenta aparte: ya entra como movimiento del banco. (Los DEBITADOS sin vínculo los vincula
  -- solos la conciliación, 0030 / 0032 / 0063, dentro de los 3 días: no hace falta tocarlos.)
  select x.cheque_id from (
    select c.id as cheque_id, m.id as mov_id, count(*) over (partition by m.id) as por_mov, count(*) over (partition by c.id) as por_cheque
    from movimientos_bancarios m
    join cheques c on c.cuenta_origen_id = m.cuenta_origen_id and c.movimiento_id is null and abs(c.importe + m.importe) < 1
                  and m.fecha >= c.fecha_emision and m.fecha between c.fecha_pago - 5 and c.fecha_pago + 45
                  and c.estado in ('EMITIDO', 'ENTREGADO')
    where m.importe < 0 and m.categoria = 'CHEQUE_PAGADO' and m.cheque_id is null and m.pago_id is null
      and m.estado <> 'IGNORADO' and nullif(btrim(coalesce(m.numero_cheque, '')), '') is null
  ) x
  where x.por_mov = 1 and x.por_cheque = 1
), lote_fuera as materialized (
  -- De un débito en lote: cuántos de sus pagos quedan fuera y por cuánto.
  select x.movimiento_id, count(*) as n, count(pf.pago_id) as fuera_n, coalesce(sum(x.importe) filter (where pf.pago_id is not null), 0) as fuera_imp
  from movimientos_pagos x left join pfuera pf on pf.pago_id = x.pago_id
  group by x.movimiento_id
), esp as materialized (
  -- Filas internas de cada unidad ("Sin clasificar", "Entre cuentas propias"): lo que devolvía fila_especial.
  select distinct on (f.unidad_id, f.seccion) f.unidad_id, f.seccion, f.id
  from flujo_filas f where f.tipo = 'INTERNO' and f.seccion in ('SIN_CLASIFICAR', 'ENTRE_CUENTAS')
  order by f.unidad_id, f.seccion, f.orden, f.id
), fcta as materialized (
  select distinct on (f.unidad_id, f.cuenta_norm) f.unidad_id, f.cuenta_norm, f.id
  from flujo_filas f where f.activa and f.tipo = 'CUENTA'
  order by f.unidad_id, f.cuenta_norm, f.orden, f.id
), fape as materialized (
  select f.unidad_id, f.cuenta_norm, f.apertura_norm, f.id, f.orden from flujo_filas f where f.activa and f.tipo = 'APERTURA'
), cob as materialized (
  -- Hasta dónde llegó el extracto de cada cuenta (extracto_cubre de 0030, por conjuntos): hay evidencia del
  -- banco (un movimiento o un saldo que no se cargó a mano) ese día o antes Y ese día o después.
  select c.id as cuenta_id,
         least((select min(m.fecha) from movimientos_bancarios m where m.cuenta_origen_id = c.id),
               (select min(s.fecha) from saldos_bancarios s where s.cuenta_origen_id = c.id and s.origen <> 'MANUAL')) as desde,
         greatest((select max(m.fecha) from movimientos_bancarios m where m.cuenta_origen_id = c.id),
                  (select max(s.fecha) from saldos_bancarios s where s.cuenta_origen_id = c.id and s.origen <> 'MANUAL')) as hasta
  from cuentas_origen c where c.requiere_extracto
), mvp as (
  -- El débito del banco vinculado a cada pago (el primero).
  -- (0032) también los pagos de un débito en lote.
  select distinct on (v.pago_id) v.pago_id, v.fecha, v.cuenta_origen_id
  from (select m.pago_id, m.fecha, m.cuenta_origen_id, m.id from movimientos_bancarios m where m.pago_id is not null
        union all
        select x.pago_id, m.fecha, m.cuenta_origen_id, m.id from movimientos_pagos x join movimientos_bancarios m on m.id = x.movimiento_id) v
  order by v.pago_id, v.fecha, v.id
), fac0 as (
  -- PROYECTADO · facturas por pagar, en tramos (anticipo pendiente hoy, resto al vencimiento)
  -- (0043) el anticipo pendiente va al día hábil de hoy (antes, mañana), como VBI+ v162
  select f.empresa_id, f.unidad_id, f.id as factura_id, f.fecha as fecha_factura, t.ocurrencia, t.fecha, t.importe,
         pr.nombre as proveedor, f.proveedor_id, f.cuenta_contable,
         f.tipo || ' ' || lpad(f.punto_venta::text, 5, '0') || '-' || lpad(f.numero::text, 8, '0') as comprobante
  from facturas f
  join proveedores pr on pr.id = f.proveedor_id
  cross join hoy
  cross join lateral (
    select greatest(round(f.total * coalesce(f.anticipo_pct, 0) / 100, 2) - f.pagado, 0) as anticipo_pend
  ) q
  cross join lateral (values
    ('ANTICIPO', case when q.anticipo_pend > 0 then dia_habil_desde(greatest(f.fecha, hoy.h)) end, q.anticipo_pend),
    ('SALDO', coalesce(f.fecha_pago,
                       case when f.metodo_pago in ('CHEQUE', 'ECHEQ') and f.dias_cheque is not null then f.fecha + f.dias_cheque end,
                       f.vencimiento, f.fecha),
              f.total - f.pagado - q.anticipo_pend)
  ) as t(ocurrencia, fecha, importe)
  where not coalesce(p_solo_real, false)
    and f.estado in ('PARA_PAGAR', 'PAGADA_PARCIAL') and f.cuenta_origen_extracto_id is null
    and f.tipo !~* 'cr[eé]dito' and t.importe > 0
), deb_libres as materialized (
  -- (0034) Débitos del banco sin documento: la plata ya salió y cuentan como reales.
  select m.id, m.empresa_id, m.fecha, -m.importe as imp
  from movimientos_bancarios m
  where m.estado <> 'IGNORADO' and m.importe < 0 and m.pago_id is null and m.cobro_id is null and m.cheque_id is null
    and m.contraparte_cuenta_id is null and m.categoria in ('PAGO', 'SIN_CLASIFICAR') and m.destino_xubio = 'NINGUNO'
    and not exists (select 1 from movimientos_pagos x where x.movimiento_id = m.id)
    and exists (select 1 from fac0)
), dup_par as (
  -- (0034) Doble conteo: una factura proyectada que el extracto ya muestra pagada (paso "REAL (extracto)" del motor):
  -- débito sin documento, misma empresa, mismo importe al centavo, de 30 días antes a 3 después de la fecha de la
  -- factura. Solo cuenta si la pareja es ÚNICA de los dos lados.
  select f.factura_id, f.ocurrencia, d.id as mov_id,
         count(*) over (partition by f.factura_id, f.ocurrencia) as n_mov,
         count(*) over (partition by d.id) as n_fac
  from fac0 f join deb_libres d on d.empresa_id = f.empresa_id and d.imp = f.importe and d.fecha between f.fecha - 30 and f.fecha + 3
), fac as (
  -- Se excluye la proyección (el débito ya cuenta como real, en su fecha y su cuenta).
  select f.* from fac0 f
  where not exists (select 1 from dup_par x where x.n_mov = 1 and x.n_fac = 1 and x.factura_id = f.factura_id and x.ocurrencia = f.ocurrencia)
), fac_desc as (
  -- ESPERA_FC (0028): lo pagado sin factura se descuenta de la más vieja a la más nueva.
  select x.*,
         least(x.importe, greatest(coalesce(a.importe, 0) - coalesce(x.acumulado_antes, 0), 0)) as descuento
  from (
    select fac.*,
           sum(fac.importe) over (partition by fac.empresa_id, fac.proveedor_id
                                  order by fac.fecha, fac.fecha_factura, fac.factura_id, fac.ocurrencia
                                  rows between unbounded preceding and 1 preceding) as acumulado_antes
    from fac
  ) x
  left join anticipos_sin_factura a on a.empresa_id = x.empresa_id and a.proveedor_id = x.proveedor_id
), base as (
  -- REAL · pagos (los pagados con cheque cuentan cuando se debita el cheque). Si el banco ya lo debitó (movimiento
  -- vinculado), cuenta ese día y en la unidad de esa cuenta.
  select p.empresa_id, coalesce(co.unidad_id, cm.unidad_id) as unidad_hint, 'PAGO'::text as origen_tipo,
         p.id as origen_id, 'PAGO'::text as ocurrencia, coalesce(mv.fecha, p.fecha) as fecha, -p.importe as importe, 'REAL'::text as naturaleza,
         coalesce(pr.nombre, p.proveedor_destino, p.descripcion) as contraparte, coalesce(p.descripcion, pr.nombre) as concepto,
         p.proveedor_id, p.cuenta_contable, coalesce(p.cuenta_origen_id, mv.cuenta_origen_id) as cuenta_origen_id, null::text as categoria,
         (mv.fecha is not null or p.medio::text <> 'CAJA') as afecta_bancos, 0::numeric as descuento
  from pagos p
  left join cuentas_origen co on co.id = p.cuenta_origen_id
  left join mvp mv on mv.pago_id = p.id
  left join cuentas_origen cm on cm.id = mv.cuenta_origen_id
  left join proveedores pr on pr.id = p.proveedor_id
  left join cob on cob.cuenta_id = co.id
  where p.estado <> 'ANULADO' and p.importe > 0 and p.medio not in ('CHEQUE', 'ECHEQ') and not p.entre_cuentas
    and not exists (select 1 from cheques_pagos cp where cp.pago_id = p.id)
    and not exists (select 1 from pfuera pf where pf.pago_id = p.id)
    -- Un pago de una cuenta con extracto es real cuando el banco lo debita. Si el extracto de esa cuenta para ese
    -- día está y el débito no aparece, el pago no salió: no entra y queda en pagos_sin_debito.
    and (mv.fecha is not null or co.id is null or not co.requiere_extracto or p.medio = 'CAJA'
         or not coalesce(cob.desde <= p.fecha and cob.hasta >= p.fecha, false))
    and (p_desde is null or coalesce(mv.fecha, p.fecha) >= least(p_desde, (select pd from hoy))) and (p_hasta is null or coalesce(mv.fecha, p.fecha) <= greatest(p_hasta, (select ph from hoy)))
  union all
  -- REAL · cheques debitados (la categoría del acreedor elige la fila de cheques)
  select ch.empresa_id, co.unidad_id, 'CHEQUE', ch.id, 'CHEQUE', ch.debitado_en, -ch.importe, 'REAL',
         coalesce(a.nombre, ch.beneficiario), 'Cheque ' || ch.numero, ch.proveedor_id,
         (select pg.cuenta_contable from cheques_pagos cp join pagos pg on pg.id = cp.pago_id where cp.cheque_id = ch.id order by pg.id limit 1),
         ch.cuenta_origen_id, a.categoria, true, 0
  from cheques ch join cuentas_origen co on co.id = ch.cuenta_origen_id left join acreedores a on a.id = ch.acreedor_id
  where ch.estado = 'DEBITADO'
    and (p_desde is null or ch.debitado_en >= least(p_desde, (select pd from hoy))) and (p_hasta is null or ch.debitado_en <= greatest(p_hasta, (select ph from hoy)))
  union all
  -- REAL · cobros (el día y la cuenta del banco, si ya está vinculado)
  select cb.empresa_id, coalesce(cm.unidad_id, co.unidad_id), 'COBRO', cb.id, 'COBRO', coalesce(mv.fecha, cb.fecha), cb.importe, 'REAL', cb.cliente,
         coalesce(cb.descripcion, 'Cobro ' || coalesce(cb.recibo, '')), null, 'DEUDORES POR VENTAS', coalesce(mv.cuenta_origen_id, cb.cuenta_origen_id),
         null, true, 0
  from cobros cb left join cuentas_origen co on co.id = cb.cuenta_origen_id
  left join movimientos_bancarios mv on mv.id = cb.movimiento_id
  left join cuentas_origen cm on cm.id = mv.cuenta_origen_id
  where (p_desde is null or coalesce(mv.fecha, cb.fecha) >= least(p_desde, (select pd from hoy))) and (p_hasta is null or coalesce(mv.fecha, cb.fecha) <= greatest(p_hasta, (select ph from hoy)))
  union all
  -- REAL · movimientos del banco sin documento vinculado (impuestos, gastos, FCI, transferencias… y débitos que
  -- todavía no tienen su pago, cheque o cobro: la plata ya se movió).
  select m.empresa_id, co.unidad_id, 'MOVIMIENTO', m.id, 'MOVIMIENTO', m.fecha,
         -- (0034) de un lote con pagos fuera del Flujo cuenta solo la parte de esos pagos
         case when lf.movimiento_id is null or lf.fuera_n = lf.n then m.importe else -lf.fuera_imp end,
         'REAL', co.nombre, m.descripcion,
         null, m.cuenta_contable, m.cuenta_origen_id, m.categoria, true, 0
  from movimientos_bancarios m join cuentas_origen co on co.id = m.cuenta_origen_id
  left join lote_fuera lf on lf.movimiento_id = m.id
  where m.estado <> 'IGNORADO'
    -- (0034) un débito vinculado a un pago que no entra al Flujo (no está en Xubio, o es de caja) sigue contando
    and (m.pago_id is null or exists (select 1 from pfuera pf where pf.pago_id = m.pago_id)
         or exists (select 1 from pagos pe where pe.id = m.pago_id and pe.entre_cuentas))   -- (0064) el débito de un pago entre cuentas propias cuenta como movimiento (sin pata, como una transferencia propia)
    and m.cobro_id is null and m.cheque_id is null
    and (lf.movimiento_id is null or lf.fuera_n > 0)
    and (p_desde is null or m.fecha >= least(p_desde, (select pd from hoy))) and (p_hasta is null or m.fecha <= greatest(p_hasta, (select ph from hoy)))
  union all
  -- REAL · la otra pata de un movimiento entre cuentas propias o de un FCI (suma cero en la caja total)
  select m.empresa_id, co.unidad_id, 'MOVIMIENTO', m.id, 'CONTRAPARTE', m.fecha, -m.importe, 'REAL', co.nombre, m.descripcion,
         null, m.cuenta_contable, m.contraparte_cuenta_id, m.categoria, true, 0
  from movimientos_bancarios m join cuentas_origen co on co.id = m.contraparte_cuenta_id
  where m.estado <> 'IGNORADO' and m.contraparte_cuenta_id is not null
    and (p_desde is null or m.fecha >= least(p_desde, (select pd from hoy))) and (p_hasta is null or m.fecha <= greatest(p_hasta, (select ph from hoy)))
  union all
  -- REAL · rendimiento de FCI y remuneradas que no vino como movimiento (sale de la conciliación de esas cuentas)
  select cb.empresa_id, cb.unidad_id, 'RENDIMIENTO', cb.cuenta_origen_id, cb.fecha::text, cb.fecha, cb.rendimiento, 'REAL',
         cb.cuenta, 'Rendimiento ' || cb.cuenta, null, 'Rendimientos FCI', cb.cuenta_origen_id, 'FCI_RENDIMIENTO', true, 0
  from conciliacion_calculo(true) cb
  where cb.rendimiento is not null and cb.rendimiento <> 0
    and (p_desde is null or cb.fecha >= least(p_desde, (select pd from hoy))) and (p_hasta is null or cb.fecha <= greatest(p_hasta, (select ph from hoy)))
  union all
  -- PROYECTADO · facturas por pagar, menos lo pagado sin factura al mismo proveedor (ESPERA_FC)
  select d.empresa_id, d.unidad_id, 'FACTURA', d.factura_id, d.ocurrencia, d.fecha, -(d.importe - d.descuento), 'PROYECTADO',
         d.proveedor,
         d.comprobante || case when d.descuento > 0
                               then ' · menos pago sin factura $' || to_char(d.descuento, 'FM999999999990.00') else '' end,
         d.proveedor_id, d.cuenta_contable, null, null, true, d.descuento
  from fac_desc d
  where d.importe - d.descuento > 0
  union all
  -- (0047) B: PROYECTADO · pagos cargados en la app que todavía no cuentan como REAL (están en pfuera: falta Xubio). La factura ya
  -- no se proyecta (registrar_pago subió pagado) y sin esta línea la fila desaparecía. Sin caja ni cheques (ya salen por su lado),
  -- sin los de la hoja (gestion HOJA), sin los asociados a una proyección (0041: hasta que cuenten el Flujo sigue mostrando la proyección
  -- completa; su descuento llega con el ajuste cuando pasan a REAL) y sin los que el banco ya debitó (ese débito cuenta como MOVIMIENTO).
  select p.empresa_id, co.unidad_id, 'PAGO', p.id, 'PAGO', p.fecha, -p.importe, 'PROYECTADO',
         coalesce(pr.nombre, p.proveedor_destino, p.descripcion),
         'Pago cargado, falta Xubio' || coalesce(' · ' || nullif(btrim(p.descripcion), ''), ''),
         p.proveedor_id, p.cuenta_contable, p.cuenta_origen_id, null, true, 0
  from pagos p
  join pfuera pf on pf.pago_id = p.id
  left join cuentas_origen co on co.id = p.cuenta_origen_id
  left join proveedores pr on pr.id = p.proveedor_id
  where not coalesce(p_solo_real, false) and p.gestion is distinct from 'HOJA' and p.medio::text <> 'CAJA' and p.proyeccion_id is null and not p.entre_cuentas
    and not exists (select 1 from movimientos_bancarios m where m.pago_id = p.id and m.estado <> 'IGNORADO')
    and not exists (select 1 from movimientos_pagos x join movimientos_bancarios m on m.id = x.movimiento_id
                    where x.pago_id = p.id and m.estado <> 'IGNORADO')
  union all
  -- PROYECTADO · cheques emitidos sin debitar
  select ch.empresa_id, co.unidad_id, 'CHEQUE', ch.id, 'CHEQUE', ch.fecha_pago, -ch.importe, 'PROYECTADO',
         coalesce(a.nombre, ch.beneficiario), 'Cheque ' || ch.numero, ch.proveedor_id,
         (select pg.cuenta_contable from cheques_pagos cp join pagos pg on pg.id = cp.pago_id where cp.cheque_id = ch.id order by pg.id limit 1),
         ch.cuenta_origen_id, a.categoria, true, 0
  from cheques ch join cuentas_origen co on co.id = ch.cuenta_origen_id left join acreedores a on a.id = ch.acreedor_id
  where not coalesce(p_solo_real, false) and ch.estado in ('EMITIDO', 'ENTREGADO') and ch.id not in (select cheque_id from chq_pareados)
), b2 as materialized (
  -- Cada línea con lo que hace falta para buscar su destino, calculado una sola vez.
  select b.*, e.organizacion_id, coalesce(b.unidad_hint, ud.id) as hint,
         texto_banco(b.cuenta_contable) as cuenta_norm,
         case when (select bool_or(x.si_texto_norm is not null) from reglas x)
              then texto_banco(coalesce(b.contraparte, '') || ' ' || coalesce(b.concepto, '')) else '' end as texto_norm,
         coalesce(b.proveedor_id, '00000000-0000-0000-0000-000000000000'::uuid) as k_prov,
         coalesce(b.cuenta_origen_id, '00000000-0000-0000-0000-000000000000'::uuid) as k_cta,
         coalesce(b.categoria, '') as k_cat,
         -- Lo REAL que pasó por una cuenta con extracto queda en la unidad de esa cuenta (0030, punto 8).
         cu.unidad_id as unidad_cuenta
  from base b
  join empresas e on e.id = b.empresa_id
  left join unidades ud on ud.empresa_id = b.empresa_id and ud.por_defecto
  left join cuentas_origen cu on cu.id = b.cuenta_origen_id and b.afecta_bancos and cu.requiere_extracto and b.naturaleza = 'REAL'
  where p_unidad is null or cu.unidad_id is null or cu.unidad_id = p_unidad
), claves as (
  select distinct b.organizacion_id, b.empresa_id, b.hint, b.origen_tipo, b.k_prov, b.cuenta_norm, b.k_cta, b.k_cat, b.texto_norm
  from b2 b
), dest as materialized (
  -- La regla que aplica a cada combinación: la primera por prioridad; lo más específico gana.
  select c.*, r.regla_id, r.r_unidad, r.r_fila, coalesce(r.r_excluir, false) as r_excluir
  from claves c
  left join lateral (
    select x.id as regla_id, x.unidad_id as r_unidad, x.fila_id as r_fila, x.excluir as r_excluir
    from reglas x
    where x.organizacion_id = c.organizacion_id and (x.empresa_id is null or x.empresa_id = c.empresa_id)
      and (x.si_origen is null or x.si_origen = c.origen_tipo)
      and (x.si_proveedor_id is null or x.si_proveedor_id = c.k_prov)
      and (x.si_cuenta_norm is null or x.si_cuenta_norm = c.cuenta_norm)
      and (x.si_cuenta_origen_id is null or x.si_cuenta_origen_id = c.k_cta)
      and (x.si_categoria is null or x.si_categoria = nullif(c.k_cat, ''))
      and (x.si_texto_norm is null or position(x.si_texto_norm in c.texto_norm) > 0)
      and (x.si_unidad_id is null or x.si_unidad_id = c.hint)
    order by x.prioridad, (x.empresa_id is null), (x.si_unidad_id is null), x.creada_en, x.id
    limit 1
  ) r on true
), res as (
  -- Unidad y fila de cada línea: la de la regla; si no, la apertura del proveedor o la fila de su cuenta
  -- contable en su unidad; si no, "Sin clasificar".
  select b.empresa_id, b.origen_tipo, b.origen_id, b.ocurrencia, b.fecha, b.importe, b.naturaleza, b.contraparte, b.concepto,
         b.cuenta_origen_id, b.afecta_bancos, b.descuento, b.unidad_cuenta, d.r_excluir,
         -- (0038) para la regla de personas físicas: la regla que aplicó y si el pago tiene proveedor o destino escrito
         d.regla_id, coalesce(fr.nota like 'Mapa Flujo%', false) as regla_mapa, (b.proveedor_id is not null or exists (select 1 from pagos pg where pg.id = b.origen_id and b.origen_tipo = 'PAGO'
                                                              and btrim(coalesce(pg.proveedor_destino, '')) <> '')) as con_proveedor,
         coalesce(d.r_unidad, b.hint) as v_unidad,
         coalesce(d.r_fila, ap.id, fc.id, sc.id) as v_fila
  from b2 b
  join dest d on d.organizacion_id = b.organizacion_id and d.empresa_id = b.empresa_id and d.hint is not distinct from b.hint
             and d.origen_tipo = b.origen_tipo and d.k_prov = b.k_prov and d.cuenta_norm = b.cuenta_norm and d.k_cta = b.k_cta
             and d.k_cat = b.k_cat and d.texto_norm = b.texto_norm
  left join proveedores pv on pv.id = b.proveedor_id
  left join flujo_reglas fr on fr.id = d.regla_id
  left join fcta fc on fc.unidad_id = coalesce(d.r_unidad, b.hint) and fc.cuenta_norm = b.cuenta_norm
                   and b.cuenta_contable is not null and d.r_fila is null
  left join lateral (
    select f.id from fape f
    where b.proveedor_id is not null and b.cuenta_contable is not null and d.r_fila is null and pv.nombre is not null
      and f.unidad_id = coalesce(d.r_unidad, b.hint) and f.cuenta_norm = b.cuenta_norm
      and position(f.apertura_norm in texto_banco(pv.nombre)) > 0
    order by f.orden, f.id limit 1
  ) ap on true
  left join esp sc on sc.unidad_id = coalesce(d.r_unidad, b.hint) and sc.seccion = 'SIN_CLASIFICAR'
), proy as (
  -- PROYECTADO · proyecciones, de 45 días atrás (ventana estándar del Flujo; las vencidas van al día hábil de hoy, ver fin) a 180 días
  select p.empresa_id, p.unidad_id, p.fila_id, 'PROYECCION'::text as origen_tipo, p.id as origen_id, o.ocurrencia::text as ocurrencia,
         o.fecha, o.importe, coalesce(pr.nombre, p.concepto) as contraparte, p.concepto, p.origen,
         p.creado_en as p_creado, p.fecha_inicio as p_inicio, case when p.proveedor_id is null then '' else btrim(texto_banco(pr.nombre)) end as p_prov,
         -- (0046) Para el consumo, la ocurrencia ya ajustada (como e.fecha / e.importe / e.baja del motor)
         coalesce(aj.fecha_nueva, o.fecha) as f_c, coalesce(aj.importe_nuevo, abs(o.importe)) as imp_c, coalesce(aj.eliminada, false) as baja_c
  from proyecciones p
  cross join hoy
  left join proveedores pr on pr.id = p.proveedor_id
  cross join lateral proyeccion_ocurrencias(p, hoy.h - 45, hoy.h + 180) o
  left join flujo_ajustes aj on aj.origen_tipo = 'PROYECCION' and aj.origen_id = p.id and aj.ocurrencia = o.ocurrencia::text and aj.reemplazado_en is null
  where not coalesce(p_solo_real, false) and p.estado = 'ACTIVA'
    -- (0038) lo pendiente de factura de la planilla de gastos deja de sumar cuando llega la factura (mismo proveedor, ±1 %)
    and not (p.origen = 'PLANILLA_GASTOS' and exists (
          select 1 from fac f where f.empresa_id = p.empresa_id
            and mismo_proveedor_texto(split_part(p.concepto, ' · GASTOS ', 1), f.proveedor) and importes_cercanos(abs(p.importe), f.importe)))
), proy_f as (
  -- (0038) Fila MANUAL: lo cargado a mano en la app (origen MANUAL) reemplaza a las demás proyecciones de esa fila y ese día (así no se
  -- suma dos veces, como en el Apps Script, donde el motor no proyecta en las filas manuales). Si ese día no hay carga a mano, las otras
  -- proyecciones (planes de pago, sueldos y gastos fijos que vienen de la planilla) siguen sumando como siempre.
  select x.* from proy x
  where x.origen = 'MANUAL'
     or not exists (select 1 from proy y join flujo_filas fm on fm.id = y.fila_id and fm.manual
                    where y.origen = 'MANUAL' and y.fila_id = x.fila_id and y.fecha = x.fecha)
), todas0 as materialized (
  -- Lo REAL que pasó por una cuenta bancaria queda en la unidad de esa cuenta y no se excluye. Si una regla lo
  -- mandaba a otra unidad o lo excluía (transferencia propia), va a "Entre cuentas propias" (excluida) o a
  -- "Sin clasificar" (otra unidad) de su unidad.
  select r.empresa_id,
         coalesce(r.unidad_cuenta, r.v_unidad) as unidad_id,
         case when r.unidad_cuenta is not null and r.r_excluir then ec.id
              when r.unidad_cuenta is not null and r.v_unidad is distinct from r.unidad_cuenta then su.id
              else r.v_fila end as fila_id,
         r.origen_tipo, r.origen_id, r.ocurrencia, r.fecha, r.importe, r.naturaleza, r.contraparte, r.concepto,
         r.cuenta_origen_id, r.afecta_bancos, r.descuento,
         r.unidad_cuenta is not null and (r.regla_id is null or r.regla_mapa) and r.con_proveedor as pf_posible,
         r.contraparte as k_contraparte
  from res r
  left join esp ec on ec.unidad_id = r.unidad_cuenta and ec.seccion = 'ENTRE_CUENTAS'
  left join esp su on su.unidad_id = r.unidad_cuenta and su.seccion = 'SIN_CLASIFICAR'
  where r.unidad_cuenta is not null or not r.r_excluir
), sin_consumo as materialized (
  -- (0047) A: pagos con el descuento de proyección ya aplicado, y el débito del banco vinculado a ellos.
  select 'PAGO'::text as tipo, p.id
  from pagos p where p.proyeccion_id is not null and p.proyeccion_aplicada and p.estado <> 'ANULADO'
  union all
  select 'MOVIMIENTO', m.id
  from movimientos_bancarios m join pagos p on p.id = m.pago_id
  where p.proyeccion_id is not null and p.proyeccion_aplicada and p.estado <> 'ANULADO'
), pozo as materialized (
  -- (0046) Lo que el mes ya trae (todo lo que no es proyección), por unidad / fila / mes, para consumir las proyecciones.
  select t.unidad_id, t.fila_id, to_char(case when t.naturaleza = 'PROYECTADO' and coalesce(a.fecha_nueva, t.fecha) < hoy.h
                                                and t.origen_tipo not in ('PAGO', 'FACTURA')   -- (0047) el pago cargado vencido consume en su mes, como el pago real
                                                                                                -- (0065) y la factura vencida también: consume en el mes de su fecha original, no en el de hoy
                                               then hoy.habil else coalesce(a.fecha_nueva, t.fecha) end, 'YYYY-MM') as mes,
         coalesce(a.fecha_nueva, t.fecha) as f, coalesce(a.importe_nuevo, abs(t.importe)) as imp, btrim(texto_banco(t.k_contraparte)) as prov
  from todas0 t
  cross join hoy
  left join flujo_ajustes a on a.origen_tipo = t.origen_tipo and a.origen_id = t.origen_id and a.ocurrencia = t.ocurrencia
                           and a.reemplazado_en is null and t.naturaleza = 'PROYECTADO'
  -- (0047) A: los pagos asociados a una proyección (y su débito) no consumen: el descuento ya está en el ajuste de la proyección.
  left join sin_consumo sc on sc.tipo = t.origen_tipo and sc.id = t.origen_id
  where sc.id is null
    and not coalesce(a.eliminada, false) and t.importe <> 0
    and coalesce(a.fecha_nueva, t.fecha) between hoy.pd and hoy.ph
), poc as materialized (
  -- (0046) Ocurrencias de proyección que quedaron (después de proy_f), numeradas en orden de asignación dentro de su grupo.
  -- Las dadas de baja no consumen. El mes es el de la ocurrencia ajustada.
  select x.*, to_char(x.f_c, 'YYYY-MM') as mes,
         row_number() over (partition by x.unidad_id, x.fila_id, to_char(x.f_c, 'YYYY-MM')
                            order by x.p_creado, x.p_inicio, x.concepto, x.origen_id, x.f_c, x.ocurrencia) as n
  from proy_f x
  where not x.baja_c
), poc_g as materialized (
  -- (0046) Materializados: sin esto el planificador recalculaba y reordenaba el pozo una vez por ocurrencia (2 s en la base real).
  select unidad_id, fila_id, mes, jsonb_agg(jsonb_build_object('n', n, 'imp', imp_c, 'prov', p_prov) order by n) as oc
  from poc group by unidad_id, fila_id, mes
), pozo_g as materialized (
  select p.unidad_id, p.fila_id, p.mes, jsonb_agg(jsonb_build_object('imp', p.imp, 'prov', p.prov) order by p.f, p.imp desc) as lin
  from pozo p
  where exists (select 1 from poc_g g where g.unidad_id = p.unidad_id and g.fila_id = p.fila_id and g.mes = p.mes)
  group by p.unidad_id, p.fila_id, p.mes
), restos as materialized (
  select g.unidad_id, g.fila_id, g.mes, r.n, r.resto
  from poc_g g
  left join pozo_g l using (unidad_id, fila_id, mes)
  cross join lateral proyeccion_restos(g.oc, l.lin) r
), proy_c as (
  -- (0046) Proyecciones por lo que les queda: si el resto es menor a 1 no se proyectan.
  select x.empresa_id, x.unidad_id, x.fila_id, x.origen_tipo, x.origen_id, x.ocurrencia, x.fecha,
         sign(x.importe) * round(r.resto, 2) as importe, x.contraparte,
         x.concepto || case when r.resto < x.imp_c then ' (saldo: el mes ya trae ' || round(x.imp_c - r.resto, 0) || ')' else '' end as concepto
  from poc x
  join restos r on r.unidad_id = x.unidad_id and r.fila_id = x.fila_id and r.mes = x.mes and r.n = x.n
  where r.resto >= 1
), todas as (
  select empresa_id, unidad_id, fila_id, origen_tipo, origen_id, ocurrencia, fecha, importe, naturaleza, contraparte, concepto,
         cuenta_origen_id, afecta_bancos, descuento, pf_posible
  from todas0
  union all
  select empresa_id, unidad_id, fila_id, origen_tipo, origen_id, ocurrencia, fecha, importe, 'PROYECTADO', contraparte, concepto,
         null::uuid, true, 0, false
  from proy_c
), fin as (
  select t.empresa_id, t.unidad_id, ff.id as fila_id, ff.etiqueta as fila, ff.seccion, ff.mueve_caja,
         t.origen_tipo, t.origen_id, t.ocurrencia, t.naturaleza,
         -- Lo proyectado que quedó atrás pasa al día hábil de hoy.
         case when t.naturaleza = 'PROYECTADO' and coalesce(a.fecha_nueva, t.fecha) < hoy.h
              then hoy.habil else coalesce(a.fecha_nueva, t.fecha) end as fecha,
         t.fecha as fecha_calculada,
         case when a.importe_nuevo is null or t.origen_tipo = 'PROYECCION' then t.importe  -- (0046) la proyección ya trae su importe ajustado menos el consumo
              -- 20. Con un pago sin factura descontado, el ajuste no puede volver a sumarlo: tope = lo que queda.
              when t.origen_tipo = 'FACTURA' and t.descuento > 0 then -least(a.importe_nuevo, -t.importe)
              else sign(t.importe) * a.importe_nuevo end as importe,
         t.contraparte, t.concepto,
         t.naturaleza = 'PROYECTADO' and coalesce(a.fecha_nueva, t.fecha) < hoy.h as vencido,
         a.id is not null as ajustada,
         t.naturaleza = 'PROYECTADO' and t.origen_tipo <> 'PAGO' as editable,  -- (0047) el pago cargado no se mueve desde el Flujo (ajustar_linea_flujo lo rechaza)
         t.cuenta_origen_id,
         t.afecta_bancos
  from todas t
  cross join hoy
  join flujo_filas f0 on f0.id = t.fila_id
  -- (0038) persona física pagada desde la cuenta de una unidad: a la fila de personas físicas de esa unidad (Consultorios en Dax)
  left join flujo_filas pf on pf.unidad_id = t.unidad_id and pf.para_persona_fisica and pf.activa
                          and t.pf_posible and t.origen_tipo = 'PAGO' and t.naturaleza = 'REAL' and pf.id <> t.fila_id
                          and (f0.seccion = 'SIN_CLASIFICAR'
                               or f0.cuenta_norm ~ '(^| )(HONORARIOS PROFESIONALES|GASTOS GENERALES ESTABLECIMIENTO|GASTOS GENERALES|SIN CUENTA)$')
                          and es_persona_fisica(t.contraparte)
  join flujo_filas ff on ff.id = coalesce(pf.id, t.fila_id)
  left join flujo_ajustes a on a.origen_tipo = t.origen_tipo and a.origen_id = t.origen_id and a.ocurrencia = t.ocurrencia
                           and a.reemplazado_en is null and t.naturaleza = 'PROYECTADO'
  where not coalesce(a.eliminada, false)
)
select f.* from fin f
where (p_unidad is null or f.unidad_id = p_unidad)
  and (p_desde is null or f.fecha >= p_desde) and (p_hasta is null or f.fecha <= p_hasta)
$$;
revoke execute on function flujo_lineas_entre(date, date, uuid, boolean) from public, anon;
grant execute on function flujo_lineas_entre(date, date, uuid, boolean) to authenticated, service_role;

-- Si la 0068 (historial de la planilla) ya está aplicada, el "create or replace" de arriba le pisó la envoltura: se vuelve a armar.
-- Antes de la 0068 no hace nada.
do $$ begin
  if to_regprocedure('public.envolver_flujo_historico()') is not null then perform public.envolver_flujo_historico(); end if;
end $$;

-- 0042 · Lo que el Apps Script sumó entre el 30/11 y el 01/12/2026 (VBI+ v159, v161 y v162)
--
--   1. Saldo actual del Flujo (VBI+ v159, "Aux Saldo Actual"): por unidad y día hábil,
--        saldo de los bancos del día hábil anterior − cheques que se debitan ese día − pagos del día.
--      Es la plata que queda hoy en los bancos antes de que llegue el extracto. flujo_saldo_actual_entre() y
--      flujo_saldo_actual_rango() (lo que pide la pantalla, en una llamada). Solo lectura, hasta hoy.
--   2. Posible duplicado en facturas (VBI+ v161, "Pendiente de aprobación"): la factura se carga igual y queda un
--      aviso para revisar antes de aprobar. Mismo proveedor (o mismo CUIT), total a menos de $1 y fecha a ±5 días,
--      misma empresa y misma clase (factura con factura, nota de crédito con nota de crédito). Las rechazadas no
--      cuentan. Hasta 3 parecidas, en la vista facturas_posible_duplicado (se calcula al leer: no toca facturas).
--   3. Facturas que no aparecen en el Flujo (VBI+ v162, mail diario de las 8:15): vista facturas_fuera_del_flujo
--      y tres controles nuevos en control_bancos, que ya llega por mail todos los días hábiles (control-diario):
--        FACTURA_SIN_FILA      para pagar, proyectada, pero cae en "Sin clasificar": falta la regla del Flujo
--        FACTURA_FUERA_FLUJO   para pagar con saldo y sin ninguna línea proyectada en el Flujo (el motor la saca cuando el
--                              banco ya muestra el débito o un pago sin factura la cubre: falta registrar el pago)
--        FACTURA_SIN_APROBAR   pendiente de aprobación o con error: no se proyecta hasta aprobarla
--
-- Datos: no cambia ninguna tabla ni ninguna línea del Flujo (flujo_lineas_entre queda igual). Solo agrega funciones y vistas,
-- y redefine control_bancos con las mismas columnas. Re-ejecutable.
-- Permisos (0021): toda función nueva con revoke a public y anon, y grant explícito.

-- ================================================================ 1. Saldo actual

create or replace function flujo_saldo_actual_entre(p_desde date default null, p_hasta date default null)
returns table (empresa_id text, unidad_id uuid, unidad text, fecha date, fecha_anterior date,
               saldo_bancos_anterior numeric, cuentas integer, cuentas_con_saldo integer,
               cheques_del_dia numeric, pagos_del_dia numeric, saldo_actual numeric, completo boolean)
language sql stable as $$
with lim as materialized (
  -- Hasta hoy: el saldo actual de un día futuro no existe (no hay extracto del día anterior).
  select coalesce(p_desde, hoy_ar() - 45) as desde, least(coalesce(p_hasta, hoy_ar()), hoy_ar()) as hasta
), dias as materialized (
  select g::date as fecha from lim, generate_series(lim.desde, lim.hasta, interval '1 day') g where es_dia_habil(g::date)
), cu as materialized (
  -- Las mismas cuentas que el control del Flujo: activas y con extracto.
  select c.id, c.unidad_id from cuentas_origen c where c.activa and c.requiere_extracto and c.unidad_id is not null
), defecto as materialized (
  select u.empresa_id, u.id from unidades u where u.por_defecto
), base as materialized (
  select u.empresa_id, u.id as unidad_id, u.nombre as unidad, d.fecha, dia_habil_anterior(d.fecha) as fecha_anterior
  from unidades u cross join dias d
  where u.activa and exists (select 1 from cu where cu.unidad_id = u.id)
), sal as (
  select b.unidad_id, b.fecha, count(cu.id)::int as cuentas, count(s.saldo)::int as con_saldo, sum(s.saldo) as saldo
  from base b
  join cu on cu.unidad_id = b.unidad_id
  left join saldos_bancarios s on s.cuenta_origen_id = cu.id and s.fecha = b.fecha_anterior
  group by b.unidad_id, b.fecha
), chq as (
  -- Cheques que se debitan ese día: el día del débito si ya se marcó; si no, el día hábil de su fecha de pago.
  select cu.unidad_id, coalesce(ch.debitado_en, dia_habil_desde(ch.fecha_pago)) as fecha, sum(ch.importe) as importe
  from cheques ch
  join cu on cu.id = ch.cuenta_origen_id
  cross join lim
  where ch.estado not in ('ANULADO', 'RECHAZADO')
    and ch.fecha_pago between lim.desde - 10 and lim.hasta
    and coalesce(ch.debitado_en, dia_habil_desde(ch.fecha_pago)) between lim.desde and lim.hasta
  group by 1, 2
), pag as (
  -- Pagos del día que salen de un banco: transferencias y débitos. Los de cheque cuentan por el cheque (arriba),
  -- los de caja y tarjeta no tocan los bancos. Sin cuenta de origen: la unidad por defecto de la empresa.
  select coalesce(co.unidad_id, df.id) as unidad_id, p.fecha, sum(p.importe) as importe
  from pagos p
  left join cuentas_origen co on co.id = p.cuenta_origen_id
  left join defecto df on df.empresa_id = p.empresa_id
  cross join lim
  where p.estado <> 'ANULADO' and p.anulado_en is null and p.importe > 0
    and p.medio::text in ('TRANSFERENCIA', 'DEBITO')
    and not exists (select 1 from cheques_pagos cp where cp.pago_id = p.id)
    and (co.id is null or co.requiere_extracto)
    and p.fecha between lim.desde and lim.hasta
  group by 1, 2
)
select b.empresa_id, b.unidad_id, b.unidad, b.fecha, b.fecha_anterior,
       round(s.saldo, 2), s.cuentas, s.con_saldo,
       round(coalesce(c.importe, 0), 2), round(coalesce(p.importe, 0), 2),
       case when s.con_saldo = s.cuentas then round(s.saldo - coalesce(c.importe, 0) - coalesce(p.importe, 0), 2) end,
       s.con_saldo = s.cuentas
from base b
join sal s on s.unidad_id = b.unidad_id and s.fecha = b.fecha
left join chq c on c.unidad_id = b.unidad_id and c.fecha = b.fecha
left join pag p on p.unidad_id = b.unidad_id and p.fecha = b.fecha
$$;
revoke execute on function flujo_saldo_actual_entre(date, date) from public, anon;
grant execute on function flujo_saldo_actual_entre(date, date) to authenticated, service_role;

-- Lo que pide la pantalla del Flujo: todo el rango en una llamada (como flujo_control_rango, 0031).
create or replace function flujo_saldo_actual_rango(p_desde date, p_hasta date default null)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.unidad_id, x.fecha), '[]'::jsonb) from flujo_saldo_actual_entre(p_desde, p_hasta) x
$$;
revoke execute on function flujo_saldo_actual_rango(date, date) from public, anon;
grant execute on function flujo_saldo_actual_rango(date, date) to authenticated, service_role;

-- ================================================================ 2. Posible duplicado en facturas

-- Importe a la argentina: $ 1.370.000,00
create or replace function pesos_ar(p numeric)
returns text language sql immutable as $$
  select '$ ' || translate(to_char(round(p, 2), 'FM999,999,999,999,990.00'), ',.', '.,')
$$;
revoke execute on function pesos_ar(numeric) from public, anon;
grant execute on function pesos_ar(numeric) to authenticated, service_role;

-- Una fila por factura sin aprobar (o con error) que se parece a otra de la misma empresa: hasta 3 parecidas.
-- Vista y no columna: el aviso se arma al leer, así no queda viejo cuando la otra se rechaza o se corrige, y no hay
-- que tocar filas (ningún trigger de facturas se dispara). security_invoker: solo compara dentro de la empresa,
-- que quien mira ya ve.
create or replace view facturas_posible_duplicado with (security_invoker = true) as
select f.id as factura_id, f.empresa_id, count(*)::int as parecidas,
       string_agg(d.txt, ' | ' order by d.dif, d.fecha, d.id) as posible_duplicado
from facturas f
join proveedores pf on pf.id = f.proveedor_id
cross join lateral (
  select o.id, o.fecha, abs(o.fecha - f.fecha) as dif,
         coalesce(pr.nombre, 'Proveedor') || ' ' || lpad(o.punto_venta::text, 5, '0') || '-' || lpad(o.numero::text, 8, '0') ||
         ' (' || to_char(o.fecha, 'DD/MM/YYYY') || ', ' || pesos_ar(o.total) || ', ' || o.estado::text || ')' as txt
  from facturas o
  join proveedores pr on pr.id = o.proveedor_id
  where o.id <> f.id
    and o.empresa_id = f.empresa_id
    and o.estado <> 'RECHAZADA'
    and (o.proveedor_id = f.proveedor_id or (nullif(btrim(pf.cuit), '') is not null and pr.cuit = pf.cuit))
    and abs(o.total - f.total) < 1
    and o.fecha between f.fecha - 5 and f.fecha + 5
    and (coalesce(o.tipo, '') ilike 'Nota de Cr%') = (coalesce(f.tipo, '') ilike 'Nota de Cr%')
  order by abs(o.fecha - f.fecha), o.fecha, o.id
  limit 3
) d
where f.estado in ('PENDIENTE_APROBACION', 'ERROR')
group by f.id, f.empresa_id;

-- ================================================================ 3. Facturas que no aparecen en el Flujo

-- Una fila por factura y motivo. Lo usa control_bancos (mail diario) y se puede mirar desde la app.
create or replace view facturas_fuera_del_flujo with (security_invoker = true) as
with hoy as materialized (
  select hoy_ar() as h
), lin as materialized (
  -- Lo proyectado de facturas desde hoy (lo vencido ya pasa a hoy en flujo_lineas_entre).
  select l.empresa_id, l.unidad_id, l.origen_id, l.fila, l.seccion, l.fecha, l.importe
  from flujo_lineas_entre((select h from hoy), null, null, false) l
  where l.origen_tipo = 'FACTURA' and l.naturaleza = 'PROYECTADO'
), sin_fila as (
  select l.empresa_id, l.origen_id as factura_id, l.unidad_id, l.fecha, sum(-l.importe) as importe
  from lin l where l.seccion = 'SIN_CLASIFICAR'
  group by 1, 2, 3, 4
), borradas as materialized (
  -- Lo que alguien sacó del Flujo a propósito (eliminar en la grilla) no se avisa.
  select distinct a.origen_id from flujo_ajustes a
  where a.origen_tipo = 'FACTURA' and a.reemplazado_en is null and coalesce(a.eliminada, false)
)
select f.empresa_id, f.id as factura_id, 'FACTURA_SIN_FILA'::text as motivo, s.unidad_id, s.fecha, s.importe,
       'Queda en "Sin clasificar": falta la regla del Flujo' || coalesce(' para la cuenta ' || f.cuenta_contable, '') as detalle
from sin_fila s join facturas f on f.id = s.factura_id
union all
select f.empresa_id, f.id, 'FACTURA_FUERA_FLUJO', f.unidad_id, coalesce(f.fecha_pago, f.vencimiento, f.fecha), round(f.total - f.pagado, 2),
       'Para pagar con saldo y sin línea en el Flujo: el banco ya muestra un débito por ese importe o un pago sin factura la cubre. Si está pagada, registrá el pago'
from facturas f
where f.estado in ('PARA_PAGAR', 'PAGADA_PARCIAL')
  and f.total - f.pagado > 0.5
  and f.cuenta_origen_extracto_id is null
  and nullif(btrim(coalesce(f.ya_pagada_segun_admin, '')), '') is null
  and coalesce(f.tipo, '') not ilike 'Nota de Cr%'
  and not exists (select 1 from lin l where l.origen_id = f.id)
  and not exists (select 1 from borradas b where b.origen_id = f.id)
union all
select f.empresa_id, f.id, 'FACTURA_SIN_APROBAR', f.unidad_id, coalesce(f.vencimiento, f.fecha), f.total,
       case when f.estado = 'ERROR' then 'Con error' || coalesce(': ' || f.motivo_validacion, '') || '. No se proyecta hasta corregirla y aprobarla'
            else 'Pendiente de aprobación: no se proyecta hasta aprobarla' end ||
       coalesce(' · posible duplicado de ' || pd.posible_duplicado, '')
from facturas f
left join facturas_posible_duplicado pd on pd.factura_id = f.id
where f.estado in ('PENDIENTE_APROBACION', 'ERROR')
  and f.cuenta_origen_extracto_id is null      -- los comprobantes del banco ya van como COMPROBANTE_PENDIENTE
  and f.total > 0;

-- control_bancos: lo de 0031 más los tres avisos de facturas. Mismas columnas, mismo orden (create or replace).
create or replace view control_bancos with (security_invoker = true) as
with hoy as materialized (
  select hoy_ar() as h, dia_habil_anterior(hoy_ar()) as anterior
)
select c.empresa_id, 'FALTA_EXTRACTO'::text as control, c.nombre as sujeto, hoy.anterior as fecha,
       case when c.rinde_diario then 'Rinde todos los días: subí el extracto o confirmá sin rendimiento'
            else 'Subí el extracto o marcá "Sin movimientos"' end as detalle, null::numeric as importe, 1 as gravedad
from cuentas_origen c cross join hoy
where c.activa and c.requiere_extracto
  and not exists (select 1 from saldos_bancarios s where s.cuenta_origen_id = c.id and s.fecha = hoy.anterior)
union all
select cb.empresa_id, 'DIFERENCIA', cb.cuenta, cb.fecha, 'Banco ' || cb.saldo_extracto || ' · calculado ' || cb.saldo_calculado, cb.diferencia, 1
from conciliacion_bancaria cb cross join hoy
where cb.estado = 'DIFERENCIA' and cb.fecha >= hoy.h - 7
union all
select cb.empresa_id, 'RENDIMIENTO_A_REVISAR', cb.cuenta, cb.fecha,
       'Rendimiento de ' || cb.rendimiento || ' sobre ' || cb.saldo_anterior || ': ¿falta una suscripción o un rescate?', cb.rendimiento, 1
from conciliacion_bancaria cb cross join hoy
where cb.estado = 'REVISAR' and cb.fecha >= hoy.h - 7
union all
select m.empresa_id, 'A_REVISAR', co.nombre, m.fecha, m.descripcion, m.importe, 2
from movimientos_bancarios m join cuentas_origen co on co.id = m.cuenta_origen_id
where m.estado = 'A_REVISAR'
union all
select m.empresa_id, 'FCI_SIN_CONTRAPARTE', co.nombre, m.fecha, m.descripcion || ' · elegí a qué fondo corresponde', m.importe, 2
from movimientos_bancarios m join cuentas_origen co on co.id = m.cuenta_origen_id
where m.categoria = 'FCI' and m.contraparte_cuenta_id is null and m.estado <> 'IGNORADO'
  and (select count(*) from cuentas_origen h where h.cuenta_madre_id = co.id and h.activa and h.clase in ('FCI', 'REMUNERADA')) > 1
union all
select m.empresa_id, 'SIN_COMPROBANTE', co.nombre, m.fecha, m.descripcion || ' · no está en ningún comprobante de gastos', m.importe, 2
from movimientos_bancarios m join cuentas_origen co on co.id = m.cuenta_origen_id cross join hoy
where m.destino_xubio = 'COMPROBANTE' and m.factura_id is null and m.estado not in ('IGNORADO', 'CONTABILIZADO', 'CARGADO_A_MANO')
  and m.fecha < hoy.anterior
union all
select f.empresa_id, case when f.estado_xubio = 'ERROR' then 'COMPROBANTE_ERROR' else 'COMPROBANTE_PENDIENTE' end,
       pr.nombre, f.fecha, lpad(f.punto_venta::text, 5, '0') || '-' || f.numero || coalesce(' · ' || f.xubio_error, ''), f.total,
       case when f.estado_xubio = 'ERROR' then 1 else 2 end
from facturas f join proveedores pr on pr.id = f.proveedor_id
where f.cuenta_origen_extracto_id is not null and f.estado not in ('RECHAZADA')
  and (f.estado = 'PENDIENTE_APROBACION' or f.estado_xubio in ('PENDIENTE', 'ERROR'))
union all
select a.empresa_id, case when a.anulacion_xubio in ('PENDIENTE', 'ERROR') then 'ANULAR_EN_XUBIO' else 'ASIENTO_ERROR' end, a.descripcion, a.fecha,
       coalesce(a.xubio_error, a.motivo_anulacion), null, 1
from asientos a where a.estado_xubio = 'ERROR' or a.anulacion_xubio in ('PENDIENTE', 'ERROR')
union all
select fc.empresa_id, 'FLUJO_F', fc.unidad, fc.fecha, 'Bancos ' || fc.saldo_bancos || ' · diferencia ' || fc.diferencia, fc.diferencia, 1
from flujo_control_entre(hoy_ar() - 7, null) fc where fc.estado = 'F'
union all
select ch.empresa_id, 'CHEQUE_SIN_MARCAR', ch.beneficiario, ch.fecha_pago, 'Cheque ' || ch.numero || ': ¿se debitó?', ch.importe, 2
from cheques ch cross join hoy where ch.estado in ('EMITIDO', 'ENTREGADO') and ch.fecha_pago < hoy.h
union all
select p.empresa_id, 'ANULAR_EN_XUBIO', coalesce(pr.nombre, 'Pago'), p.fecha,
       'Pago ' || coalesce(p.xubio_id, '') || ' anulado en el sistema: ' ||
       case when p.anulacion_xubio = 'ERROR' then 'anularlo a mano en Xubio y marcarlo' else 'pendiente de anular en Xubio' end, p.importe, 1
from pagos p left join proveedores pr on pr.id = p.proveedor_id where p.anulacion_xubio in ('PENDIENTE', 'ERROR')
union all
select ch.empresa_id, 'ANULAR_EN_XUBIO', ch.beneficiario, ch.fecha_pago,
       'Cheque ' || ch.numero || ' anulado en el sistema: anularlo a mano en Xubio y marcarlo', ch.importe, 1
from cheques ch where ch.anulacion_xubio in ('PENDIENTE', 'ERROR')
union all
-- 0042: facturas que no aparecen en el Flujo (VBI+ v162). Revisar, no urgentes.
select x.empresa_id, x.motivo, pr.nombre, x.fecha,
       coalesce(u.nombre || ' · ', '') || coalesce(f.tipo, '') || ' ' || lpad(f.punto_venta::text, 5, '0') || '-' || lpad(f.numero::text, 8, '0') || ' · ' || x.detalle,
       x.importe, 2
from facturas_fuera_del_flujo x
join facturas f on f.id = x.factura_id
join proveedores pr on pr.id = f.proveedor_id
left join unidades u on u.id = x.unidad_id;

-- ================================================================ Seguridad de las vistas

revoke all on facturas_posible_duplicado, facturas_fuera_del_flujo, control_bancos from public, anon, authenticated;
grant select on facturas_posible_duplicado, facturas_fuera_del_flujo, control_bancos to authenticated;
grant all on facturas_posible_duplicado, facturas_fuera_del_flujo, control_bancos to service_role;

-- 0055 · Qué pagos esperan su factura.
--
-- Hasta acá "espera factura" era todo pago sin factura vinculada con tipo_pago 'SIN_FACTURA' (0028 y 0036). En la
-- hoja del Apps Script eso mezcla dos cosas distintas:
--   · SIN_FC_ESPERA: el pago que Tesorería carga con "+ Pago sin FC" sabiendo que la factura va a llegar
--     (ESTADO_CONTABLE = ESPERA_FC; PagoFactura.gs y fxAnticiposSinFactura_ de FlujoCaja.gs).
--   · SIN_FACTURA: el pago que nunca va a tener factura (entre cuentas propias, salidas de fondos, impuestos).
-- Al 22/12/2026 la base contaba 420 pagos esperando factura y el Apps Script 27. Además, en el Flujo los SIN_FACTURA
-- con proveedor descontaban de lo proyectado de ese proveedor, cosa que el Apps Script no hace.
--
-- Regla nueva (la misma en las dos vistas y en src/lib/pagos.ts):
--   no anulado · importe > 0 · sin factura vinculada · y una de estas:
--     a) tipo_pago = 'SIN_FC_ESPERA'                                  (lo marca la hoja)
--     b) forma_carga_xubio = 'ORDEN_PAGO'                             (igual que antes)
--     c) tipo_pago = 'SIN_FACTURA' cargado en el sistema (sin hoja_id) a un proveedor: registrar_pago lo marca así (0036)
-- Para los pagos copiados de la hoja vale solo la marca de la hoja.
-- Se puede correr dos veces. No toca filas ni funciones: solo redefine las dos vistas con sus mismas columnas.

create or replace view anticipos_sin_factura with (security_invoker = true) as
select p.empresa_id, p.proveedor_id, count(*)::integer as pagos, sum(p.importe) as importe,
       min(p.fecha) as desde, max(p.fecha) as hasta
from pagos p
where p.estado <> 'ANULADO' and p.importe > 0 and p.proveedor_id is not null
  and coalesce(trim(p.factura_asociada), '') = ''
  and not exists (select 1 from pagos_facturas pf where pf.pago_id = p.id)
  and (upper(coalesce(p.tipo_pago, '')) = 'SIN_FC_ESPERA'
       or p.forma_carga_xubio = 'ORDEN_PAGO'
       or (upper(coalesce(p.tipo_pago, '')) = 'SIN_FACTURA' and p.hoja_id is null))
group by p.empresa_id, p.proveedor_id;

create or replace view pagos_sin_factura with (security_invoker = true) as
select p.id as pago_id, p.empresa_id, p.proveedor_id, p.fecha, p.importe, p.medio::text as medio, p.numero_cheque,
       p.estado::text as estado, p.gestion, p.cargado_por, p.cargado_en,
       greatest(0, hoy_ar() - (p.cargado_en at time zone 'America/Argentina/Buenos_Aires')::date) as dias_espera
from pagos p
where p.estado::text <> 'ANULADO' and p.importe > 0
  and coalesce(trim(p.factura_asociada), '') = ''
  and not exists (select 1 from pagos_facturas pf where pf.pago_id = p.id)
  and (upper(coalesce(p.tipo_pago, '')) = 'SIN_FC_ESPERA'
       or p.forma_carga_xubio = 'ORDEN_PAGO'
       or (upper(coalesce(p.tipo_pago, '')) = 'SIN_FACTURA' and p.hoja_id is null and p.proveedor_id is not null));

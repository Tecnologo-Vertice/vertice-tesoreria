-- 0044 · Cierre del día (VBI+ cierreDelDia, tarea de las 7 h) · 02/12/2026
--
--   El Apps Script, cada día hábil a las 7, toma las facturas no pagadas con fecha de pago vencida, les pone hoy como fecha de
--   pago programada (anotando quién y cuándo: "Cierre del día: no pagada al dd/mm") y manda un mail al controller con:
--     · cuántas facturas pasan a hoy y por cuánto, por empresa;
--     · las proyecciones de la última semana que siguen sin factura ni pago (el Flujo las corre a hoy).
--   El vencimiento de la factura no se toca.
--
--   En la app lo vencido ya se proyecta en el día hábil de hoy al calcular el Flujo (flujo_lineas_entre, 0028 y 0043): no hace falta
--   mover fechas. Lo que faltaba es el REGISTRO del cierre y el mail. Esta migración agrega:
--     1. cierres_dia: una fila por empresa y día con las facturas que pasaron a hoy (detalle) y las proyecciones de la semana.
--     2. cierre_del_dia(organizacion, simular): arma el cierre, lo guarda (salvo simulación) y lo devuelve para el mail.
--        Solo días hábiles (salvo simulación). Re-ejecutable en el día: reemplaza la fila de ese día.
--     3. procesos_log acepta el proceso CIERRE_DIA.
--   El mail lo arma y lo manda la función de Netlify cierre-dia (7 h de Buenos Aires, en seco por defecto).
--
-- Datos: no cambia facturas ni el Flujo. Re-ejecutable. Permisos (0021): la función, solo para el servidor.

-- ================================================================ 1. Registro

create table if not exists cierres_dia (
  id               uuid primary key default gen_random_uuid(),
  organizacion_id  uuid not null references organizaciones,
  empresa_id       text not null references empresas,
  fecha            date not null,
  facturas         integer not null default 0,
  importe          numeric(16,2) not null default 0,
  detalle          jsonb not null default '[]'::jsonb,   -- [{factura_id, proveedor, comprobante, fecha_original, saldo}]
  proyecciones     jsonb not null default '[]'::jsonb,   -- [{proyeccion_id, fila, concepto, fecha, importe}]
  creado_en        timestamptz not null default now(),
  unique (empresa_id, fecha)
);
create index if not exists cierres_dia_org_fecha on cierres_dia (organizacion_id, fecha);
alter table cierres_dia enable row level security;
drop policy if exists leer_cierres_dia on cierres_dia;
create policy leer_cierres_dia on cierres_dia for select to authenticated using (empresa_id in (select empresas_visibles()));
revoke all on cierres_dia from anon;
grant select on cierres_dia to authenticated;
grant all on cierres_dia to service_role;

-- ================================================================ 2. Cierre

create or replace function cierre_del_dia(p_organizacion uuid, p_simular boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_hoy date := hoy_ar();
  v_habil date := dia_habil_desde(hoy_ar());
  v_res jsonb := '[]'::jsonb;
  e record;
  v_det jsonb; v_proy jsonb; v_n integer; v_imp numeric;
begin
  if p_organizacion is null then raise exception 'Falta la organización'; end if;
  if not coalesce(p_simular, false) and not es_dia_habil(v_hoy) then
    return jsonb_build_object('fecha', v_hoy, 'saltado', 'no hábil', 'simulado', false, 'empresas', '[]'::jsonb);
  end if;

  for e in select id, nombre from empresas where organizacion_id = p_organizacion order by nombre loop
    -- Facturas no pagadas con fecha vencida: el Flujo las pone hoy (vencido = true). Una fila por factura, con el saldo que queda.
    select count(*), coalesce(sum(x.saldo), 0),
           coalesce(jsonb_agg(jsonb_build_object('factura_id', x.origen_id, 'proveedor', x.contraparte, 'comprobante', x.concepto,
                                                 'fecha_original', x.fecha_calculada, 'saldo', x.saldo) order by x.fecha_calculada, x.contraparte), '[]'::jsonb)
      into v_n, v_imp, v_det
    from (
      select l.origen_id, min(l.contraparte) as contraparte, min(l.concepto) as concepto, min(l.fecha_calculada) as fecha_calculada,
             round(sum(-l.importe), 2) as saldo
      from flujo_lineas_entre(v_hoy, v_habil, null, false) l
      where l.empresa_id = e.id and l.origen_tipo = 'FACTURA' and l.naturaleza = 'PROYECTADO' and l.vencido
      group by l.origen_id
    ) x;

    -- Proyecciones activas con fecha en los últimos 7 días (antes de hoy): siguen sin factura ni pago y el Flujo las corre a hoy.
    select coalesce(jsonb_agg(jsonb_build_object('proyeccion_id', p.id, 'fila', ff.etiqueta, 'concepto', p.concepto,
                                                 'fecha', o.fecha, 'importe', o.importe) order by o.fecha, ff.etiqueta), '[]'::jsonb)
      into v_proy
    from proyecciones p
    left join flujo_filas ff on ff.id = p.fila_id
    cross join lateral proyeccion_ocurrencias(p, v_hoy - 7, v_hoy - 1) o
    where p.empresa_id = e.id and p.estado = 'ACTIVA';

    if v_n = 0 and jsonb_array_length(v_proy) = 0 then continue; end if;

    if not coalesce(p_simular, false) then
      insert into cierres_dia (organizacion_id, empresa_id, fecha, facturas, importe, detalle, proyecciones)
      values (p_organizacion, e.id, v_hoy, v_n, v_imp, v_det, v_proy)
      on conflict (empresa_id, fecha) do update
        set facturas = excluded.facturas, importe = excluded.importe, detalle = excluded.detalle,
            proyecciones = excluded.proyecciones, creado_en = now();
    end if;

    v_res := v_res || jsonb_build_object('empresa_id', e.id, 'empresa', e.nombre, 'facturas', v_n, 'importe', v_imp,
                                         'detalle', v_det, 'proyecciones', v_proy);
  end loop;

  return jsonb_build_object('fecha', v_hoy, 'pasan_a', v_habil, 'simulado', coalesce(p_simular, false), 'empresas', v_res);
end $$;
revoke execute on function cierre_del_dia(uuid, boolean) from public, anon, authenticated;
grant execute on function cierre_del_dia(uuid, boolean) to service_role;

-- ================================================================ 3. procesos_log acepta CIERRE_DIA

alter table procesos_log drop constraint if exists procesos_log_proceso_check;
alter table procesos_log add constraint procesos_log_proceso_check check (proceso in ('ROBOT_ECHEQS', 'ROBOT_DEBITOS', 'XUBIO_PAGOS',
  'XUBIO_ASIENTOS', 'XUBIO_ANULACIONES', 'IMPORTAR_EXTRACTO', 'CONTROL_DIARIO', 'LECTURA_XUBIO', 'CARTERO_GMAIL', 'CARTERO_DRIVE', 'CIERRE_DIA'));

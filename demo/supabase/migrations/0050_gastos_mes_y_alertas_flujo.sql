-- 0050 · Gastos del mes: control ±1 % en pantalla + alertas del Flujo (VBI+ verificarAlertasFlujo) · 14/12/2026
--
--   A) Gastos del mes. VBI+ (gastosMesPreparar_) cruza cada renglón de la planilla GASTOS con las facturas que el Flujo proyecta
--      con una tolerancia de ±1 % (o $1: gmCerca_) y anota en "Gastos Mes Control" qué filas y meses manda la planilla.
--      La base ya cargaba la planilla (cargar_gastos_mes) pero no guardaba contra qué importe de factura comparó. Esta migración:
--        1. gastos_mes.importe_factura: el saldo de la factura con la que cruzó el renglón (se llena al cargar).
--        2. cargar_gastos_mes: igual que la de 0048 (mismos permisos: ADMINISTRACION, CONTROLLER, ADMIN) y guarda importe_factura.
--        3. gastos_mes_control_vista: una fila por renglón con la diferencia contra la factura y si cuadra (±1 %).
--           Estados: CUADRA, DIFERENCIA (cruzó por número pero el importe se pasa de ±1 %), SIN_DATO (carga anterior a 0050),
--           SIN_FACTURA (queda pendiente de factura en el Flujo), SALTEADA (vencida, se toma como ya pagada).
--   B) Alertas del Flujo. VBI+ corre cada hora (lunes a viernes, 9 a 19 h) y manda un mail al controller si:
--        · el control del Flujo da F (diferencia real entre bancos y caja acumulada) en los últimos 10 días hábiles;
--        · falta el extracto de un día de hace 2 días hábiles o más;
--        · hay cuentas con el extracto atrasado (último importado hace más de 2 días hábiles y no más de 30 días);
--        · el Flujo recibió un aviso de VBI+ y no se actualizó en 30 minutos (en la app el Flujo se calcula en el momento: no aplica).
--      No repite el mismo mail dentro del día. Acá:
--        3. alertas_flujo(organizacion): las alertas vigentes (lectura; la pantalla y la función de Netlify la usan).
--        4. alertas_flujo_avisos: qué se avisó por última vez en cada organización (para no mandar lo mismo cada hora).
--        5. procesos_log acepta ALERTAS_FLUJO.
--
-- Datos: no cambia facturas ni el Flujo. Re-ejecutable. Permisos (0021): revoke a public y anon en todo lo nuevo.

-- ================================================================ 1. Importe de la factura con que cruzó el renglón

alter table gastos_mes add column if not exists importe_factura numeric(16,2);
comment on column gastos_mes.importe_factura is 'Saldo de la factura con la que cruzó el renglón al cargar la planilla (0050). Null si no cruzó o si se cargó antes de 0050.';

-- ================================================================ 2. cargar_gastos_mes: igual que 0048 y guarda importe_factura

CREATE OR REPLACE FUNCTION public.cargar_gastos_mes(p_unidad uuid, p_anio integer, p_mes integer, p_archivo text, p_lineas jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  u usuarios; un unidades; v_hoy date := hoy_ar();  -- (0043) lo vencido va al día hábil de hoy (antes, mañana), como VBI+ v162
  v_pami date; v_ult date; v_mes_txt text; v_fin_mes date;
  g gastos_mes; fl record; v_t date; v_fecha date; v_con integer := 0; v_pend integer := 0; v_salt integer := 0; v_total integer;
  v_fila uuid; v_etiq text; v_prev flujo_ajustes; v_nf text;
  meses text[] := array['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  if p_mes not between 1 and 12 or p_anio not between 2000 and 2100 then raise exception 'El mes o el año de la planilla no es válido'; end if;
  select * into un from unidades where id = p_unidad;
  if un.id is null then raise exception 'La unidad no existe'; end if;
  perform exigir_empresa(un.empresa_id);
  if jsonb_typeof(p_lineas) <> 'array' then raise exception 'Las líneas tienen que ser una lista'; end if;
  if jsonb_array_length(p_lineas) > 2000 then raise exception 'Son demasiadas líneas (máximo 2000)'; end if;
  v_mes_txt := lpad(p_mes::text, 2, '0') || '/' || p_anio;
  v_fin_mes := (make_date(p_anio, p_mes, 1) + interval '1 month - 1 day')::date;

  -- Lo de una carga anterior se deshace: las fechas que puso la planilla, lo pendiente de factura y el control.
  update flujo_ajustes set reemplazado_en = now()
  where origen_tipo = 'FACTURA' and reemplazado_en is null and motivo like 'Planilla GASTOS%'
    and origen_id in (select factura_id from gastos_mes where unidad_id = p_unidad and factura_id is not null);
  update proyecciones set estado = 'CANCELADA', cancelado_por = u.email, cancelado_en = now(),
         nota = concat_ws(' · ', nota, 'Reemplazada por una carga nueva de la planilla')
  where unidad_id = p_unidad and origen = 'PLANILLA_GASTOS' and estado = 'ACTIVA';
  delete from gastos_mes where unidad_id = p_unidad;
  delete from gastos_mes_control where unidad_id = p_unidad;

  insert into gastos_mes (empresa_id, unidad_id, anio, mes, archivo, orden, hoja, nombre, cuit, factura, factura_clave, importe, fecha, pami, fila, cargado_por)
  select un.empresa_id, p_unidad, p_anio, p_mes, p_archivo, x.n, x.e->>'hoja', btrim(x.e->>'nombre'), x.e->>'cuit', x.e->>'factura',
         clave_factura_texto(x.e->>'factura'), round((x.e->>'importe')::numeric, 2), nullif(x.e->>'fecha', '')::date,
         coalesce((x.e->>'pami')::boolean, false), nullif(btrim(coalesce(x.e->>'fila', '')), ''), u.email
  from jsonb_array_elements(p_lineas) with ordinality as x(e, n)
  where coalesce((x.e->>'importe')::numeric, 0) <> 0 and btrim(coalesce(x.e->>'nombre', '')) <> '';
  select count(*) into v_total from gastos_mes where unidad_id = p_unidad;

  -- Fecha de PAMI: el primer cobro de Consultorios proyectado del mes; si no hay, el último día hábil del mes.
  select min(l.fecha) into v_pami
  from flujo_lineas_entre(v_hoy, v_fin_mes, p_unidad, false) l
  join flujo_filas ff on ff.id = l.fila_id
  where l.fecha >= v_hoy and to_char(l.fecha, 'MM/YYYY') = v_mes_txt
    and texto_banco(concat_ws(' ', ff.etiqueta, ff.cuenta_contable, ff.apertura)) like '%DEUDORES POR VENTAS%'
    and texto_banco(concat_ws(' ', ff.etiqueta, ff.cuenta_contable, ff.apertura)) like '%CONSULTORIO%';
  if v_pami is null then
    v_ult := dia_habil_anterior(v_fin_mes + 1);
    v_pami := case when to_char(v_ult, 'MM/YYYY') = v_mes_txt and v_ult >= v_hoy then v_ult else dia_habil_desde(v_hoy) end;
  end if;

  -- Cruce con las facturas que el Flujo proyecta: mismo número y (mismo proveedor o importe cercano), o mismo proveedor e importe cercano.
  for fl in
    select x.origen_id, x.ocurrencia, abs(x.importe) as importe, x.contraparte, x.fila_id, f.punto_venta, f.numero
    from flujo_lineas_entre(v_hoy, v_hoy + 180, p_unidad, false) x
    join facturas f on f.id = x.origen_id
    where x.origen_tipo = 'FACTURA' and x.naturaleza = 'PROYECTADO'
    order by x.fecha, x.origen_id, x.ocurrencia
  loop
    v_nf := fl.punto_venta::bigint::text || '-' || fl.numero::bigint::text;
    g := null;
    select * into g from gastos_mes m
    where m.unidad_id = p_unidad and not m.usada
      and ((m.factura_clave <> '' and m.factura_clave = v_nf and (mismo_proveedor_texto(m.nombre, fl.contraparte) or importes_cercanos(m.importe, fl.importe)))
           or (mismo_proveedor_texto(m.nombre, fl.contraparte) and importes_cercanos(m.importe, fl.importe)))
    order by m.orden limit 1;
    if g.id is null then continue; end if;
    -- Fecha de pago de la planilla: PAMI o la que dice; lo vencido pasa a hoy (0043); siempre un día hábil.
    v_t := case when g.pami then v_pami else g.fecha end;
    v_fecha := case when v_t is null then null else dia_habil_desde(case when v_t < v_hoy then v_hoy else v_t end) end;
    update gastos_mes set usada = true, factura_id = fl.origen_id, resultado = 'CON_FACTURA', fecha_flujo = v_fecha, importe_factura = fl.importe where id = g.id;  -- (0050) importe_factura
    if v_fecha is not null then
      v_prev := null;
      select * into v_prev from flujo_ajustes where origen_tipo = 'FACTURA' and origen_id = fl.origen_id and ocurrencia = fl.ocurrencia
        and reemplazado_en is null for update;
      if v_prev.id is not null then update flujo_ajustes set reemplazado_en = now() where id = v_prev.id; end if;
      insert into flujo_ajustes (empresa_id, origen_tipo, origen_id, ocurrencia, fecha_nueva, importe_nuevo, eliminada, motivo, creado_por)
      values (un.empresa_id, 'FACTURA', fl.origen_id, fl.ocurrencia, v_fecha, v_prev.importe_nuevo, false,
              'Planilla GASTOS ' || meses[p_mes] || coalesce(' · ' || p_archivo, ''), u.email);
    end if;
    select etiqueta into v_etiq from flujo_filas where id = fl.fila_id;
    insert into gastos_mes_control (unidad_id, empresa_id, fila_norm, fila, mes, archivo)
    select distinct p_unidad, un.empresa_id, texto_banco(k.fila), k.fila, k.mes, p_archivo
    from (select e.fila, m.mes from unnest(array[g.fila, v_etiq]) as e(fila)
          cross join unnest(array[v_mes_txt, case when v_fecha is not null then to_char(v_fecha, 'MM/YYYY') end]) as m(mes)) k
    where k.fila is not null and k.mes is not null and texto_banco(k.fila) <> 'SIN CUENTA ASIGNADA' and btrim(k.fila) <> ''
    on conflict do nothing;
    v_con := v_con + 1;
  end loop;

  -- Los renglones que no tienen factura: pendientes de factura, salvo los ya vencidos (se toman como pagados).
  for g in select * from gastos_mes where unidad_id = p_unidad and not usada order by orden loop
    v_t := case when g.pami then v_pami else g.fecha end;
    if v_t is null or (not g.pami and g.fecha < v_hoy) then
      update gastos_mes set resultado = 'SALTEADA' where id = g.id;
      v_salt := v_salt + 1;
      continue;
    end if;
    v_fecha := dia_habil_desde(case when v_t < v_hoy then v_hoy else v_t end);
    v_fila := null;
    if g.fila is not null then
      select id into v_fila from flujo_filas where unidad_id = p_unidad and activa and tipo in ('CUENTA', 'APERTURA')
        and texto_banco(etiqueta) = texto_banco(g.fila) order by orden, id limit 1;
    end if;
    v_fila := coalesce(v_fila, fila_especial(p_unidad, 'SIN_CLASIFICAR'));
    insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, importe, fecha_inicio, recurrencia, origen, nota, creado_por)
    values (un.empresa_id, p_unidad, v_fila, g.nombre || ' · GASTOS ' || coalesce(nullif(btrim(g.factura), ''), g.hoja, ''), -g.importe, v_fecha, 'UNICA',
            'PLANILLA_GASTOS', 'Planilla GASTOS ' || meses[p_mes] || ' (sin factura cargada)' || coalesce(' · ' || p_archivo, ''), u.email);
    update gastos_mes set resultado = 'PENDIENTE', fecha_flujo = v_fecha where id = g.id;
    insert into gastos_mes_control (unidad_id, empresa_id, fila_norm, fila, mes, archivo)
    select distinct p_unidad, un.empresa_id, texto_banco(g.fila), g.fila, m.mes, p_archivo
    from unnest(array[v_mes_txt, to_char(v_fecha, 'MM/YYYY')]) as m(mes)
    where g.fila is not null and texto_banco(g.fila) <> 'SIN CUENTA ASIGNADA'
    on conflict do nothing;
    v_pend := v_pend + 1;
  end loop;

  perform registrar_auditoria(u, 'GASTOS_MES', 'UNIDAD', p_unidad::text,
    meses[p_mes] || ' ' || p_anio || coalesce(' · ' || p_archivo, '') || ' · ' || v_total || ' renglones · ' || v_con || ' con factura · '
    || v_pend || ' pendientes · ' || v_salt || ' salteados');
  return jsonb_build_object('lineas', v_total, 'con_factura', v_con, 'pendientes', v_pend, 'salteadas', v_salt);
end $function$;
revoke execute on function cargar_gastos_mes(uuid,integer,integer,text,jsonb) from public, anon;
grant execute on function cargar_gastos_mes(uuid,integer,integer,text,jsonb) to authenticated, service_role;

-- ================================================================ 3. Control ±1 % de la planilla GASTOS (vista)

-- Una fila por renglón de la planilla cargada. Cruza con la factura por número y proveedor o por proveedor e importe, y acepta
-- hasta ±1 % (o $1) de diferencia (importes_cercanos, la misma regla que gmCerca_ del Apps Script). Lee como la persona (RLS).
create or replace view gastos_mes_control_vista with (security_invoker = true) as
select g.id, g.empresa_id, g.unidad_id, un.nombre as unidad, g.anio, g.mes, g.archivo, g.orden, g.hoja, g.nombre, g.cuit, g.factura,
       g.importe, g.fecha, g.pami, g.fila, g.resultado, g.fecha_flujo, g.factura_id,
       case when f.id is not null then f.punto_venta::bigint::text || '-' || f.numero::bigint::text end as factura_numero,
       pr.nombre as factura_proveedor, g.importe_factura,
       case when g.resultado = 'CON_FACTURA' and g.importe_factura is not null then round(g.importe - g.importe_factura, 2) end as diferencia,
       case when g.resultado = 'CON_FACTURA' and g.importe_factura is not null and g.importe_factura <> 0
            then round((g.importe - g.importe_factura) / abs(g.importe_factura) * 100, 2) end as diferencia_pct,
       case when g.resultado = 'CON_FACTURA' and g.importe_factura is not null then importes_cercanos(g.importe, g.importe_factura) end as cuadra,
       case g.resultado
         when 'CON_FACTURA' then case when g.importe_factura is null then 'SIN_DATO'
                                      when importes_cercanos(g.importe, g.importe_factura) then 'CUADRA' else 'DIFERENCIA' end
         when 'PENDIENTE' then 'SIN_FACTURA'
         else 'SALTEADA' end as estado,
       g.cargado_por, g.cargado_en
from gastos_mes g
join unidades un on un.id = g.unidad_id
left join facturas f on f.id = g.factura_id
left join proveedores pr on pr.id = f.proveedor_id;
revoke all on gastos_mes_control_vista from public, anon, authenticated;
grant select on gastos_mes_control_vista to authenticated;
grant all on gastos_mes_control_vista to service_role;

-- ================================================================ 4. Alertas del Flujo (verificarAlertasFlujo)

-- Qué se avisó por última vez en cada organización: si las alertas vigentes son las mismas del último aviso del día, no se repite el mail.
create table if not exists alertas_flujo_avisos (
  organizacion_id  uuid primary key references organizaciones,
  fecha            date not null,
  huella           text not null,
  cantidad         integer not null default 0,
  claves           text[] not null default '{}',
  avisado_en       timestamptz not null default now()
);
alter table alertas_flujo_avisos enable row level security;
revoke all on alertas_flujo_avisos from public, anon, authenticated;
grant all on alertas_flujo_avisos to service_role;

-- Alertas vigentes. Lectura: la persona ve solo las de las empresas que ve (RLS); el servidor ve todas las de la organización.
--   FLUJO_F            control del Flujo en F (bancos contra caja acumulada), últimos 10 días hábiles sin contar hoy.
--   SIN_EXTRACTO       día hábil (entre hace 10 y hace 2 días hábiles) posterior al último extracto de una cuenta en uso.
--   EXTRACTO_ATRASADO  cuenta en uso (último extracto de los últimos 30 días) con el último extracto de hace más de 2 días hábiles.
-- "Cuenta en uso": activa, requiere extracto y con algún extracto o movimiento (no saldo manual) en los últimos 30 días.
-- No hace falta el aviso "el Flujo no se actualizó en 30 minutos" de VBI+: acá el Flujo se calcula al momento.
create or replace function alertas_flujo(p_organizacion uuid default null)
returns table (empresa_id text, unidad_id uuid, tipo text, clave text, fecha date, sujeto text, detalle text, importe numeric, gravedad integer)
language plpgsql stable set search_path = public as $$
declare v_hoy date := hoy_ar(); v_desde date; v_limite date; i integer;
begin
  v_desde := v_hoy; v_limite := v_hoy;
  for i in 1..10 loop v_desde := dia_habil_anterior(v_desde); end loop;
  for i in 1..2 loop v_limite := dia_habil_anterior(v_limite); end loop;
  return query
  with ev as (
    select c.id as cuenta_id, c.empresa_id, c.unidad_id, c.nombre,
           greatest(
             (select max(s.fecha) from saldos_bancarios s where s.cuenta_origen_id = c.id and s.origen <> 'MANUAL'),
             (select max(m.fecha) from movimientos_bancarios m where m.cuenta_origen_id = c.id)) as ultimo
    from cuentas_origen c
    join empresas e on e.id = c.empresa_id and e.organizacion_id = coalesce(p_organizacion, e.organizacion_id)
    where c.activa and c.requiere_extracto
  ), en_uso as (
    select * from ev where ev.ultimo is not null and ev.ultimo >= v_hoy - 30
  )
  -- Control del Flujo en F
  select fc.empresa_id, fc.unidad_id, 'FLUJO_F'::text, 'FLUJO_F|' || fc.unidad_id || '|' || fc.fecha, fc.fecha, fc.unidad::text,
         ('Diferencia real de $ ' || to_char(fc.diferencia, 'FM999G999G999G990D00') || ' entre bancos y caja acumulada')::text, fc.diferencia, 1
  from flujo_control_entre(v_desde, v_hoy - 1) fc
  join empresas e on e.id = fc.empresa_id and e.organizacion_id = coalesce(p_organizacion, e.organizacion_id)
  where fc.estado = 'F'
  union all
  -- Falta el extracto de un día (por unidad y día, con las cuentas que faltan)
  select u.empresa_id, u.unidad_id, 'SIN_EXTRACTO', 'SIN_EXTRACTO|' || coalesce(u.unidad_id::text, u.empresa_id) || '|' || d.dia,
         d.dia, coalesce(un.nombre, u.empresa_id)::text, 'Falta el extracto de ' || string_agg(u.nombre, ', ' order by u.nombre), null::numeric, 1
  from en_uso u
  cross join lateral (select g::date as dia from generate_series(v_desde, v_limite, interval '1 day') g) d
  left join unidades un on un.id = u.unidad_id
  where es_dia_habil(d.dia) and d.dia > u.ultimo
  group by u.empresa_id, u.unidad_id, un.nombre, d.dia
  union all
  -- Extracto atrasado por cuenta
  select u.empresa_id, u.unidad_id, 'EXTRACTO_ATRASADO', 'EXTRACTO_ATRASADO|' || u.cuenta_id || '|' || u.ultimo, u.ultimo,
         (u.empresa_id || ' · ' || u.nombre)::text, 'Último extracto importado: ' || to_char(u.ultimo, 'DD/MM'), null::numeric, 2
  from en_uso u
  where u.ultimo < v_limite;
end $$;
revoke execute on function alertas_flujo(uuid) from public, anon;
grant execute on function alertas_flujo(uuid) to authenticated, service_role;

-- ================================================================ 5. procesos_log acepta ALERTAS_FLUJO

alter table procesos_log drop constraint if exists procesos_log_proceso_check;
alter table procesos_log add constraint procesos_log_proceso_check check (proceso in ('ROBOT_ECHEQS', 'ROBOT_DEBITOS', 'XUBIO_PAGOS',
  'XUBIO_ASIENTOS', 'XUBIO_ANULACIONES', 'IMPORTAR_EXTRACTO', 'CONTROL_DIARIO', 'LECTURA_XUBIO', 'CARTERO_GMAIL', 'CARTERO_DRIVE', 'CIERRE_DIA', 'ALERTAS_FLUJO'));

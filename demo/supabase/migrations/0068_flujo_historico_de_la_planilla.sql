-- 0068 · Historial del Flujo traído de la planilla oficial.
--
-- Decisión: el pasado del Flujo de la app tiene que ser IGUAL a la planilla que usa el controller. Se trae celda por celda
-- (unidad, fila, día → importe, con el signo de la app: egreso negativo) a la tabla flujo_historico y, para los días con historial
-- de una unidad (fecha <= unidades.flujo_historico_hasta), el Flujo muestra eso y NO lo que calcula. Sin historial (columna nula)
-- la unidad queda exactamente como antes.
--
-- Cómo está hecho: NO se copia el cálculo del Flujo. La función vigente flujo_lineas_entre pasa a llamarse
-- flujo_lineas_calculadas y flujo_lineas_entre (misma firma, mismo retorno, mismos permisos, sin SECURITY DEFINER) es una
-- envoltura: lo calculado menos los días con historial, más las celdas del historial (REAL, origen 'HISTORICO', no editables).
--
-- ORDEN CON LA 0064 / 0065 (leer antes de redefinir el Flujo):
--   · La 0068 funciona sobre la 0064 (lo aplicado hoy) y también sobre la 0065.
--   · Todo lo que haga "create or replace function flujo_lineas_entre" DESPUÉS de la 0068 pisa la envoltura (el historial deja de
--     verse, sin error). Para volver a envolver:   select envolver_flujo_historico();
--     Esa función toma lo que haya quedado en flujo_lineas_entre como el cálculo nuevo, lo copia en flujo_lineas_calculadas
--     (reemplaza el anterior), arma otra vez la envoltura y apunta la vista flujo_lineas a ella. Se puede llamar las veces que sea.
--   · La vista facturas_fuera_del_flujo (0042) queda mirando el cálculo, a propósito: avisa lo que el cálculo no proyecta.
--   · La 0065 del repositorio ya la llama al final, así que aplicarla después de la 0068 no necesita nada más.
--   · Las migraciones nuevas que cambien el Flujo tienen que terminar con esa misma llamada.
--
-- Datos: ninguno (las celdas se cargan con cargar_flujo_historico). Se puede correr dos veces.

-- ================================================================ [1] Tabla y columna

alter table unidades add column if not exists flujo_historico_hasta date;

create table if not exists flujo_historico (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  text not null references empresas,
  unidad_id   uuid not null references unidades on delete cascade,
  -- restrict: borrar una fila con historial se llevaría sus importes sin avisar (el corte seguiría puesto y lo calculado no vuelve).
  fila_id     uuid not null references flujo_filas on delete restrict,
  fecha       date not null,
  importe     numeric(16,2) not null,
  origen      text not null default 'PLANILLA',
  cargado_por text not null,
  cargado_en  timestamptz not null default now(),
  unique (fila_id, fecha)
);
create index if not exists flujo_historico_unidad_fecha on flujo_historico (unidad_id, fecha);

-- Solo lectura para las personas (de sus empresas); se escribe con las funciones de abajo.
alter table flujo_historico enable row level security;
drop policy if exists leer_flujo_historico on flujo_historico;
create policy leer_flujo_historico on flujo_historico for select to authenticated using (empresa_id in (select empresas_visibles()));
revoke all on flujo_historico from public, anon, authenticated;
grant select on flujo_historico to authenticated;
grant all on flujo_historico to service_role;
-- Como las demás tablas con empresa: nadie escribe una fila de una empresa que no es la suya.
drop trigger if exists trg_aislar_flujo_historico on flujo_historico;
create trigger trg_aislar_flujo_historico before insert or update or delete on flujo_historico for each row execute function aislar_por_empresa();

-- ================================================================ [2] La envoltura del Flujo

create or replace function envolver_flujo_historico()
returns void language plpgsql set search_path = public as $env$
declare v_cuerpo text; v_def text;
begin
  select prosrc into v_cuerpo from pg_proc where oid = to_regprocedure('public.flujo_lineas_entre(date,date,uuid,boolean)');
  -- Si lo vigente es un cálculo (no la envoltura), pasa a ser flujo_lineas_calculadas.
  if v_cuerpo is not null and position('flujo_lineas_calculadas(' in v_cuerpo) = 0 then
    if to_regprocedure('public.flujo_lineas_calculadas(date,date,uuid,boolean)') is null then
      -- La primera vez: se le cambia el nombre.
      alter function public.flujo_lineas_entre(date, date, uuid, boolean) rename to flujo_lineas_calculadas;
    else
      -- Ya había una (una migración posterior redefinió el Flujo): se copia la nueva encima, sin borrar (hay vistas que la usan).
      v_def := pg_get_functiondef('public.flujo_lineas_entre(date,date,uuid,boolean)'::regprocedure);
      if position('FUNCTION public.flujo_lineas_entre(' in v_def) = 0 then raise exception 'No se pudo copiar el cálculo del Flujo'; end if;
      execute replace(v_def, 'FUNCTION public.flujo_lineas_entre(', 'FUNCTION public.flujo_lineas_calculadas(');
    end if;
  end if;
  if to_regprocedure('public.flujo_lineas_calculadas(date,date,uuid,boolean)') is null then
    raise exception 'No está el cálculo del Flujo para envolver';
  end if;

  execute $crear$
    create or replace function public.flujo_lineas_entre(p_desde date default null, p_hasta date default null, p_unidad uuid default null,
                                                         p_solo_real boolean default false)
    returns table (empresa_id text, unidad_id uuid, fila_id uuid, fila text, seccion text, mueve_caja boolean,
                   origen_tipo text, origen_id uuid, ocurrencia text, naturaleza text, fecha date, fecha_calculada date,
                   importe numeric, contraparte text, concepto text, vencido boolean, ajustada boolean, editable boolean,
                   cuenta_origen_id uuid, afecta_bancos boolean)
    language sql stable as $f$
      -- Lo calculado, menos los días que la unidad tiene traídos de la planilla
      select l.* from flujo_lineas_calculadas(p_desde, p_hasta, p_unidad, p_solo_real) l
      where not exists (select 1 from unidades u where u.id = l.unidad_id and l.fecha <= u.flujo_historico_hasta)
      union all
      -- El historial de la planilla (ya pasó: cuenta como real y no se edita)
      select h.empresa_id, h.unidad_id, h.fila_id, ff.etiqueta, ff.seccion, ff.mueve_caja,
             'HISTORICO'::text, h.id, 'HISTORICO'::text, 'REAL'::text, h.fecha, h.fecha,
             h.importe::numeric, ff.etiqueta, 'Historial de la planilla'::text, false, false, false,
             null::uuid, ff.mueve_caja
      from flujo_historico h
      join unidades u on u.id = h.unidad_id
      join flujo_filas ff on ff.id = h.fila_id
      where h.fecha <= u.flujo_historico_hasta
        and (p_unidad is null or h.unidad_id = p_unidad)
        and (p_desde is null or h.fecha >= p_desde) and (p_hasta is null or h.fecha <= p_hasta)
    $f$
  $crear$;

  revoke execute on function public.flujo_lineas_calculadas(date, date, uuid, boolean) from public, anon;
  grant execute on function public.flujo_lineas_calculadas(date, date, uuid, boolean) to authenticated, service_role;
  revoke execute on function public.flujo_lineas_entre(date, date, uuid, boolean) from public, anon;
  grant execute on function public.flujo_lineas_entre(date, date, uuid, boolean) to authenticated, service_role;

  -- La vista quedó atada a la función que se renombró: se la apunta a la envoltura (mismas columnas y permisos).
  execute 'create or replace view public.flujo_lineas with (security_invoker = true) as
           select * from public.flujo_lineas_entre(null, null, null, false)';
end $env$;
-- Solo la usan las migraciones (quien es dueño de las funciones).
revoke execute on function envolver_flujo_historico() from public, anon, authenticated, service_role;

select envolver_flujo_historico();

-- ================================================================ [3] Carga y borrado del historial

-- Reemplaza TODO el historial de una unidad por p_celdas: [{fila_id, fecha, importe}], importe con el signo de la app.
create or replace function cargar_flujo_historico(p_unidad uuid, p_hasta date, p_celdas jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare u usuarios; un unidades; v_n integer;
begin
  u := exigir_rol('ADMIN');
  select * into un from unidades where id = p_unidad for update;
  if un.id is null then raise exception 'La unidad no existe'; end if;
  perform exigir_empresa(un.empresa_id);
  if p_hasta is null then raise exception 'Falta hasta qué día llega el historial'; end if;
  -- Hoy no entra: el cálculo trae a hoy lo vencido y lo del día, y con el corte en hoy desaparecería del Flujo.
  if p_hasta >= hoy_ar() then raise exception 'El historial es lo que ya pasó: llega como mucho hasta ayer'; end if;
  if p_celdas is null or jsonb_typeof(p_celdas) <> 'array' or jsonb_array_length(p_celdas) = 0 then
    raise exception 'No hay celdas para cargar (para sacar el historial usá borrar_flujo_historico)';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_celdas) as c(fila_id uuid, fecha date, importe numeric)
             where c.fila_id is null or c.fecha is null or c.importe is null) then
    raise exception 'Hay celdas sin fila, fecha o importe';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_celdas) as c(fila_id uuid, fecha date)
             where not exists (select 1 from flujo_filas f where f.id = c.fila_id and f.unidad_id = p_unidad and f.tipo <> 'SECCION' and f.activa)) then
    raise exception 'Hay celdas en filas que no son de esta unidad, que están dadas de baja o que son un título de sección';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_celdas) as c(fecha date) where c.fecha > p_hasta) then
    raise exception 'Hay celdas posteriores a la fecha hasta la que llega el historial';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_celdas) as c(fila_id uuid, fecha date) group by c.fila_id, c.fecha having count(*) > 1) then
    raise exception 'Hay celdas repetidas (misma fila y mismo día)';
  end if;

  delete from flujo_historico where unidad_id = p_unidad;
  insert into flujo_historico (empresa_id, unidad_id, fila_id, fecha, importe, cargado_por)
  select un.empresa_id, p_unidad, c.fila_id, c.fecha, round(c.importe, 2), u.nombre
  from jsonb_to_recordset(p_celdas) as c(fila_id uuid, fecha date, importe numeric)
  where round(c.importe, 2) <> 0;
  get diagnostics v_n = row_count;
  update unidades set flujo_historico_hasta = p_hasta where id = p_unidad;

  perform registrar_auditoria(u, 'FLUJO_HISTORICO_CARGADO', 'UNIDAD', p_unidad::text,
    un.nombre || ' · ' || v_n || ' celdas de la planilla hasta el ' || to_char(p_hasta, 'DD/MM/YYYY'));
  return jsonb_build_object('celdas', v_n, 'hasta', p_hasta);
end $$;
revoke execute on function cargar_flujo_historico(uuid, date, jsonb) from public, anon;
grant execute on function cargar_flujo_historico(uuid, date, jsonb) to authenticated, service_role;

-- Vuelve atrás: la unidad queda otra vez con lo que calcula el sistema.
create or replace function borrar_flujo_historico(p_unidad uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare u usuarios; un unidades; v_n integer;
begin
  u := exigir_rol('ADMIN');
  select * into un from unidades where id = p_unidad for update;
  if un.id is null then raise exception 'La unidad no existe'; end if;
  perform exigir_empresa(un.empresa_id);
  delete from flujo_historico where unidad_id = p_unidad;
  get diagnostics v_n = row_count;
  update unidades set flujo_historico_hasta = null where id = p_unidad;
  perform registrar_auditoria(u, 'FLUJO_HISTORICO_BORRADO', 'UNIDAD', p_unidad::text, un.nombre || ' · ' || v_n || ' celdas borradas');
  return v_n;
end $$;
revoke execute on function borrar_flujo_historico(uuid) from public, anon;
grant execute on function borrar_flujo_historico(uuid) to authenticated, service_role;

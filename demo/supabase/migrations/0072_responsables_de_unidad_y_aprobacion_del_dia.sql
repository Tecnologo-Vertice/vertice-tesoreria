-- 0072 · Responsables de unidad: ven solo el Flujo de sus unidades y aprueban los egresos del día.
--
-- Rol nuevo RESPONSABLE_UNIDAD. Qué unidades ve cada persona: usuarios_unidades (la carga un administrador por SQL).
-- Para este rol, SIN filas ahí no ve ninguna unidad (un alta a medias no abre nada). Los demás roles, sin filas, como siempre.
--
-- ALCANCE REAL, sin prometer de más:
--   · Unidad: la restricción por unidad vale en unidades_visibles(), flujo_rango y flujo_control_rango (lo que pide la grilla),
--     las aprobaciones y la pantalla. NO vale en el resto de las tablas: la base las aísla por EMPRESA (empresas_visibles,
--     que no se toca). Quien tiene una sola unidad de una empresa con dos puede leer por la API datos de la otra, y las
--     facturas, pagos, cheques, bancos, proyecciones y auditoría de sus empresas.
--   · Grupo: lo que el resto de las personas lee por organización (proveedores, reglas, plan de cuentas, acreedores,
--     percepciones, registros de copia y envíos) este rol no lo lee; de proveedores, solo los relacionados con sus empresas.
--   · Archivos: no sube ni abre ninguno. No escribe nada salvo aprobar el día.
--   · Si a la persona se le pone todas_empresas = true, ve las empresas de todo el grupo: el alta lleva false.
--
-- Como el rol no lee las reglas del Flujo, la grilla de este rol se calcula en el servidor (con todos los datos) y se le
-- entregan solo sus unidades: da lo mismo que ve quien tiene acceso a todo. Para los demás roles no cambia nada.
--
-- El valor nuevo del enum no se puede usar en la misma transacción que lo crea (y esto se aplica entero de una vez): el
-- literal solo aparece comparado como texto (rol::text) o dentro de cuerpos plpgsql.
--
-- No redefine flujo_lineas_entre ni flujo_lineas_calculadas: solo las usa. No cambia ningún número del Flujo.
-- Datos: ninguno. Se puede correr dos veces.

alter type rol add value if not exists 'RESPONSABLE_UNIDAD';

-- ================================================================ [1] Alcance por unidad

create table if not exists usuarios_unidades (
  email     text not null references usuarios (email) on delete cascade on update cascade,
  unidad_id uuid not null references unidades on delete cascade,
  primary key (email, unidad_id)
);

-- Las unidades que ve la persona de la sesión.
create or replace function unidades_visibles()
returns setof uuid language sql stable security definer set search_path = public as $$
  select n.id from unidades n
  where n.empresa_id in (select empresas_visibles())
    and (((usuario_actual()).rol::text <> 'RESPONSABLE_UNIDAD'
          and not exists (select 1 from usuarios_unidades x where x.email = (usuario_actual()).email))
         or exists (select 1 from usuarios_unidades x where x.email = (usuario_actual()).email and x.unidad_id = n.id))
$$;
revoke execute on function unidades_visibles() from public, anon;
grant execute on function unidades_visibles() to authenticated, service_role;

alter table usuarios_unidades enable row level security;
drop policy if exists leer_usuarios_unidades on usuarios_unidades;
create policy leer_usuarios_unidades on usuarios_unidades for select to authenticated
  using ((usuario_actual()).email is not null
         and (email = (usuario_actual()).email
              or ((usuario_actual()).rol = 'ADMIN'
                  and unidad_id in (select id from unidades where empresa_id in (select empresas_visibles())))));
revoke all on usuarios_unidades from public, anon, authenticated;
grant select on usuarios_unidades to authenticated;
grant all on usuarios_unidades to service_role;

-- ================================================================ [2] Historial de aprobaciones

create table if not exists flujo_aprobaciones (
  id             uuid primary key default gen_random_uuid(),
  empresa_id     text not null references empresas,
  unidad_id      uuid not null references unidades,
  dia            date not null,
  tipo           text not null check (tipo in ('DIA', 'COMPLEMENTO')),
  aprobado_por   text not null,
  aprobado_email text not null,
  aprobado_en    timestamptz not null default now(),
  total          numeric(16,2) not null,
  cantidad       integer not null,
  mail_estado    text not null default 'PENDIENTE' check (mail_estado in ('PENDIENTE', 'ENVIADO', 'EN_SECO', 'SIN_PROVEEDOR', 'ERROR')),
  mail_detalle   text,
  mail_en        timestamptz
);
create index if not exists flujo_aprobaciones_unidad_dia on flujo_aprobaciones (unidad_id, dia desc, aprobado_en desc);

-- Lo aprobado, línea por línea (importe en positivo: es un egreso). Una línea no se aprueba dos veces en el mismo día.
create table if not exists flujo_aprobaciones_lineas (
  id            uuid primary key default gen_random_uuid(),
  aprobacion_id uuid not null references flujo_aprobaciones on delete cascade,
  unidad_id     uuid not null references unidades,
  dia           date not null,
  origen_tipo   text not null,
  origen_id     uuid not null,
  ocurrencia    text not null,
  fila          text,
  contraparte   text,
  concepto      text,
  importe       numeric(16,2) not null,   -- lo que se aprobó en ESTA aprobación
  importe_previo numeric(16,2),           -- si es un aumento: lo que ya estaba aprobado antes
  -- Una línea puede tener varias aprobaciones en el día (la diferencia cuando sube). Lo aprobado es la suma.
  unique (aprobacion_id, origen_tipo, origen_id, ocurrencia)
);
create index if not exists flujo_aprobaciones_lineas_unidad_dia on flujo_aprobaciones_lineas (unidad_id, dia);
create index if not exists flujo_aprobaciones_lineas_aprobacion on flujo_aprobaciones_lineas (aprobacion_id);

alter table flujo_aprobaciones enable row level security;
alter table flujo_aprobaciones_lineas enable row level security;
drop policy if exists leer_flujo_aprobaciones on flujo_aprobaciones;
create policy leer_flujo_aprobaciones on flujo_aprobaciones for select to authenticated
  using (empresa_id in (select empresas_visibles()) and unidad_id in (select unidades_visibles()));
drop policy if exists leer_flujo_aprobaciones_lineas on flujo_aprobaciones_lineas;
create policy leer_flujo_aprobaciones_lineas on flujo_aprobaciones_lineas for select to authenticated
  using (exists (select 1 from flujo_aprobaciones a where a.id = aprobacion_id));
revoke all on flujo_aprobaciones, flujo_aprobaciones_lineas from public, anon, authenticated;
grant select on flujo_aprobaciones, flujo_aprobaciones_lineas to authenticated;
grant all on flujo_aprobaciones, flujo_aprobaciones_lineas to service_role;
drop trigger if exists trg_aislar_flujo_aprobaciones on flujo_aprobaciones;
create trigger trg_aislar_flujo_aprobaciones before insert or update or delete on flujo_aprobaciones
  for each row execute function aislar_por_empresa();

-- El aviso por mail queda también en el registro de procesos.
alter table procesos_log drop constraint if exists procesos_log_proceso_check;
alter table procesos_log add constraint procesos_log_proceso_check check (proceso in ('ROBOT_ECHEQS', 'ROBOT_DEBITOS', 'XUBIO_PAGOS',
  'XUBIO_ASIENTOS', 'XUBIO_ANULACIONES', 'IMPORTAR_EXTRACTO', 'CONTROL_DIARIO', 'LECTURA_XUBIO', 'CARTERO_GMAIL', 'CARTERO_DRIVE', 'CIERRE_DIA',
  'ALERTAS_FLUJO', 'APROBACION_DIA'));

-- ================================================================ [3] Los egresos de hoy

-- Interna (no la puede llamar nadie de afuera): los egresos proyectados de hoy de una unidad, con lo ya aprobado.
-- "Hoy" junta lo fechado en sábado, domingo o feriado anterior, igual que la pantalla (lo muestra el día hábil siguiente).
-- Entra lo "Sin clasificar" (es plata que sale igual); los traspasos entre cuentas propias, no.
-- Lo aprobado de una línea es la suma de sus aprobaciones de hoy. Si ahora supera eso en más de $ 1, la diferencia queda
-- pendiente; si bajó, sigue aprobada.
-- Un pago (o su cheque) de facturas que ya se aprobaron hoy cuenta como aprobado hasta lo que aplica a cada una y lo que se
-- aprobó de ella: es la misma plata, que cambió de "factura por pagar" a "pago cargado".
drop function if exists flujo_egresos_de_hoy_interna(uuid);
create function flujo_egresos_de_hoy_interna(p_unidad uuid)
returns table (origen_tipo text, origen_id uuid, ocurrencia text, fila text, contraparte text, concepto text, importe numeric,
               aprobacion_id uuid, importe_aprobado numeric, cubierta boolean, pendiente numeric)
language sql stable set search_path = public as $$
  with hoy as (select hoy_ar() as h),
  lineas as (
    select l.origen_tipo, l.origen_id, l.ocurrencia, min(l.fila) as fila, min(l.contraparte) as contraparte,
           min(l.concepto) as concepto, round(sum(-l.importe), 2) as importe
    from hoy
    cross join lateral flujo_lineas_entre(dia_habil_anterior(hoy.h) + 1, hoy.h, p_unidad, false) l
    join flujo_filas f on f.id = l.fila_id
    where es_dia_habil(hoy.h) and l.naturaleza = 'PROYECTADO' and l.importe < 0 and l.mueve_caja and l.seccion <> 'ENTRE_CUENTAS'
    group by l.origen_tipo, l.origen_id, l.ocurrencia
  ),
  aprobadas as (
    select x.*, a.aprobado_en from flujo_aprobaciones_lineas x join flujo_aprobaciones a on a.id = x.aprobacion_id, hoy
    where x.unidad_id = p_unidad and x.dia = hoy.h
  ),
  cruce as (
    select l.*, coalesce(o.aprobacion_id, c.aprobacion_id) as aprobacion_id, o.importe as propio, c.importe as por_facturas
    from lineas l
    left join lateral (
      select (array_agg(a.aprobacion_id order by a.aprobado_en desc))[1] as aprobacion_id, sum(a.importe) as importe
      from aprobadas a where a.origen_tipo = l.origen_tipo and a.origen_id = l.origen_id and a.ocurrencia = l.ocurrencia
    ) o on true
    left join lateral (
      select (array_agg(y.aprobacion_id))[1] as aprobacion_id, sum(least(y.importe, fc.aplicado)) as importe
      from (
        select pf.factura_id, sum(pf.importe) as aplicado
        from pagos_facturas pf
        where (l.origen_tipo = 'PAGO' and pf.pago_id = l.origen_id)
           or (l.origen_tipo = 'CHEQUE' and pf.pago_id in (select cp.pago_id from cheques_pagos cp where cp.cheque_id = l.origen_id))
        group by pf.factura_id
      ) fc
      join lateral (
        select (array_agg(z.aprobacion_id order by z.aprobado_en desc))[1] as aprobacion_id, sum(z.importe) as importe
        from aprobadas z where z.origen_tipo = 'FACTURA' and z.origen_id = fc.factura_id
      ) y on y.aprobacion_id is not null
    ) c on true
  ),
  total as (
    select *, case when propio is null and por_facturas is null then null else coalesce(propio, 0) + coalesce(por_facturas, 0) end as aprobado from cruce
  )
  select t.origen_tipo, t.origen_id, t.ocurrencia, t.fila, t.contraparte, t.concepto, t.importe, t.aprobacion_id, t.aprobado,
         t.propio is null and t.por_facturas is not null and t.importe - t.aprobado <= 1,
         case when t.aprobado is null then t.importe when t.importe - t.aprobado > 1 then t.importe - t.aprobado else 0 end
  from total t
$$;
revoke execute on function flujo_egresos_de_hoy_interna(uuid) from public, anon, authenticated, service_role;

-- Lectura para la pantalla: cualquiera que vea la unidad.
create or replace function flujo_egresos_hoy(p_unidad uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_empresa text;
begin
  if (usuario_actual()).email is null then raise exception 'Cuenta no habilitada en el sistema'; end if;
  select empresa_id into v_empresa from unidades where id = p_unidad;
  if v_empresa is null then raise exception 'La unidad no existe'; end if;
  perform exigir_empresa(v_empresa);
  if p_unidad not in (select unidades_visibles()) then raise exception 'No tenés acceso a esa unidad'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(e) order by e.importe desc, e.contraparte, e.origen_id, e.ocurrencia), '[]'::jsonb)
          from flujo_egresos_de_hoy_interna(p_unidad) e);
end $$;
revoke execute on function flujo_egresos_hoy(uuid) from public, anon;
grant execute on function flujo_egresos_hoy(uuid) to authenticated, service_role;

-- ================================================================ [4] Aprobar

-- Aprueba egresos de HOY (no recibe fecha). p_lineas null: todas las pendientes. p_lineas: solo esas
-- ([{origen_tipo, origen_id, ocurrencia}]). La primera aprobación del día es 'DIA'; las siguientes, 'COMPLEMENTO'.
create or replace function aprobar_dia_flujo(p_unidad uuid, p_lineas jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  u usuarios; un unidades; v_hoy date := hoy_ar(); v_id uuid; v_tipo text; v_total numeric; v_n integer;
  v_elegidas jsonb; v_pedidas integer;
begin
  u := exigir_rol('RESPONSABLE_UNIDAD', 'ADMIN');
  select * into un from unidades where id = p_unidad;
  if un.id is null then raise exception 'La unidad no existe'; end if;
  perform exigir_empresa(un.empresa_id);
  if p_unidad not in (select unidades_visibles()) then raise exception 'No tenés acceso a esa unidad'; end if;
  if not es_dia_habil(v_hoy) then raise exception 'Hoy no es día hábil: no hay nada para aprobar'; end if;
  if p_lineas is not null and (jsonb_typeof(p_lineas) <> 'array' or jsonb_array_length(p_lineas) = 0) then
    raise exception 'No elegiste ningún egreso';
  end if;
  -- Dos clics (o dos personas) a la vez: el segundo espera y ve lo que aprobó el primero.
  perform pg_advisory_xact_lock(hashtext('aprobar_dia_flujo'), hashtext(p_unidad::text));

  select coalesce(jsonb_agg(to_jsonb(e)), '[]'::jsonb) into v_elegidas
  from flujo_egresos_de_hoy_interna(p_unidad) e
  where e.pendiente > 0
    and (p_lineas is null or exists (
      select 1 from jsonb_to_recordset(p_lineas) as q(origen_tipo text, origen_id uuid, ocurrencia text)
      where q.origen_tipo = e.origen_tipo and q.origen_id = e.origen_id and q.ocurrencia = e.ocurrencia));
  v_n := jsonb_array_length(v_elegidas);
  if p_lineas is not null then
    select count(*) into v_pedidas from (
      select distinct q.origen_tipo, q.origen_id, q.ocurrencia
      from jsonb_to_recordset(p_lineas) as q(origen_tipo text, origen_id uuid, ocurrencia text)) d;
    if v_n <> v_pedidas then
      raise exception 'Algún egreso elegido ya no está pendiente de aprobar (cambió o ya se aprobó). Actualizá la pantalla.';
    end if;
  end if;
  if v_n = 0 then raise exception 'No hay nada para aprobar hoy'; end if;

  select coalesce(sum(x.pendiente), 0) into v_total from jsonb_to_recordset(v_elegidas) as x(pendiente numeric);
  v_tipo := case when exists (select 1 from flujo_aprobaciones where unidad_id = p_unidad and dia = v_hoy) then 'COMPLEMENTO' else 'DIA' end;
  insert into flujo_aprobaciones (empresa_id, unidad_id, dia, tipo, aprobado_por, aprobado_email, total, cantidad)
  values (un.empresa_id, p_unidad, v_hoy, v_tipo, u.nombre, u.email, v_total, v_n)
  returning id into v_id;
  insert into flujo_aprobaciones_lineas (aprobacion_id, unidad_id, dia, origen_tipo, origen_id, ocurrencia, fila, contraparte, concepto, importe, importe_previo)
  select v_id, p_unidad, v_hoy, x.origen_tipo, x.origen_id, x.ocurrencia, x.fila, x.contraparte, x.concepto, x.pendiente, x.importe_aprobado
  from jsonb_to_recordset(v_elegidas) as x(origen_tipo text, origen_id uuid, ocurrencia text, fila text, contraparte text, concepto text,
                                          pendiente numeric, importe_aprobado numeric);

  perform registrar_auditoria(u, case v_tipo when 'DIA' then 'FLUJO_DIA_APROBADO' else 'FLUJO_COMPLEMENTO_APROBADO' end, 'FLUJO', v_id::text,
    un.nombre || ' · ' || to_char(v_hoy, 'DD/MM/YYYY') || ' · ' || v_n || ' egreso(s) · $ ' || to_char(v_total, 'FM999999999990.00'));

  return (select to_jsonb(a) || jsonb_build_object('lineas',
            (select jsonb_agg(to_jsonb(l) order by l.importe desc, l.contraparte) from flujo_aprobaciones_lineas l where l.aprobacion_id = a.id))
          from flujo_aprobaciones a where a.id = v_id);
end $$;
revoke execute on function aprobar_dia_flujo(uuid, jsonb) from public, anon;
grant execute on function aprobar_dia_flujo(uuid, jsonb) to authenticated, service_role;

-- ================================================================ [5] La grilla del responsable
-- El rol no lee las reglas del Flujo, y el cálculo corre con los permisos de quien lo pide: con ellas tapadas daría otra cosa.
-- Para ese rol se calcula con los permisos del dueño y se devuelven solo sus unidades. Para los demás, igual que en 0031.

create or replace function flujo_rango_responsable(p_unidad uuid, p_desde date, p_hasta date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_rol('RESPONSABLE_UNIDAD');
  return (select coalesce(jsonb_agg(to_jsonb(l) order by l.fecha, l.origen_tipo, l.origen_id, l.ocurrencia), '[]'::jsonb)
          from flujo_lineas_entre(p_desde, p_hasta, p_unidad, false) l
          where l.unidad_id in (select unidades_visibles()));
end $$;
revoke execute on function flujo_rango_responsable(uuid, date, date) from public, anon;
grant execute on function flujo_rango_responsable(uuid, date, date) to authenticated, service_role;

create or replace function flujo_control_responsable(p_desde date, p_hasta date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_rol('RESPONSABLE_UNIDAD');
  return (select coalesce(jsonb_agg(to_jsonb(c) order by c.unidad_id, c.fecha), '[]'::jsonb)
          from flujo_control_entre(p_desde, p_hasta) c
          where c.unidad_id in (select unidades_visibles()));
end $$;
revoke execute on function flujo_control_responsable(date, date) from public, anon;
grant execute on function flujo_control_responsable(date, date) to authenticated, service_role;

create or replace function flujo_rango(p_unidad uuid, p_desde date, p_hasta date)
returns jsonb language plpgsql stable as $$
begin
  if (usuario_actual()).rol::text = 'RESPONSABLE_UNIDAD' then return flujo_rango_responsable(p_unidad, p_desde, p_hasta); end if;
  return (select coalesce(jsonb_agg(to_jsonb(l) order by l.fecha, l.origen_tipo, l.origen_id, l.ocurrencia), '[]'::jsonb)
          from flujo_lineas_entre(p_desde, p_hasta, p_unidad, false) l);
end $$;
revoke execute on function flujo_rango(uuid, date, date) from public, anon;
grant execute on function flujo_rango(uuid, date, date) to authenticated, service_role;

create or replace function flujo_control_rango(p_desde date, p_hasta date default null)
returns jsonb language plpgsql stable as $$
begin
  if (usuario_actual()).rol::text = 'RESPONSABLE_UNIDAD' then return flujo_control_responsable(p_desde, p_hasta); end if;
  return (select coalesce(jsonb_agg(to_jsonb(c) order by c.unidad_id, c.fecha), '[]'::jsonb) from flujo_control_entre(p_desde, p_hasta) c);
end $$;
revoke execute on function flujo_control_rango(date, date) from public, anon;
grant execute on function flujo_control_rango(date, date) to authenticated, service_role;

-- ================================================================ [6] Lo que el rol nuevo no lee ni sube
-- Políticas restrictivas: se suman (Y) a las que ya hay y dejan pasar todo a cualquier otro rol.
-- El rol se busca una sola vez por consulta (subconsulta), no por fila.

do $pol$
declare t text;
begin
  foreach t in array array['control_envios', 'espejo_estado', 'percepciones_iibb', 'productos_xubio', 'reglas_cuenta', 'reglas_extracto',
                           'flujo_reglas', 'acreedores', 'cuentas_contables', 'control_cuit_config', 'producto_comprobante_banco'] loop
    execute format('drop policy if exists sin_responsable_unidad on %I', t);
    execute format($p$create policy sin_responsable_unidad on %I as restrictive for select to authenticated
      using ((select (usuario_actual()).rol::text) is distinct from 'RESPONSABLE_UNIDAD')$p$, t);
  end loop;
end $pol$;

-- Proveedores: solo los que tienen relación con sus empresas (la grilla muestra sus nombres).
drop policy if exists responsable_sus_proveedores on proveedores;
create policy responsable_sus_proveedores on proveedores as restrictive for select to authenticated
  using ((select (usuario_actual()).rol::text) is distinct from 'RESPONSABLE_UNIDAD'
         or id in (select x.proveedor_id from proveedores_empresa x where x.empresa_id in (select empresas_visibles())
                   union select x.proveedor_id from facturas x where x.empresa_id in (select empresas_visibles())
                   union select x.proveedor_id from pagos x where x.empresa_id in (select empresas_visibles())
                   union select x.proveedor_id from cheques x where x.empresa_id in (select empresas_visibles())));

-- Archivos: no abre ninguno (la pantalla del Flujo no abre archivos) ni sube.
drop policy if exists responsable_sin_archivos on storage.objects;
create policy responsable_sin_archivos on storage.objects as restrictive for select to authenticated
  using ((select (usuario_actual()).rol::text) is distinct from 'RESPONSABLE_UNIDAD');
-- Igual que en 0019, más el rol.
drop policy if exists comprobantes_subir on storage.objects;
create policy comprobantes_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'comprobantes' and (usuario_actual()).email is not null
              and (usuario_actual()).rol::text <> 'RESPONSABLE_UNIDAD'
              and case when organizacion_de_ruta(name) is not null
                       then organizacion_de_ruta(name) = organizacion_actual() and puede_ver_empresa(split_part(name, '/', 2))
                       else acepta_rutas_viejas() and rutas_viejas_son_mias() end);

-- ================================================================ [7] Dos consultas que no piden rol
-- control_cuit es la de 0053 y estado_convivencia_hoja la de 0067, con el rol nuevo rechazado.

create or replace function control_cuit(p_empresa text, p_proveedor uuid, p_letra text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  p proveedores; e empresas; v_cuit text; v_org uuid; v_bloquear boolean;
  v_motivos jsonb := '[]'::jsonb; v_avisos jsonb := '[]'::jsonb;
  v_exterior boolean; v_sin_cuit boolean; v_confirmado boolean; v_otra text; v_cat record; v_rotulo text;
begin
  perform exigir_empresa(p_empresa);
  if (usuario_actual()).rol::text = 'RESPONSABLE_UNIDAD' then raise exception 'Tu rol (RESPONSABLE_UNIDAD) no puede hacer esta acción'; end if;
  select * into e from empresas where id = p_empresa;
  select * into p from proveedores where id = p_proveedor;
  select coalesce((select bloquear from control_cuit_config limit 1), true) into v_bloquear;
  if e.id is null or p.id is null then
    return jsonb_build_object('ok', true, 'bloquea', false, 'motivos', v_motivos, 'avisos', v_avisos);
  end if;
  v_cuit := regexp_replace(coalesce(p.cuit::text, ''), '\D', '', 'g');
  v_org := e.organizacion_id;
  v_rotulo := p.nombre || ' (CUIT ' || v_cuit || ')';
  v_exterior := upper(coalesce(p_letra, '')) = 'E' or v_cuit ~ '^5[0-5][0-9]{9}$';
  v_sin_cuit := v_cuit !~ '^[0-9]{11}$' or v_cuit ~ '^0+[0-9]?$';

  if v_sin_cuit then
    if v_exterior then
      v_avisos := v_avisos || jsonb_build_object('codigo', 'EXTERIOR', 'mensaje', 'Proveedor del exterior sin CUIT: no se controla el CUIT.');
    else
      v_motivos := v_motivos || jsonb_build_object('codigo', 'SIN_CUIT', 'mensaje', 'El proveedor ' || p.nombre || ' no tiene CUIT cargado.');
    end if;
  else
    if v_exterior then
      v_avisos := v_avisos || jsonb_build_object('codigo', 'EXTERIOR', 'mensaje', 'Comprobante o proveedor del exterior: no se valida el dígito verificador del CUIT.');
    elsif not cuit_valido(v_cuit) then
      v_motivos := v_motivos || jsonb_build_object('codigo', 'DIGITO_INVALIDO', 'mensaje', 'El CUIT de ' || v_rotulo || ' tiene el dígito verificador mal: puede estar mal cargado.');
    end if;

    -- Es el CUIT de la propia empresa que recibe la factura: nunca se confirma.
    if (v_cuit = btrim(e.cuit::text) and v_cuit !~ '^0+[0-9]?$')
       or exists (select 1 from cuits_propios c where c.empresa_id = e.id and c.activo and c.cuit = v_cuit) then
      v_motivos := v_motivos || jsonb_build_object('codigo', 'CUIT_PROPIO', 'mensaje', 'El CUIT de ' || v_rotulo || ' es el de la propia empresa (' || e.nombre || '): una empresa no se paga a sí misma.');
    else
      select coalesce(pe.cuit_confirmado = v_cuit, false) into v_confirmado from proveedores_empresa pe where pe.proveedor_id = p.id and pe.empresa_id = e.id;
      v_confirmado := coalesce(v_confirmado, false);

      -- 3a. Es el CUIT de otra empresa del grupo.
      select x.nombre into v_otra from (
        select e2.nombre from empresas e2
        where e2.organizacion_id = v_org and e2.id <> e.id and btrim(e2.cuit::text) = v_cuit and v_cuit !~ '^0+[0-9]?$'
        union
        select e3.nombre from cuits_propios c join empresas e3 on e3.id = c.empresa_id
        where e3.organizacion_id = v_org and e3.id <> e.id and c.activo and c.cuit = v_cuit
      ) x order by x.nombre limit 1;
      if v_otra is not null then
        if v_confirmado then
          v_avisos := v_avisos || jsonb_build_object('codigo', 'CUIT_OTRA_EMPRESA_CONFIRMADO', 'mensaje', 'El CUIT de ' || p.nombre || ' es el de ' || v_otra || ' (empresa del grupo); un controller ya lo confirmó para ' || rtrim(e.nombre, '.') || '.');
        else
          v_motivos := v_motivos || jsonb_build_object('codigo', 'CUIT_OTRA_EMPRESA', 'mensaje', 'El CUIT de ' || v_rotulo || ' es el de ' || v_otra || ', otra empresa del grupo: puede ser un CUIT cargado de más. Si es una operación legítima entre empresas, un controller lo confirma.');
        end if;
      end if;

      -- 3b. El catálogo de la empresa tiene un proveedor con el mismo nombre y otro CUIT.
      select x.nombre, x.cuit into v_cat from (
        select q.nombre, btrim(q.cuit::text) as cuit, pe.veces
        from proveedores q join proveedores_empresa pe on pe.proveedor_id = q.id and pe.empresa_id = e.id
        where p.nombre_norm <> '' and q.nombre_norm = p.nombre_norm and q.id <> p.id
        union all
        select q.nombre, btrim(q.cuit::text), pe.veces
        from proveedores_empresa pe join proveedores q on q.id = pe.proveedor_id
        where p.nombre_norm <> '' and pe.empresa_id = e.id and pe.nombre_xubio_norm = p.nombre_norm and q.id <> p.id
      ) x
      where x.cuit <> v_cuit
        -- Del catálogo solo cuentan los que tienen un CUIT confiable: si el que está cargado es uno malo (el de India en "Nubecar"), no sirve de referencia.
        and cuit_valido(x.cuit) and x.cuit !~ '^5[0-5]'
        and not exists (select 1 from empresas e4 where e4.organizacion_id = v_org and btrim(e4.cuit::text) = x.cuit)
        and not exists (select 1 from cuits_propios c4 join empresas e5 on e5.id = c4.empresa_id where e5.organizacion_id = v_org and c4.activo and c4.cuit = x.cuit)
      order by x.veces desc, x.nombre limit 1;
      if v_cat.nombre is not null then
        if v_confirmado then
          v_avisos := v_avisos || jsonb_build_object('codigo', 'CATALOGO_CONFIRMADO', 'mensaje', 'El catálogo de ' || e.nombre || ' tiene a ' || v_cat.nombre || ' con otro CUIT (' || v_cat.cuit || '); un controller ya confirmó este.');
        else
          v_motivos := v_motivos || jsonb_build_object('codigo', 'NO_COINCIDE_CATALOGO', 'mensaje', 'El catálogo de ' || e.nombre || ' tiene a ' || v_cat.nombre || ' con el CUIT ' || v_cat.cuit || ', pero acá el CUIT es ' || v_cuit || ' (' || p.nombre || '). Si es otro proveedor, un controller lo confirma.');
        end if;
      end if;
    end if;
  end if;

  return jsonb_build_object('ok', jsonb_array_length(v_motivos) = 0, 'bloquea', jsonb_array_length(v_motivos) > 0 and v_bloquear,
                            'motivos', v_motivos, 'avisos', v_avisos);
end $$;
revoke execute on function control_cuit(text, uuid, text) from public, anon;
grant execute on function control_cuit(text, uuid, text) to authenticated, service_role;

create or replace function estado_convivencia_hoja()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare u usuarios; o organizaciones; v_fact integer; v_pagos integer; v_cargados integer;
begin
  u := usuario_actual();
  if u.email is null then raise exception 'Cuenta no habilitada en el sistema'; end if;
  if u.rol::text = 'RESPONSABLE_UNIDAD' then raise exception 'Tu rol (%) no puede hacer esta acción', u.rol; end if;
  select * into o from organizaciones where id = u.organizacion_id;
  select count(*)::integer into v_fact from facturas f join empresas e on e.id = f.empresa_id
    where e.organizacion_id = u.organizacion_id and f.gestion = 'HOJA';
  select count(*)::integer, count(*) filter (where p.estado::text = 'CARGADO')::integer into v_pagos, v_cargados
    from pagos p join empresas e on e.id = p.empresa_id
    where e.organizacion_id = u.organizacion_id and p.gestion = 'HOJA' and p.estado::text <> 'ANULADO';
  return jsonb_build_object('hoja_activa', o.hoja_activa, 'terminada_en', o.convivencia_terminada_en, 'terminada_por', o.convivencia_terminada_por,
                            'facturas_hoja', v_fact, 'pagos_hoja', v_pagos, 'pagos_hoja_cargados', v_cargados);
end $$;
revoke execute on function estado_convivencia_hoja() from public, anon;
grant execute on function estado_convivencia_hoja() to authenticated, service_role;

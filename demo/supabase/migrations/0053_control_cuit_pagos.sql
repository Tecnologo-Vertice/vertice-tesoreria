-- Tanda 0053 · Control de CUIT en los pagos (pedido de Santi).
--
-- Caso real (15/12, VBI+): en una factura de Nubecar se cargó como proveedor el CUIT de India, una empresa del grupo, y se pudo
-- vincular y pagar. VBI+ (copia del 26/11) no tiene este control: solo cuenta 11 dígitos y busca por CUIT para ubicar facturas.
--
-- Un proveedor pasa el control de una empresa si:
--   1. Tiene CUIT y el dígito verificador es válido (módulo 11).
--   2. NO es el CUIT de la empresa que recibe la factura (ni uno de sus cuits_propios): eso es siempre un error.
--   3. Coincide con el catálogo de proveedores de esa empresa (proveedores_empresa):
--        a. no es el CUIT de OTRA empresa del grupo (empresas.cuit y cuits_propios de la organización), y
--        b. el catálogo de la empresa no tiene un proveedor con el mismo nombre (sin S.A./tildes/mayúsculas, o el nombre de Xubio) y OTRO CUIT
--           (el nombre es el de un proveedor conocido, pero el CUIT cargado no es el suyo). Solo cuentan los del catálogo con un CUIT confiable
--           (dígito bueno y que no sea de una empresa del grupo): si no, un CUIT mal cargado volvería sospechoso al proveedor bueno.
--      Un controller o admin puede dejar asentado que ese CUIT es el correcto para esa empresa (confirmar_cuit_proveedor): sirve para
--      la operatoria legítima entre empresas del grupo y para los homónimos. La confirmación vale solo para ese CUIT; el 1 y el 2 no se confirman.
--   Facturas letra E (importación) y CUIT de extranjeros (prefijos 50 a 55): no se les valida el dígito; pasan con un aviso.
--   Proveedor con CUIT en ceros (sin CUIT cargado): no pasa, salvo que sea del exterior.
--
-- Dónde frena (con un mensaje claro): registrar_pago (con o sin facturas vinculadas, si el pago tiene proveedor), vincular_pago_interno
-- (la usan vincular_pago_sin_factura y aprobar_factura_y_vincular) y corregir_proveedor_pago (no deja poner un proveedor que no pasa).
-- NO frena: espejar_pagos / espejar_facturas (lo que copia la hoja del Apps Script, gestion = HOJA, no pasa por estas funciones),
-- ni los pagos sin proveedor (banco, impuestos).
-- Interruptor: control_cuit_config.bloquear (ADMIN, definir_control_cuit). Apagado, el control no frena pero la pantalla sigue avisando.
-- La vista facturas_control_cuit da el resultado por factura en Para pagar, para avisar ANTES de intentar pagar.

-- ---------------------------------------------------------------- 1. Piezas

create or replace function cuit_valido(p text)
returns boolean language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(p, ''), '\D', '', 'g'); s integer := 0; v integer; i integer;
  pesos integer[] := array[5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
begin
  if length(d) <> 11 then return false; end if;
  for i in 1..10 loop s := s + pesos[i] * substr(d, i, 1)::integer; end loop;
  v := 11 - (s % 11);
  if v = 11 then v := 0; end if;
  if v = 10 then v := 9; end if;
  return v = substr(d, 11, 1)::integer;
end $$;

-- Nombre sin tildes, signos ni la forma societaria (S.A., SRL, SAS...), para comparar proveedores.
create or replace function nombre_proveedor_norm(p text)
returns text language sql immutable as $$
  select btrim(regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(upper(translate(coalesce(p, ''), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')), '[^A-Z0-9]+', ' ', 'g'),
        '(^| )(S A S|S A U|S R L|S A|SAS|SAU|SRL|SA|SCA|SACIFI|SOCIEDAD ANONIMA)( |$)', ' ', 'g'),
      '(^| )(S A S|S A U|S R L|S A|SAS|SAU|SRL|SA|SCA|SACIFI|SOCIEDAD ANONIMA)( |$)', ' ', 'g'),
    '\s+', ' ', 'g'))
$$;

-- Mismo nombre una vez normalizado ("Nubecar S.A." y "NUBECAR"). Solo igualdad: parecido de a medias daría falsos bloqueos.
create or replace function nombre_proveedor_parecido(a text, b text)
returns boolean language sql immutable as $$
  select na <> '' and nb <> '' and na = nb
  from (select nombre_proveedor_norm(a) as na, nombre_proveedor_norm(b) as nb) x
$$;

-- ---------------------------------------------------------------- 2. Interruptor y confirmación

create table if not exists control_cuit_config (
  id             boolean primary key default true check (id),
  bloquear       boolean not null default true,
  actualizado_por text,
  actualizado_en timestamptz not null default now()
);
insert into control_cuit_config (id) values (true) on conflict do nothing;
alter table control_cuit_config enable row level security;
drop policy if exists leer_control_cuit_config on control_cuit_config;
create policy leer_control_cuit_config on control_cuit_config for select to authenticated using ((usuario_actual()).email is not null);
revoke all on control_cuit_config from public, anon, authenticated;
grant select on control_cuit_config to authenticated;
grant all on control_cuit_config to service_role;

alter table proveedores_empresa add column if not exists cuit_confirmado text;
alter table proveedores_empresa add column if not exists cuit_confirmado_por text;
alter table proveedores_empresa add column if not exists cuit_confirmado_en timestamptz;
alter table proveedores_empresa add column if not exists cuit_confirmado_motivo text;

create or replace function definir_control_cuit(p_bloquear boolean)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios;
begin
  u := exigir_rol('ADMIN');
  if p_bloquear is null then raise exception 'Indicá si el control bloquea o solo avisa'; end if;
  update control_cuit_config set bloquear = p_bloquear, actualizado_por = u.email, actualizado_en = now();
  perform registrar_auditoria(u, 'CONTROL_CUIT_CONFIG', 'SISTEMA', 'control_cuit', case when p_bloquear then 'El control de CUIT bloquea' else 'El control de CUIT solo avisa' end);
end $$;

-- ---------------------------------------------------------------- 3. El control

-- Devuelve { ok, bloquea, motivos: [{codigo, mensaje}], avisos: [{codigo, mensaje}] }.
--   ok       = pasa el control. bloquea = no pasa Y el interruptor está en "bloquear".
-- p_letra: letra de la factura (null si es un pago sin factura).
create or replace function control_cuit(p_empresa text, p_proveedor uuid, p_letra text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  p proveedores; e empresas; v_cuit text; v_org uuid; v_bloquear boolean;
  v_motivos jsonb := '[]'::jsonb; v_avisos jsonb := '[]'::jsonb;
  v_exterior boolean; v_sin_cuit boolean; v_confirmado boolean; v_otra text; v_cat record; v_rotulo text;
begin
  perform exigir_empresa(p_empresa);
  select * into e from empresas where id = p_empresa;
  select * into p from proveedores where id = p_proveedor;
  select coalesce((select bloquear from control_cuit_config limit 1), true) into v_bloquear;
  if e.id is null or p.id is null then
    return jsonb_build_object('ok', true, 'bloquea', false, 'motivos', v_motivos, 'avisos', v_avisos);
  end if;
  v_cuit := btrim(p.cuit::text);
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
          v_avisos := v_avisos || jsonb_build_object('codigo', 'CUIT_OTRA_EMPRESA_CONFIRMADO', 'mensaje', 'El CUIT de ' || p.nombre || ' es el de ' || v_otra || ' (empresa del grupo); un controller ya lo confirmó para ' || e.nombre || '.');
        else
          v_motivos := v_motivos || jsonb_build_object('codigo', 'CUIT_OTRA_EMPRESA', 'mensaje', 'El CUIT de ' || v_rotulo || ' es el de ' || v_otra || ', otra empresa del grupo: puede ser un CUIT cargado de más. Si es una operación legítima entre empresas, un controller lo confirma.');
        end if;
      end if;

      -- 3b. El catálogo de la empresa tiene un proveedor con el mismo nombre y otro CUIT.
      select q.nombre, q.cuit::text as cuit into v_cat
      from proveedores_empresa pe join proveedores q on q.id = pe.proveedor_id
      where pe.empresa_id = e.id and q.id <> p.id and btrim(q.cuit::text) <> v_cuit
        and (nombre_proveedor_parecido(p.nombre, q.nombre) or nombre_proveedor_parecido(p.nombre, pe.nombre_xubio))
        -- Del catálogo solo cuentan los que tienen un CUIT confiable: si el que está cargado es uno malo (el de India en "Nubecar"), no sirve de referencia.
        and cuit_valido(q.cuit::text) and btrim(q.cuit::text) !~ '^5[0-5]'
        and not exists (select 1 from empresas e4 where e4.organizacion_id = v_org and btrim(e4.cuit::text) = btrim(q.cuit::text))
        and not exists (select 1 from cuits_propios c4 join empresas e5 on e5.id = c4.empresa_id where e5.organizacion_id = v_org and c4.activo and c4.cuit = btrim(q.cuit::text))
      order by pe.veces desc, q.nombre limit 1;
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

create or replace function control_cuit_factura(p_factura uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f facturas;
begin
  select * into f from facturas where id = p_factura;
  if f.id is null then raise exception 'Factura inexistente'; end if;
  return control_cuit(f.empresa_id, f.proveedor_id, f.letra::text);
end $$;

-- Frena con un mensaje claro si el control bloquea. Lo llaman las funciones que pagan o vinculan.
create or replace function exigir_control_cuit(p_empresa text, p_proveedor uuid, p_letra text, p_que text)
returns void language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  r := control_cuit(p_empresa, p_proveedor, p_letra);
  if (r ->> 'bloquea')::boolean then
    raise exception 'Control de CUIT: no se puede %. %', p_que,
      (select string_agg(m ->> 'mensaje', ' ') from jsonb_array_elements(r -> 'motivos') m);
  end if;
end $$;

-- Un controller o admin deja asentado que el CUIT de este proveedor es el correcto para esa empresa (operación entre empresas del grupo,
-- homónimos). No sirve para un dígito mal ni para el CUIT de la propia empresa.
create or replace function confirmar_cuit_proveedor(p_empresa text, p_proveedor uuid, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; p proveedores; v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
begin
  u := exigir_rol('CONTROLLER', 'ADMIN');
  perform exigir_empresa(p_empresa);
  select * into p from proveedores where id = p_proveedor;
  if p.id is null then raise exception 'Proveedor inexistente'; end if;
  if v_motivo is null then raise exception 'Escribí por qué el CUIT es el correcto'; end if;
  insert into proveedores_empresa (proveedor_id, empresa_id, actualizado_por, cuit_confirmado, cuit_confirmado_por, cuit_confirmado_en, cuit_confirmado_motivo)
  values (p.id, p_empresa, u.email, btrim(p.cuit::text), u.email, now(), v_motivo)
  on conflict (proveedor_id, empresa_id) do update
    set cuit_confirmado = excluded.cuit_confirmado, cuit_confirmado_por = excluded.cuit_confirmado_por,
        cuit_confirmado_en = excluded.cuit_confirmado_en, cuit_confirmado_motivo = excluded.cuit_confirmado_motivo;
  perform registrar_auditoria(u, 'CUIT_CONFIRMADO', 'PROVEEDOR', p.id::text, p_empresa || ' · CUIT ' || btrim(p.cuit::text) || ' · ' || v_motivo);
end $$;

-- ---------------------------------------------------------------- 4. Vista para la pantalla

-- Una fila por factura sin pagar del todo (Para pagar). security_invoker: solo las que quien mira ya ve.
create or replace view facturas_control_cuit with (security_invoker = true) as
select f.id as factura_id, f.empresa_id,
       (x.c ->> 'ok')::boolean as pasa, (x.c ->> 'bloquea')::boolean as bloquea,
       (select string_agg(m ->> 'mensaje', ' ') from jsonb_array_elements(x.c -> 'motivos') m) as motivo,
       (select string_agg(m ->> 'codigo', ',') from jsonb_array_elements(x.c -> 'motivos') m) as codigos,
       (select string_agg(m ->> 'mensaje', ' ') from jsonb_array_elements(x.c -> 'avisos') m) as aviso
from facturas f
cross join lateral (select control_cuit(f.empresa_id, f.proveedor_id, f.letra::text) as c) x
where f.estado in ('PARA_PAGAR', 'PAGADA_PARCIAL');

-- ---------------------------------------------------------------- 5. Funciones que pagan o vinculan (última definición vigente + el control)

-- registrar_pago (0049)
create or replace function registrar_pago(p_datos jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  u usuarios; e empresas; v_id uuid; v_importe numeric; v_restante numeric; v_fid uuid;
  f facturas; v_pendiente numeric; v_aplica numeric; v_completas integer := 0;
  v_prov uuid; v_medio metodo_pago; v_n_facturas integer; v_proy uuid;
begin
  u := exigir_rol('TESORERIA', 'ADMIN', 'ADMINISTRACION');
  select * into e from empresas where id = p_datos ->> 'empresa_id';
  if e.id is null then raise exception 'Empresa inexistente'; end if;
  v_importe := round((p_datos ->> 'importe')::numeric, 2);
  if v_importe is null or v_importe <= 0 then raise exception 'El importe debe ser mayor a cero'; end if;
  v_prov := nullif(p_datos ->> 'proveedor_id', '')::uuid;
  v_medio := (p_datos ->> 'medio')::metodo_pago;
  if v_medio in ('CHEQUE', 'ECHEQ') and (coalesce(p_datos ->> 'numero_cheque', '') = '' or coalesce(p_datos ->> 'fecha_acreditacion', '') = '') then
    raise exception 'Un pago con cheque necesita número y fecha de vencimiento del cheque';
  end if;
  v_n_facturas := jsonb_array_length(coalesce(p_datos -> 'factura_ids', '[]'::jsonb));
  v_proy := nullif(p_datos ->> 'proyeccion_id', '')::uuid;
  if v_proy is not null and v_n_facturas > 0 then
    raise exception 'Un pago con facturas vinculadas no se asocia a una proyección del Flujo';
  end if;
  if v_proy is not null and coalesce(p_datos ->> 'proyeccion_ocurrencia', '') = '' then
    raise exception 'Falta la fecha de la ocurrencia de la proyección';
  end if;

  -- (0049) Se bloquean las facturas involucradas (en orden por id, para no trabarse con otro pago) ANTES de leer lo pendiente:
  -- con dos pagos a la vez, el segundo espera y valida contra lo que dejó el primero.
  perform 1 from facturas
  where id in (select (value #>> '{}')::uuid from jsonb_array_elements(coalesce(p_datos -> 'factura_ids', '[]'::jsonb)))
  order by id for update;

  -- Validar todas las facturas antes de escribir nada.
  v_pendiente := 0;
  for f in select * from facturas where id in (select (value #>> '{}')::uuid from jsonb_array_elements(coalesce(p_datos -> 'factura_ids', '[]'::jsonb))) loop
    if f.empresa_id <> e.id then raise exception 'La factura % es de otra empresa', f.numero; end if;
    if f.estado not in ('PARA_PAGAR', 'PAGADA_PARCIAL') then raise exception 'La factura % no está para pagar (estado %)', f.numero, f.estado; end if;
    if v_prov is not null and f.proveedor_id <> v_prov then raise exception 'La factura % es de otro proveedor', f.numero; end if;
    v_pendiente := v_pendiente + (f.total - f.pagado);
    -- (0053) Control de CUIT del proveedor de la factura.
    perform exigir_control_cuit(f.empresa_id, f.proveedor_id, f.letra::text, 'pagar la factura ' || lpad(f.punto_venta::text, 5, '0') || '-' || lpad(f.numero::text, 8, '0'));
  end loop;
  -- (0053) Pago a un proveedor sin facturas vinculadas: también se controla su CUIT.
  if v_n_facturas = 0 and v_prov is not null then
    perform exigir_control_cuit(e.id, v_prov, null, 'pagar a este proveedor');
  end if;
  if v_n_facturas > 0 and v_importe > v_pendiente + 1 then
    raise exception 'El pago (%) supera lo pendiente de las facturas vinculadas (%). Cargá el excedente como un pago aparte.', v_importe, v_pendiente;
  end if;

  insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cuenta_origen, banco_destino, numero_cheque,
                     fecha_acreditacion, descripcion, observaciones, cuenta_contable, sugerencia_origen, sugerencia_confianza,
                     forma_carga_xubio, estado, comprobante_path, cargado_por, tipo_cheque, tipo_pago)
  values (e.id, v_prov, (p_datos ->> 'fecha')::date, v_importe,
          v_medio, p_datos ->> 'cuenta_origen', p_datos ->> 'banco_destino', p_datos ->> 'numero_cheque',
          (p_datos ->> 'fecha_acreditacion')::date, p_datos ->> 'descripcion', p_datos ->> 'observaciones', p_datos ->> 'cuenta_contable',
          p_datos ->> 'sugerencia_origen', (p_datos ->> 'sugerencia_confianza')::numeric,
          coalesce((p_datos ->> 'forma_carga_xubio')::forma_carga_xubio, 'SALIDA_FONDOS'),
          (case when e.erp = 'RALPHARMA' then 'PENDIENTE_RALPHARMA' else 'CARGADO' end)::estado_pago,
          p_datos ->> 'comprobante_path', u.nombre, nullif(upper(p_datos ->> 'tipo_cheque'), ''),
          -- Un pago a un proveedor sin facturas vinculadas espera su factura (ESPERA_FC del Apps Script): queda marcado así.
          -- Los pagos sin proveedor (banco, impuestos) no esperan nada.
          case when v_n_facturas = 0 and v_prov is not null then 'SIN_FACTURA' end)
  returning id into v_id;

  -- El comprobante tiene que estar en la carpeta de esta empresa (0019). Va después de crear el pago para
  -- que quien no ve la empresa reciba el rechazo de siempre y no se entere de nada de la ruta.
  perform exigir_ruta_de_empresa(p_datos ->> 'comprobante_path', e.id);

  -- Aplicar el pago a las facturas vinculadas, en el orden recibido, hasta agotar el importe.
  v_restante := v_importe;
  for v_fid in select (value #>> '{}')::uuid from jsonb_array_elements(coalesce(p_datos -> 'factura_ids', '[]'::jsonb)) loop
    select * into f from facturas where id = v_fid for update;
    if f.id is null then raise exception 'Factura % inexistente', v_fid; end if;
    v_pendiente := f.total - f.pagado;
    v_aplica := least(v_pendiente, v_restante);
    if v_aplica <= 0 then continue; end if;
    v_restante := v_restante - v_aplica;
    insert into pagos_facturas (pago_id, factura_id, importe) values (v_id, v_fid, v_aplica);
    update facturas set pagado = pagado + v_aplica,
                        estado = case when pagado + v_aplica >= total then 'PAGADA' else 'PAGADA_PARCIAL' end::estado_factura,
                        actualizado_en = now()
    where id = v_fid;
    if f.pagado + v_aplica >= f.total then v_completas := v_completas + 1; end if;
  end loop;
  -- (0049) Si quedó importe sin aplicar (más que la tolerancia de $ 1), el pago no se guarda: no queda un CARGADO sin facturas.
  if v_n_facturas > 0 and v_restante > 1 then
    raise exception 'El pago (%) supera lo pendiente de las facturas vinculadas: sobran %. Otro pago las canceló mientras tanto; actualizá la pantalla y volvé a cargarlo.', v_importe, v_restante;
  end if;

  perform registrar_auditoria(u, 'PAGO_CARGADO', 'PAGO', v_id::text,
    v_medio || ' · ' || coalesce(p_datos ->> 'cuenta_origen', '') || ' · ' || v_n_facturas || ' factura(s)');
  if v_completas > 0 then
    insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle)
    values ('Sistema', 'ADMIN', 'MAIL_PENDIENTE', 'PAGO', v_id::text, 'Mail al proveedor pendiente de envío: ' || v_completas || ' factura(s) canceladas');
  end if;

  -- 1. (0041) La proyección del Flujo que cubre este pago.
  if v_proy is not null then
    perform aplicar_pago_a_proyeccion(v_id, v_proy, (p_datos ->> 'proyeccion_ocurrencia')::date, u);
  end if;

  -- 6. Aviso de posible duplicado (no bloquea) y 7. la fila del cheque.
  update pagos set posible_duplicado = posible_duplicado_pago(v_id), aviso_cheque = crear_cheque_de_pago(v_id, u) where id = v_id;
  if (select posible_duplicado from pagos where id = v_id) is not null then
    perform registrar_auditoria(u, 'POSIBLE_DUPLICADO', 'PAGO', v_id::text, (select posible_duplicado from pagos where id = v_id));
  end if;
  return v_id;
end $$;

-- vincular_pago_interno (0036)
create or replace function vincular_pago_interno(p_pago uuid, p_factura uuid, p_usuario usuarios)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pg pagos; f facturas; v_saldo numeric; v_monto numeric; v_sobra numeric; v_nombre text; v_pct numeric; v_numero text;
begin
  select * into pg from pagos where id = p_pago for update;
  select * into f from facturas where id = p_factura for update;
  if pg.id is null then raise exception 'Pago inexistente'; end if;
  if f.id is null then raise exception 'Factura inexistente'; end if;
  perform exigir_empresa(pg.empresa_id);
  if pg.estado::text = 'ANULADO' then raise exception 'El pago está anulado'; end if;
  if pg.gestion = 'HOJA' then raise exception 'Este pago viene de la hoja del Apps Script: se vincula ahí'; end if;
  if exists (select 1 from pagos_facturas where pago_id = pg.id) or coalesce(trim(pg.factura_asociada), '') <> '' then
    raise exception 'Ese pago ya no está esperando factura';
  end if;
  if not (pg.importe > 0) then raise exception 'El pago no tiene monto'; end if;
  if f.empresa_id <> pg.empresa_id then raise exception 'La factura es de otra empresa'; end if;
  if pg.proveedor_id is not null and f.proveedor_id <> pg.proveedor_id then raise exception 'La factura es de otro proveedor'; end if;
  if f.tipo ilike 'nota de cr%' then raise exception 'Es una nota de crédito: no se le vincula un pago'; end if;
  if f.estado not in ('PARA_PAGAR', 'PAGADA_PARCIAL') then
    raise exception 'La factura tiene que estar aprobada (en Para pagar) para vincularle el pago';
  end if;
  v_saldo := round(f.total - f.pagado, 2);
  if not (v_saldo > 0.009) then raise exception 'La factura ya está pagada'; end if;
  -- (0053) Control de CUIT del proveedor de la factura.
  perform exigir_control_cuit(f.empresa_id, f.proveedor_id, f.letra::text, 'vincular el pago a la factura ' || lpad(f.punto_venta::text, 5, '0') || '-' || lpad(f.numero::text, 8, '0'));
  v_monto := least(pg.importe, v_saldo);
  v_sobra := round(pg.importe - v_saldo, 2);
  v_numero := lpad(f.punto_venta::text, 5, '0') || '-' || lpad(f.numero::text, 8, '0');
  select nombre into v_nombre from proveedores where id = f.proveedor_id;
  v_pct := case when f.total > 0 then round(least(100, v_monto / f.total * 100), 2) else 100 end;

  insert into pagos_facturas (pago_id, factura_id, importe) values (pg.id, f.id, v_monto);
  update facturas set pagado = pagado + v_monto,
    estado = (case when pagado + v_monto >= total then 'PAGADA' else 'PAGADA_PARCIAL' end)::estado_factura,
    actualizado_en = now()
  where id = f.id;
  update pagos set
    tipo_pago = 'FACTURA', factura_asociada = v_numero, proveedor_id = coalesce(proveedor_id, f.proveedor_id), proveedor_destino = v_nombre,
    descripcion = 'Pago ' || v_pct || '% Factura ' || v_numero || ' (pago sin FC del ' || to_char(fecha, 'DD/MM/YYYY') || ', vinculado)',
    forma_carga_xubio = 'ORDEN_PAGO', cuenta_contable = coalesce(nullif(f.cuenta_contable, ''), cuenta_contable),
    observaciones = coalesce(nullif(observaciones, '') || ' · ', '') || 'Vinculado a la FC ' || v_numero || ' por ' || p_usuario.nombre
                    || case when v_sobra >= 1 then '. El pago supera el saldo de la factura en $ ' || v_sobra else '' end
  where id = pg.id;
  perform registrar_auditoria(p_usuario, 'PAGO_VINCULADO', 'PAGO', pg.id::text,
    'Vinculado a la factura ' || v_numero || ' por $ ' || v_monto || case when v_sobra >= 1 then ' (sobran $ ' || v_sobra || ')' else '' end);
  perform registrar_auditoria(p_usuario, 'PAGO_VINCULADO', 'FACTURA', f.id::text, 'Pago sin factura vinculado por $ ' || v_monto);
  if f.pagado + v_monto >= f.total then
    insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle)
    values ('Sistema', 'ADMIN', 'MAIL_PENDIENTE', 'PAGO', pg.id::text, 'Mail al proveedor pendiente de envío: 1 factura(s) canceladas');
  end if;
  return jsonb_build_object('factura', f.id, 'numero', v_numero, 'monto', v_monto, 'sobra', greatest(v_sobra, 0),
                            'completa', f.pagado + v_monto >= f.total, 'ya_en_xubio', pg.estado::text in ('CONTABILIZADO', 'CONCILIADO'));
end $$;

-- corregir_proveedor_pago (0036)
create or replace function corregir_proveedor_pago(p_pago uuid, p_proveedor uuid)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; pg pagos; v_nombre text; v_antes text;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  select * into pg from pagos where id = p_pago for update;
  if pg.id is null then raise exception 'Ese pago ya no existe'; end if;
  perform exigir_empresa(pg.empresa_id);
  select nombre into v_nombre from proveedores where id = p_proveedor;
  if v_nombre is null then raise exception 'Indicá el proveedor'; end if;
  if pg.estado::text = 'ANULADO' then raise exception 'El pago está anulado'; end if;
  if pg.gestion = 'HOJA' then raise exception 'Este pago viene de la hoja del Apps Script: se corrige ahí'; end if;
  if exists (select 1 from pagos_facturas where pago_id = pg.id) then raise exception 'Ese pago ya está vinculado a una factura'; end if;
  if pg.estado::text not in ('CARGADO', 'REVISADO', 'PENDIENTE_RALPHARMA') or pg.envio_xubio_en is not null then
    raise exception 'Este pago ya está registrado en Xubio. Si quedó con otro proveedor, primero hay que anular esa orden de pago en Xubio.';
  end if;
  select nombre into v_antes from proveedores where id = pg.proveedor_id;
  update pagos set proveedor_id = p_proveedor, proveedor_destino = v_nombre where id = p_pago;   -- el control de organización lo hace el disparador
  -- (0053) El proveedor nuevo tiene que pasar el control de CUIT de la empresa del pago (después del disparador: si falla, se deshace el cambio).
  perform exigir_control_cuit(pg.empresa_id, p_proveedor, null, 'poner a este proveedor en el pago');
  perform registrar_auditoria(u, 'PAGO_PROVEEDOR_CORREGIDO', 'PAGO', p_pago::text, coalesce(v_antes, pg.proveedor_destino, 'sin proveedor') || ' → ' || v_nombre);
end $$;

-- ---------------------------------------------------------------- Permisos (0021)

revoke execute on function cuit_valido(text), nombre_proveedor_norm(text), nombre_proveedor_parecido(text, text) from public, anon;
grant execute on function cuit_valido(text), nombre_proveedor_norm(text), nombre_proveedor_parecido(text, text) to authenticated, service_role;
revoke execute on function control_cuit(text, uuid, text), control_cuit_factura(uuid) from public, anon;
grant execute on function control_cuit(text, uuid, text), control_cuit_factura(uuid) to authenticated, service_role;
revoke execute on function exigir_control_cuit(text, uuid, text, text) from public, anon, authenticated;
grant execute on function exigir_control_cuit(text, uuid, text, text) to service_role;
revoke execute on function confirmar_cuit_proveedor(text, uuid, text), definir_control_cuit(boolean) from public, anon;
grant execute on function confirmar_cuit_proveedor(text, uuid, text), definir_control_cuit(boolean) to authenticated, service_role;
revoke execute on function registrar_pago(jsonb) from public, anon;
grant execute on function registrar_pago(jsonb) to authenticated, service_role;
revoke execute on function vincular_pago_interno(uuid, uuid, usuarios) from public, anon, authenticated;
grant execute on function vincular_pago_interno(uuid, uuid, usuarios) to service_role;
revoke execute on function corregir_proveedor_pago(uuid, uuid) from public, anon;
grant execute on function corregir_proveedor_pago(uuid, uuid) to authenticated, service_role;
revoke all on facturas_control_cuit from public, anon, authenticated;
grant select on facturas_control_cuit to authenticated;
grant all on facturas_control_cuit to service_role;

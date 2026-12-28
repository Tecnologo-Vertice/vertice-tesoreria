-- 0067 · Fin de la convivencia con la hoja: "la app toma el control".
--
-- Hasta hoy la app convive con el Apps Script: un puente copia cada 10 minutos las filas de la planilla (espejar_*) y cada factura o
-- pago lleva gestion = 'HOJA' (lo maneja la planilla, la copia lo pisa) o 'SISTEMA' (alguien lo tocó acá). Varias funciones bloquean lo
-- que es de la hoja ("se anula / se vincula / se corrige ahí"). Cuando se apaguen el puente y el Apps Script, esos bloqueos dejarían
-- registros trabados para siempre.
--
-- Esta migración NO convierte nada en masa y NO cambia ningún dato: agrega un interruptor por organización, apagado por defecto
-- ("la hoja sigue activa" = el comportamiento de hoy, idéntico). Con el interruptor accionado (terminar_convivencia_hoja, solo ADMIN):
--   · los bloqueos "se hace en la hoja" dejan de aplicar: un pago de la hoja se puede anular, vincular, corregir, asociar a una proyección
--     y dejar revisado en seco como uno del sistema, y al tocarlo pasa a gestion = 'SISTEMA' (explícito, no solo por el disparador);
--   · espejar_facturas, espejar_pagos y espejar_catalogos RECHAZAN la copia (error VH409) y no pisan nada: un puente olvidado prendido no
--     rompe nada;
--   · el N° de OP automático (numero_op_pendientes / aplicar_numero_op_xubio) también toma los pagos que eran de la hoja, porque el
--     Apps Script que lo completaba se apaga.
--   Se puede volver atrás con reanudar_convivencia_hoja (ADMIN).
--
-- NO se toca flujo_lineas_entre ni ninguna regla del Flujo (la prueba compara su definición y su resultado antes y después).
-- Pagos que pasan a SISTEMA después del pase: el Flujo los trata como a cualquier pago del sistema (ver informe de la tanda).
--
-- Funciones redefinidas (siempre desde su última definición vigente; solo cambia la condición de la hoja):
--   anular_pago (0061) · vincular_pago_interno (0059) · corregir_proveedor_pago (0053) · asociar_pago_proyeccion (0041)
--   marcar_pago_revisado (0014) · numero_op_pendientes y aplicar_numero_op_xubio (0037)
--   espejar_facturas / espejar_pagos / espejar_catalogos con organización (0022).
-- Datos: ninguno. Se puede correr dos veces.

-- ---------------------------------------------------------------- 1. El interruptor

alter table organizaciones add column if not exists hoja_activa boolean not null default true;
alter table organizaciones add column if not exists convivencia_terminada_en timestamptz;
alter table organizaciones add column if not exists convivencia_terminada_por text;

-- ¿Sigue activa la hoja para esta organización? Sin organización o inexistente: sí (el comportamiento de siempre).
create or replace function hoja_activa(p_organizacion uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select o.hoja_activa from organizaciones o where o.id = p_organizacion), true)
$$;

-- La de la persona de la sesión; en el servidor, la que dijo el proceso o la única que haya.
create or replace function hoja_activa()
returns boolean language sql stable security definer set search_path = public as $$
  select hoja_activa(coalesce(organizacion_actual(), organizacion_del_proceso(), organizacion_unica()))
$$;

-- Estado para la pantalla: el interruptor y cuánto queda marcado como "de la hoja" (solo para mirar).
create or replace function estado_convivencia_hoja()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare u usuarios; o organizaciones; v_fact integer; v_pagos integer; v_cargados integer;
begin
  u := usuario_actual();
  if u.email is null then raise exception 'Cuenta no habilitada en el sistema'; end if;
  select * into o from organizaciones where id = u.organizacion_id;
  select count(*)::integer into v_fact from facturas f join empresas e on e.id = f.empresa_id
    where e.organizacion_id = u.organizacion_id and f.gestion = 'HOJA';
  select count(*)::integer, count(*) filter (where p.estado::text = 'CARGADO')::integer into v_pagos, v_cargados
    from pagos p join empresas e on e.id = p.empresa_id
    where e.organizacion_id = u.organizacion_id and p.gestion = 'HOJA' and p.estado::text <> 'ANULADO';
  return jsonb_build_object('hoja_activa', o.hoja_activa, 'terminada_en', o.convivencia_terminada_en, 'terminada_por', o.convivencia_terminada_por,
                            'facturas_hoja', v_fact, 'pagos_hoja', v_pagos, 'pagos_hoja_cargados', v_cargados);
end $$;

create or replace function terminar_convivencia_hoja()
returns jsonb language plpgsql security definer set search_path = public as $$
declare u usuarios; v_ya boolean; v_dup integer;
begin
  u := exigir_rol('ADMIN');
  if not ve_todas_las_empresas() then raise exception 'El pase lo hace un administrador que ve todas las empresas'; end if;
  select not hoja_activa into v_ya from organizaciones where id = u.organizacion_id for update;
  if not coalesce(v_ya, false) then
    update organizaciones set hoja_activa = false, convivencia_terminada_en = now(), convivencia_terminada_por = u.nombre
    where id = u.organizacion_id;
    perform registrar_auditoria(u, 'CONVIVENCIA_HOJA_TERMINADA', 'SISTEMA', null,
      'La app toma el control: la copia de la hoja se rechaza y lo que venía de la hoja se gestiona acá');
  end if;
  -- Aviso: pagos de la hoja con una OP que ya tiene otro pago del sistema (al pasar a SISTEMA chocarían con el índice de OP únicas).
  select count(*)::integer into v_dup from pagos h join empresas e on e.id = h.empresa_id
  where e.organizacion_id = u.organizacion_id and h.gestion = 'HOJA' and h.estado::text <> 'ANULADO' and h.xubio_id ~ '^(OP-)?[0-9]+$'
    and exists (select 1 from pagos x where x.empresa_id = h.empresa_id and x.id <> h.id and x.gestion = 'SISTEMA' and x.estado::text <> 'ANULADO'
                  and x.xubio_id ~ '^(OP-)?[0-9]+$' and regexp_replace(x.xubio_id, '^OP-', '') = regexp_replace(h.xubio_id, '^OP-', ''));
  return estado_convivencia_hoja() || jsonb_build_object('op_repetidas', v_dup, 'ya_estaba_terminada', coalesce(v_ya, false));
end $$;

create or replace function reanudar_convivencia_hoja()
returns jsonb language plpgsql security definer set search_path = public as $$
declare u usuarios; v_ya boolean;
begin
  u := exigir_rol('ADMIN');
  if not ve_todas_las_empresas() then raise exception 'El pase lo hace un administrador que ve todas las empresas'; end if;
  select hoja_activa into v_ya from organizaciones where id = u.organizacion_id for update;
  if not coalesce(v_ya, true) then
    update organizaciones set hoja_activa = true, convivencia_terminada_en = null, convivencia_terminada_por = null
    where id = u.organizacion_id;
    perform registrar_auditoria(u, 'CONVIVENCIA_HOJA_REANUDADA', 'SISTEMA', null,
      'Vuelve la convivencia con la hoja: se acepta la copia y los bloqueos de la hoja valen otra vez (lo que ya pasó a SISTEMA queda así)');
  end if;
  return estado_convivencia_hoja();
end $$;

revoke execute on function hoja_activa(uuid), hoja_activa(), estado_convivencia_hoja(), terminar_convivencia_hoja(), reanudar_convivencia_hoja()
  from public, anon;
grant execute on function hoja_activa(), estado_convivencia_hoja(), terminar_convivencia_hoja(), reanudar_convivencia_hoja()
  to authenticated, service_role;
-- La que recibe la organización es solo para el servidor (las funciones de acá la llaman como dueñas).
revoke execute on function hoja_activa(uuid) from authenticated;
grant execute on function hoja_activa(uuid) to service_role;

-- Pasa un pago de la hoja a gestión del sistema (explícito). Solo la llaman las funciones de abajo, ya con la convivencia terminada.
-- Si la OP del pago ya la tiene otro pago del sistema de la empresa, lo dice claro en vez de chocar con el índice único.
create or replace function pasar_pago_a_sistema(p_pago uuid)
returns void language plpgsql security definer set search_path = public as $$
declare pg pagos;
begin
  select * into pg from pagos where id = p_pago;
  if pg.id is null or pg.gestion = 'SISTEMA' then return; end if;
  if pg.estado::text <> 'ANULADO' and pg.xubio_id ~ '^(OP-)?[0-9]+$'
     and exists (select 1 from pagos x where x.empresa_id = pg.empresa_id and x.id <> pg.id and x.gestion = 'SISTEMA' and x.estado::text <> 'ANULADO'
                   and x.xubio_id ~ '^(OP-)?[0-9]+$' and regexp_replace(x.xubio_id, '^OP-', '') = regexp_replace(pg.xubio_id, '^OP-', '')) then
    raise exception 'La OP % ya está asignada a otro pago de la empresa: este pago de la hoja no se puede pasar al sistema hasta resolver la repetida', regexp_replace(pg.xubio_id, '^OP-', '');
  end if;
  update pagos set gestion = 'SISTEMA' where id = p_pago;
end $$;
revoke execute on function pasar_pago_a_sistema(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- 2. La copia de la hoja se rechaza (wrappers de 0022)

create or replace function espejar_facturas(p_filas jsonb, p_organizacion uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform fijar_organizacion_del_proceso(p_organizacion);
  if not hoja_activa(p_organizacion) then
    raise exception 'La convivencia con la hoja terminó: la copia de la hoja ya no se acepta (apagá el puente del Apps Script)' using errcode = 'VH409';
  end if;
  r := espejar_facturas(filas_de_la_organizacion(p_filas, p_organizacion));
  return jsonb_set(r, '{omitidas}', filas_de_otra_organizacion(p_filas, p_organizacion) || (r -> 'omitidas'));
end $$;

create or replace function espejar_pagos(p_filas jsonb, p_organizacion uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform fijar_organizacion_del_proceso(p_organizacion);
  if not hoja_activa(p_organizacion) then
    raise exception 'La convivencia con la hoja terminó: la copia de la hoja ya no se acepta (apagá el puente del Apps Script)' using errcode = 'VH409';
  end if;
  r := espejar_pagos(filas_de_la_organizacion(p_filas, p_organizacion));
  return jsonb_set(r, '{omitidas}', filas_de_otra_organizacion(p_filas, p_organizacion) || (r -> 'omitidas'));
end $$;

create or replace function espejar_catalogos(p jsonb, p_organizacion uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ajena text;
begin
  perform fijar_organizacion_del_proceso(p_organizacion);
  if not hoja_activa(p_organizacion) then
    raise exception 'La convivencia con la hoja terminó: la copia de la hoja ya no se acepta (apagá el puente del Apps Script)' using errcode = 'VH409';
  end if;
  select x ->> 'empresa_id' into v_ajena
  from jsonb_array_elements(coalesce(p -> 'cuentas', '[]'::jsonb) || coalesce(p -> 'origen', '[]'::jsonb) || coalesce(p -> 'porEmpresa', '[]'::jsonb)) x
  where nullif(x ->> 'empresa_id', '') is not null and organizacion_de_empresa(x ->> 'empresa_id') is distinct from p_organizacion
  limit 1;
  if v_ajena is not null then
    raise exception 'Los catálogos traen la empresa %, que no existe o es de otra organización: no se copió nada', v_ajena;
  end if;
  return espejar_catalogos(p);
end $$;

revoke execute on function espejar_facturas(jsonb, uuid), espejar_pagos(jsonb, uuid), espejar_catalogos(jsonb, uuid) from public, anon, authenticated;
grant execute on function espejar_facturas(jsonb, uuid), espejar_pagos(jsonb, uuid), espejar_catalogos(jsonb, uuid) to service_role;

-- ---------------------------------------------------------------- 3. Los bloqueos "se hace en la hoja"

-- anular_pago (0061). Cambia solo el bloqueo de la hoja y deja el pago en gestión del sistema.
create or replace function anular_pago(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; p pagos; r record; c record; v_otros integer; v_en_xubio boolean; v_detalle text;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Falta el motivo de la anulación'; end if;
  select * into p from pagos where id = p_id for update;
  if p.id is null then raise exception 'Pago inexistente'; end if;
  perform exigir_empresa(p.empresa_id);
  if p.gestion = 'HOJA' and hoja_activa(organizacion_de_empresa(p.empresa_id)) then raise exception 'Este pago viene de la hoja del Apps Script: se anula ahí'; end if;
  if p.estado::text = 'CONCILIADO' then raise exception 'Este pago ya está conciliado con el banco: primero hay que desconciliarlo'; end if;
  -- El estado CONCILIADO no lo pone nadie: el cruce con el banco está en movimientos_bancarios.pago_id / movimientos_pagos. Si se anulara,
  -- el débito quedaría apuntando a un pago anulado y saldría del Flujo.
  if pago_vinculado(p_id) then raise exception 'Este pago ya está cruzado con un movimiento del banco: primero hay que desconciliarlo'; end if;
  if p.estado::text = 'ANULADO' then raise exception 'Este pago ya estaba anulado'; end if;
  if p.estado::text not in ('CARGADO', 'REVISADO', 'PENDIENTE_RALPHARMA', 'CONTABILIZADO') then
    raise exception 'Un pago % no se anula acá', p.estado;
  end if;
  if p.envio_xubio_en is not null and p.estado::text <> 'CONTABILIZADO' then raise exception 'El pago se está enviando a Xubio: esperá el resultado'; end if;

  -- (0049) Un cheque ya debitado salió del banco: el pago no se anula (primero se resuelve el cheque).
  for c in select ch.id, ch.numero from cheques ch join cheques_pagos cp on cp.cheque_id = ch.id
           where cp.pago_id = p_id and ch.estado = 'DEBITADO' order by ch.id loop
    raise exception 'El cheque % de este pago ya se debitó: el pago no se puede anular', c.numero;
  end loop;

  -- (0061) ¿Hay algo en Xubio para anular? Un id (numérico, OP-123 o FC-123) y que no sea la carga manual en Ralpharma.
  v_en_xubio := p.estado::text = 'CONTABILIZADO' and coalesce(trim(p.xubio_id), '') ~ '^(OP-|FC-)?[0-9]+$';

  for r in select factura_id, importe from pagos_facturas where pago_id = p_id loop
    update facturas set pagado = greatest(0, pagado - r.importe),
      estado = case when pagado - r.importe <= 0 then 'PARA_PAGAR' else 'PAGADA_PARCIAL' end::estado_factura,
      actualizado_en = now()
    where id = r.factura_id;
  end loop;
  delete from pagos_facturas where pago_id = p_id;
  update pagos set estado = 'ANULADO', anulado_por = u.nombre, anulado_en = now(), motivo_anulacion = trim(p_motivo),
    anulacion_xubio = case when v_en_xubio then 'PENDIENTE' else anulacion_xubio end,
    gestion = 'SISTEMA'   -- (0067) anularlo en la app lo hace del sistema (con la hoja activa ya lo era: el bloqueo de arriba)
  where id = p_id;

  -- (0049) Los cheques vinculados: si solo cubrían este pago se anulan; si cubren otros pagos vivos, solo se desvincula este.
  for c in select ch.* from cheques ch join cheques_pagos cp on cp.cheque_id = ch.id
           where cp.pago_id = p_id and ch.estado in ('EMITIDO', 'ENTREGADO') order by ch.id for update of ch loop
    select count(*) into v_otros from cheques_pagos cp join pagos px on px.id = cp.pago_id
    where cp.cheque_id = c.id and cp.pago_id <> p_id and px.estado::text <> 'ANULADO';
    if v_otros = 0 then
      update cheques set estado = 'ANULADO', anulado_por = u.email, anulado_en = now(),
        motivo_anulacion = 'Pago anulado: ' || trim(p_motivo),
        anulacion_xubio = case when xubio_emision_id is not null or robot_numero_op is not null
                                 or coalesce(robot_op_estado, '') in ('SUBIDO', 'SUBIDO_SIN_APLICAR', 'YA_EN_XUBIO') then 'PENDIENTE' else 'HECHA' end
      where id = c.id;
      perform registrar_auditoria(u, 'ANULAR', 'CHEQUE', c.id::text, 'Pago ' || p_id || ' anulado: ' || trim(p_motivo));
    else
      delete from cheques_pagos where cheque_id = c.id and pago_id = p_id;
      perform registrar_auditoria(u, 'CHEQUE_DESVINCULADO_DE_PAGO', 'CHEQUE', c.id::text, 'Pago ' || p_id || ' anulado: el cheque sigue cubriendo ' || v_otros || ' pago(s)');
    end if;
  end loop;

  -- (0041) Lo que este pago había descontado de una proyección vuelve a ella.
  perform devolver_pago_a_proyeccion(p_id, u);

  v_detalle := trim(p_motivo);
  if v_en_xubio then
    v_detalle := v_detalle || ' · ya estaba contabilizado (Xubio ' || p.xubio_id || '): queda pendiente de anular en Xubio';
  elsif p.estado::text = 'CONTABILIZADO' then
    v_detalle := v_detalle || ' · ya estaba contabilizado (' || coalesce(nullif(trim(p.xubio_id), ''), 'sin id') || '): anularlo también donde se cargó';
  end if;
  perform registrar_auditoria(u, 'PAGO_ANULADO', 'PAGO', p_id::text, v_detalle);
end $$;

revoke execute on function anular_pago(uuid, text) from public, anon;
grant execute on function anular_pago(uuid, text) to authenticated, service_role;

-- vincular_pago_interno (0059). Cambia solo el bloqueo de la hoja y deja el pago en gestión del sistema.
create or replace function vincular_pago_interno(p_pago uuid, p_factura uuid, p_usuario usuarios)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pg pagos; f facturas; v_saldo numeric; v_monto numeric; v_sobra numeric; v_nombre text; v_pct numeric; v_numero text; v_contab boolean;
begin
  select * into pg from pagos where id = p_pago for update;
  select * into f from facturas where id = p_factura for update;
  if pg.id is null then raise exception 'Pago inexistente'; end if;
  if f.id is null then raise exception 'Factura inexistente'; end if;
  perform exigir_empresa(pg.empresa_id);
  if pg.estado::text = 'ANULADO' then raise exception 'El pago está anulado'; end if;
  if pg.gestion = 'HOJA' and hoja_activa(organizacion_de_empresa(pg.empresa_id)) then raise exception 'Este pago viene de la hoja del Apps Script: se vincula ahí'; end if;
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
  -- (0059) Pago ya contabilizado (CONTABILIZADO / CONCILIADO, o con id de Xubio) o con el envío en curso: la forma y la cuenta
  -- con que se cargaron en Xubio no se tocan. Mismo criterio que contabilizar (solo CARGADO/REVISADO se envía) y liberar_pago_xubio.
  v_contab := pg.estado::text in ('CONTABILIZADO', 'CONCILIADO') or pg.envio_xubio_en is not null or coalesce(trim(pg.xubio_id), '') <> '';
  v_monto := least(pg.importe, v_saldo);
  v_sobra := round(pg.importe - v_saldo, 2);
  v_numero := lpad(f.punto_venta::text, 5, '0') || '-' || lpad(f.numero::text, 8, '0');
  select nombre into v_nombre from proveedores where id = f.proveedor_id;
  v_pct := case when f.total > 0 then round(least(100, v_monto / f.total * 100), 2) else 100 end;

  -- (0067) Un pago que venía de la hoja pasa a gestión del sistema al vincularlo (con la hoja activa nunca llega acá).
  perform pasar_pago_a_sistema(pg.id);
  insert into pagos_facturas (pago_id, factura_id, importe) values (pg.id, f.id, v_monto);
  update facturas set pagado = pagado + v_monto,
    estado = (case when pagado + v_monto >= total then 'PAGADA' else 'PAGADA_PARCIAL' end)::estado_factura,
    actualizado_en = now()
  where id = f.id;
  update pagos set
    tipo_pago = 'FACTURA', factura_asociada = v_numero, proveedor_id = coalesce(proveedor_id, f.proveedor_id), proveedor_destino = v_nombre,
    descripcion = 'Pago ' || v_pct || '% Factura ' || v_numero || ' (pago sin FC del ' || to_char(fecha, 'DD/MM/YYYY') || ', vinculado)',
    forma_carga_xubio = case when v_contab then forma_carga_xubio else 'ORDEN_PAGO'::forma_carga_xubio end,
    cuenta_contable = case when v_contab then cuenta_contable else coalesce(nullif(f.cuenta_contable, ''), cuenta_contable) end,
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
                            'completa', f.pagado + v_monto >= f.total, 'ya_en_xubio', pg.estado::text in ('CONTABILIZADO', 'CONCILIADO'), 'en_envio', pg.envio_xubio_en is not null);
end $$;

revoke execute on function vincular_pago_interno(uuid, uuid, usuarios) from public, anon, authenticated;
grant execute on function vincular_pago_interno(uuid, uuid, usuarios) to service_role;

-- corregir_proveedor_pago (0053). Cambia solo el bloqueo de la hoja y deja el pago en gestión del sistema.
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
  if pg.gestion = 'HOJA' and hoja_activa(organizacion_de_empresa(pg.empresa_id)) then raise exception 'Este pago viene de la hoja del Apps Script: se corrige ahí'; end if;
  if exists (select 1 from pagos_facturas where pago_id = pg.id) then raise exception 'Ese pago ya está vinculado a una factura'; end if;
  if pg.estado::text not in ('CARGADO', 'REVISADO', 'PENDIENTE_RALPHARMA') or pg.envio_xubio_en is not null then
    raise exception 'Este pago ya está registrado en Xubio. Si quedó con otro proveedor, primero hay que anular esa orden de pago en Xubio.';
  end if;
  select nombre into v_antes from proveedores where id = pg.proveedor_id;
  perform pasar_pago_a_sistema(pg.id);   -- (0067) no-op si ya era del sistema
  update pagos set proveedor_id = p_proveedor, proveedor_destino = v_nombre where id = p_pago;   -- el control de organización lo hace el disparador
  -- (0053) El proveedor nuevo tiene que pasar el control de CUIT de la empresa del pago (después del disparador: si falla, se deshace el cambio).
  perform exigir_control_cuit(pg.empresa_id, p_proveedor, null, 'poner a este proveedor en el pago');
  perform registrar_auditoria(u, 'PAGO_PROVEEDOR_CORREGIDO', 'PAGO', p_pago::text, coalesce(v_antes, pg.proveedor_destino, 'sin proveedor') || ' → ' || v_nombre);
end $$;

revoke execute on function corregir_proveedor_pago(uuid, uuid) from public, anon;
grant execute on function corregir_proveedor_pago(uuid, uuid) to authenticated, service_role;

-- asociar_pago_proyeccion (0041). Cambia solo el bloqueo de la hoja; el pago pasa a gestión del sistema ANTES de descontar de la proyección
-- (así pago_cuenta_en_flujo lo mira como a uno del sistema).
create or replace function asociar_pago_proyeccion(p_pago uuid, p_proyeccion uuid, p_ocurrencia date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare u usuarios; pg pagos;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  select * into pg from pagos where id = p_pago;
  if pg.id is null then raise exception 'Pago inexistente'; end if;
  perform exigir_empresa(pg.empresa_id);
  if pg.gestion = 'HOJA' then
    if hoja_activa(organizacion_de_empresa(pg.empresa_id)) then raise exception 'Este pago viene de la hoja del Apps Script: se asocia ahí'; end if;
    perform pasar_pago_a_sistema(pg.id);
  end if;
  return aplicar_pago_a_proyeccion(p_pago, p_proyeccion, p_ocurrencia, u);
end $$;

revoke execute on function asociar_pago_proyeccion(uuid, uuid, date) from public, anon;
grant execute on function asociar_pago_proyeccion(uuid, uuid, date) to authenticated, service_role;

-- marcar_pago_revisado (0014). Con la hoja activa, la prueba en seco no cambia quién gestiona el pago (igual que antes). Con la
-- convivencia terminada ya no hay "hoja" que lo siga actualizando: el pago revisado queda del sistema.
create or replace function marcar_pago_revisado(p_id uuid, p_cuenta text, p_forma forma_carga_xubio, p_detalle text, p_usuario text, p_rol rol)
returns void language plpgsql security definer set search_path = public as $$
declare v_gestion text; v_emp text;
begin
  select gestion, empresa_id into v_gestion, v_emp from pagos where id = p_id and estado in ('CARGADO', 'REVISADO') for update;
  if not found then raise exception 'El pago no está pendiente de contabilizar'; end if;
  if v_gestion = 'HOJA' and not hoja_activa(organizacion_de_empresa(v_emp)) then
    perform pasar_pago_a_sistema(p_id);
    v_gestion := 'SISTEMA';
  end if;
  update pagos set estado = 'REVISADO', cuenta_contable = p_cuenta, forma_carga_xubio = p_forma where id = p_id;
  update pagos set gestion = v_gestion where id = p_id and gestion is distinct from v_gestion;
  insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle)
  values (p_usuario, p_rol, 'REVISADO_EN_SECO', 'PAGO', p_id::text, p_detalle);
end $$;

revoke execute on function marcar_pago_revisado(uuid, text, forma_carga_xubio, text, text, rol) from public, anon, authenticated;
grant execute on function marcar_pago_revisado(uuid, text, forma_carga_xubio, text, text, rol) to service_role;

-- ---------------------------------------------------------------- 4. N° de OP automático: también los pagos que eran de la hoja

-- numero_op_pendientes (0037). Con la hoja activa, solo los del sistema (la hoja gobierna su N° de OP). Con la convivencia terminada, el
-- Apps Script que lo completaba se apaga: entran también los que eran de la hoja (siguen siendo los últimos 90 días).
create or replace function numero_op_pendientes(p_organizacion uuid, p_max integer default 200)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_pend jsonb; v_usados jsonb; v_hoja boolean := hoja_activa(p_organizacion);
begin
  if not es_servidor() then raise exception 'Solo lo puede hacer el servidor'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'empresa_id', t.empresa_id, 'fecha', t.fecha, 'importe', t.importe,
           'proveedor', t.proveedor, 'xubio_id', t.xubio_id) order by t.fecha desc), '[]'::jsonb) into v_pend
  from (
    select p.id, p.empresa_id, p.fecha, p.importe, coalesce(pr.nombre, p.proveedor_destino, '') as proveedor, p.xubio_id
    from pagos p
    join empresas e on e.id = p.empresa_id
    left join proveedores pr on pr.id = p.proveedor_id
    where e.organizacion_id = p_organizacion and e.erp = 'XUBIO'
      and p.estado::text in ('CONTABILIZADO', 'CONCILIADO') and p.forma_carga_xubio = 'ORDEN_PAGO'
      and nullif(trim(coalesce(p.numero_op, '')), '') is null
      and p.importe > 0 and p.fecha >= hoy_ar() - 90
      -- Los pagos de la hoja los gobierna la hoja (su NUMERO_OP_ASIENTO no se copia acá): no se les escribe, salvo que la convivencia haya terminado.
      and (p.gestion = 'SISTEMA' or not v_hoja)
      and coalesce(p.xubio_id, '') !~ '^(FC-|RALPHARMA|CARGADO_A_MANO)'
    order by p.fecha desc limit greatest(1, least(coalesce(p_max, 200), 500))
  ) t;
  -- Cada empresa es una cuenta de Xubio con su propia numeración: los usados se cuentan por empresa.
  select coalesce(jsonb_agg(distinct jsonb_build_object('empresa_id', p.empresa_id, 'numero', p.numero_op)), '[]'::jsonb) into v_usados
  from pagos p join empresas e on e.id = p.empresa_id
  where e.organizacion_id = p_organizacion and nullif(trim(coalesce(p.numero_op, '')), '') is not null;
  return jsonb_build_object('pendientes', v_pend, 'usados', v_usados);
end $$;

-- aplicar_numero_op_xubio (0037): mismo criterio. Escribe solo el N° de OP: no cambia quién gestiona el pago.
create or replace function aplicar_numero_op_xubio(p_pago uuid, p_numero text, p_usuario text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare pg pagos; v_num text := trim(coalesce(p_numero, '')); v_usuario text := coalesce(p_usuario, 'Número de OP desde Xubio');
begin
  if not es_servidor() then raise exception 'Solo lo puede hacer el servidor'; end if;
  if v_num = '' or length(v_num) > 40 then raise exception 'Número de OP inválido'; end if;
  select * into pg from pagos where id = p_pago for update;
  if pg.id is null then raise exception 'Pago inexistente'; end if;
  if nullif(trim(coalesce(pg.numero_op, '')), '') is not null then return false; end if;
  if pg.estado::text not in ('CONTABILIZADO', 'CONCILIADO')
     or (pg.gestion <> 'SISTEMA' and hoja_activa(organizacion_de_empresa(pg.empresa_id))) then return false; end if;
  -- Si otro pago de la empresa ya tiene ese número, no se le asigna a este (el índice único también lo impediría).
  if exists (select 1 from pagos where empresa_id = pg.empresa_id and numero_op = v_num and id <> pg.id) then return false; end if;
  update pagos set numero_op = v_num, numero_op_origen = 'XUBIO', numero_op_por = v_usuario, numero_op_en = now(),
    detalle_contabilizacion = coalesce(nullif(detalle_contabilizacion, '') || ' · ', '') || 'N° ' || v_num || ' (automático desde Xubio)'
  where id = p_pago;
  insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle)
  values (v_usuario, 'ADMIN', 'NUMERO_OP_XUBIO', 'PAGO', p_pago::text, 'N° ' || v_num || ' traído desde Xubio');
  return true;
end $$;

revoke execute on function numero_op_pendientes(uuid, integer), aplicar_numero_op_xubio(uuid, text, text) from public, anon, authenticated;
grant execute on function numero_op_pendientes(uuid, integer), aplicar_numero_op_xubio(uuid, text, text) to service_role;

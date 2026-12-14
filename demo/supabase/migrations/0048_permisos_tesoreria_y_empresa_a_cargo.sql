-- 0048 · Tesorería no modifica el Flujo ni las fechas + empresas a cargo por persona (decisión de Brian, 11/12).
--
-- [1] Tesorería (Vivi) ve el Flujo, las facturas, los pagos y los cheques; carga pagos y comprobantes, emite y gestiona cheques
--     y puede asociar un pago a una proyección al cargarlo. NO modifica el Flujo ni cambia fechas. Administración, Controller
--     y Admin no pierden nada. Dirección ya no tenía ninguna de estas (ni aprobar ni modificar).
-- [2] usuarios.empresas_a_cargo (text[]; null = todas las que ve la persona). Sirve para que "Pagos > Para contabilizar"
--     arranque en las empresas que le tocan a cada uno. No se cargan datos de personas acá: se configura aparte.
--
-- INVENTARIO (todas las funciones vigentes cuyo exigir_rol(...) incluía 'TESORERIA', última definición de cada una):
--
-- (b) SE LE SACA TESORERIA (redefinidas abajo, solo cambia la lista de roles, la lógica es idéntica):
--     Flujo:        ajustar_linea_flujo (mover fecha / importe / eliminar; mover el saldo de una factura cambia su fecha de pago),
--                   restaurar_linea_flujo, cambiar_proyeccion, cancelar_proyeccion, crear_proyeccion,
--                   marcar_fila_flujo (filas manuales), cargar_gastos_mes, sacar_foto_flujo_unidad, sacar_fotos_flujo
--     Saldos:       registrar_saldo (el saldo manual / de tenencia es el punto de partida del Flujo)
--     (proyeccion_poner_ajuste y efectuar_descuento_proyeccion son internas y no tienen EXECUTE para la app: quedan
--      cubiertas por cambiar_proyeccion / cancelar_proyeccion.)
--
-- (a) SIGUE IGUAL (Tesorería puede):
--     Pagos:        registrar_pago, anular_pago, adjuntar_comprobante_pago, quitar_comprobante_pago, guardar_numero_op,
--                   corregir_proveedor_pago, vincular_pago_sin_factura, asignar_contraparte, definir_pago_factura (forma de pago,
--                   no fecha), aplicar_nota_credito, guardar_email_proveedor, marcar_mail_preparado
--     Pago contra proyección (al cargarlo): asociar_pago_proyeccion, proyecciones_para_pago
--                   (devolver_pago_a_proyeccion y pago_aplica_proyeccion_pendiente son internas, las llaman registrar_pago y anular_pago)
--     Cheques:      emitir_cheque, anular_cheque, marcar_cheque_debitado, robot_cancelar_corrida, robot_cerrar_sin_aplicar,
--                   robot_pedir_corrida, robot_reintentar_cheque, robot_estado_panel (solo lectura)
--     Bancos y conciliación (no son Flujo): borrar_extracto, clasificar_intereses_remunerada, reclasificar_movimiento,
--                   reconocer_cuentas_propias, sincronizar_capital_fci, marcar_sin_movimientos, registrar_lectura_xubio,
--                   registrar_lecturas_xubio, generar_asiento_bancario, generar_asiento_complemento, generar_asiento_del_dia,
--                   generar_comprobante_gastos
--     Lecturas del Flujo (flujo_control_entre, resumen_flujo_dias, flujo_*): no llevan exigir_rol de escritura; siguen permitidas.
--
-- Aprobar facturas y editar facturas (fecha de vencimiento): ya no incluían a TESORERIA (aprobar_*, editar_factura,
-- corregir_factura, rechazar_factura: APROBADOR / ADMINISTRACION / ADMIN). No cambian.

-- ---------------------------------------------------------------- 1. Empresas a cargo
alter table usuarios add column if not exists empresas_a_cargo text[];
comment on column usuarios.empresas_a_cargo is
  'Empresas de las que se ocupa la persona (ids de empresas). null = todas las que ve. Solo ordena las pantallas (por ejemplo Para contabilizar): lo que puede ver lo decide empresas_visibles().';
-- usuario_actual() devuelve la fila completa de usuarios (returns usuarios): la columna nueva sale sola, sin tocar sus grants.

-- ---------------------------------------------------------------- 2. Tesorería deja de modificar el Flujo y las fechas
-- ajustar_linea_flujo
CREATE OR REPLACE FUNCTION public.ajustar_linea_flujo(p_tipo text, p_id uuid, p_ocurrencia text, p_fecha date, p_importe numeric, p_eliminar boolean, p_motivo text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; v_empresa text; v_prev flujo_ajustes;
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Falta el motivo'; end if;
  v_empresa := linea_proyectada_de(p_tipo, p_id);
  if p_tipo = 'FACTURA' and p_ocurrencia not in ('ANTICIPO', 'SALDO') then raise exception 'Ocurrencia de factura inválida'; end if;
  if p_tipo = 'CHEQUE' and p_ocurrencia <> 'CHEQUE' then raise exception 'Ocurrencia de cheque inválida'; end if;
  if p_fecha is not null and p_fecha < hoy_ar() then raise exception 'No se proyecta en el pasado'; end if;

  -- Mover el saldo de una factura = cambiar su fecha de pago programada (la ven también Pagos y Vencimientos).
  if p_tipo = 'FACTURA' and p_ocurrencia = 'SALDO' and p_fecha is not null and not coalesce(p_eliminar, false) then
    update facturas set fecha_pago = p_fecha, actualizado_en = now() where id = p_id;
    if p_importe is null then
      perform registrar_auditoria(u, 'FLUJO_MOVER', 'FACTURA', p_id::text, 'Fecha de pago ' || to_char(p_fecha, 'DD/MM/YYYY') || ' · ' || p_motivo);
      return;
    end if;
    p_fecha := null;
  end if;

  select * into v_prev from flujo_ajustes where origen_tipo = p_tipo and origen_id = p_id and ocurrencia = p_ocurrencia
    and reemplazado_en is null for update;
  if v_prev.id is not null then update flujo_ajustes set reemplazado_en = now() where id = v_prev.id; end if;
  insert into flujo_ajustes (empresa_id, origen_tipo, origen_id, ocurrencia, fecha_nueva, importe_nuevo, eliminada, motivo, creado_por)
  values (v_empresa, p_tipo, p_id, p_ocurrencia,
          coalesce(p_fecha, case when not coalesce(p_eliminar, false) then v_prev.fecha_nueva end),
          coalesce(abs(p_importe), case when not coalesce(p_eliminar, false) then v_prev.importe_nuevo end),
          coalesce(p_eliminar, false), p_motivo, u.email);
  perform registrar_auditoria(u, case when p_eliminar then 'FLUJO_ELIMINAR' else 'FLUJO_AJUSTAR' end, p_tipo, p_id::text,
                              p_ocurrencia || ' · ' || coalesce(p_fecha::text, '') || ' · ' || coalesce(p_importe::text, '') || ' · ' || p_motivo);
end $function$;
revoke execute on function ajustar_linea_flujo(text,uuid,text,date,numeric,boolean,text) from public, anon;
grant execute on function ajustar_linea_flujo(text,uuid,text,date,numeric,boolean,text) to authenticated, service_role;

-- restaurar_linea_flujo
CREATE OR REPLACE FUNCTION public.restaurar_linea_flujo(p_tipo text, p_id uuid, p_ocurrencia text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios;
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  perform linea_proyectada_de(p_tipo, p_id);
  update flujo_ajustes set reemplazado_en = now()
  where origen_tipo = p_tipo and origen_id = p_id and ocurrencia = p_ocurrencia and reemplazado_en is null;
  perform registrar_auditoria(u, 'FLUJO_RESTAURAR', p_tipo, p_id::text, p_ocurrencia);
end $function$;
revoke execute on function restaurar_linea_flujo(text,uuid,text) from public, anon;
grant execute on function restaurar_linea_flujo(text,uuid,text) to authenticated, service_role;

-- cambiar_proyeccion
CREATE OR REPLACE FUNCTION public.cambiar_proyeccion(p_id uuid, p_ocurrencia date, p_alcance text, p_accion text, p_importe numeric DEFAULT NULL::numeric, p_fecha date DEFAULT NULL::date, p_motivo text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  u usuarios; p proyecciones; o record; v_hoy date := hoy_ar(); v_antes integer; v_ult_antes date; v_nueva uuid; v_imp numeric; v_inicio date; v_borrar boolean;
  v_desc numeric := 0; pn proyecciones; r record; st record;
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  if p_alcance not in ('SOLO_ESTA', 'DESDE_ESTA') then raise exception 'El alcance es SOLO_ESTA o DESDE_ESTA'; end if;
  if p_accion not in ('EDITAR', 'BORRAR') then raise exception 'La acción es EDITAR o BORRAR'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Falta el motivo'; end if;
  v_borrar := p_accion = 'BORRAR';
  if not v_borrar and p_importe is null and p_fecha is null then raise exception 'No hay nada para cambiar: falta el importe o la fecha'; end if;
  if p_importe is not null and p_importe <= 0 then raise exception 'El importe va en positivo: el signo lo pone la proyección'; end if;
  select * into p from proyecciones where id = p_id for update;
  if p.id is null then raise exception 'No encontré la proyección'; end if;
  perform exigir_empresa(p.empresa_id);
  if p.estado <> 'ACTIVA' then raise exception 'La proyección ya no está activa'; end if;
  if p_ocurrencia < v_hoy then raise exception 'No se cambia lo que ya pasó'; end if;
  if p_fecha is not null and p_fecha < v_hoy then raise exception 'No se proyecta en el pasado'; end if;
  select x.* into o from proyeccion_ocurrencias(p, p_ocurrencia, p_ocurrencia) x where x.ocurrencia = p_ocurrencia;
  if o.ocurrencia is null then raise exception 'La proyección no tiene una ocurrencia el %', p_ocurrencia; end if;

  -- Una sola vez (o solo esta): como el Apps Script, una puntual se trata siempre como "solo esta".
  if p_alcance = 'SOLO_ESTA' or p.recurrencia = 'UNICA' then
    if p.recurrencia = 'UNICA' and v_borrar then
      update proyecciones set estado = 'CANCELADA', cancelado_por = u.email, cancelado_en = now(), nota = concat_ws(' · ', nota, p_motivo)
      where id = p_id;
    else
      perform ajustar_linea_flujo('PROYECCION', p_id, p_ocurrencia::text, p_fecha, p_importe, v_borrar, p_motivo);
    end if;
    perform registrar_auditoria(u, 'PROYECCION_CAMBIAR', 'PROYECCION', p_id::text,
      'Solo la del ' || p_ocurrencia || ' · ' || p_accion || coalesce(' · importe ' || p_importe, '') || coalesce(' · al ' || p_fecha, '') || ' · ' || p_motivo);
    return null;
  end if;

  -- Esta y las siguientes.
  select count(*), max(x.ocurrencia) into v_antes, v_ult_antes from proyeccion_ocurrencias(p, p.fecha_inicio, p_ocurrencia - 1) x;
  v_inicio := coalesce(p_fecha, p_ocurrencia);
  if not v_borrar and v_ult_antes is not null and v_inicio <= v_ult_antes then
    raise exception 'La fecha nueva queda antes de la ocurrencia anterior (%): elegí una posterior', v_ult_antes;
  end if;
  if not v_borrar and p.hasta is not null and v_inicio > p.hasta then raise exception 'La fecha nueva queda después del final de la serie'; end if;
  -- (0041) Lo que los pagos ya descontaron de esta ocurrencia.
  select coalesce(sum(x.proyeccion_importe), 0) into v_desc from pagos x
  where x.proyeccion_id = p_id and x.proyeccion_ocurrencia = p_ocurrencia::text and x.proyeccion_aplicada and x.estado::text <> 'ANULADO';
  if not v_borrar and p_fecha is not null and exists (
       select 1 from pagos x where x.proyeccion_id = p_id and x.proyeccion_ocurrencia > p_ocurrencia::text and x.estado::text <> 'ANULADO') then
    raise exception 'Hay pagos asociados a ocurrencias posteriores: no se puede cambiar la fecha de "esta y las siguientes". Cambiá solo esta, o anulá esos pagos';
  end if;
  -- Las excepciones de esta ocurrencia ya no valen (cambia la serie); las de después pasan a la nueva si la fecha no cambió.
  update flujo_ajustes set reemplazado_en = now()
  where origen_tipo = 'PROYECCION' and origen_id = p_id and reemplazado_en is null and ocurrencia = p_ocurrencia::text;
  if v_antes = 0 then
    update proyecciones set estado = 'CANCELADA', cancelado_por = u.email, cancelado_en = now(), nota = concat_ws(' · ', nota, p_motivo)
    where id = p_id;
  else
    update proyecciones set hasta = p_ocurrencia - 1 where id = p_id;
  end if;
  if not v_borrar then
    v_imp := coalesce(p_importe, abs(o.importe)) * case when p.importe < 0 then -1 else 1 end;
    insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, dia_mes,
                              hasta, cuotas, ajuste_pct_mensual, origen, nota, creado_por)
    values (p.empresa_id, p.unidad_id, p.fila_id, p.concepto, p.proveedor_id, v_imp, v_inicio, p.recurrencia,
            case when p.recurrencia = 'MENSUAL' then case when p_fecha is null then p.dia_mes else extract(day from p_fecha)::integer end end,
            p.hasta, case when p.cuotas is not null then p.cuotas - v_antes end, p.ajuste_pct_mensual, p.origen,
            concat_ws(' · ', 'Sigue a ' || left(p_id::text, 8), p_motivo), u.email)
    returning id into v_nueva;
    if p_fecha is null then
      update flujo_ajustes set origen_id = v_nueva
      where origen_tipo = 'PROYECCION' and origen_id = p_id and reemplazado_en is null
        and ocurrencia ~ '^\d{4}-\d{2}-\d{2}$' and ocurrencia::date > p_ocurrencia;
      -- (0041) Los pagos de las ocurrencias de después siguen a su ocurrencia en la serie nueva (la fecha no cambió).
      update pagos set proyeccion_id = v_nueva
      where proyeccion_id = p_id and proyeccion_ocurrencia > p_ocurrencia::text and estado::text <> 'ANULADO';
      -- Cada una de esas ocurrencias queda con su importe (el de la serie nueva) menos lo que los pagos ya descontaron.
      select * into pn from proyecciones where id = v_nueva;
      for r in select x.proyeccion_ocurrencia as oc, sum(x.proyeccion_importe) as d from pagos x
               where x.proyeccion_id = v_nueva and x.proyeccion_ocurrencia > p_ocurrencia::text and x.proyeccion_aplicada and x.estado::text <> 'ANULADO'
               group by x.proyeccion_ocurrencia loop
        select * into st from proyeccion_estado_ocurrencia(pn, r.oc::date);
        if st.existe then
          if st.base - r.d < 0.01 then perform proyeccion_poner_ajuste(pn, r.oc::date, null, true, 'Pagos ya aplicados cubren esta ocurrencia', u);
          else perform proyeccion_poner_ajuste(pn, r.oc::date, st.base - r.d, false, 'Descuento de pagos ya aplicados', u); end if;
        end if;
      end loop;
    end if;
    -- (0041) Los pagos de esta ocurrencia pasan a la primera de la serie nueva, con su descuento.
    if exists (select 1 from pagos x where x.proyeccion_id = p_id and x.proyeccion_ocurrencia = p_ocurrencia::text and x.estado::text <> 'ANULADO') then
      update pagos set proyeccion_id = v_nueva, proyeccion_ocurrencia = v_inicio::text
      where proyeccion_id = p_id and proyeccion_ocurrencia = p_ocurrencia::text and estado::text <> 'ANULADO';
      select * into pn from proyecciones where id = v_nueva;
      if v_desc > 0 then
        if abs(v_imp) - v_desc < 0.01 then
          perform proyeccion_poner_ajuste(pn, v_inicio, null, true, 'Pagos ya aplicados cubren esta ocurrencia', u);
        else
          perform proyeccion_poner_ajuste(pn, v_inicio, abs(v_imp) - v_desc, false, 'Descuento de pagos ya aplicados', u);
        end if;
      end if;
    end if;
  end if;
  -- Lo que quedó sin dueño (se borró, o la fecha cambió): se da de baja para que no se vea como una excepción vigente.
  update flujo_ajustes set reemplazado_en = now()
  where origen_tipo = 'PROYECCION' and origen_id = p_id and reemplazado_en is null
    and ocurrencia ~ '^\d{4}-\d{2}-\d{2}$' and ocurrencia::date > p_ocurrencia;
  perform registrar_auditoria(u, 'PROYECCION_CAMBIAR', 'PROYECCION', p_id::text,
    'Desde el ' || p_ocurrencia || ' · ' || p_accion || coalesce(' · importe ' || p_importe, '') || coalesce(' · al ' || p_fecha, '') ||
    coalesce(' · serie nueva ' || v_nueva, '') || ' · ' || p_motivo);
  return v_nueva;
end $function$;
revoke execute on function cambiar_proyeccion(uuid,date,text,text,numeric,date,text) from public, anon;
grant execute on function cambiar_proyeccion(uuid,date,text,text,numeric,date,text) to authenticated, service_role;

-- cancelar_proyeccion
CREATE OR REPLACE FUNCTION public.cancelar_proyeccion(p_id uuid, p_motivo text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; v_empresa text;
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Falta el motivo'; end if;
  select empresa_id into v_empresa from proyecciones where id = p_id;
  if v_empresa is null then raise exception 'Proyección inexistente'; end if;
  perform exigir_empresa(v_empresa);
  update proyecciones set estado = 'CANCELADA', cancelado_por = u.email, cancelado_en = now(), nota = concat_ws(' · ', nota, p_motivo)
  where id = p_id;
  perform registrar_auditoria(u, 'CANCELAR', 'PROYECCION', p_id::text, p_motivo);
end $function$;
revoke execute on function cancelar_proyeccion(uuid,text) from public, anon;
grant execute on function cancelar_proyeccion(uuid,text) to authenticated, service_role;

-- crear_proyeccion
CREATE OR REPLACE FUNCTION public.crear_proyeccion(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; v_id uuid; v_fila flujo_filas; v_rec text := coalesce(p->>'recurrencia', 'UNICA'); v_origen text := coalesce(p->>'origen', 'MANUAL');
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  perform exigir_empresa(p->>'empresa_id');
  select * into v_fila from flujo_filas where id = (p->>'fila_id')::uuid;
  if v_fila.id is not null and v_fila.manual then
    if v_rec <> 'UNICA' then raise exception 'Esa fila se carga a mano en el Flujo: cargá el importe de un día (sin recurrencia)'; end if;
    if (p->>'fecha_inicio')::date < hoy_ar() then raise exception 'Solo se carga de hoy en adelante'; end if;
    v_origen := 'MANUAL';
  end if;
  insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, dia_mes,
                            hasta, cuotas, ajuste_pct_mensual, origen, nota, creado_por)
  values (p->>'empresa_id', (p->>'unidad_id')::uuid, (p->>'fila_id')::uuid, p->>'concepto', (p->>'proveedor_id')::uuid,
          round((p->>'importe')::numeric, 2), (p->>'fecha_inicio')::date, v_rec,
          (p->>'dia_mes')::integer, (p->>'hasta')::date, (p->>'cuotas')::integer, coalesce((p->>'ajuste_pct_mensual')::numeric, 0),
          v_origen, p->>'nota', u.email)
  returning id into v_id;
  perform registrar_auditoria(u, 'CREAR', 'PROYECCION', v_id::text,
    (p->>'concepto') || ' · ' || (p->>'importe') || case when v_fila.manual then ' · carga manual' else '' end);
  return v_id;
end $function$;
revoke execute on function crear_proyeccion(jsonb) from public, anon;
grant execute on function crear_proyeccion(jsonb) to authenticated, service_role;

-- cargar_gastos_mes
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
    update gastos_mes set usada = true, factura_id = fl.origen_id, resultado = 'CON_FACTURA', fecha_flujo = v_fecha where id = g.id;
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

-- marcar_fila_flujo
CREATE OR REPLACE FUNCTION public.marcar_fila_flujo(p_fila uuid, p_manual boolean, p_persona_fisica boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; f flujo_filas;
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  select * into f from flujo_filas where id = p_fila for update;
  if f.id is null then raise exception 'La fila no existe'; end if;
  perform exigir_empresa(f.empresa_id);
  if f.tipo not in ('CUENTA', 'APERTURA') then raise exception 'Solo las filas de cuenta se marcan'; end if;
  if coalesce(p_persona_fisica, false) and f.tipo <> 'CUENTA' then raise exception 'La fila de las personas físicas tiene que ser una fila de cuenta, no una apertura'; end if;
  if coalesce(p_persona_fisica, false) then
    update flujo_filas set para_persona_fisica = false where unidad_id = f.unidad_id and para_persona_fisica and id <> f.id;
  end if;
  update flujo_filas set manual = coalesce(p_manual, false), para_persona_fisica = coalesce(p_persona_fisica, false) where id = p_fila;
  perform registrar_auditoria(u, 'FLUJO_FILA', 'FLUJO_FILA', p_fila::text,
    f.etiqueta || ' · manual ' || case when coalesce(p_manual, false) then 'sí' else 'no' end ||
    ' · personas físicas ' || case when coalesce(p_persona_fisica, false) then 'sí' else 'no' end);
end $function$;
revoke execute on function marcar_fila_flujo(uuid,boolean,boolean) from public, anon;
grant execute on function marcar_fila_flujo(uuid,boolean,boolean) to authenticated, service_role;

-- sacar_foto_flujo_unidad
CREATE OR REPLACE FUNCTION public.sacar_foto_flujo_unidad(p_unidad uuid, p_forzar boolean DEFAULT false, p_parcial boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; un unidades; v_hoy date := hoy_ar(); v_mes text; v_txt text; v_ini date; v_fin date; v_n integer; v_quien text; v_filas jsonb;
begin
  select * into un from unidades where id = p_unidad;
  if un.id is null then raise exception 'La unidad no existe'; end if;
  if es_servidor() then
    v_quien := 'Sistema (tarea programada)';
  else
    u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
    perform exigir_empresa(un.empresa_id);
    v_quien := u.email;
  end if;
  v_mes := to_char(v_hoy, 'YYYY-MM');
  v_txt := to_char(v_hoy, 'MM/YYYY');
  -- Una sola foto a la vez por unidad y mes (la tarea programada y una persona no se pisan)
  perform pg_advisory_xact_lock(hashtext('flujo_foto:' || p_unidad::text || ':' || v_mes));
  if not coalesce(p_forzar, false) and exists (select 1 from flujo_fotos where unidad_id = p_unidad and mes = v_mes and not parcial) then
    return 'Ya hay foto de ' || v_txt;
  end if;
  v_ini := date_trunc('month', v_hoy)::date;
  v_fin := (v_ini + interval '1 month - 1 day')::date;
  -- El Flujo se calcula una sola vez
  select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_filas from resumen_flujo_dias(p_unidad, v_ini, v_fin) r;
  v_n := jsonb_array_length(v_filas);
  if v_n = 0 then return 'Sin días de ' || v_txt; end if;
  delete from flujo_fotos where unidad_id = p_unidad and mes = v_mes;
  insert into flujo_fotos (empresa_id, unidad_id, mes, dia, ingresos_operativos, costos, gastos_operativos, impuestos, subtotal, socios,
                           intercompany, variacion_caja, parcial, tomada_por)
  select un.empresa_id, p_unidad, v_mes, r.dia, r.ingresos_operativos, r.costos, r.gastos_operativos, r.impuestos, r.subtotal, r.socios,
         r.intercompany, r.variacion_caja, coalesce(p_parcial, false), v_quien
  from jsonb_to_recordset(v_filas) as r(dia date, ingresos_operativos numeric, costos numeric, gastos_operativos numeric, impuestos numeric,
                                        subtotal numeric, socios numeric, intercompany numeric, variacion_caja numeric);
  if u.email is not null then
    perform registrar_auditoria(u, 'FLUJO_FOTO', 'UNIDAD', p_unidad::text,
      un.nombre || ' · ' || v_txt || ' · ' || v_n || ' días' || case when coalesce(p_forzar, false) then ' · reemplazada' else '' end);
  else
    insert into auditoria (usuario, accion, entidad, entidad_id, detalle)
    values (v_quien, 'FLUJO_FOTO', 'UNIDAD', p_unidad::text, un.nombre || ' · ' || v_txt || ' · ' || v_n || ' días');
  end if;
  return 'Foto de ' || v_txt || ': ' || v_n || ' filas';
end $function$;
revoke execute on function sacar_foto_flujo_unidad(uuid,boolean,boolean) from public, anon;
grant execute on function sacar_foto_flujo_unidad(uuid,boolean,boolean) to authenticated, service_role;

-- sacar_fotos_flujo
CREATE OR REPLACE FUNCTION public.sacar_fotos_flujo(p_organizacion uuid DEFAULT NULL::uuid, p_forzar boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_res jsonb := '[]'::jsonb; v_msg text; v_srv boolean := es_servidor();
begin
  if v_srv then
    if p_organizacion is null then raise exception 'Falta la organización'; end if;
  else
    perform exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  end if;
  for r in
    select un.id, un.nombre from unidades un join empresas e on e.id = un.empresa_id
    where un.activa and (case when v_srv then e.organizacion_id = p_organizacion else e.id in (select empresas_visibles()) end)
    order by e.id, un.orden, un.id
  loop
    begin
      v_msg := sacar_foto_flujo_unidad(r.id, p_forzar, false);
    exception when others then
      v_msg := 'Error: ' || sqlerrm;
    end;
    v_res := v_res || jsonb_build_object('unidad_id', r.id, 'unidad', r.nombre, 'resultado', v_msg);
  end loop;
  return v_res;
end $function$;
revoke execute on function sacar_fotos_flujo(uuid,boolean) from public, anon;
grant execute on function sacar_fotos_flujo(uuid,boolean) to authenticated, service_role;

-- registrar_saldo
CREATE OR REPLACE FUNCTION public.registrar_saldo(p_cuenta uuid, p_fecha date, p_saldo numeric, p_origen text DEFAULT 'TENENCIA'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; c cuentas_origen;
begin
  u := exigir_rol('ADMINISTRACION', 'ADMIN');
  if p_origen not in ('TENENCIA', 'MANUAL') then raise exception 'Origen inválido'; end if;
  select * into c from cuentas_origen where id = p_cuenta;
  if c.id is null then raise exception 'Cuenta bancaria inexistente'; end if;
  perform exigir_empresa(c.empresa_id);
  insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, cargado_por)
  values (p_cuenta, p_fecha, c.empresa_id, round(p_saldo, 2), p_origen, u.email)
  on conflict (cuenta_origen_id, fecha) do update
    set saldo = excluded.saldo, origen = excluded.origen, cargado_por = excluded.cargado_por, cargado_en = now();
  perform registrar_auditoria(u, 'SALDO_' || p_origen, 'CUENTA', p_cuenta::text, c.nombre || ' ' || p_fecha || ' · ' || p_saldo);
end $function$;
revoke execute on function registrar_saldo(uuid,date,numeric,text) from public, anon;
grant execute on function registrar_saldo(uuid,date,numeric,text) to authenticated, service_role;


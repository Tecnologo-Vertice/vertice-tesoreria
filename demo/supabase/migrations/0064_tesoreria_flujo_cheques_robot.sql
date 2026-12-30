-- 0064 · Tesorería puede mover y ajustar el Flujo (C-29), estados de cheque Devolución / Vencido / Roll (B-C6),
--        cheque marcado como debitado sin vincular (no se cuenta dos veces), marcar_ralpharma con exigir_empresa
--        y la acción "subidos" del robot (reverificación de las 17 h).
--
-- [1] C-29 · En el Apps Script no hay filtro de roles en el Flujo: Vivi (Tesorería) mueve fechas, ajusta importes, carga gastos y
--     proyecciones igual que Administración y el Controller (lo único que le queda a Administración es la fecha de vencimiento
--     autorizada de la FACTURA, ControlesTesoreria.js:1-10, que no se toca acá). La 0048 (decisión del 11/12) se la había sacado.
--     Se le devuelve a TESORERIA en las 10 funciones que la 0048, la 0050 y la 0057 habían limitado a ADMINISTRACION / CONTROLLER / ADMIN.
--     Solo cambia la lista de roles: la lógica de cada función es idéntica a su última definición vigente.
--     NO cambia: registrar_saldo (saldo manual de una cuenta; queda en Administración, pregunta para Brian) ni editar_factura / fechas de factura.
--
-- [2] B-C6 · Estados de cheque Devolución, Vencido y Roll (Cheques.js:29). En el Apps Script son etiquetas del desplegable ESTADO de la
--     planilla CHEQUES EMITIDOS: el código no hace nada más con ellas (solo "Pagado" pone la fecha de cobro). Acá, para que "se vea igual":
--     el cheque deja de contar como "a debitar" (sale del Flujo proyectado y del saldo actual, como Anulado y Rechazado), no se puede marcar
--     debitado, y se puede volver a abrir. El pago y la factura NO se tocan (lo mismo que el Apps Script).
--
-- [3] Hallazgo medio (a) · Un cheque EMITIDO y el movimiento del banco que es ese mismo débito, sin vínculo entre los dos (el cheque no
--     está marcado debitado), se contaban dos veces en el Flujo: el cheque proyectado y el débito real. El motor (ConectorFlujoV2.js,
--     fechaBanco_) consume el débito del banco contra lo proyectado, no los suma. Ahora se cuentan una sola vez (la del banco) cuando el
--     emparejamiento es de uno a uno: misma cuenta, importe (tolerancia $1), movimiento con categoría CHEQUE_PAGADO, sin número de cheque
--     ni pago vinculado (la misma regla de la vista movimientos_cheque_sugerido). Los cheques DEBITADOS sin vínculo no se tocan: la
--     conciliación (0030, 0032, 0063) los vincula sola con el movimiento dentro de los 3 días, así que ahí no había doble cuenta.
--     Solo cambia flujo_lineas_entre (parte de la 0047, que es la vigente; el cambio de mes va aparte, en la 0065).
--
-- [3b] Pagos entre cuentas propias (pagos.entre_cuentas, 0062): no son pagos para el Flujo. El motor los excluye como "Transferencia propia"
--     (ConectorFlujoV2.js:169). Se sacan de las dos ramas de pagos de flujo_lineas_entre (real y "pago cargado, falta Xubio"); el débito del banco
--     de ese pago entra como movimiento del banco (una transferencia propia más). Depende de la 0062.
--
-- [4] Hallazgo medio (e) · marcar_ralpharma sin exigir_empresa. (registrar_pago ya queda cubierta por el trigger trg_aislar_pagos en el
--     insert; la línea explícita se agrega cuando se toque registrar_pago por otro motivo: ver informe.)
--
-- [5] Robot · acción "subidos" (robot Code.js:373-406): las órdenes de pago que subió el robot en los últimos N días (por defecto 30),
--     agrupadas por empresa y N° de OP. Solo lectura. La función de Netlify la entrega únicamente con ROBOT_ECHEQS_ENVIO_REAL encendido.
--
-- Permisos (0021 y 0051): toda función redefinida o nueva con revoke a public y anon y grant explícito. Re-ejecutable.

-- Por si se aplica sin la 0062: la columna que usa el Flujo para sacar los pagos entre cuentas propias.
alter table pagos add column if not exists entre_cuentas boolean not null default false;

-- ================================================================ [1] Tesorería en el Flujo

-- ajustar_linea_flujo (última definición: 0048)
CREATE OR REPLACE FUNCTION public.ajustar_linea_flujo(p_tipo text, p_id uuid, p_ocurrencia text, p_fecha date, p_importe numeric, p_eliminar boolean, p_motivo text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; v_empresa text; v_prev flujo_ajustes;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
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

-- restaurar_linea_flujo (última definición: 0048)
CREATE OR REPLACE FUNCTION public.restaurar_linea_flujo(p_tipo text, p_id uuid, p_ocurrencia text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  perform linea_proyectada_de(p_tipo, p_id);
  update flujo_ajustes set reemplazado_en = now()
  where origen_tipo = p_tipo and origen_id = p_id and ocurrencia = p_ocurrencia and reemplazado_en is null;
  perform registrar_auditoria(u, 'FLUJO_RESTAURAR', p_tipo, p_id::text, p_ocurrencia);
end $function$;

-- cambiar_proyeccion (última definición: 0048)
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
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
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

-- cancelar_proyeccion (última definición: 0048)
CREATE OR REPLACE FUNCTION public.cancelar_proyeccion(p_id uuid, p_motivo text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; v_empresa text;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Falta el motivo'; end if;
  select empresa_id into v_empresa from proyecciones where id = p_id;
  if v_empresa is null then raise exception 'Proyección inexistente'; end if;
  perform exigir_empresa(v_empresa);
  update proyecciones set estado = 'CANCELADA', cancelado_por = u.email, cancelado_en = now(), nota = concat_ws(' · ', nota, p_motivo)
  where id = p_id;
  perform registrar_auditoria(u, 'CANCELAR', 'PROYECCION', p_id::text, p_motivo);
end $function$;

-- crear_proyeccion (última definición: 0048)
CREATE OR REPLACE FUNCTION public.crear_proyeccion(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; v_id uuid; v_fila flujo_filas; v_rec text := coalesce(p->>'recurrencia', 'UNICA'); v_origen text := coalesce(p->>'origen', 'MANUAL');
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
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

-- cargar_gastos_mes (última definición: 0050)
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
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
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

-- marcar_fila_flujo (última definición: 0048)
CREATE OR REPLACE FUNCTION public.marcar_fila_flujo(p_fila uuid, p_manual boolean, p_persona_fisica boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare u usuarios; f flujo_filas;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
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

-- sacar_foto_flujo_unidad (última definición: 0048)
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
    u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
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

-- sacar_fotos_flujo (última definición: 0048)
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
    perform exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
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

-- cambiar_estado_proyeccion (última definición: 0057)
create or replace function public.cambiar_estado_proyeccion(p_id uuid, p_estado text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare u usuarios; v_empresa text; v_actual text;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  if p_estado is null or p_estado not in ('ACTIVA', 'PAUSADA') then raise exception 'El estado tiene que ser ACTIVA o PAUSADA'; end if;
  select empresa_id, estado into v_empresa, v_actual from proyecciones where id = p_id for update;
  if v_empresa is null then raise exception 'Proyección inexistente'; end if;
  perform exigir_empresa(v_empresa);
  if v_actual = 'CANCELADA' then raise exception 'La proyección está dada de baja: no se puede pausar ni activar'; end if;
  if v_actual = p_estado then return; end if; -- ya estaba así: no cambia nada ni deja auditoría
  update proyecciones set estado = p_estado where id = p_id;
  perform registrar_auditoria(u, case when p_estado = 'PAUSADA' then 'PROYECCION_PAUSADA' else 'PROYECCION_ACTIVADA' end,
                              'PROYECCION', p_id::text, v_actual || ' → ' || p_estado);
end $function$;

revoke execute on function ajustar_linea_flujo(text, uuid, text, date, numeric, boolean, text) from public, anon;
grant execute on function ajustar_linea_flujo(text, uuid, text, date, numeric, boolean, text) to authenticated, service_role;
revoke execute on function restaurar_linea_flujo(text, uuid, text) from public, anon;
grant execute on function restaurar_linea_flujo(text, uuid, text) to authenticated, service_role;
revoke execute on function cambiar_proyeccion(uuid, date, text, text, numeric, date, text) from public, anon;
grant execute on function cambiar_proyeccion(uuid, date, text, text, numeric, date, text) to authenticated, service_role;
revoke execute on function cancelar_proyeccion(uuid, text) from public, anon;
grant execute on function cancelar_proyeccion(uuid, text) to authenticated, service_role;
revoke execute on function crear_proyeccion(jsonb) from public, anon;
grant execute on function crear_proyeccion(jsonb) to authenticated, service_role;
revoke execute on function cargar_gastos_mes(uuid, integer, integer, text, jsonb) from public, anon;
grant execute on function cargar_gastos_mes(uuid, integer, integer, text, jsonb) to authenticated, service_role;
revoke execute on function marcar_fila_flujo(uuid, boolean, boolean) from public, anon;
grant execute on function marcar_fila_flujo(uuid, boolean, boolean) to authenticated, service_role;
revoke execute on function sacar_foto_flujo_unidad(uuid, boolean, boolean) from public, anon;
grant execute on function sacar_foto_flujo_unidad(uuid, boolean, boolean) to authenticated, service_role;
revoke execute on function sacar_fotos_flujo(uuid, boolean) from public, anon;
grant execute on function sacar_fotos_flujo(uuid, boolean) to authenticated, service_role;
revoke execute on function cambiar_estado_proyeccion(uuid, text) from public, anon;
grant execute on function cambiar_estado_proyeccion(uuid, text) to authenticated, service_role;

-- ================================================================ [2] Estados de cheque: Devolución, Vencido, Roll

do $$
declare v_con text;
begin
  for v_con in select c.conname from pg_constraint c
               where c.conrelid = 'public.cheques'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%EMITIDO%ENTREGADO%' loop
    execute format('alter table cheques drop constraint %I', v_con);
  end loop;
  alter table cheques add constraint cheques_estado_check
    check (estado in ('EMITIDO', 'ENTREGADO', 'DEBITADO', 'ANULADO', 'RECHAZADO', 'DEVOLUCION', 'VENCIDO', 'ROLL'));
end $$;

-- Cambia el estado de un cheque abierto a DEVOLUCION, VENCIDO o ROLL, o lo vuelve a abrir (EMITIDO). Debitado, anulado y rechazado
-- tienen sus propios caminos (marcar_cheque_debitado, anular_cheque). No toca el pago ni la factura: igual que el desplegable del Apps Script.
create or replace function cambiar_estado_cheque(p_id uuid, p_estado text, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; ch cheques; v_estado text := upper(btrim(coalesce(p_estado, ''))); v_nota text;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  if v_estado not in ('DEVOLUCION', 'VENCIDO', 'ROLL', 'EMITIDO') then
    raise exception 'Estado no válido: usá Devolución, Vencido, Roll o volver a abrir el cheque';
  end if;
  select * into ch from cheques where id = p_id for update;
  if ch.id is null then raise exception 'Cheque inexistente'; end if;
  perform exigir_empresa(ch.empresa_id);
  if v_estado = 'EMITIDO' then
    if ch.estado not in ('DEVOLUCION', 'VENCIDO', 'ROLL') then raise exception 'El cheque está %: solo se vuelve a abrir uno en Devolución, Vencido o Roll', ch.estado; end if;
  else
    if ch.estado not in ('EMITIDO', 'ENTREGADO') then raise exception 'El cheque está %: solo se cambia el estado de uno abierto', ch.estado; end if;
  end if;
  v_nota := '[' || to_char(hoy_ar(), 'DD/MM/YYYY') || '] ' || case v_estado when 'DEVOLUCION' then 'Devolución' when 'VENCIDO' then 'Vencido' when 'ROLL' then 'Roll' else 'Vuelto a abrir' end
            || coalesce(': ' || nullif(btrim(p_motivo), ''), '');
  update cheques set estado = v_estado,
    observaciones = left(coalesce(nullif(observaciones, '') || ' · ', '') || v_nota, 500)
  where id = p_id;
  perform registrar_auditoria(u, 'CHEQUE_ESTADO', 'CHEQUE', p_id::text, ch.numero || ' · ' || ch.estado || ' → ' || v_estado || coalesce(' · ' || nullif(btrim(p_motivo), ''), ''));
end $$;
revoke execute on function cambiar_estado_cheque(uuid, text, text) from public, anon;
grant execute on function cambiar_estado_cheque(uuid, text, text) to authenticated, service_role;

-- Un pago no se cubre con cheques por más que su importe: los cheques en Devolución, Vencido o Roll tampoco cuentan
-- (así se puede emitir el cheque que lo reemplaza). Igual a la 0031 (única definición), con la lista de estados ampliada.
create or replace function emitir_cheque(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare u usuarios; v_id uuid; v_org uuid; v_acr uuid; v_suma numeric;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  perform exigir_empresa(p->>'empresa_id');
  select organizacion_id into v_org from empresas where id = p->>'empresa_id';
  v_acr := coalesce((p->>'acreedor_id')::uuid, acreedor_para(v_org, (p->>'proveedor_id')::uuid, p->>'beneficiario'));
  insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, acreedor_id, proveedor_id, beneficiario, importe,
                       fecha_emision, fecha_pago, origen, observaciones, creado_por)
  values (p->>'empresa_id', (p->>'cuenta_origen_id')::uuid, p->>'tipo', trim(p->>'numero'), v_acr, (p->>'proveedor_id')::uuid,
          trim(p->>'beneficiario'), round((p->>'importe')::numeric, 2), (p->>'fecha_emision')::date, (p->>'fecha_pago')::date,
          coalesce(p->>'origen', 'PAGO'), p->>'observaciones', u.email)
  returning id into v_id;
  insert into cheques_pagos (cheque_id, pago_id, importe)
  select v_id, (x->>'pago_id')::uuid, round((x->>'importe')::numeric, 2) from jsonb_array_elements(coalesce(p->'pagos', '[]')) x;
  if exists (select 1 from cheques_pagos cp join pagos pg on pg.id = cp.pago_id where cp.cheque_id = v_id and pg.empresa_id <> p->>'empresa_id') then
    raise exception 'Un pago del lote es de otra empresa';
  end if;
  select sum(importe) into v_suma from cheques_pagos where cheque_id = v_id;
  if v_suma is not null and v_suma <> round((p->>'importe')::numeric, 2) then
    raise exception 'Los pagos del lote suman % y el cheque es de %', v_suma, p->>'importe';
  end if;
  if exists (select 1 from cheques_pagos cp join cheques ch on ch.id = cp.cheque_id join pagos pg on pg.id = cp.pago_id
             where cp.pago_id in (select x.pago_id from cheques_pagos x where x.cheque_id = v_id)
               and ch.estado not in ('ANULADO', 'RECHAZADO', 'DEVOLUCION', 'VENCIDO', 'ROLL')
             group by cp.pago_id, pg.importe having sum(cp.importe) > pg.importe) then
    raise exception 'Un pago del lote ya está cubierto por otro cheque';
  end if;
  perform registrar_auditoria(u, 'EMITIR_CHEQUE', 'CHEQUE', v_id::text, (p->>'tipo') || ' ' || (p->>'numero') || ' · ' || (p->>'importe'));
  return v_id;
end $$;
revoke execute on function emitir_cheque(jsonb) from public, anon;
grant execute on function emitir_cheque(jsonb) to authenticated, service_role;

-- Saldo actual (0042): los cheques en Devolución, Vencido o Roll no se debitan. Es la definición de la 0042 con esa sola condición.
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
  where ch.estado not in ('ANULADO', 'RECHAZADO', 'DEVOLUCION', 'VENCIDO', 'ROLL')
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
    and p.medio::text in ('TRANSFERENCIA', 'DEBITO') and not coalesce(p.entre_cuentas, false)  -- (0064) entre cuentas propias: no es salida de caja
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

-- ================================================================ [3] Flujo: cheque emitido sin vincular, una sola vez
-- Es flujo_lineas_entre de la 0047 (última definición vigente) con estos cambios (el cambio de mes NO está acá: va en la 0065): la CTE chq_pareados y su uso en la rama de cheques emitidos.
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
                                                and t.origen_tipo <> 'PAGO'   -- (0047) el pago cargado vencido consume en su mes, como el pago real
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

-- ================================================================ [4] marcar_ralpharma con exigir_empresa
-- Igual a la 0003 (única definición); suma exigir_empresa del pago. Si el pago no existe responde lo mismo que antes (no revela nada).
create or replace function marcar_ralpharma(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; v_empresa text;
begin
  u := exigir_rol('ADMINISTRACION', 'ADMIN');
  select empresa_id into v_empresa from pagos where id = p_id;
  if v_empresa is null then raise exception 'El pago no está pendiente de Ralpharma'; end if;
  perform exigir_empresa(v_empresa);
  update pagos set estado = 'CONTABILIZADO', xubio_id = 'RALPHARMA', contabilizado_por = u.nombre, contabilizado_en = now()
  where id = p_id and estado = 'PENDIENTE_RALPHARMA';
  if not found then raise exception 'El pago no está pendiente de Ralpharma'; end if;
  perform registrar_auditoria(u, 'CARGADO_RALPHARMA', 'PAGO', p_id::text, 'Carga manual confirmada en Ralpharma');
end $$;
revoke execute on function marcar_ralpharma(uuid) from public, anon;
grant execute on function marcar_ralpharma(uuid) to authenticated, service_role;

-- ================================================================ [5] Robot · acción "subidos"
-- Órdenes de pago que subió el robot (pagos en SUBIDO con la marca del robot) en los últimos p_dias días, agrupadas por empresa y N° de OP.
-- Mismo formato que robotSubidos_ del Apps Script: { empresa, numeroOP, cheque, proveedor, importe, facturas, filas, fechaRobot, faltaAplicar }.
-- Solo lectura; solo la llama el servidor (service_role), como robot_grupos_op.
create or replace function robot_subidos(p_org uuid, p_dias integer default 30)
returns jsonb language sql stable security definer set search_path = public as $$
  with filas as (
    select coalesce(nullif(robot_nombre_empresa(e.nombre), ''), e.nombre) as empresa,
           coalesce(nullif(btrim(ch.robot_numero_op), ''), nullif(btrim(pg.numero_op), '')) as numero_op,
           coalesce(nullif(btrim(ch.numero), ''), nullif(btrim(pg.numero_cheque), ''), '') as cheque,
           coalesce(nullif(btrim(pr.nombre), ''), nullif(btrim(pg.proveedor_destino), ''), '') as proveedor,
           pg.id as pago_id, pg.importe, pg.robot_echeq_en,
           (upper(coalesce(pg.xubio_detalle, '')) like '%FALTA APLICAR%' or ch.robot_op_estado = 'SUBIDO_SIN_APLICAR') as falta,
           (select coalesce(array_agg(distinct coalesce(fa.letra::text || '-', '') || lpad(fa.punto_venta::text, 5, '0') || '-' || lpad(fa.numero::text, 8, '0')), '{}')
            from pagos_facturas pf join facturas fa on fa.id = pf.factura_id where pf.pago_id = pg.id) as facturas
    from pagos pg
    join empresas e on e.id = pg.empresa_id
    left join proveedores pr on pr.id = pg.proveedor_id
    left join lateral (select c.* from cheques_pagos cp join cheques c on c.id = cp.cheque_id where cp.pago_id = pg.id order by c.id limit 1) ch on true
    where e.organizacion_id = p_org and e.erp = 'XUBIO' and e.robot_echeqs
      and pg.estado::text <> 'ANULADO' and upper(btrim(coalesce(pg.estado_xubio_pago, ''))) = 'SUBIDO'
      and pg.robot_echeq_en is not null
      and (pg.robot_echeq_en at time zone 'America/Argentina/Buenos_Aires')::date >= hoy_ar() - greatest(1, least(coalesce(p_dias, 30), 365))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'empresa', g.empresa, 'numeroOP', g.numero_op, 'cheque', g.cheque, 'proveedor', g.proveedor, 'importe', g.importe,
           'facturas', g.facturas, 'filas', g.filas, 'fechaRobot', g.fecha_robot, 'faltaAplicar', g.falta) order by g.empresa, g.numero_op), '[]'::jsonb)
  from (
    select f.empresa, f.numero_op, min(f.cheque) as cheque, min(f.proveedor) as proveedor, round(sum(f.importe), 2) as importe,
           (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from filas f2 cross join lateral unnest(f2.facturas) x
            where f2.empresa = f.empresa and f2.numero_op = f.numero_op) as facturas,
           jsonb_agg(f.pago_id::text order by f.pago_id) as filas,
           (min(f.robot_echeq_en) at time zone 'America/Argentina/Buenos_Aires')::date::text as fecha_robot,
           bool_or(f.falta) as falta
    from filas f
    where f.numero_op is not null            -- sin N° de OP no hay qué buscar en Xubio
    group by f.empresa, f.numero_op
  ) g
$$;
revoke execute on function robot_subidos(uuid, integer) from public, anon, authenticated;
grant execute on function robot_subidos(uuid, integer) to service_role;

-- Si la 0068 (historial de la planilla) ya está aplicada, el "create or replace" de flujo_lineas_entre de arriba le pisó la envoltura:
-- se vuelve a armar. Antes de la 0068 no hace nada.
do $$ begin
  if to_regprocedure('public.envolver_flujo_historico()') is not null then perform public.envolver_flujo_historico(); end if;
end $$;

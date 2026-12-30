-- 0073 · Tres arreglos pedidos por el equipo.
--   [A] marcar_ralpharma también confirma los pagos de empresas de Ralpharma que vinieron del sistema anterior (CARGADO o REVISADO).
--   [B] La factura que se aprueba ya no se vincula sola con un pago sin factura: se avisa y lo vincula una persona.
--   [C] corregir_factura_xubio: corregir una factura aprobada que Xubio rechazó, para volver a subirla. Columna facturas.fecha_contable.
-- Se puede correr dos veces. Funciones redefinidas desde su última definición: marcar_ralpharma (0064),
-- aprobar_factura_y_vincular de 5 argumentos (0041) y de 4 (0036).

-- ================================================================ [A] marcar_ralpharma
-- No toca gestion: pasar a SISTEMA un pago que vino de la hoja lo metería en el Flujo. El disparador pagos_gestion_sistema (0008)
-- lo marca al cambiar el estado; se lo saltea con vertice.espejo = 'si' (solo ese disparador de pagos lo mira) en ese único update.
create or replace function marcar_ralpharma(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; v_empresa text; v_estado text; v_gestion text;
begin
  u := exigir_rol('ADMINISTRACION', 'ADMIN');
  select empresa_id, estado::text, gestion into v_empresa, v_estado, v_gestion from pagos where id = p_id for update;
  if v_empresa is null then raise exception 'El pago no está pendiente de Ralpharma'; end if;
  perform exigir_empresa(v_empresa);
  -- Los CARGADO y REVISADO de la hoja: con la hoja activa la copia los pisaría. Los PENDIENTE_RALPHARMA siguen como siempre.
  if v_estado in ('CARGADO', 'REVISADO') and v_gestion = 'HOJA' and hoja_activa(organizacion_de_empresa(v_empresa))
     and exists (select 1 from empresas e where e.id = v_empresa and e.erp = 'RALPHARMA') then
    raise exception 'Mientras la hoja del sistema anterior esté activa, esto se hace ahí';
  end if;
  perform set_config('vertice.espejo', 'si', true);
  update pagos set estado = 'CONTABILIZADO', xubio_id = 'RALPHARMA', contabilizado_por = u.nombre, contabilizado_en = now()
  where id = p_id
    and (estado = 'PENDIENTE_RALPHARMA'
         or (estado in ('CARGADO', 'REVISADO') and exists (select 1 from empresas e where e.id = v_empresa and e.erp = 'RALPHARMA')));
  if not found then raise exception 'El pago no está pendiente de Ralpharma'; end if;
  perform set_config('vertice.espejo', '', true);
  perform registrar_auditoria(u, 'CARGADO_RALPHARMA', 'PAGO', p_id::text, 'Carga manual confirmada en Ralpharma');
end $$;
revoke execute on function marcar_ralpharma(uuid) from public, anon;
grant execute on function marcar_ralpharma(uuid) to authenticated, service_role;

-- ================================================================ [B] Aprobar sin vincular solo
create or replace function aprobar_factura_y_vincular(p_id uuid, p_cuenta text, p_metodo metodo_pago, p_dias integer, p_fecha_pago date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare u usuarios; r jsonb; f facturas; v_n integer; v_msg text;
begin
  u := exigir_rol('APROBADOR', 'ADMIN', 'ADMINISTRACION');
  r := aprobar_factura_interna(p_id, p_cuenta, p_metodo, p_dias, true, p_fecha_pago, true);
  select * into f from facturas where id = p_id;
  if f.estado in ('PARA_PAGAR', 'PAGADA_PARCIAL') and f.tipo not ilike 'nota de cr%' then
    select count(*) into v_n from pagos_sin_factura s where s.empresa_id = f.empresa_id and s.proveedor_id = f.proveedor_id;
    if v_n > 0 then
      v_msg := case when v_n = 1 then 'Hay un pago sin factura de este proveedor' else 'Hay ' || v_n || ' pagos sin factura de este proveedor' end
               -- Vincula Tesorería o Administración: a quien solo aprueba se le pide que avise.
               || case when u.rol::text in ('TESORERIA', 'ADMINISTRACION', 'ADMIN') then ': si corresponde, vinculalo desde la factura en Para pagar.'
                       else ': avisale a Tesorería para que lo vincule desde Para pagar.' end;
    end if;
  end if;
  return r || jsonb_build_object('mensaje', v_msg);
end $$;
revoke execute on function aprobar_factura_y_vincular(uuid, text, metodo_pago, integer, date) from public, anon;
grant execute on function aprobar_factura_y_vincular(uuid, text, metodo_pago, integer, date) to authenticated, service_role;

-- La de 4 argumentos (sin fecha de pago) quedó solo para el servidor en la 0041: tampoco vincula.
create or replace function aprobar_factura_y_vincular(p_id uuid, p_cuenta text, p_metodo metodo_pago, p_dias integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare u usuarios; r jsonb; f facturas; v_n integer; v_msg text;
begin
  u := exigir_rol('APROBADOR', 'ADMIN', 'ADMINISTRACION');
  r := aprobar_factura_interna(p_id, p_cuenta, p_metodo, p_dias, true);
  select * into f from facturas where id = p_id;
  if f.estado in ('PARA_PAGAR', 'PAGADA_PARCIAL') and f.tipo not ilike 'nota de cr%' then
    select count(*) into v_n from pagos_sin_factura s where s.empresa_id = f.empresa_id and s.proveedor_id = f.proveedor_id;
    if v_n > 0 then
      v_msg := case when v_n = 1 then 'Hay un pago sin factura de este proveedor' else 'Hay ' || v_n || ' pagos sin factura de este proveedor' end
               -- Vincula Tesorería o Administración: a quien solo aprueba se le pide que avise.
               || case when u.rol::text in ('TESORERIA', 'ADMINISTRACION', 'ADMIN') then ': si corresponde, vinculalo desde la factura en Para pagar.'
                       else ': avisale a Tesorería para que lo vincule desde Para pagar.' end;
    end if;
  end if;
  return r || jsonb_build_object('mensaje', v_msg);
end $$;
revoke execute on function aprobar_factura_y_vincular(uuid, text, metodo_pago, integer) from public, anon, authenticated;
grant execute on function aprobar_factura_y_vincular(uuid, text, metodo_pago, integer) to service_role;

-- ================================================================ [C] Corregir una factura que Xubio rechazó
-- fecha_contable: la que se manda a Xubio como fecha fiscal cuando la del comprobante cae antes del cierre contable.
alter table facturas add column if not exists fecha_contable date;
-- Letra, punto de venta y número que tuvo antes de corregirse: el control de duplicados de la subida los busca también en Xubio.
alter table facturas add column if not exists numeros_anteriores jsonb not null default '[]'::jsonb;

-- p: cuenta_contable, codigo_producto, tipo, letra, punto_venta, numero, fecha_contable (lo que no viene no se toca).
create or replace function corregir_factura_xubio(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; f facturas; n facturas; v_cuenta text; v_tipo text; v_contable date; v_letra text; v_pv integer; v_num integer; v_anterior jsonb;
begin
  u := exigir_rol('ADMINISTRACION', 'ADMIN');
  select * into f from facturas where id = p_id for update;
  if f.id is null then raise exception 'Factura inexistente'; end if;
  perform exigir_empresa(f.empresa_id);
  if not exists (select 1 from empresas e where e.id = f.empresa_id and e.erp = 'XUBIO') then raise exception 'La empresa de la factura no usa Xubio'; end if;
  if f.cuenta_origen_extracto_id is not null then raise exception 'Los comprobantes del extracto se corrigen desde Bancos'; end if;
  if f.gestion = 'HOJA' and hoja_activa(organizacion_de_empresa(f.empresa_id)) then
    raise exception 'Mientras la hoja del sistema anterior esté activa, esto se hace ahí';
  end if;
  if f.estado not in ('PARA_PAGAR', 'PAGADA_PARCIAL', 'PAGADA') or f.estado_xubio is distinct from 'ERROR'
     or coalesce(f.xubio_id, '') <> '' or f.xubio_envio_en is not null then
    raise exception 'Solo se corrige una factura aprobada que Xubio rechazó y sin envío pendiente de confirmar';
  end if;
  v_cuenta := coalesce(nullif(trim(p ->> 'cuenta_contable'), ''), f.cuenta_contable);
  v_tipo := coalesce(nullif(trim(p ->> 'tipo'), ''), f.tipo);
  -- Una factura aprobada no se convierte en nota de crédito ni al revés: cambian los saldos y lo pagado.
  if (v_tipo ilike 'nota de cr%') <> (f.tipo ilike 'nota de cr%') then
    raise exception 'No se puede cambiar entre factura y nota de crédito una vez aprobada';
  end if;
  if coalesce((p ->> 'numero')::int, f.numero) <= 0 then raise exception 'Falta el número del comprobante'; end if;
  if coalesce((p ->> 'punto_venta')::int, f.punto_venta) < 0 then raise exception 'El punto de venta no puede ser negativo'; end if;
  v_contable := case when p ? 'fecha_contable' then nullif(p ->> 'fecha_contable', '')::date else f.fecha_contable end;
  if p ? 'fecha_contable' and v_contable < f.fecha then
    raise exception 'La fecha contable no puede ser anterior a la fecha del comprobante (%)', to_char(f.fecha, 'DD/MM/YYYY');
  end if;
  if p ? 'fecha_contable' and v_contable > hoy_ar() then raise exception 'La fecha contable no puede ser posterior a hoy'; end if;
  -- Corregir para Xubio no cambia quién gestiona la factura: el disparador de facturas la pasaría a SISTEMA al cambiar la cuenta.
  perform set_config('vertice.espejo', 'si', true);
  -- La letra: la que vino; si no vino y cambia el tipo, la del tipo nuevo cuando termina en una letra suelta (como al editar).
  v_letra := case when p ? 'letra' then nullif(upper(left(trim(p ->> 'letra'), 1)), '')
                  when v_tipo is distinct from f.tipo then coalesce(substring(v_tipo from ' ([A-EM])$'), f.letra::text)
                  else f.letra::text end;
  v_pv := coalesce((p ->> 'punto_venta')::int, f.punto_venta);
  v_num := coalesce((p ->> 'numero')::int, f.numero);
  v_anterior := case when v_letra is distinct from f.letra::text or v_pv is distinct from f.punto_venta or v_num is distinct from f.numero
                     then jsonb_build_object('letra', f.letra, 'punto_venta', f.punto_venta, 'numero', f.numero) end;
  begin
    update facturas set
      cuenta_contable = v_cuenta,
      codigo_producto = case when p ? 'codigo_producto' then nullif(trim(p ->> 'codigo_producto'), '')
                             when v_cuenta is distinct from f.cuenta_contable then null else f.codigo_producto end,
      tipo = v_tipo,
      letra = v_letra, punto_venta = v_pv, numero = v_num,
      numeros_anteriores = case when v_anterior is null or numeros_anteriores @> jsonb_build_array(v_anterior) then numeros_anteriores
                                else numeros_anteriores || jsonb_build_array(v_anterior) end,
      fecha_contable = v_contable,
      estado_xubio = 'PENDIENTE', xubio_error = null, actualizado_en = now()
    where id = p_id returning * into n;
  exception when unique_violation then
    raise exception 'Ya hay otra factura de ese proveedor con el mismo tipo y número en esa empresa';
  end;
  perform set_config('vertice.espejo', '', true);
  insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle, antes, despues)
  values (u.nombre, u.rol, 'CORRECCION_XUBIO', 'FACTURA', p_id::text,
          'Corregida para reintentar. Error anterior: ' || coalesce(f.xubio_error, ''), to_jsonb(f), to_jsonb(n));
end $$;
revoke execute on function corregir_factura_xubio(uuid, jsonb) from public, anon;
grant execute on function corregir_factura_xubio(uuid, jsonb) to authenticated, service_role;

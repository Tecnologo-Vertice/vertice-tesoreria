-- 0059 · Vincular un pago a una factura no pisa lo ya contabilizado (hallazgo M1 de la revisión de pagos).
--
-- Antes: vincular_pago_interno (0053) reescribía forma_carga_xubio = 'ORDEN_PAGO' y la cuenta contable del pago al vincularlo con
-- una factura, también si el pago ya estaba en Xubio (p. ej. un anticipo cargado como asiento quedaba marcado como orden de pago)
-- o si el envío estaba en curso.
-- Ahora: si el pago está CONTABILIZADO o CONCILIADO, tiene xubio_id o tiene envio_xubio_en, la vinculación (importes, factura, estado,
-- descripción, auditoría) sigue igual pero forma y cuenta quedan como estaban. Los pagos CARGADO/REVISADO sin envío se vinculan como siempre.
-- El resto de la función es la de 0053. Los pagos de la hoja (gestion='HOJA') siguen sin pasar por acá (se vinculan en el Apps Script).

-- vincular_pago_interno (0036, 0053 y 0059)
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
  -- (0059) Pago ya contabilizado (CONTABILIZADO / CONCILIADO, o con id de Xubio) o con el envío en curso: la forma y la cuenta
  -- con que se cargaron en Xubio no se tocan. Mismo criterio que contabilizar (solo CARGADO/REVISADO se envía) y liberar_pago_xubio.
  v_contab := pg.estado::text in ('CONTABILIZADO', 'CONCILIADO') or pg.envio_xubio_en is not null or coalesce(trim(pg.xubio_id), '') <> '';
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

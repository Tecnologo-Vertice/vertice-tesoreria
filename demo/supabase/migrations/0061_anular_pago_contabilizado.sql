-- 0061 · Anular un pago ya contabilizado (hallazgos B-P29 y B-X18 de la paridad del 25/12/2026).
--
-- Antes (0049): anular_pago solo aceptaba CARGADO, REVISADO o PENDIENTE_RALPHARMA. Un pago contabilizado en Xubio había que anularlo
-- "a mano en Xubio" y la app no lo registraba. El Apps Script (anularPago__vbi_, ParchePagos.js) anula igual un pago contabilizado:
-- lo marca ANULADO con el motivo, devuelve la factura a Para pagar, y para lo que ya estaba en Xubio intenta anularlo solo
-- (xubioAnularAuto_) o avisa que hay que anularlo a mano.
-- Ahora: anular_pago acepta también CONTABILIZADO. Todo lo de adentro sigue igual (factura, cheques, proyección, auditoría) y,
-- si el pago tiene id de Xubio, queda anulacion_xubio = 'PENDIENTE'. Ahí lo toma el mismo proceso que ya anula asientos y OP
-- (xubio-bancos, detrás de XUBIO_ANULAR_ENVIO_REAL, apagada: sin ella solo simula y deja el pendiente a la vista en "Pendientes de
-- Xubio" para anularlo a mano). Esta función NO llama a Xubio.
-- Siguen sin poder anularse acá: CONCILIADO (el banco ya lo cruzó: primero se desconcilia), los de la hoja (gestion='HOJA': se anulan
-- en el Apps Script, para no romper espejar_pagos) y los que tienen un envío a Xubio en curso.
-- El resto de la función es la de 0049.

create or replace function anular_pago(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; p pagos; r record; c record; v_otros integer; v_en_xubio boolean; v_detalle text;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Falta el motivo de la anulación'; end if;
  select * into p from pagos where id = p_id for update;
  if p.id is null then raise exception 'Pago inexistente'; end if;
  perform exigir_empresa(p.empresa_id);
  if p.gestion = 'HOJA' then raise exception 'Este pago viene de la hoja del Apps Script: se anula ahí'; end if;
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
    anulacion_xubio = case when v_en_xubio then 'PENDIENTE' else anulacion_xubio end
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

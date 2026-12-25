-- 0062 · Pagar facturas de varios proveedores con un mismo comprobante (B-P5) y transferencia entre cuentas propias como pago (B-P23).
--
-- B-P5. En el Apps Script (PagoFactura.js, pagarVariasFacturasYContabilizar) un comprobante puede cancelar facturas de distintos
--   proveedores (por ejemplo prestadores médicos en lote): sale UN pago por proveedor, con el monto de sus facturas y el mismo
--   comprobante, porque Xubio registra una orden de pago por proveedor. registrar_pago (0053) sigue rechazando "La factura es de otro
--   proveedor" y NO se toca: la función nueva registrar_pago_por_proveedor reparte el importe en el orden recibido (igual que
--   registrar_pago dentro de un proveedor), agrupa por proveedor y llama a registrar_pago una vez por grupo, en la misma transacción
--   (si una falla, no queda ninguna). Cada pago sale exactamente como si se hubiera cargado por separado: mismas facturas aplicadas,
--   mismo control de CUIT, mismo mail pendiente, mismo cheque (varios pagos de un cheque ya se juntaban en 0036/0049) y mismo Flujo.
--   Con un solo proveedor delega en registrar_pago sin cambiar nada.
--
-- B-P23. Transferencia entre cuentas propias cargada como pago (ParchePagos.js, prepararEntreCuentas_): asiento manual con Debe banco
--   destino / Haber banco origen. Acá: pagos.entre_cuentas (marca) y registrar_pago_entre_cuentas, que deja el pago como ASIENTO_MANUAL
--   con cuenta_origen = banco de origen y cuenta_contable = banco de destino (es lo que arma el asiento de contabilizar), sin proveedor ni
--   factura (no queda "esperando factura"), con proveedor_destino = la empresa (como el Apps Script) y descripción
--   "Transferencia entre cuentas propias · A → B". Las dos cuentas tienen que ser bancos de la empresa y distintas.
--   No toca el Flujo: ver docs del informe (el tratamiento en el Flujo sigue las reglas de exclusión de siempre).
--
-- No se redefine ninguna función del Flujo, de espejar_pagos ni de vincular_pago_interno (0059).

alter table pagos add column if not exists entre_cuentas boolean not null default false;

-- ---------------------------------------------------------------- B-P5 · un pago por proveedor con el mismo comprobante

create or replace function registrar_pago_por_proveedor(p_datos jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  u usuarios; e empresas; v_importe numeric; v_ids uuid[]; v_id uuid; f facturas; v_restante numeric; v_aplica numeric;
  v_provs uuid[] := '{}'; v_montos numeric[] := '{}'; v_grupos jsonb[] := '{}'; v_i integer; v_nombre text; v_res jsonb := '[]'::jsonb;
  v_pagos uuid;
begin
  u := exigir_rol('TESORERIA', 'ADMIN', 'ADMINISTRACION');
  select * into e from empresas where id = p_datos ->> 'empresa_id';
  if e.id is null then raise exception 'Empresa inexistente'; end if;
  perform exigir_empresa(e.id);
  v_importe := round((p_datos ->> 'importe')::numeric, 2);
  if v_importe is null or v_importe <= 0 then raise exception 'El importe debe ser mayor a cero'; end if;
  select coalesce(array_agg((x.value #>> '{}')::uuid order by x.ord), '{}') into v_ids
  from jsonb_array_elements(coalesce(p_datos -> 'factura_ids', '[]'::jsonb)) with ordinality as x(value, ord);
  if (select count(distinct i) from unnest(v_ids) i) <> coalesce(array_length(v_ids, 1), 0) then
    raise exception 'Hay una factura repetida en el pago';
  end if;

  -- Facturas bloqueadas en orden por id (como registrar_pago) antes de leer lo pendiente.
  perform 1 from facturas where id = any (v_ids) order by id for update;
  if (select count(*) from facturas where id = any (v_ids)) <> coalesce(array_length(v_ids, 1), 0) then
    raise exception 'Alguna de las facturas ya no existe';
  end if;
  if exists (select 1 from facturas where id = any (v_ids) and empresa_id <> e.id) then
    raise exception 'Hay facturas de otra empresa';
  end if;

  -- Un solo proveedor (o ninguna factura): es el camino de siempre.
  if (select count(distinct proveedor_id) from facturas where id = any (v_ids)) <= 1 then
    return jsonb_build_array(registrar_pago(p_datos));
  end if;
  if nullif(p_datos ->> 'proyeccion_id', '') is not null then
    raise exception 'Un pago con facturas vinculadas no se asocia a una proyección del Flujo';
  end if;

  -- Reparto del importe en el orden recibido, factura por factura (lo mismo que hace registrar_pago dentro de un proveedor).
  v_restante := v_importe;
  foreach v_id in array v_ids loop
    select * into f from facturas where id = v_id;
    if f.estado not in ('PARA_PAGAR', 'PAGADA_PARCIAL') then
      raise exception 'La factura % no está para pagar (estado %)', f.numero, f.estado;
    end if;
    v_aplica := least(round(f.total - f.pagado, 2), v_restante);
    if v_aplica <= 0 then continue; end if;
    v_restante := v_restante - v_aplica;
    v_i := array_position(v_provs, f.proveedor_id);
    if v_i is null then
      v_provs := v_provs || f.proveedor_id;
      v_montos := v_montos || v_aplica;
      v_grupos := v_grupos || to_jsonb(array[v_id::text]);
    else
      v_montos[v_i] := v_montos[v_i] + v_aplica;
      v_grupos[v_i] := v_grupos[v_i] || to_jsonb(v_id::text);
    end if;
  end loop;
  if v_restante > 1 then
    raise exception 'El pago (%) supera lo pendiente de las facturas vinculadas: sobran %. Cargá el excedente como un pago aparte.', v_importe, v_restante;
  end if;
  -- Hasta $ 1 de sobrante (la tolerancia de registrar_pago) va al último pago, para que los pagos sumen el importe del comprobante.
  if v_restante > 0 then v_montos[array_length(v_montos, 1)] := v_montos[array_length(v_montos, 1)] + v_restante; end if;

  for v_i in 1 .. coalesce(array_length(v_provs, 1), 0) loop
    select nombre into v_nombre from proveedores where id = v_provs[v_i];
    v_pagos := registrar_pago(p_datos || jsonb_build_object(
      'proveedor_id', v_provs[v_i], 'importe', v_montos[v_i], 'factura_ids', v_grupos[v_i],
      'descripcion', 'Pago a ' || coalesce(v_nombre, 'proveedor')));
    v_res := v_res || to_jsonb(v_pagos::text);
  end loop;
  perform registrar_auditoria(u, 'PAGO_VARIOS_PROVEEDORES', 'PAGO', v_res ->> 0,
    'Un comprobante de ' || v_importe || ' repartido en ' || jsonb_array_length(v_res) || ' pagos, uno por proveedor');
  return v_res;
end $$;

revoke execute on function registrar_pago_por_proveedor(jsonb) from public, anon;
grant execute on function registrar_pago_por_proveedor(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------- B-P23 · transferencia entre cuentas propias

create or replace function registrar_pago_entre_cuentas(p_datos jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  u usuarios; e empresas; v_id uuid; v_importe numeric; v_origen text; v_destino text; co cuentas_origen; cd cuentas_origen; v_desc text;
begin
  u := exigir_rol('TESORERIA', 'ADMIN', 'ADMINISTRACION');
  select * into e from empresas where id = p_datos ->> 'empresa_id';
  if e.id is null then raise exception 'Empresa inexistente'; end if;
  perform exigir_empresa(e.id);
  v_importe := round((p_datos ->> 'importe')::numeric, 2);
  if v_importe is null or v_importe <= 0 then raise exception 'El importe debe ser mayor a cero'; end if;
  v_origen := nullif(trim(p_datos ->> 'cuenta_origen'), '');
  v_destino := nullif(trim(p_datos ->> 'cuenta_destino'), '');
  if v_origen is null or v_destino is null then raise exception 'Entre cuentas: elegí la cuenta de origen y la de destino'; end if;
  if v_origen = v_destino then raise exception 'Entre cuentas: la cuenta de origen y la de destino no pueden ser la misma'; end if;
  select * into co from cuentas_origen where empresa_id = e.id and nombre = v_origen;
  select * into cd from cuentas_origen where empresa_id = e.id and nombre = v_destino;
  if co.id is null then raise exception 'La cuenta de origen % no es una cuenta de %', v_origen, e.nombre; end if;
  if cd.id is null then raise exception 'La cuenta de destino % no es una cuenta de %', v_destino, e.nombre; end if;
  if coalesce(co.tipo_cuenta, 2) <> 2 or coalesce(cd.tipo_cuenta, 2) <> 2 then
    raise exception 'Entre cuentas: las dos cuentas tienen que ser bancos';
  end if;
  v_desc := coalesce(nullif(trim(p_datos ->> 'descripcion'), ''), 'Transferencia entre cuentas propias · ' || v_origen || ' → ' || v_destino);

  insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cuenta_origen, cuenta_origen_id, banco_destino, descripcion, observaciones,
                     cuenta_contable, forma_carga_xubio, estado, comprobante_path, cargado_por, proveedor_destino, entre_cuentas)
  values (e.id, null, (p_datos ->> 'fecha')::date, v_importe, 'TRANSFERENCIA', v_origen, co.id, v_destino, v_desc, p_datos ->> 'observaciones',
          v_destino, 'ASIENTO_MANUAL',
          (case when e.erp = 'RALPHARMA' then 'PENDIENTE_RALPHARMA' else 'CARGADO' end)::estado_pago,
          p_datos ->> 'comprobante_path', u.nombre, e.nombre, true)
  returning id into v_id;
  perform exigir_ruta_de_empresa(p_datos ->> 'comprobante_path', e.id);

  perform registrar_auditoria(u, 'PAGO_CARGADO', 'PAGO', v_id::text, 'TRANSFERENCIA · ' || v_origen || ' → ' || v_destino || ' · entre cuentas propias');
  update pagos set posible_duplicado = posible_duplicado_pago(v_id) where id = v_id;
  if (select posible_duplicado from pagos where id = v_id) is not null then
    perform registrar_auditoria(u, 'POSIBLE_DUPLICADO', 'PAGO', v_id::text, (select posible_duplicado from pagos where id = v_id));
  end if;
  return v_id;
end $$;

revoke execute on function registrar_pago_entre_cuentas(jsonb) from public, anon;
grant execute on function registrar_pago_entre_cuentas(jsonb) to authenticated, service_role;

-- 0074 · Dos pedidos del controller.
--   [A] definir_categoria_factura: cambiar la Categoría Vértice de una factura (también aprobada) sin entrar a editar los datos.
--   [B] marcar_factura_ya_pagada: registrar como pagada una factura ya aprobada, sin comprobante. El pago se crea con la misma
--       función interna que usa aprobar_factura_ya_pagada (redefinida desde la 0053, sin cambiar lo que hace).
-- Se puede correr dos veces. No toca el Flujo (ninguna línea cambia al aplicarla).

-- ================================================================ [A] Categoría Vértice
-- categoria_vertice no está entre las columnas que pasan una factura a SISTEMA (facturas_gestion_sistema, 0014).
-- Como el sistema anterior, también queda en el proveedor; y en su memoria de la empresa, que es de donde la hereda la próxima
-- factura (guardar_factura_leida). Una factura pendiente no mete un proveedor nuevo en el catálogo de la empresa (el control de
-- CUIT lo usa de referencia): la fila se crea al aprobar, y el disparador de abajo le pone la categoría de la factura.
create or replace function definir_categoria_factura(p_id uuid, p_categoria text)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; f facturas; v_antes_prov text;
begin
  u := exigir_rol('APROBADOR', 'ADMIN', 'ADMINISTRACION');
  select * into f from facturas where id = p_id for update;
  if f.id is null then raise exception 'Factura inexistente'; end if;
  perform exigir_empresa(f.empresa_id);
  if coalesce(p_categoria, '') not in ('PROVEEDOR', 'PRESTADOR_MEDICO', 'FINANCIERA', 'IMPUESTOS_SERVICIOS', 'INSUMOS_MEDICOS') then
    raise exception 'Categoría Vértice inválida';
  end if;
  if f.estado = 'RECHAZADA' then raise exception 'La factura está rechazada'; end if;
  if f.gestion = 'HOJA' and hoja_activa(organizacion_de_empresa(f.empresa_id)) then
    raise exception 'Mientras la hoja del sistema anterior esté activa, esto se hace ahí';
  end if;
  select categoria_vertice into v_antes_prov from proveedores where id = f.proveedor_id;
  update facturas set categoria_vertice = p_categoria, actualizado_en = now() where id = p_id;
  update proveedores set categoria_vertice = p_categoria where id = f.proveedor_id;
  update proveedores_empresa set categoria_vertice = p_categoria, actualizado_por = u.nombre, actualizado_en = now()
  where proveedor_id = f.proveedor_id and empresa_id = f.empresa_id;
  if not found and f.estado in ('PARA_PAGAR', 'PAGADA_PARCIAL', 'PAGADA') then
    insert into proveedores_empresa (proveedor_id, empresa_id, categoria_vertice, actualizado_por)
    values (f.proveedor_id, f.empresa_id, p_categoria, u.nombre)
    on conflict (proveedor_id, empresa_id) do update set categoria_vertice = excluded.categoria_vertice;
  end if;
  insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle, antes, despues)
  values (u.nombre, u.rol, 'CATEGORIA_VERTICE', 'FACTURA', p_id::text,
          'Categoría Vértice: ' || coalesce(f.categoria_vertice, 'sin categoría') || ' → ' || p_categoria,
          jsonb_build_object('categoria_vertice', f.categoria_vertice, 'categoria_proveedor', v_antes_prov),
          jsonb_build_object('categoria_vertice', p_categoria, 'categoria_proveedor', p_categoria));
end $$;
revoke execute on function definir_categoria_factura(uuid, text) from public, anon;
grant execute on function definir_categoria_factura(uuid, text) to authenticated, service_role;

-- La fila del catálogo que crea la aprobación no trae categoría: toma la de la última factura aprobada de ese proveedor en esa empresa.
create or replace function categoria_al_catalogo()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.categoria_vertice is null then
    select categoria_vertice into new.categoria_vertice from facturas
    where proveedor_id = new.proveedor_id and empresa_id = new.empresa_id
      and estado in ('PARA_PAGAR', 'PAGADA_PARCIAL', 'PAGADA') and categoria_vertice is not null
    order by aprobado_en desc nulls last, actualizado_en desc limit 1;
  end if;
  return new;
end $$;
revoke execute on function categoria_al_catalogo() from public, anon, authenticated;
drop trigger if exists trg_categoria_al_catalogo on proveedores_empresa;
create trigger trg_categoria_al_catalogo before insert on proveedores_empresa for each row execute function categoria_al_catalogo();

-- ================================================================ [B] Ya pagada
-- El pago de una factura que ya se pagó: por el saldo, con la factura PAGADA, control de CUIT, cheque y auditoría. Es lo que hacía
-- aprobar_factura_ya_pagada (0053) después de aprobar. Interna: no la ejecuta nadie más que las dos funciones de abajo.
create or replace function crear_pago_ya_pagada(p_factura uuid, p_metodo metodo_pago, p_cuenta text, p_pago jsonb, p_usuario usuarios,
                                                p_que text, p_accion text, p_detalle text, p_descripcion text, p_nota text)
returns uuid language plpgsql security definer set search_path = public as $$
declare f facturas; e empresas; v_pago uuid; v_origen text; v_ya boolean; v_fecha date; v_saldo numeric;
begin
  v_ya := coalesce((p_pago ->> 'ya_en_xubio')::boolean, false);
  v_origen := nullif(trim(coalesce(p_pago ->> 'cuenta_origen', '')), '');
  v_fecha := coalesce(nullif(p_pago ->> 'fecha', '')::date, hoy_ar());
  select * into f from facturas where id = p_factura for update;
  select * into e from empresas where id = f.empresa_id;
  v_saldo := f.total - f.pagado;

  -- (0053) Acá se crea el pago y la factura queda PAGADA: control de CUIT (si falla, se deshace todo).
  perform exigir_control_cuit(f.empresa_id, f.proveedor_id, f.letra::text, p_que || ' la factura ' || lpad(f.punto_venta::text, 5, '0') || '-' || lpad(f.numero::text, 8, '0'));

  insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cuenta_origen, numero_cheque, fecha_acreditacion,
    descripcion, observaciones, cuenta_contable, forma_carga_xubio, estado, cargado_por,
    xubio_id, contabilizado_por, contabilizado_en, falta_comprobante)
  values (f.empresa_id, f.proveedor_id, v_fecha, v_saldo, p_metodo,
    coalesce(v_origen, case when p_metodo = 'CAJA' then 'Caja' end),
    nullif(p_pago ->> 'numero_cheque', ''), nullif(p_pago ->> 'fecha_acreditacion', '')::date,
    'Factura ' || f.punto_venta || '-' || f.numero || ' ' || p_descripcion, nullif(p_pago ->> 'observaciones', ''),
    p_cuenta, 'ORDEN_PAGO',
    (case when v_ya then 'CONTABILIZADO' when e.erp = 'RALPHARMA' then 'PENDIENTE_RALPHARMA' else 'CARGADO' end)::estado_pago,
    p_usuario.nombre,
    case when v_ya then 'CARGADO_A_MANO' end, case when v_ya then p_usuario.nombre end, case when v_ya then now() end,
    p_metodo not in ('CAJA', 'TARJETA'))
  returning id into v_pago;
  insert into pagos_facturas (pago_id, factura_id, importe) values (v_pago, f.id, v_saldo);
  update facturas set pagado = total, estado = 'PAGADA', actualizado_en = now() where id = p_factura;
  update pagos set aviso_cheque = crear_cheque_de_pago(v_pago, p_usuario) where id = v_pago;
  perform registrar_auditoria(p_usuario, p_accion, 'PAGO', v_pago::text,
    case when v_ya then 'Ya cargado a mano en Xubio: queda contabilizado sin enviar nada' else p_detalle end || coalesce(p_nota, ''));
  return v_pago;
end $$;
revoke execute on function crear_pago_ya_pagada(uuid, metodo_pago, text, jsonb, usuarios, text, text, text, text, text) from public, anon, authenticated, service_role;

-- Igual que en la 0053; la creación del pago pasó a crear_pago_ya_pagada.
create or replace function aprobar_factura_ya_pagada(p_id uuid, p_cuenta text, p_metodo metodo_pago, p_pago jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare u usuarios; v_origen text; v_ya boolean;
begin
  u := exigir_rol('APROBADOR', 'ADMIN', 'ADMINISTRACION');
  perform exigir_empresa((select empresa_id from facturas where id = p_id));
  v_ya := coalesce((p_pago ->> 'ya_en_xubio')::boolean, false);
  v_origen := nullif(trim(coalesce(p_pago ->> 'cuenta_origen', '')), '');
  if p_metodo in ('CHEQUE', 'ECHEQ') and (v_ya or v_origen is not null)
     and (coalesce(p_pago ->> 'numero_cheque', '') = '' or coalesce(p_pago ->> 'fecha_acreditacion', '') = '') then
    raise exception 'Un pago con cheque necesita número y fecha de vencimiento del cheque';
  end if;

  -- Misma aprobación de siempre: cuenta, método, memoria del proveedor y cola de Xubio.
  perform aprobar_factura_interna(p_id, p_cuenta, p_metodo, null, false);

  if not v_ya and v_origen is null and p_metodo <> 'CAJA' then
    update facturas set ya_pagada_segun_admin = 'Ya pagada según ' || u.nombre || ' (' || p_metodo || '), falta el comprobante',
      actualizado_en = now() where id = p_id;
    perform registrar_auditoria(u, 'APROBADA_YA_PAGADA', 'FACTURA', p_id::text, 'Sin banco: queda en Para pagar para que Tesorería adjunte el comprobante');
    return 'PARA_PAGAR';
  end if;

  perform crear_pago_ya_pagada(p_id, p_metodo, p_cuenta, p_pago, u, 'aprobar como pagada', 'APROBADA_YA_PAGADA', 'Pago creado al aprobar: va a Contabilización',
    'pagada antes de aprobar', null);
  return case when v_ya then 'CONTABILIZADO' else 'PARA_CONTABILIZAR' end;
end $$;
revoke execute on function aprobar_factura_ya_pagada(uuid, text, metodo_pago, jsonb) from public, anon;
grant execute on function aprobar_factura_ya_pagada(uuid, text, metodo_pago, jsonb) to authenticated, service_role;

-- p_pago: fecha (obligatoria, hasta hoy), medio (sin cheques), cuenta_origen, observaciones, ya_en_xubio, confirmar_pago_sin_factura.
-- Sin cheques: sin una cuenta reconocida no se crea el cheque, y el Flujo no cuenta un pago con cheque: la plata desaparecería.
create or replace function marcar_factura_ya_pagada(p_id uuid, p_pago jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare u usuarios; f facturas; v_metodo metodo_pago; v_fecha date; v_ya boolean; v_sin integer; v_nota text;
begin
  u := exigir_rol('ADMINISTRACION', 'ADMIN');
  select * into f from facturas where id = p_id for update;
  if f.id is null then raise exception 'Factura inexistente'; end if;
  perform exigir_empresa(f.empresa_id);
  if f.tipo ilike 'nota de cr%' then raise exception 'Una nota de crédito no se paga: se aplica a una factura'; end if;
  if f.estado not in ('PARA_PAGAR', 'PAGADA_PARCIAL') then raise exception 'La factura no está para pagar (estado %)', f.estado; end if;
  if f.gestion = 'HOJA' and hoja_activa(organizacion_de_empresa(f.empresa_id)) then
    raise exception 'Mientras la hoja del sistema anterior esté activa, esto se hace ahí';
  end if;
  if not (round(f.total - f.pagado, 2) > 0.009) then raise exception 'La factura ya está pagada'; end if;
  v_fecha := nullif(p_pago ->> 'fecha', '')::date;
  if v_fecha is null then raise exception 'Falta la fecha de pago'; end if;
  if not isfinite(v_fecha) then raise exception 'La fecha de pago no es válida'; end if;
  if v_fecha > hoy_ar() then raise exception 'La fecha de pago no puede ser posterior a hoy'; end if;
  if v_fecha < f.fecha - 90 then raise exception 'La fecha de pago es demasiado anterior a la factura'; end if;
  v_metodo := coalesce(nullif(p_pago ->> 'medio', ''), 'TRANSFERENCIA')::metodo_pago;
  if v_metodo in ('CHEQUE', 'ECHEQ') then raise exception 'Un pago con cheque no se marca desde acá: cargalo con Cargar pago o desde Cheques'; end if;
  v_ya := coalesce((p_pago ->> 'ya_en_xubio')::boolean, false);
  if v_ya and not exists (select 1 from empresas e where e.id = f.empresa_id and e.erp = 'XUBIO') then
    raise exception 'En una empresa de Ralpharma el pago se confirma desde Ralpharma';
  end if;
  -- Contra el pago doble: si ya hay un pago de ese proveedor esperando factura, hay que confirmar que este es otro.
  select count(*) into v_sin from pagos_sin_factura s where s.empresa_id = f.empresa_id and s.proveedor_id = f.proveedor_id;
  if v_sin > 0 then
    if not coalesce((p_pago ->> 'confirmar_pago_sin_factura')::boolean, false) then
      raise exception 'Este proveedor tiene % pago(s) cargado(s) sin factura: si es el pago de esta factura, vinculalo en vez de marcarla. Si es otro pago, confirmalo.', v_sin;
    end if;
    v_nota := ' · confirmado aunque hay ' || v_sin || ' pago(s) sin factura del proveedor';
  end if;
  perform crear_pago_ya_pagada(p_id, v_metodo, f.cuenta_contable, p_pago, u, 'marcar como pagada', 'MARCADA_YA_PAGADA', 'Factura marcada como pagada: va a Contabilización',
    'marcada como pagada', v_nota);
  return case when v_ya then 'CONTABILIZADO' else 'PARA_CONTABILIZAR' end;
end $$;
revoke execute on function marcar_factura_ya_pagada(uuid, jsonb) from public, anon;
grant execute on function marcar_factura_ya_pagada(uuid, jsonb) to authenticated, service_role;

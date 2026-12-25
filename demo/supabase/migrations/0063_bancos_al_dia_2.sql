-- 0063 · Bancos al día con el Apps Script, tanda 2 (25/12/2026)
--
--   1. Arreglos de la revisión de la 0058:
--      · aprender una regla (reclasificar_movimiento) valida con el mismo criterio con que después se aplica (patron_en_texto):
--        palabra entera para los patrones de hasta 4 letras;
--      · patron_en_texto con search_path fijo;
--      · las reglas miran descripción + referencia (como cbClasificar_) y sacan "Chq: 0" (transferencia sin cheque).
--        regla_para_movimiento gana un 4.º parámetro (referencia, opcional); los llamadores de 3 parámetros siguen andando.
--        Efecto en los extractos NUEVOS: un "Chq: 123" que viene en la referencia (Hipotecario) ahora es CHEQUE_PAGADO, como en el Apps Script.
--   2. Tolerancia de $1 al cruzar con el extracto (Apps Script: diferencia menor a $1): cheque debitado, pago y cobranza. A igual fecha gana el
--      importe exacto. Los lotes (1 débito ↔ N pagos) siguen exactos.
--   3. importar_extracto:
--      · freno de duplicados entre cuentas del mismo banco y empresa (solo movimientos con saldo);
--      · IVA por proporción (el chico es el 10,5 % o el 21 % del grande, misma fecha y referencia);
--      · saldo intermedio: un saldo informado solo en parte de los movimientos del día se toma únicamente si cierra con la cadena (±$1).
--   4. Comprobante del banco: producto de Xubio por alícuota (tabla producto_comprobante_banco, vacía: apagado hasta que el controller
--      confirme los códigos de cada Xubio) y definir_producto_comprobante_banco.
--   5. FCI_Ajustes (partidas en tránsito de un fondo): tabla fci_ajustes, cargar/anular, y conciliacion_calculo las usa. Sin ajustes, igual que antes.
--
-- Parte de la última definición vigente de cada función (0031, 0032, 0045, 0052, 0058). Re-ejecutable.

-- ---------------------------------------------------------------- 1. Criterio de las reglas

create or replace function patron_en_texto(p_texto text, p_patron text)
returns boolean language sql immutable set search_path = public as $$
  select case
    when btrim(w) = '' then false
    when length(w) <= 4 and w ~ '^[A-Z]+$' then texto_banco(p_texto) ~ ('(^|[^A-Z])' || w || '([^A-Z]|$)')
    else position(w in texto_banco(p_texto)) > 0
  end
  from (select texto_banco(p_patron) as w) x
$$;

-- El texto sobre el que se buscan las reglas: descripción + referencia, normalizado, sin "Chq: 0" (cbClasificar_, 17/11).
create or replace function texto_para_regla(p_descripcion text, p_referencia text)
returns text language sql immutable set search_path = public as $$
  select btrim(regexp_replace(' ' || texto_banco(coalesce(p_descripcion, '') || ' ' || coalesce(p_referencia, '')) || ' ', 'CHQ:? ?0+(?![0-9])', ' ', 'g'))
$$;

drop function if exists regla_para_movimiento(uuid, text, numeric);
create or replace function regla_para_movimiento(p_cuenta uuid, p_descripcion text, p_importe numeric, p_referencia text default null)
returns reglas_extracto language sql stable security definer set search_path = public as $$
  select r.* from reglas_extracto r
  join cuentas_origen c on c.id = p_cuenta
  join empresas e on e.id = c.empresa_id
  where r.activa and r.organizacion_id = e.organizacion_id
    and (r.empresa_id is null or r.empresa_id = c.empresa_id)
    and (r.cuenta_origen_id is null or r.cuenta_origen_id = c.id)
    and (r.solo_clase is null or r.solo_clase = c.clase)
    and (r.solo_banco is null or upper(r.solo_banco) = upper(coalesce(c.banco, '')))
    and (r.sentido = 'AMBOS' or (r.sentido = 'DEBITO' and p_importe < 0) or (r.sentido = 'CREDITO' and p_importe > 0))
    and exists (select 1 from unnest(r.patrones) x where patron_en_texto(texto_para_regla(p_descripcion, p_referencia), x))
  order by r.orden, (r.cuenta_origen_id is null), (r.empresa_id is null)
  limit 1
$$;

revoke execute on function patron_en_texto(text, text), texto_para_regla(text, text) from public, anon, authenticated;
grant execute on function patron_en_texto(text, text), texto_para_regla(text, text) to service_role;
revoke execute on function regla_para_movimiento(uuid, text, numeric, text) from public, anon, authenticated;
grant execute on function regla_para_movimiento(uuid, text, numeric, text) to service_role;

-- Igual que 0031 y solo cambia la validación del texto a aprender.
create or replace function reclasificar_movimiento(p_id uuid, p_categoria text, p_cuenta text, p_aprender_patron text default null,
                                                   p_componente text default null)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; mv movimientos_bancarios; r reglas_extracto; v_destino text; v_comp text; v_estado estado_xubio; v_envio timestamptz;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  select * into mv from movimientos_bancarios where id = p_id for update;
  if mv.id is null then raise exception 'Movimiento inexistente'; end if;
  perform exigir_empresa(mv.empresa_id);
  if mv.estado in ('CONTABILIZADO', 'CARGADO_A_MANO') then raise exception 'El movimiento ya está contabilizado'; end if;
  v_comp := coalesce(nullif(trim(p_componente), ''), case when p_categoria = 'GASTO_BANCARIO' then 'NETO' end);
  v_destino := case when v_comp is not null then 'COMPROBANTE'
                    when p_categoria in ('IMPUESTO', 'FCI', 'FCI_RENDIMIENTO', 'INTERESES') then 'ASIENTO' else 'NINGUNO' end;
  if mv.factura_id is not null then
    select estado_xubio, xubio_envio_en into v_estado, v_envio from facturas where id = mv.factura_id;
    if v_estado = 'SUBIDA' or v_envio is not null then raise exception 'El movimiento está en un comprobante que ya se envió a Xubio'; end if;
  end if;
  if mv.asiento_id is not null then
    select estado_xubio, envio_xubio_en into v_estado, v_envio from asientos where id = mv.asiento_id;
    if v_estado = 'SUBIDA' or v_envio is not null then raise exception 'El movimiento está en un asiento que ya se envió a Xubio: anulá el asiento primero'; end if;
  end if;
  if p_aprender_patron is not null and trim(p_aprender_patron) <> '' then
    -- (0063) Con el mismo criterio con que después se va a aplicar la regla (palabra entera hasta 4 letras; descripción + referencia).
    if not patron_en_texto(texto_para_regla(mv.descripcion, mv.referencia), p_aprender_patron) then
      raise exception 'El texto a aprender no está en la descripción del movimiento';
    end if;
    insert into reglas_extracto (empresa_id, orden, patrones, sentido, categoria, cuenta_contable, destino_xubio, componente, nota, creada_por)
    values (mv.empresa_id, 5, array[texto_banco(p_aprender_patron)], case when mv.importe < 0 then 'DEBITO' else 'CREDITO' end,
            p_categoria, p_cuenta, v_destino, v_comp,
            'Aprendida de ' || u.email || ' ' || to_char(now(), 'YYYY-MM-DD HH24:MI'), u.email)
    returning * into r;
  end if;
  update movimientos_bancarios set categoria = p_categoria, cuenta_contable = p_cuenta, regla_id = r.id,
    destino_xubio = v_destino, componente = v_comp, factura_id = null, asiento_id = null,
    estado = 'PENDIENTE', revisado_por = u.email, revisado_en = now()
  where id = p_id;
  -- El documento del que salió se rehace sin este movimiento (si quedó vacío, desaparece o queda rechazado).
  if mv.factura_id is not null then perform generar_comprobante_gastos(mv.cuenta_origen_id, mv.fecha); end if;
  if mv.asiento_id is not null then
    update movimientos_bancarios set asiento_id = null where asiento_id = mv.asiento_id;
    delete from asientos where id = mv.asiento_id;
    if exists (select 1 from cuentas_origen c where c.id = mv.cuenta_origen_id and c.cuenta_contable_id is not null)
       and not exists (select 1 from movimientos_bancarios where cuenta_origen_id = mv.cuenta_origen_id and fecha = mv.fecha
                         and destino_xubio = 'ASIENTO' and cuenta_contable is null and estado <> 'IGNORADO') then
      perform generar_asiento_bancario(mv.cuenta_origen_id, mv.fecha);
    end if;
  end if;
  perform registrar_auditoria(u, 'RECLASIFICAR', 'MOVIMIENTO', p_id::text, p_categoria || ' · ' || coalesce(p_cuenta, '') || coalesce(' · ' || v_comp, ''));
end $$;
revoke execute on function reclasificar_movimiento(uuid, text, text, text, text) from public, anon;
grant execute on function reclasificar_movimiento(uuid, text, text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------- 2. Tolerancia de $1 en los cruces

create or replace function conciliar_movimientos(p_empresa text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; n_pag int := 0; n_che int := 0; n_cob int := 0; n_fci int := 0;
begin
  -- FCI / remunerada: la contraparte es el único fondo de la cuenta madre (si el fondo no trae ya su propia pata).
  update movimientos_bancarios m set contraparte_cuenta_id = h.id
  from cuentas_origen h
  where m.empresa_id = p_empresa and m.categoria in ('FCI', 'TRANSFERENCIA_PROPIA') and m.contraparte_cuenta_id is null and m.estado <> 'IGNORADO'
    and h.cuenta_madre_id = m.cuenta_origen_id and h.activa and h.clase in ('FCI', 'REMUNERADA')
    and (select count(*) from cuentas_origen h2 where h2.cuenta_madre_id = m.cuenta_origen_id and h2.activa and h2.clase in ('FCI', 'REMUNERADA')) = 1
    and not exists (select 1 from movimientos_bancarios o where o.cuenta_origen_id = h.id and o.fecha = m.fecha and o.importe = -m.importe);
  get diagnostics n_fci = row_count;

  -- Cheques debitados.
  for r in
    select m.id as mid, ch.id as cid
    from movimientos_bancarios m
    join cheques ch on ch.cuenta_origen_id = m.cuenta_origen_id and abs(ch.importe + m.importe) < 1 and ch.estado = 'DEBITADO'
                   and ch.movimiento_id is null and m.fecha between ch.debitado_en - 3 and ch.debitado_en + 3
    where m.empresa_id = p_empresa and m.importe < 0 and m.estado <> 'IGNORADO'
      and m.cheque_id is null and m.pago_id is null and m.cobro_id is null
      and not exists (select 1 from movimientos_pagos x where x.movimiento_id = m.id)
    order by (m.numero_cheque is not null and right(regexp_replace(m.numero_cheque, '\D', '', 'g'), 4) = right(regexp_replace(ch.numero, '\D', '', 'g'), 4)) desc,
             (abs(ch.importe + m.importe) >= 0.005), abs(m.fecha - ch.debitado_en), m.fecha, m.id, ch.debitado_en, ch.id
  loop
    if exists (select 1 from movimientos_bancarios where id = r.mid and cheque_id is null)
       and exists (select 1 from cheques where id = r.cid and movimiento_id is null) then
      update movimientos_bancarios set cheque_id = r.cid where id = r.mid;
      update cheques set movimiento_id = r.mid where id = r.cid;
      n_che := n_che + 1;
    end if;
  end loop;

  -- Pagos (no cheques ni efectivo: el cheque cuenta cuando se debita; el efectivo no pasa por el banco).
  for r in
    select m.id as mid, p.id as pid
    from movimientos_bancarios m
    join pagos p on p.empresa_id = m.empresa_id and abs(p.importe + m.importe) < 1 and p.estado <> 'ANULADO'
                and p.medio not in ('CHEQUE', 'ECHEQ')
                and (p.medio <> 'CAJA' or p.cuenta_origen_id is not null)   -- "Caja" con cuenta de banco: salió por el banco
                and (p.cuenta_origen_id is null or p.cuenta_origen_id = m.cuenta_origen_id)
                and m.fecha between p.fecha - 2 and p.fecha + 5
    where m.empresa_id = p_empresa and m.importe < 0 and m.estado <> 'IGNORADO'
      and m.cheque_id is null and m.pago_id is null and m.cobro_id is null
      and not pago_vinculado(p.id)
      and not exists (select 1 from movimientos_pagos x where x.movimiento_id = m.id)
    order by (abs(p.importe + m.importe) >= 0.005), abs(m.fecha - p.fecha), (p.cuenta_origen_id is not null) desc, m.fecha, m.id, p.fecha, p.id
  loop
    if exists (select 1 from movimientos_bancarios where id = r.mid and pago_id is null and cheque_id is null)
       and not pago_vinculado(r.pid) then
      update movimientos_bancarios set pago_id = r.pid where id = r.mid;
      n_pag := n_pag + 1;
    end if;
  end loop;

  -- Cobros.
  for r in
    select m.id as mid, c.id as cid
    from movimientos_bancarios m
    join cobros c on c.empresa_id = m.empresa_id and abs(c.importe - m.importe) < 1 and c.movimiento_id is null
                 and (c.cuenta_origen_id is null or c.cuenta_origen_id = m.cuenta_origen_id)
                 and m.fecha between c.fecha - 3 and c.fecha + 3
    where m.empresa_id = p_empresa and m.importe > 0 and m.estado <> 'IGNORADO'
      and m.cobro_id is null and m.pago_id is null and m.cheque_id is null
      and not exists (select 1 from movimientos_pagos x where x.movimiento_id = m.id)
    order by (abs(c.importe - m.importe) >= 0.005), abs(m.fecha - c.fecha), m.fecha, m.id, c.fecha, c.id
  loop
    if exists (select 1 from movimientos_bancarios where id = r.mid and cobro_id is null)
       and exists (select 1 from cobros where id = r.cid and movimiento_id is null) then
      update movimientos_bancarios set cobro_id = r.cid where id = r.mid;
      update cobros set movimiento_id = r.mid where id = r.cid;
      n_cob := n_cob + 1;
    end if;
  end loop;
  -- Después del 1 a 1: lotes (1 débito ↔ N pagos, N débitos ↔ 1 pago).
  return jsonb_build_object('pagos', n_pag, 'cheques', n_che, 'cobros', n_cob, 'fci', n_fci) || conciliar_lotes(p_empresa);
end $$;
revoke execute on function conciliar_movimientos(text) from public, anon, authenticated;
grant execute on function conciliar_movimientos(text) to service_role;

-- ---------------------------------------------------------------- 4. Producto del comprobante del banco por alícuota

create table if not exists producto_comprobante_banco (
  organizacion_id uuid not null references organizaciones,
  alicuota        text not null check (alicuota in ('21', '10,5')),
  codigo_producto text not null check (btrim(codigo_producto) <> ''),
  activo          boolean not null default true,
  actualizado_por text,
  actualizado_en  timestamptz not null default now(),
  primary key (organizacion_id, alicuota)
);
alter table producto_comprobante_banco enable row level security;
drop policy if exists leer_producto_comprobante_banco on producto_comprobante_banco;
create policy leer_producto_comprobante_banco on producto_comprobante_banco for select to authenticated
  using (organizacion_id in (select e.organizacion_id from empresas e where e.id in (select empresas_visibles())));
revoke all on producto_comprobante_banco from public, anon, authenticated;
grant select on producto_comprobante_banco to authenticated;
grant all on producto_comprobante_banco to service_role;

create or replace function definir_producto_comprobante_banco(p_alicuota text, p_codigo text, p_activo boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; v_org uuid;
begin
  u := exigir_rol('CONTROLLER', 'ADMIN');
  select organizacion_id into v_org from empresas where id in (select empresas_visibles()) order by id limit 1;
  if v_org is null then raise exception 'No se encontró la organización'; end if;
  insert into producto_comprobante_banco (organizacion_id, alicuota, codigo_producto, activo, actualizado_por)
  values (v_org, p_alicuota, btrim(p_codigo), coalesce(p_activo, true), u.email)
  on conflict (organizacion_id, alicuota) do update
    set codigo_producto = excluded.codigo_producto, activo = excluded.activo, actualizado_por = excluded.actualizado_por, actualizado_en = now();
  perform registrar_auditoria(u, 'PRODUCTO_COMPROBANTE_BANCO', 'ORGANIZACION', v_org::text, p_alicuota || ' → ' || btrim(p_codigo) || case when coalesce(p_activo, true) then '' else ' (apagado)' end);
end $$;
revoke execute on function definir_producto_comprobante_banco(text, text, boolean) from public, anon;
grant execute on function definir_producto_comprobante_banco(text, text, boolean) to authenticated, service_role;

-- Igual que 0045 con el producto por alícuota.
create or replace function generar_comprobante_gastos(p_cuenta uuid, p_fecha date)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c cuentas_origen; u usuarios; v_prov uuid; f facturas; otra facturas; v_neto numeric; v_iva numeric; v_perc numeric; v_perc_json jsonb;
  v_numero integer := to_char(p_fecha, 'YYYYMMDD')::integer; v_org uuid; v_pv integer; v_nro text; v_prod text;
begin
  select * into c from cuentas_origen where id = p_cuenta;
  if c.id is null then raise exception 'Cuenta bancaria inexistente'; end if;
  perform exigir_empresa(c.empresa_id);
  if not es_servidor() then u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN'); end if;
  if c.cuit_banco is null then raise exception 'Falta el CUIT del banco en la cuenta %', c.nombre; end if;
  if c.digito_comprobante is null then
    raise exception 'La cuenta % no tiene dígito de comprobante: hay más de 10 cuentas de ese banco en la empresa', c.nombre;
  end if;
  v_pv := 9990 + c.digito_comprobante;
  -- (0034) comisiones del día sin IVA ni percepciones: van al asiento, no al comprobante.
  perform ajustar_comisiones_sin_iva(p_cuenta, p_fecha);

  select coalesce(sum(-importe) filter (where componente = 'NETO'), 0),
         coalesce(sum(-importe) filter (where componente = 'IVA'), 0),
         coalesce(sum(-importe) filter (where componente in ('PERCEPCION_IVA', 'PERCEPCION_IIBB')), 0),
         coalesce(jsonb_agg(jsonb_build_object('tipo', componente, 'cuenta', cuenta_contable, 'importe', -importe, 'movimiento', id))
                  filter (where componente in ('PERCEPCION_IVA', 'PERCEPCION_IIBB')), '[]')
  into v_neto, v_iva, v_perc, v_perc_json
  from movimientos_bancarios
  where cuenta_origen_id = p_cuenta and fecha = p_fecha and destino_xubio = 'COMPROBANTE' and estado <> 'IGNORADO';

  -- (0063) Producto de Xubio según la alícuota del IVA (Apps Script 11/12: intereses por descubierto al 10,5 %). Sale de
  -- producto_comprobante_banco por organización; sin fila, queda como hasta ahora (null = el producto de siempre).
  select p2.codigo_producto into v_prod from producto_comprobante_banco p2
  where p2.organizacion_id = (select organizacion_id from empresas where id = c.empresa_id) and p2.activo
    and p2.alicuota = case when v_neto > 0 and v_iva > 0 and abs(v_iva / v_neto - 0.105) < abs(v_iva / v_neto - 0.21) then '10,5' else '21' end;

  -- El comprobante de ESTA cuenta para ese día (los de antes de 0031 son todos 09990, sea cual sea el dígito).
  select * into f from facturas
  where empresa_id = c.empresa_id and tipo = 'Extracto Bancario' and cuenta_origen_extracto_id = c.id and numero = v_numero
    and punto_venta between 9990 and 9999
  order by (punto_venta = v_pv) desc limit 1 for update;
  v_nro := lpad(coalesce(f.punto_venta, v_pv)::text, 5, '0') || '-' || v_numero;

  if v_neto + v_iva + v_perc = 0 then
    -- Ya no queda nada facturable ese día (se reclasificó): un comprobante que no subió ni se está enviando queda rechazado.
    -- (0045) también si ya estaba aprobado: ahora nacen aprobados y xubio-bancos subiría los importes viejos.
    if f.id is not null and f.estado <> 'RECHAZADA' and f.estado_xubio <> 'SUBIDA' and f.xubio_envio_en is null then
      update facturas set estado = 'RECHAZADA', motivo_validacion = 'Sin movimientos facturables: se reclasificaron', actualizado_en = now()
      where id = f.id;
    end if;
    return null;
  end if;
  if f.id is not null and f.estado_xubio = 'SUBIDA' then
    raise exception 'El comprobante % ya está en Xubio: no se regenera', v_nro;
  end if;
  if f.id is not null and f.xubio_envio_en is not null then
    raise exception 'El comprobante % se está enviando a Xubio: esperá el resultado', v_nro;
  end if;

  select organizacion_id into v_org from empresas where id = c.empresa_id;
  insert into proveedores (cuit, nombre, organizacion_id) values (c.cuit_banco, coalesce(c.banco, c.nombre), v_org)
  on conflict (organizacion_id, cuit) do nothing;
  select id into v_prov from proveedores where cuit = c.cuit_banco and organizacion_id = v_org;

  if f.id is null then
    select * into otra from facturas where empresa_id = c.empresa_id and proveedor_id = v_prov and tipo = 'Extracto Bancario'
      and punto_venta = v_pv and numero = v_numero;
    if otra.id is not null then
      raise exception 'El número % ya lo usa un comprobante de otra cuenta (de antes de separar por cuenta): rechazalo o anulalo y volvé a generar', v_nro;
    end if;
    insert into facturas (empresa_id, proveedor_id, tipo, punto_venta, numero, fecha, vencimiento, neto, iva, percepciones,
                          percepciones_json, total, origen, estado, validacion_ok, cuenta_contable, metodo_pago, cuenta_origen_extracto_id,
                          aprobado_en, aprobado_por, codigo_producto)
    values (c.empresa_id, v_prov, 'Extracto Bancario', v_pv, v_numero, p_fecha, p_fecha, v_neto, v_iva, v_perc, v_perc_json,
            v_neto + v_iva + v_perc, 'EXTRACTO', 'PARA_PAGAR', true, 'GASTOS BANCARIOS', 'DEBITO', c.id,
            now(), 'Sistema · comprobante del banco (0045)', v_prod)  -- (0045) nace aprobado: el trigger lo deja PAGADA y sube solo a Xubio
    returning * into f;
  else
    update facturas set neto = v_neto, iva = v_iva, percepciones = v_perc, percepciones_json = v_perc_json,
      total = v_neto + v_iva + v_perc, codigo_producto = coalesce(v_prod, codigo_producto), estado_xubio = 'PENDIENTE', xubio_error = null, actualizado_en = now()
    where id = f.id returning * into f;
  end if;
  update movimientos_bancarios set factura_id = f.id
  where cuenta_origen_id = p_cuenta and fecha = p_fecha and destino_xubio = 'COMPROBANTE' and estado <> 'IGNORADO';
  return f.id;
end $$;
revoke execute on function generar_comprobante_gastos(uuid, date) from public, anon;
grant execute on function generar_comprobante_gastos(uuid, date) to authenticated, service_role;

-- ---------------------------------------------------------------- 5. FCI_Ajustes

create table if not exists fci_ajustes (
  id               uuid primary key default gen_random_uuid(),
  empresa_id       text not null references empresas,
  cuenta_origen_id uuid not null references cuentas_origen,   -- el fondo (FCI o remunerada)
  fecha_saldo      date not null,                              -- el día en que el saldo del fondo ya lo cuenta
  fecha_banco      date not null,                              -- el día en que lo registra el banco
  tipo             text not null check (tipo in ('SUSCRIPCION', 'RESCATE')),
  importe          numeric(14, 2) not null check (importe > 0),
  nota             text,
  anulado          boolean not null default false,
  creado_por       text,
  creado_en        timestamptz not null default now()
);
create index if not exists fci_ajustes_cuenta_idx on fci_ajustes (cuenta_origen_id);
alter table fci_ajustes enable row level security;
drop policy if exists leer_fci_ajustes on fci_ajustes;
create policy leer_fci_ajustes on fci_ajustes for select to authenticated using (empresa_id in (select empresas_visibles()));
revoke all on fci_ajustes from public, anon, authenticated;
grant select on fci_ajustes to authenticated;
grant all on fci_ajustes to service_role;

create or replace function cargar_fci_ajuste(p_cuenta uuid, p_fecha_saldo date, p_fecha_banco date, p_tipo text, p_importe numeric, p_nota text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare u usuarios; c cuentas_origen; v_id uuid;
begin
  u := exigir_rol('CONTROLLER', 'TESORERIA', 'ADMINISTRACION', 'ADMIN');
  select * into c from cuentas_origen where id = p_cuenta;
  if c.id is null then raise exception 'Cuenta inexistente'; end if;
  perform exigir_empresa(c.empresa_id);
  if c.clase not in ('FCI', 'REMUNERADA') then raise exception 'Una partida en tránsito es de un fondo (FCI o remunerada), no de %', c.nombre; end if;
  if p_tipo not in ('SUSCRIPCION', 'RESCATE') then raise exception 'El tipo es SUSCRIPCION o RESCATE'; end if;
  if p_importe is null or p_importe <= 0 then raise exception 'El importe tiene que ser mayor a cero'; end if;
  if p_fecha_saldo is null or p_fecha_banco is null then raise exception 'Faltan las fechas'; end if;
  if p_fecha_saldo = p_fecha_banco then raise exception 'Si las dos fechas son iguales no hay nada en tránsito'; end if;
  insert into fci_ajustes (empresa_id, cuenta_origen_id, fecha_saldo, fecha_banco, tipo, importe, nota, creado_por)
  values (c.empresa_id, c.id, p_fecha_saldo, p_fecha_banco, p_tipo, round(p_importe, 2), nullif(btrim(p_nota), ''), u.email)
  returning id into v_id;
  perform registrar_auditoria(u, 'FCI_AJUSTE', 'CUENTA', c.id::text, p_tipo || ' ' || round(p_importe, 2) || ' · saldo ' || p_fecha_saldo || ' · banco ' || p_fecha_banco);
  return v_id;
end $$;

create or replace function anular_fci_ajuste(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; a fci_ajustes;
begin
  u := exigir_rol('CONTROLLER', 'TESORERIA', 'ADMINISTRACION', 'ADMIN');
  select * into a from fci_ajustes where id = p_id for update;
  if a.id is null then raise exception 'Ajuste inexistente'; end if;
  perform exigir_empresa(a.empresa_id);
  update fci_ajustes set anulado = true where id = p_id;
  perform registrar_auditoria(u, 'FCI_AJUSTE_ANULADO', 'CUENTA', a.cuenta_origen_id::text, a.tipo || ' ' || a.importe);
end $$;
revoke execute on function cargar_fci_ajuste(uuid, date, date, text, numeric, text), anular_fci_ajuste(uuid) from public, anon;
grant execute on function cargar_fci_ajuste(uuid, date, date, text, numeric, text), anular_fci_ajuste(uuid) to authenticated, service_role;

-- Igual que 0031 con las partidas en tránsito.
create or replace function conciliacion_calculo(p_solo_rinden boolean default false)
returns table (empresa_id text, unidad_id uuid, cuenta_origen_id uuid, cuenta text, clase text, fecha date, fecha_anterior date,
               saldo_anterior numeric, creditos numeric, debitos numeric, movimientos bigint, saldo_calculado numeric,
               saldo_extracto numeric, origen text, diferencia numeric, rendimiento numeric, saldo_xubio numeric,
               diferencia_xubio numeric, estado text)
language sql stable as $$
  with ctas as (
    select c.id, c.empresa_id, c.unidad_id, c.nombre, c.clase from cuentas_origen c
    where not coalesce(p_solo_rinden, false) or c.clase in ('FCI', 'REMUNERADA')
  ), mov as (
    select m.cuenta_origen_id as cuenta_id, m.fecha, m.importe from movimientos_bancarios m
    where m.estado <> 'IGNORADO' and (not coalesce(p_solo_rinden, false) or m.cuenta_origen_id in (select id from ctas))
    union all
    select m.contraparte_cuenta_id, m.fecha, -m.importe from movimientos_bancarios m
    where m.contraparte_cuenta_id is not null and m.estado <> 'IGNORADO'
      and (not coalesce(p_solo_rinden, false) or m.contraparte_cuenta_id in (select id from ctas))
    -- (0063) Partidas en tránsito de un fondo (FCI_Ajustes): la suscripción o el rescate se cuenta el día del saldo del fondo
    -- y se descuenta el día en que lo registra el banco (donde ya lo espeja la contraparte). Sin ajustes cargados no cambia nada.
    union all
    select a.cuenta_origen_id, a.fecha_saldo, case when a.tipo = 'SUSCRIPCION' then a.importe else -a.importe end from fci_ajustes a
    where not a.anulado and (not coalesce(p_solo_rinden, false) or a.cuenta_origen_id in (select id from ctas))
    union all
    select a.cuenta_origen_id, a.fecha_banco, case when a.tipo = 'SUSCRIPCION' then -a.importe else a.importe end from fci_ajustes a
    where not a.anulado and (not coalesce(p_solo_rinden, false) or a.cuenta_origen_id in (select id from ctas))
  ), pd as (
    select cuenta_id, fecha, coalesce(sum(importe) filter (where importe > 0), 0) as cred,
           coalesce(-sum(importe) filter (where importe < 0), 0) as deb, count(*) as n
    from mov group by cuenta_id, fecha
  ), d as (
    select coalesce(s.cuenta_origen_id, p.cuenta_id) as cuenta_id, coalesce(s.fecha, p.fecha) as fecha, s.saldo, s.origen,
           coalesce(p.cred, 0) as cred, coalesce(p.deb, 0) as deb, coalesce(p.n, 0) as n
    from (select s.* from saldos_bancarios s where not coalesce(p_solo_rinden, false) or s.cuenta_origen_id in (select id from ctas)) s
    full join pd p on p.cuenta_id = s.cuenta_origen_id and p.fecha = s.fecha
  ), g as (
    -- grupo = cuántos saldos hay antes de este día: los días de un mismo tramo comparten el saldo anterior.
    select d.*, count(d.saldo) over w1 as grupo, max(case when d.saldo is not null then d.fecha end) over w1 as fecha_anterior
    from d window w1 as (partition by d.cuenta_id order by d.fecha rows between unbounded preceding and 1 preceding)
  ), k as (
    select g.cuenta_id, g.fecha, g.saldo as saldo_extracto, g.origen, g.fecha_anterior, a.saldo as saldo_anterior,
           sum(g.cred) over w2 as creditos, sum(g.deb) over w2 as debitos, (sum(g.n) over w2)::bigint as movimientos
    from g left join saldos_bancarios a on a.cuenta_origen_id = g.cuenta_id and a.fecha = g.fecha_anterior
    window w2 as (partition by g.cuenta_id, g.grupo order by g.fecha)
  ), lx as (
    select distinct on (l.cuenta_origen_id, l.fecha) l.cuenta_origen_id, l.fecha, l.saldo
    from lecturas_xubio l where l.cuenta_origen_id is not null
    order by l.cuenta_origen_id, l.fecha, l.leido_en desc
  )
  select c.empresa_id, c.unidad_id, k.cuenta_id, c.nombre, c.clase, k.fecha,
         k.fecha_anterior, k.saldo_anterior, k.creditos, k.debitos, k.movimientos,
         k.saldo_anterior + k.creditos - k.debitos,
         k.saldo_extracto, k.origen,
         round(k.saldo_extracto - (k.saldo_anterior + k.creditos - k.debitos), 2),
         -- En un FCI o una remunerada lo que no explican los movimientos es el rendimiento del día.
         case when c.clase in ('FCI', 'REMUNERADA') and k.saldo_anterior is not null and k.saldo_extracto is not null
              then round(k.saldo_extracto - (k.saldo_anterior + k.creditos - k.debitos), 2) end,
         x.saldo,
         round(k.saldo_extracto - x.saldo, 2),
         case
           when k.saldo_extracto is null then 'SIN_EXTRACTO'
           when k.origen = 'SIN_MOVIMIENTOS' then 'SIN_MOVIMIENTOS'
           when k.saldo_anterior is null then 'PRIMER_SALDO'
           -- Un fondo no rinde más del 1 % por día: si "rindió" más, falta una suscripción o un rescate.
           when c.clase in ('FCI', 'REMUNERADA')
                and abs(k.saldo_extracto - (k.saldo_anterior + k.creditos - k.debitos))
                    > greatest(abs(k.saldo_anterior) * 0.01 * greatest(k.fecha - k.fecha_anterior, 1), 1) then 'REVISAR'
           when c.clase in ('FCI', 'REMUNERADA') then 'OK'
           when abs(k.saldo_extracto - (k.saldo_anterior + k.creditos - k.debitos)) <= 1 then 'OK'
           else 'DIFERENCIA'
         end
  from k
  join ctas c on c.id = k.cuenta_id
  left join lx x on x.cuenta_origen_id = k.cuenta_id and x.fecha = k.fecha
$$;
revoke execute on function conciliacion_calculo(boolean) from public, anon;
grant execute on function conciliacion_calculo(boolean) to authenticated, service_role;

-- ---------------------------------------------------------------- 3. importar_extracto

-- Igual que 0052 con: referencia en las reglas, freno de duplicados entre cuentas, IVA por proporción y saldo intermedio.
create or replace function importar_extracto(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c cuentas_origen; v_ext uuid; v_nuevos int := 0; v_total int := 0; v_revisar int := 0; v_migrados int := 0; m record; r reglas_extracto;
  v_huella text; v_id uuid; v_usuario text := coalesce(p->>'usuario', 'servidor');
  v_desde date; v_hasta date; v_origen text := coalesce(nullif(p->>'origen_saldos', ''), 'EXTRACTO'); v_saldos int;
  v_dup jsonb; v_propias int := 0; v_otros int := 0;
  v_en_otra int := 0; v_iva int := 0; v_interm date[] := '{}'; r_iva reglas_extracto; d record; v_pf date; v_ps numeric; v_calc numeric; v_ult numeric;
begin
  select * into c from cuentas_origen where id = (p->>'cuenta_origen_id')::uuid;
  if c.id is null then raise exception 'Cuenta bancaria inexistente'; end if;
  perform exigir_empresa(c.empresa_id);
  if coalesce(p->'archivo'->>'hash', '') = '' then raise exception 'Falta la huella del archivo'; end if;
  if v_origen not in ('EXTRACTO', 'TENENCIA') then raise exception 'Origen de saldos inválido: %', v_origen; end if;
  if v_origen = 'TENENCIA' and c.clase not in ('FCI', 'REMUNERADA') then
    raise exception 'Una tenencia va a una cuenta FCI o remunerada, no a % (%)', c.nombre, c.clase;
  end if;
  if v_origen = 'TENENCIA' and jsonb_array_length(coalesce(p->'movimientos', '[]')) > 0 then
    raise exception 'Una tenencia trae solo saldos: los movimientos del fondo entran por la cuenta madre';
  end if;

  select id into v_ext from extractos where cuenta_origen_id = c.id and archivo_hash = p->'archivo'->>'hash';
  if v_ext is not null then
    return jsonb_build_object('extracto_id', v_ext, 'repetido', true, 'movimientos', 0, 'nuevos', 0, 'a_revisar', 0,
                              'saldos', 0, 'origen_saldos', v_origen, 'ya_migrados', 0, 'cuentas_propias', 0);
  end if;
  -- (0041) El mismo extracto ya cargado en una cuenta de OTRA empresa de la organización: casi seguro es la cuenta equivocada.
  if coalesce(p->>'confirmar_otra_empresa', '') <> 'true' then
    v_dup := extracto_duplicado_en_otra_empresa(jsonb_build_object('cuenta_origen_id', c.id, 'hash', p->'archivo'->>'hash', 'movimientos', coalesce(p->'movimientos', '[]'::jsonb)));
    if v_dup is not null then
      raise exception '[OTRA_EMPRESA] Este extracto % en la cuenta % de %: no se importa en % (¿cuenta equivocada?)',
        case when v_dup->>'motivo' = 'ARCHIVO' then 'ya está cargado'
             else 'parece ya cargado (' || (v_dup->>'coinciden') || ' de ' || (v_dup->>'total') || ' movimientos iguales)' end,
        v_dup->>'cuenta', v_dup->>'empresa', c.nombre;
    end if;
  end if;
  select min((x->>'fecha')::date), max((x->>'fecha')::date) into v_desde, v_hasta from jsonb_array_elements(coalesce(p->'movimientos', '[]')) x;
  if v_desde is null then
    select min((x->>'fecha')::date), max((x->>'fecha')::date) into v_desde, v_hasta from jsonb_array_elements(coalesce(p->'saldos', '[]')) x;
  end if;
  insert into extractos (empresa_id, cuenta_origen_id, archivo_nombre, archivo_path, archivo_hash, formato, desde, hasta, importado_por)
  values (c.empresa_id, c.id, p->'archivo'->>'nombre', p->'archivo'->>'path', p->'archivo'->>'hash', p->'archivo'->>'formato',
          v_desde, v_hasta, v_usuario)
  returning id into v_ext;

  -- La huella: fecha|importe|descripción|referencia|n.º de orden entre los iguales. El orden sale de la misma
  -- clave (y, entre iguales, de la posición en el archivo).
  perform set_config('tesoreria.conciliar_al_final', '1', true);
  for m in
    select z.x, z.clave, z.fecha, z.importe, z.texto,
           (row_number() over (partition by z.clave order by z.n) - 1)::int as orden,
           (row_number() over (partition by z.fecha, z.importe, z.texto order by z.clave, z.n) - 1)::int as orden_sin_ref
    from (
      select t.x, t.n, (t.x->>'fecha')::date as fecha, round((t.x->>'importe')::numeric, 2) as importe, texto_banco(t.x->>'descripcion') as texto,
             concat_ws('|', t.x->>'fecha', round((t.x->>'importe')::numeric, 2), texto_banco(t.x->>'descripcion'), coalesce(t.x->>'referencia', '')) as clave
      from jsonb_array_elements(coalesce(p->'movimientos', '[]')) with ordinality as t(x, n)
    ) z
    order by z.clave, z.n
  loop
    v_total := v_total + 1;
    -- ¿Ya entró por la migración desde planillas? (uno del archivo por cada migrado igual)
    if m.orden_sin_ref < (select count(*) from movimientos_bancarios l
                          where l.cuenta_origen_id = c.id and l.fecha = m.fecha and l.importe = m.importe
                            and texto_banco(l.descripcion) = m.texto
                            and (l.huella like 'VBI:%' or l.huella like 'MOTOR:%' or l.huella like 'LEGADO-%')) then
      v_migrados := v_migrados + 1;
      continue;
    end if;
    -- (0063) Freno de duplicados entre cuentas del mismo banco y empresa (Apps Script 27/11: Brubank CC cargada también como remunerada):
    -- el mismo movimiento (fecha, importe, descripción, referencia y saldo) ya cargado en OTRA cuenta del banco no se importa.
    -- Solo si trae saldo: sin saldo, dos cuentas pueden tener el mismo gasto el mismo día de verdad.
    if m.x->>'saldo' is not null and exists (
         select 1 from movimientos_bancarios o join cuentas_origen oc on oc.id = o.cuenta_origen_id
         where o.empresa_id = c.empresa_id and o.cuenta_origen_id <> c.id and o.estado <> 'IGNORADO'
           and upper(split_part(btrim(coalesce(oc.banco, '')), ' ', 1)) = upper(split_part(btrim(coalesce(c.banco, '')), ' ', 1))
           and o.fecha = m.fecha and o.importe = m.importe and o.saldo = (m.x->>'saldo')::numeric
           and texto_banco(o.descripcion) = m.texto and coalesce(btrim(o.referencia), '') = coalesce(btrim(m.x->>'referencia'), '')) then
      v_en_otra := v_en_otra + 1;
      continue;
    end if;
    v_huella := md5(m.clave || '|' || m.orden);
    r := regla_para_movimiento(c.id, m.x->>'descripcion', (m.x->>'importe')::numeric, m.x->>'referencia');
    insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, saldo, referencia, numero_cheque,
                                       huella, extracto_id, orden, categoria, cuenta_contable, regla_id, destino_xubio, componente, estado)
    values (c.empresa_id, c.id, m.fecha, m.x->>'descripcion', m.importe,
            (m.x->>'saldo')::numeric, m.x->>'referencia', nullif(m.x->>'numero_cheque', ''), v_huella, v_ext, m.orden,
            coalesce(r.categoria, 'SIN_CLASIFICAR'), r.cuenta_contable, r.id, coalesce(r.destino_xubio, 'NINGUNO'), r.componente,
            case when r.id is null then 'A_REVISAR' when r.categoria = 'INFORMATIVO' then 'INFORMATIVO' else 'PENDIENTE' end)
    on conflict (cuenta_origen_id, huella) do nothing
    returning id into v_id;
    if v_id is not null then
      v_nuevos := v_nuevos + 1;
      if r.id is null then v_revisar := v_revisar + 1; end if;
      v_id := null;
    end if;
  end loop;
  -- (0063) IVA por proporción (Apps Script 23/12, con OK del controller; ej. Brubank "Débito en cuenta"): entre los movimientos nuevos de este
  -- archivo, misma fecha y misma referencia, ambos gasto bancario y débito: si uno es el 10,5 % o el 21 % del otro, el chico es el IVA del grande.
  if v_nuevos > 0 then
    select * into r_iva from reglas_extracto
    where organizacion_id = (select organizacion_id from empresas where id = c.empresa_id) and orden = 40 and activa
      and empresa_id is null and cuenta_origen_id is null and solo_clase is null and solo_banco is null limit 1;
    with g as (
      select id, fecha, referencia, -importe as deb from movimientos_bancarios
      where extracto_id = v_ext and categoria = 'GASTO_BANCARIO' and importe < 0 and coalesce(btrim(referencia), '') <> ''
        and estado = 'PENDIENTE' and factura_id is null and asiento_id is null
    ), chico as (
      select distinct g1.id from g g1
      join g g2 on g2.fecha = g1.fecha and g2.referencia = g1.referencia and g2.id <> g1.id and g2.deb > g1.deb
               and (abs(g2.deb * 0.105 - g1.deb) <= 0.02 or abs(g2.deb * 0.21 - g1.deb) <= 0.02)
    )
    update movimientos_bancarios mv set categoria = 'IMPUESTO', cuenta_contable = coalesce(r_iva.cuenta_contable, 'IVA COMPRAS'), regla_id = r_iva.id,
      destino_xubio = 'COMPROBANTE', componente = 'IVA'
    from chico where mv.id = chico.id;
    get diagnostics v_iva = row_count;
  end if;
  -- Vincular cada movimiento con su pago, cheque o cobro: una vez, con todo el archivo adentro.
  perform set_config('tesoreria.conciliar_al_final', '', true);
  if v_nuevos > 0 then perform conciliar_movimientos(c.empresa_id); end if;
  -- (0041) Transferencias entre cuentas propias reconocidas por el CUIT, sobre lo que quedó sin documento.
  if v_revisar > 0 then
    v_propias := reconocer_cuentas_propias_interna(c.empresa_id, v_ext, null);
  end if;
  -- (0052) Lo que sigue sin regla pero es una transferencia recibida, o ya tiene su pago, cheque o cobro, es un "otro movimiento": no se revisa.
  -- Se cuentan solo los de ESTE archivo (extracto_id = v_ext): los migrados de la planilla se saltean y no entran.
  perform marcar_otros_movimientos(c.empresa_id, v_ext);
  v_otros := (select count(*) from movimientos_bancarios where extracto_id = v_ext and categoria = 'SIN_CLASIFICAR' and estado = 'INFORMATIVO' and regla_id is null);
  v_revisar := (select count(*) from movimientos_bancarios where extracto_id = v_ext and estado = 'A_REVISAR');

  -- Saldos de cierre: los que informa el archivo; si no, el saldo del último movimiento de cada día.
  -- (0063) Saldo intermedio (Apps Script, CuadreConciliacion 1b): si el banco informa el saldo solo en algunos movimientos del día
  -- (Chubut, Mercado Pago), el último saldo informado puede no ser el de cierre. Ese día solo se toma si coincide (±$1) con el saldo
  -- anterior más los movimientos; si no, queda sin saldo (la cadena sigue con lo calculado y el próximo cierre real lo valida).
  -- Un saldo cargado a mano (MANUAL) no se pisa.
  insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, extracto_id, cargado_por)
  select c.id, d2.fecha, c.empresa_id, d2.saldo, v_origen, v_ext, v_usuario
  from (
    select (x->>'fecha')::date as fecha, (x->>'saldo')::numeric as saldo from jsonb_array_elements(coalesce(p->'saldos', '[]')) x
    union all
    (select distinct on ((t.x->>'fecha')::date) (t.x->>'fecha')::date, (t.x->>'saldo')::numeric
     from jsonb_array_elements(coalesce(p->'movimientos', '[]')) with ordinality as t(x, n)
     where t.x->>'saldo' is not null and jsonb_array_length(coalesce(p->'saldos', '[]')) = 0
       and (t.x->>'fecha')::date in (select (y->>'fecha')::date from jsonb_array_elements(coalesce(p->'movimientos', '[]')) y
                                     group by 1 having count(*) = count(y->>'saldo'))
     order by (t.x->>'fecha')::date, t.n desc)
  ) d2
  on conflict (cuenta_origen_id, fecha) do update
    set saldo = excluded.saldo, origen = excluded.origen, extracto_id = excluded.extracto_id,
        cargado_por = excluded.cargado_por, cargado_en = now()
    where saldos_bancarios.origen <> 'MANUAL';
  get diagnostics v_saldos = row_count;
  if jsonb_array_length(coalesce(p->'saldos', '[]')) = 0 then
    for d in
      select (y->>'fecha')::date as f from jsonb_array_elements(coalesce(p->'movimientos', '[]')) y
      group by 1 having count(y->>'saldo') > 0 and count(*) > count(y->>'saldo') order by 1
    loop
      select (t.x->>'saldo')::numeric into v_ult
      from jsonb_array_elements(coalesce(p->'movimientos', '[]')) with ordinality as t(x, n)
      where (t.x->>'fecha')::date = d.f and t.x->>'saldo' is not null order by t.n desc limit 1;
      select s.fecha, s.saldo into v_pf, v_ps from saldos_bancarios s where s.cuenta_origen_id = c.id and s.fecha < d.f order by s.fecha desc limit 1;
      if v_pf is not null then
        select v_ps + coalesce(sum(q.importe), 0) into v_calc from (
          select m2.importe, m2.fecha from movimientos_bancarios m2 where m2.cuenta_origen_id = c.id and m2.estado <> 'IGNORADO'
          union all
          select -m2.importe, m2.fecha from movimientos_bancarios m2 where m2.contraparte_cuenta_id = c.id and m2.estado <> 'IGNORADO'
        ) q where q.fecha > v_pf and q.fecha <= d.f;
      end if;
      -- Sin saldo anterior no hay con qué compararlo: se toma como antes (no se puede saber si es intermedio).
      if v_pf is null or abs(v_ult - v_calc) <= 1 then
        insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, extracto_id, cargado_por)
        values (c.id, d.f, c.empresa_id, v_ult, v_origen, v_ext, v_usuario)
        on conflict (cuenta_origen_id, fecha) do update
          set saldo = excluded.saldo, origen = excluded.origen, extracto_id = excluded.extracto_id, cargado_por = excluded.cargado_por, cargado_en = now()
          where saldos_bancarios.origen <> 'MANUAL';
        v_saldos := v_saldos + 1;
      else
        v_interm := v_interm || d.f;
      end if;
    end loop;
  end if;

  update extractos set movimientos = v_total, nuevos = v_nuevos where id = v_ext;
  insert into auditoria (usuario, accion, entidad, entidad_id, detalle, empresa_id)
  values (v_usuario, case when v_origen = 'TENENCIA' then 'IMPORTAR_TENENCIA' else 'IMPORTAR_EXTRACTO' end, 'EXTRACTO', v_ext::text,
          c.nombre || ': ' || case when v_origen = 'TENENCIA' then v_saldos || ' saldo(s) de tenencia'
                                   else v_nuevos || ' nuevos de ' || v_total end
            || case when v_migrados > 0 then ' (' || v_migrados || ' ya migrados de la planilla)' else '' end
            || case when v_propias > 0 then ' · ' || v_propias || ' entre cuentas propias (CUIT propio)' else '' end
            || case when v_otros > 0 then ' · ' || v_otros || ' como otro movimiento (sin acción)' else '' end
            || case when v_en_otra > 0 then ' · ' || v_en_otra || ' no se importaron: ya estaban en otra cuenta del mismo banco' else '' end
            || case when v_iva > 0 then ' · ' || v_iva || ' IVA separado por proporción (10,5 % / 21 %)' else '' end
            || case when coalesce(array_length(v_interm, 1), 0) > 0 then ' · ' || array_length(v_interm, 1) || ' día(s) con saldo intermedio sin tomar' else '' end
            || case when coalesce(p->>'confirmar_otra_empresa', '') = 'true' then ' · confirmado a pesar de estar en otra empresa' else '' end, c.empresa_id);
  return jsonb_build_object('extracto_id', v_ext, 'repetido', false, 'movimientos', v_total, 'nuevos', v_nuevos,
                            'a_revisar', v_revisar, 'saldos', v_saldos, 'origen_saldos', v_origen, 'ya_migrados', v_migrados,
                            'cuentas_propias', v_propias, 'otros_movimientos', v_otros,
                            'en_otra_cuenta', v_en_otra, 'iva_por_proporcion', v_iva, 'saldos_intermedios', to_jsonb(v_interm));
end $$;
revoke execute on function importar_extracto(jsonb) from public, anon, authenticated;
grant execute on function importar_extracto(jsonb) to service_role;

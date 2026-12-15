-- Tanda 0052 · "Otro movimiento": lo que no hay que revisar no va a "A revisar" (igual que VBI+).
--
-- Problema (primera prueba real, extracto Hipotecario CC 0319 de Beratung del 14/12): las transferencias enviadas
-- ("TRANSF ENV INMEDIATA COELSA", "ENVIASTE UNA TRANSFERENCIA", "TRANSF COMPENSACION SALDOS") no tienen regla y quedaban
-- SIN_CLASIFICAR + A_REVISAR, aunque 38 de 39 ya estaban vinculadas con su pago. En VBI+ (ConciliacionBancaria.js, importarExtracto:
-- ESTADO = SIN_CLASIFICAR -> INFORMATIVO, rotulado "Otro movimiento") nunca aparecen en la bandeja "A revisar".
--
-- Criterio de la app (el movimiento queda categoria SIN_CLASIFICAR y estado INFORMATIVO, que la pantalla rotula "Otro movimiento"):
--   · sin regla, sin destino en Xubio, sin asiento ni comprobante, y
--   · o bien ya está vinculado con un pago, un lote de pagos, un cheque o un cobro (débito o crédito),
--   · o bien es una transferencia RECIBIDA (importe > 0): su descripción nombra TRANSF/TRANSFERENCIA o CBU como palabra y no es una comisión,
--     embargo, préstamo, interés, seguro, sellos, gasto, cheque, Ley 25413, IVA, percepción, VEP/AFIP ni impuesto; salvo en un FCI o una remunerada.
-- Decisión de Brian: una transferencia ENVIADA sin pago vinculado se queda en "A revisar" (en VBI+ no, pero así se ve lo que salió sin pago).
-- Lo demás sin regla sigue en "A revisar". El mismo criterio está en demo/src/lib/tesoreria.ts (esTransferenciaBanco / estadoSinRegla).
-- El vínculo posterior (conciliación, vínculo a mano, lote) también lo saca de "A revisar"; si el pago se anula y el movimiento deja de
-- cumplir el criterio, vuelve a "A revisar" (salvo los que vinieron de la planilla).
--
-- Efecto: ninguno en el Flujo (usa categoria y IGNORADO, no A_REVISAR/INFORMATIVO), en la conciliación Ok/F (usa importes y saldos) ni en los
-- asientos (usan destino_xubio). Sí los saca de las alertas "Movimiento sin clasificar" y de las alertas de Faltantes.
-- Funciones nuevas: es_transferencia_banco, es_otro_movimiento, marcar_otros_movimientos, reevaluar_otro_movimiento y su trigger.
-- Redefinidas (de 0041, con un paso más): importar_extracto y reconocer_cuentas_propias.

create or replace function es_transferencia_banco(p text)
returns boolean language sql immutable as $$
  select texto_banco(p) ~ '\m(TRANSF[A-Z]*|CBU)\M'
     and texto_banco(p) !~ '\m(VEP|AFIP|ARCA|DGR|ARBA|AGIP|DGI|IVA|CHEQUE|ECHEQ|DEBCRED)\M|IMPUEST|RETENC|RENTAS|SIRCREB|COMIS|EMBARG|PRESTAM|ACRED|INTERES|SEGURO|SELLO|GASTO|25413|25\.413|PERCEP'
$$;

-- ¿Es un "otro movimiento" (no hay nada que revisar)? No mira el estado: eso lo decide quien llama.
create or replace function es_otro_movimiento(m movimientos_bancarios)
returns boolean language sql stable security definer set search_path = public as $$
  select m.categoria = 'SIN_CLASIFICAR' and m.regla_id is null and m.destino_xubio = 'NINGUNO'
     and m.asiento_id is null and m.factura_id is null
     and (movimiento_vinculado(m.id)
          or (m.importe > 0 and es_transferencia_banco(m.descripcion)
              and not exists (select 1 from cuentas_origen c where c.id = m.cuenta_origen_id and c.clase in ('FCI', 'REMUNERADA'))))
$$;

-- Pasa a "otro movimiento" lo que está A_REVISAR y lo cumple. Con p_extracto, solo los de ese archivo.
create or replace function marcar_otros_movimientos(p_empresa text, p_extracto uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update movimientos_bancarios m set estado = 'INFORMATIVO'
  where m.empresa_id = p_empresa and m.estado = 'A_REVISAR' and (p_extracto is null or m.extracto_id = p_extracto)
    and es_otro_movimiento(m);
  get diagnostics n = row_count;
  return n;
end $$;

-- Un movimiento cambió de vínculo: se vuelve a decidir. Los que vinieron de la planilla (VBI:, MOTOR:, LEGADO-) nunca vuelven a "A revisar".
create or replace function reevaluar_otro_movimiento(p_mov uuid)
returns void language plpgsql security definer set search_path = public as $$
declare m movimientos_bancarios; v_otro boolean;
begin
  select * into m from movimientos_bancarios where id = p_mov;
  if m.id is null or m.estado not in ('A_REVISAR', 'INFORMATIVO') or m.categoria <> 'SIN_CLASIFICAR' then return; end if;
  v_otro := es_otro_movimiento(m);
  if v_otro and m.estado = 'A_REVISAR' then
    update movimientos_bancarios set estado = 'INFORMATIVO' where id = m.id;
  elsif not v_otro and m.estado = 'INFORMATIVO' and m.revisado_en is null and m.huella !~ '^(VBI:|MOTOR:|LEGADO-)' then
    update movimientos_bancarios set estado = 'A_REVISAR' where id = m.id;
  end if;
end $$;

create or replace function trg_otro_movimiento_vinculo()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'movimientos_pagos' then
    perform reevaluar_otro_movimiento(case when tg_op = 'DELETE' then old.movimiento_id else new.movimiento_id end);
  else
    perform reevaluar_otro_movimiento(new.id);
  end if;
  return null;
end $$;
drop trigger if exists trg_otro_movimiento_vinculo on movimientos_bancarios;
create trigger trg_otro_movimiento_vinculo after update of pago_id, cheque_id, cobro_id on movimientos_bancarios
  for each row when (old.pago_id is distinct from new.pago_id or old.cheque_id is distinct from new.cheque_id or old.cobro_id is distinct from new.cobro_id)
  execute function trg_otro_movimiento_vinculo();
drop trigger if exists trg_otro_movimiento_vinculo on movimientos_pagos;
create trigger trg_otro_movimiento_vinculo after insert or delete on movimientos_pagos
  for each row execute function trg_otro_movimiento_vinculo();

-- ---------------------------------------------------------------- reconocer_cuentas_propias e importar_extracto (de 0041, un paso más)

create or replace function reconocer_cuentas_propias(p_empresa text, p_desde date default null)
returns integer language plpgsql security definer set search_path = public as $$
declare u usuarios; n integer;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  perform exigir_empresa(p_empresa);
  perform conciliar_movimientos(p_empresa);
  n := reconocer_cuentas_propias_interna(p_empresa, null, p_desde);
  perform marcar_otros_movimientos(p_empresa, null);   -- (0052)
  perform registrar_auditoria(u, 'CUENTAS_PROPIAS', 'EMPRESA', p_empresa, n || ' movimiento(s) reconocidos como transferencia entre cuentas propias');
  return n;
end $$;

create or replace function importar_extracto(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c cuentas_origen; v_ext uuid; v_nuevos int := 0; v_total int := 0; v_revisar int := 0; v_migrados int := 0; m record; r reglas_extracto;
  v_huella text; v_id uuid; v_usuario text := coalesce(p->>'usuario', 'servidor');
  v_desde date; v_hasta date; v_origen text := coalesce(nullif(p->>'origen_saldos', ''), 'EXTRACTO'); v_saldos int;
  v_dup jsonb; v_propias int := 0; v_otros int := 0;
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
    v_huella := md5(m.clave || '|' || m.orden);
    r := regla_para_movimiento(c.id, m.x->>'descripcion', (m.x->>'importe')::numeric);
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
  -- Un saldo cargado a mano (MANUAL) no se pisa.
  insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, extracto_id, cargado_por)
  select c.id, d.fecha, c.empresa_id, d.saldo, v_origen, v_ext, v_usuario
  from (
    select (x->>'fecha')::date as fecha, (x->>'saldo')::numeric as saldo from jsonb_array_elements(coalesce(p->'saldos', '[]')) x
    union all
    (select distinct on ((t.x->>'fecha')::date) (t.x->>'fecha')::date, (t.x->>'saldo')::numeric
     from jsonb_array_elements(coalesce(p->'movimientos', '[]')) with ordinality as t(x, n)
     where t.x->>'saldo' is not null and jsonb_array_length(coalesce(p->'saldos', '[]')) = 0
     order by (t.x->>'fecha')::date, t.n desc)
  ) d
  on conflict (cuenta_origen_id, fecha) do update
    set saldo = excluded.saldo, origen = excluded.origen, extracto_id = excluded.extracto_id,
        cargado_por = excluded.cargado_por, cargado_en = now()
    where saldos_bancarios.origen <> 'MANUAL';
  get diagnostics v_saldos = row_count;

  update extractos set movimientos = v_total, nuevos = v_nuevos where id = v_ext;
  insert into auditoria (usuario, accion, entidad, entidad_id, detalle, empresa_id)
  values (v_usuario, case when v_origen = 'TENENCIA' then 'IMPORTAR_TENENCIA' else 'IMPORTAR_EXTRACTO' end, 'EXTRACTO', v_ext::text,
          c.nombre || ': ' || case when v_origen = 'TENENCIA' then v_saldos || ' saldo(s) de tenencia'
                                   else v_nuevos || ' nuevos de ' || v_total end
            || case when v_migrados > 0 then ' (' || v_migrados || ' ya migrados de la planilla)' else '' end
            || case when v_propias > 0 then ' · ' || v_propias || ' entre cuentas propias (CUIT propio)' else '' end
            || case when v_otros > 0 then ' · ' || v_otros || ' como otro movimiento (sin acción)' else '' end
            || case when coalesce(p->>'confirmar_otra_empresa', '') = 'true' then ' · confirmado a pesar de estar en otra empresa' else '' end, c.empresa_id);
  return jsonb_build_object('extracto_id', v_ext, 'repetido', false, 'movimientos', v_total, 'nuevos', v_nuevos,
                            'a_revisar', v_revisar, 'saldos', v_saldos, 'origen_saldos', v_origen, 'ya_migrados', v_migrados,
                            'cuentas_propias', v_propias, 'otros_movimientos', v_otros);
end $$;
-- ---------------------------------------------------------------- Los ya importados (hoy, los 39 de Beratung del 14/12)

do $$
declare e record; n integer;
begin
  for e in select distinct empresa_id from movimientos_bancarios where estado = 'A_REVISAR' and categoria = 'SIN_CLASIFICAR' loop
    n := marcar_otros_movimientos(e.empresa_id, null);
    if n > 0 then
      insert into auditoria (usuario, accion, entidad, entidad_id, detalle, empresa_id)
      values ('migración 0052', 'OTRO_MOVIMIENTO', 'EMPRESA', e.empresa_id,
              n || ' movimiento(s) sin regla (transferencias recibidas o ya vinculados con un pago) pasan de "A revisar" a "otro movimiento"', e.empresa_id);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- Permisos

revoke execute on function es_transferencia_banco(text), es_otro_movimiento(movimientos_bancarios), marcar_otros_movimientos(text, uuid),
  reevaluar_otro_movimiento(uuid), trg_otro_movimiento_vinculo() from public, anon, authenticated;
grant execute on function es_transferencia_banco(text), es_otro_movimiento(movimientos_bancarios), marcar_otros_movimientos(text, uuid),
  reevaluar_otro_movimiento(uuid) to service_role;
revoke execute on function reconocer_cuentas_propias(text, date) from public, anon;
grant execute on function reconocer_cuentas_propias(text, date) to authenticated, service_role;
revoke execute on function importar_extracto(jsonb) from public, anon, authenticated;
grant execute on function importar_extracto(jsonb) to service_role;

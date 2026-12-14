-- 0049 · Arreglos de la revisión de Pagos y Flujo (11/12/2026): hallazgos 1, 4 (parte SQL, ninguna), 5, 6 y mail del cierre.
--
--   [1] OP repetida en cuotas iguales. El arreglo principal está en la función de Netlify `contabilizar` (no reutiliza una OP que ya
--       tiene otro pago de la empresa). Acá va la red de seguridad: un índice único parcial sobre (empresa, N° de OP) para los pagos
--       del sistema (gestion = 'SISTEMA'), no anulados, con xubio_id numérico (con o sin "OP-"). Quedan afuera, porque se repiten
--       legítimamente: 'RALPHARMA' y 'CARGADO_A_MANO' (marcas, no números), 'FC-<id>' (varios pagos dentro de la misma factura de
--       Xubio) y los pagos de la hoja (gestion = 'HOJA': los copia el espejo tal cual vienen y un duplicado ahí no debe romperlo).
--       El índice se crea solo si los datos actuales lo permiten; si hay repetidos deja un NOTICE con la lista y NO lo crea
--       (el ensayo contra la base real lo muestra). Re-ejecutable.
--   [4] E-cheq duplicado (API + robot): lo resuelve `contabilizar` (400 si estado_xubio_pago = 'CARGAR_A_MANO') y la pantalla
--       ("Lo carga el robot"). No se toca marcar_pago_contabilizado: la hoja trae pagos con CARGAR_A_MANO que el robot cierra por
--       otro camino y un rechazo en SQL los podría trabar.
--       Además, un trigger avisa con un mensaje claro ("La OP N ya está asignada a otro pago de la empresa") cuando marcar_pago_contabilizado
--       o liberar_pago_xubio intentan repetirla (guardar_numero_op escribe numero_op, que ya tiene su propio índice y mensaje).
--   [5] anular_pago (0041) ahora cuida los cheques: un cheque DEBITADO no deja anular el pago; un cheque que solo cubría ese pago
--       se anula (ANULADO, con motivo; si ya estaba emitido en Xubio queda anulacion_xubio = 'PENDIENTE'); uno compartido con otros
--       pagos vivos solo se desvincula. crear_cheque_de_pago (0036): v_ya no suma pagos ANULADOS, y si el mismo N° está anulado
--       por haber anulado su pago (y nunca llegó a Xubio) lo reactiva en lugar de dejar el aviso "figura anulado".
--   [6] registrar_pago (0041): bloquea las facturas (for update, en orden por id) ANTES de validar lo pendiente y, si al aplicar
--       sobra más de $ 1, corta (así no queda un pago CARGADO sin pagos_facturas). Se mantiene la tolerancia de $ 1.
--   [7] cierre_del_dia (0044): desde 0046 las proyecciones vencidas se corren a hoy en el Flujo. La lista del mail toma las mismas
--       líneas que el Flujo muestra (flujo_lineas_entre, origen PROYECCION, vencida, con importe) de los últimos 7 días, así no lista
--       las que ya cubrió un pago ni las que la grilla movió.
--
-- Datos: no cambia ningún dato. Permisos (0021): mismos revoke y grant que tenía cada función.

-- ================================================================ [1] Índice único de N° de OP

do $$
declare v_dup text;
begin
  if exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'pagos_empresa_op_sistema_unico') then
    return;
  end if;
  select string_agg(x.empresa_id || ' OP ' || x.op || ' (' || x.n || ' pagos)', '; ') into v_dup
  from (select empresa_id, regexp_replace(xubio_id, '^OP-', '') as op, count(*) as n
        from pagos
        where gestion = 'SISTEMA' and estado <> 'ANULADO' and xubio_id ~ '^(OP-)?[0-9]+$'
        group by empresa_id, regexp_replace(xubio_id, '^OP-', '')
        having count(*) > 1) x;
  if v_dup is not null then
    raise notice '0049: NO se creó el índice único de OP por pago porque ya hay OP repetidas entre pagos del sistema: %. Revisalas (anular o corregir el N° de OP) y volvé a correr esta migración.', v_dup;
  else
    create unique index pagos_empresa_op_sistema_unico on pagos (empresa_id, (regexp_replace(xubio_id, '^OP-', '')))
      where gestion = 'SISTEMA' and estado <> 'ANULADO' and xubio_id ~ '^(OP-)?[0-9]+$';
  end if;
end $$;

-- Mensaje claro si una OP ya tiene dueño (lo ven marcar_pago_contabilizado y liberar_pago_xubio, que son las que escriben xubio_id).
-- El índice de arriba queda como red de seguridad contra dos escrituras a la vez; este aviso se adelanta con el mismo criterio.
create or replace function avisar_op_repetida()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.gestion = 'SISTEMA' and new.estado::text <> 'ANULADO' and new.xubio_id ~ '^(OP-)?[0-9]+$'
     and exists (select 1 from pagos x where x.empresa_id = new.empresa_id and x.id <> new.id and x.gestion = 'SISTEMA' and x.estado::text <> 'ANULADO'
                   and x.xubio_id ~ '^(OP-)?[0-9]+$' and regexp_replace(x.xubio_id, '^OP-', '') = regexp_replace(new.xubio_id, '^OP-', '')) then
    raise exception 'La OP % ya está asignada a otro pago de la empresa', regexp_replace(new.xubio_id, '^OP-', '');
  end if;
  return new;
end $$;
revoke execute on function avisar_op_repetida() from public, anon, authenticated;
grant execute on function avisar_op_repetida() to service_role;
-- Se llama "zz": corre después del trigger que pasa el pago a gestión del sistema al contabilizarlo (trg_pagos_gestion).
drop trigger if exists trg_zz_pago_op_repetida on pagos;
create trigger trg_zz_pago_op_repetida before insert or update of xubio_id on pagos for each row execute function avisar_op_repetida();

-- ================================================================ [5] crear_cheque_de_pago (0036): v_ya sin pagos anulados, y reactivar el cheque anulado por su pago

create or replace function crear_cheque_de_pago(p_pago uuid, p_usuario usuarios)
returns text language plpgsql security definer set search_path = public as $$
declare
  pg pagos; v_num text; v_tipo text; v_org uuid; v_benef text; v_acr uuid; v_id uuid; ch cheques; v_ya numeric; v_prov text;
begin
  select * into pg from pagos where id = p_pago;
  if pg.id is null or pg.estado::text = 'ANULADO' or pg.medio::text not in ('CHEQUE', 'ECHEQ') then return null; end if;
  v_num := nullif(trim(coalesce(pg.numero_cheque, '')), '');
  if v_num is null then return null; end if;
  if pg.fecha_acreditacion is null then
    return 'Cheque ' || v_num || ': falta la fecha de cobro, todavía no se cargó en Cheques.';
  end if;
  if pg.cuenta_origen_id is null then
    return 'Cheque ' || v_num || ': no se reconoce la cuenta de origen como una chequera, cargalo en Cheques.';
  end if;
  v_tipo := case when upper(coalesce(pg.tipo_cheque, '')) in ('ECHEQ', 'FISICO', 'PAGARE') then upper(pg.tipo_cheque)
                 when pg.medio::text = 'ECHEQ' then 'ECHEQ' else 'FISICO' end;
  begin
    -- ¿Ya está ese cheque en esa chequera? (sin ceros a la izquierda; los anulados y rechazados no cuentan)
    select * into ch from cheques c
    where c.cuenta_origen_id = pg.cuenta_origen_id and ltrim(c.numero, '0') = ltrim(v_num, '0')
      and c.estado not in ('ANULADO', 'RECHAZADO')
    order by c.creado_en limit 1;
    if ch.id is null then
      -- (0049) Un cheque anulado porque se anuló su único pago, que nunca llegó a Xubio, se reactiva con este pago.
      select * into ch from cheques c
      where c.cuenta_origen_id = pg.cuenta_origen_id and c.tipo = v_tipo and ltrim(c.numero, '0') = ltrim(v_num, '0')
        and c.estado = 'ANULADO' and c.anulacion_xubio = 'HECHA' and c.motivo_anulacion like 'Pago anulado%'
        -- Solo si nunca llegó a Xubio (ni la OP de emisión, ni el débito, ni el robot): una anulación que pasó a HECHA a mano o por
        -- el robot sigue con el número usado en Xubio, y no se reactiva.
        and c.xubio_emision_id is null and c.xubio_debito_id is null and c.estado_xubio = 'PENDIENTE'
        and c.robot_op_estado is null and c.robot_numero_op is null and c.robot_debito_estado is null
        and not exists (select 1 from cheques_pagos cp join pagos px on px.id = cp.pago_id where cp.cheque_id = c.id and px.estado::text <> 'ANULADO')
      order by c.creado_en desc limit 1;
      if ch.id is not null then
        select e.organizacion_id into v_org from empresas e where e.id = pg.empresa_id;
        select nombre into v_prov from proveedores where id = pg.proveedor_id;
        v_benef := coalesce(nullif(trim(v_prov), ''), nullif(trim(pg.proveedor_destino), ''), nullif(left(trim(coalesce(pg.descripcion, '')), 80), ''), 'Sin beneficiario');
        v_acr := acreedor_para(v_org, pg.proveedor_id, v_benef);
        update cheques set estado = 'EMITIDO', anulado_por = null, anulado_en = null, motivo_anulacion = null, anulacion_xubio = null,
                           anulacion_manual_por = null, anulacion_manual_en = null, anulacion_manual_nota = null,
                           importe = pg.importe, acreedor_id = v_acr, proveedor_id = pg.proveedor_id, beneficiario = v_benef,
                           fecha_emision = least(pg.fecha, pg.fecha_acreditacion), fecha_pago = pg.fecha_acreditacion,
                           observaciones = 'Cargado desde el pago ' || pg.id
        where id = ch.id;
        insert into cheques_pagos (cheque_id, pago_id, importe) values (ch.id, pg.id, pg.importe) on conflict do nothing;
        perform registrar_auditoria(p_usuario, 'CHEQUE_REACTIVADO', 'CHEQUE', ch.id::text, v_tipo || ' ' || v_num || ' · pago ' || pg.id);
        return 'Cheque ' || v_num || ': estaba anulado por un pago anulado; se volvió a cargar en Cheques con este pago.';
      end if;
    end if;
    if ch.id is null and exists (select 1 from cheques c where c.cuenta_origen_id = pg.cuenta_origen_id and c.tipo = v_tipo and ltrim(c.numero, '0') = ltrim(v_num, '0')) then
      return 'Cheque ' || v_num || ': ese número figura anulado o rechazado en Cheques para esa chequera, por eso no se cargó solo. Revisá que el número esté bien y cargalo desde Cheques.';
    end if;
    if ch.id is not null then
      -- (0049) Los pagos anulados ya no cubren nada del cheque.
      select coalesce(sum(cp.importe), 0) into v_ya
      from cheques_pagos cp join pagos px on px.id = cp.pago_id
      where cp.cheque_id = ch.id and cp.pago_id <> pg.id and px.estado::text <> 'ANULADO';
      if exists (select 1 from cheques_pagos where cheque_id = ch.id and pago_id = pg.id) then
        return 'Cheque ' || v_num || ': ya estaba en Cheques, no se duplicó.';
      end if;
      if v_ya + pg.importe <= ch.importe + 0.005 then
        insert into cheques_pagos (cheque_id, pago_id, importe) values (ch.id, pg.id, pg.importe);
        perform registrar_auditoria(p_usuario, 'CHEQUE_VINCULADO_A_PAGO', 'CHEQUE', ch.id::text, v_num || ' · pago ' || pg.id);
        return 'Cheque ' || v_num || ': ya estaba en Cheques, no se duplicó; quedó vinculado a este pago.';
      end if;
      return 'Cheque ' || v_num || ': ya estaba en Cheques por $ ' || ch.importe || ' y no alcanza para este pago ($ ' || pg.importe || '). Revisalo en Cheques.';
    end if;

    select e.organizacion_id into v_org from empresas e where e.id = pg.empresa_id;
    select nombre into v_prov from proveedores where id = pg.proveedor_id;
    v_benef := coalesce(nullif(trim(v_prov), ''), nullif(trim(pg.proveedor_destino), ''), nullif(left(trim(coalesce(pg.descripcion, '')), 80), ''), 'Sin beneficiario');
    v_acr := acreedor_para(v_org, pg.proveedor_id, v_benef);
    insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, acreedor_id, proveedor_id, beneficiario, importe,
                         fecha_emision, fecha_pago, origen, observaciones, creado_por)
    values (pg.empresa_id, pg.cuenta_origen_id, v_tipo, v_num, v_acr, pg.proveedor_id, v_benef, pg.importe,
            least(pg.fecha, pg.fecha_acreditacion), pg.fecha_acreditacion, 'PAGO', 'Cargado desde el pago ' || pg.id, p_usuario.email)
    returning id into v_id;
    insert into cheques_pagos (cheque_id, pago_id, importe) values (v_id, pg.id, pg.importe);
    perform registrar_auditoria(p_usuario, 'CHEQUE_DE_PAGO', 'CHEQUE', v_id::text, v_tipo || ' ' || v_num || ' · ' || pg.importe);
    return 'Cheque ' || v_num || ': se cargó en Cheques.' || case when v_acr is null then ' Revisá el acreedor: no coincide con ninguno.' else '' end;
  exception
    when unique_violation then
      return 'Cheque ' || v_num || ': ese número ya está usado en Cheques para esa chequera, por eso no se cargó solo. Revisá que el número esté bien y cargalo desde Cheques.';
    when others then
      return 'Cheque ' || v_num || ': no se pudo cargar en Cheques (' || sqlerrm || '). Cargalo a mano desde Cheques.';
  end;
end $$;

-- ================================================================ [5] anular_pago (0041): cheques vinculados

create or replace function anular_pago(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare u usuarios; p pagos; r record; c record; v_otros integer;
begin
  u := exigir_rol('TESORERIA', 'ADMINISTRACION', 'ADMIN');
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Falta el motivo de la anulación'; end if;
  select * into p from pagos where id = p_id for update;
  if p.id is null then raise exception 'Pago inexistente'; end if;
  perform exigir_empresa(p.empresa_id);
  if p.gestion = 'HOJA' then raise exception 'Este pago viene de la hoja del Apps Script: se anula ahí'; end if;
  if p.estado::text not in ('CARGADO', 'REVISADO', 'PENDIENTE_RALPHARMA') then
    raise exception 'Un pago % no se anula acá: si ya está en Xubio, anulalo primero en Xubio', p.estado;
  end if;
  if p.envio_xubio_en is not null then raise exception 'El pago se está enviando a Xubio: esperá el resultado'; end if;

  -- (0049) Un cheque ya debitado salió del banco: el pago no se anula (primero se resuelve el cheque).
  for c in select ch.id, ch.numero from cheques ch join cheques_pagos cp on cp.cheque_id = ch.id
           where cp.pago_id = p_id and ch.estado = 'DEBITADO' order by ch.id loop
    raise exception 'El cheque % de este pago ya se debitó: el pago no se puede anular', c.numero;
  end loop;

  for r in select factura_id, importe from pagos_facturas where pago_id = p_id loop
    update facturas set pagado = greatest(0, pagado - r.importe),
      estado = case when pagado - r.importe <= 0 then 'PARA_PAGAR' else 'PAGADA_PARCIAL' end::estado_factura,
      actualizado_en = now()
    where id = r.factura_id;
  end loop;
  delete from pagos_facturas where pago_id = p_id;
  update pagos set estado = 'ANULADO', anulado_por = u.nombre, anulado_en = now(), motivo_anulacion = trim(p_motivo)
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
  perform registrar_auditoria(u, 'PAGO_ANULADO', 'PAGO', p_id::text, trim(p_motivo));
end $$;

-- ================================================================ [6] registrar_pago (0041): facturas bloqueadas antes de validar

create or replace function registrar_pago(p_datos jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  u usuarios; e empresas; v_id uuid; v_importe numeric; v_restante numeric; v_fid uuid;
  f facturas; v_pendiente numeric; v_aplica numeric; v_completas integer := 0;
  v_prov uuid; v_medio metodo_pago; v_n_facturas integer; v_proy uuid;
begin
  u := exigir_rol('TESORERIA', 'ADMIN', 'ADMINISTRACION');
  select * into e from empresas where id = p_datos ->> 'empresa_id';
  if e.id is null then raise exception 'Empresa inexistente'; end if;
  v_importe := round((p_datos ->> 'importe')::numeric, 2);
  if v_importe is null or v_importe <= 0 then raise exception 'El importe debe ser mayor a cero'; end if;
  v_prov := nullif(p_datos ->> 'proveedor_id', '')::uuid;
  v_medio := (p_datos ->> 'medio')::metodo_pago;
  if v_medio in ('CHEQUE', 'ECHEQ') and (coalesce(p_datos ->> 'numero_cheque', '') = '' or coalesce(p_datos ->> 'fecha_acreditacion', '') = '') then
    raise exception 'Un pago con cheque necesita número y fecha de vencimiento del cheque';
  end if;
  v_n_facturas := jsonb_array_length(coalesce(p_datos -> 'factura_ids', '[]'::jsonb));
  v_proy := nullif(p_datos ->> 'proyeccion_id', '')::uuid;
  if v_proy is not null and v_n_facturas > 0 then
    raise exception 'Un pago con facturas vinculadas no se asocia a una proyección del Flujo';
  end if;
  if v_proy is not null and coalesce(p_datos ->> 'proyeccion_ocurrencia', '') = '' then
    raise exception 'Falta la fecha de la ocurrencia de la proyección';
  end if;

  -- (0049) Se bloquean las facturas involucradas (en orden por id, para no trabarse con otro pago) ANTES de leer lo pendiente:
  -- con dos pagos a la vez, el segundo espera y valida contra lo que dejó el primero.
  perform 1 from facturas
  where id in (select (value #>> '{}')::uuid from jsonb_array_elements(coalesce(p_datos -> 'factura_ids', '[]'::jsonb)))
  order by id for update;

  -- Validar todas las facturas antes de escribir nada.
  v_pendiente := 0;
  for f in select * from facturas where id in (select (value #>> '{}')::uuid from jsonb_array_elements(coalesce(p_datos -> 'factura_ids', '[]'::jsonb))) loop
    if f.empresa_id <> e.id then raise exception 'La factura % es de otra empresa', f.numero; end if;
    if f.estado not in ('PARA_PAGAR', 'PAGADA_PARCIAL') then raise exception 'La factura % no está para pagar (estado %)', f.numero, f.estado; end if;
    if v_prov is not null and f.proveedor_id <> v_prov then raise exception 'La factura % es de otro proveedor', f.numero; end if;
    v_pendiente := v_pendiente + (f.total - f.pagado);
  end loop;
  if v_n_facturas > 0 and v_importe > v_pendiente + 1 then
    raise exception 'El pago (%) supera lo pendiente de las facturas vinculadas (%). Cargá el excedente como un pago aparte.', v_importe, v_pendiente;
  end if;

  insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cuenta_origen, banco_destino, numero_cheque,
                     fecha_acreditacion, descripcion, observaciones, cuenta_contable, sugerencia_origen, sugerencia_confianza,
                     forma_carga_xubio, estado, comprobante_path, cargado_por, tipo_cheque, tipo_pago)
  values (e.id, v_prov, (p_datos ->> 'fecha')::date, v_importe,
          v_medio, p_datos ->> 'cuenta_origen', p_datos ->> 'banco_destino', p_datos ->> 'numero_cheque',
          (p_datos ->> 'fecha_acreditacion')::date, p_datos ->> 'descripcion', p_datos ->> 'observaciones', p_datos ->> 'cuenta_contable',
          p_datos ->> 'sugerencia_origen', (p_datos ->> 'sugerencia_confianza')::numeric,
          coalesce((p_datos ->> 'forma_carga_xubio')::forma_carga_xubio, 'SALIDA_FONDOS'),
          (case when e.erp = 'RALPHARMA' then 'PENDIENTE_RALPHARMA' else 'CARGADO' end)::estado_pago,
          p_datos ->> 'comprobante_path', u.nombre, nullif(upper(p_datos ->> 'tipo_cheque'), ''),
          -- Un pago a un proveedor sin facturas vinculadas espera su factura (ESPERA_FC del Apps Script): queda marcado así.
          -- Los pagos sin proveedor (banco, impuestos) no esperan nada.
          case when v_n_facturas = 0 and v_prov is not null then 'SIN_FACTURA' end)
  returning id into v_id;

  -- El comprobante tiene que estar en la carpeta de esta empresa (0019). Va después de crear el pago para
  -- que quien no ve la empresa reciba el rechazo de siempre y no se entere de nada de la ruta.
  perform exigir_ruta_de_empresa(p_datos ->> 'comprobante_path', e.id);

  -- Aplicar el pago a las facturas vinculadas, en el orden recibido, hasta agotar el importe.
  v_restante := v_importe;
  for v_fid in select (value #>> '{}')::uuid from jsonb_array_elements(coalesce(p_datos -> 'factura_ids', '[]'::jsonb)) loop
    select * into f from facturas where id = v_fid for update;
    if f.id is null then raise exception 'Factura % inexistente', v_fid; end if;
    v_pendiente := f.total - f.pagado;
    v_aplica := least(v_pendiente, v_restante);
    if v_aplica <= 0 then continue; end if;
    v_restante := v_restante - v_aplica;
    insert into pagos_facturas (pago_id, factura_id, importe) values (v_id, v_fid, v_aplica);
    update facturas set pagado = pagado + v_aplica,
                        estado = case when pagado + v_aplica >= total then 'PAGADA' else 'PAGADA_PARCIAL' end::estado_factura,
                        actualizado_en = now()
    where id = v_fid;
    if f.pagado + v_aplica >= f.total then v_completas := v_completas + 1; end if;
  end loop;
  -- (0049) Si quedó importe sin aplicar (más que la tolerancia de $ 1), el pago no se guarda: no queda un CARGADO sin facturas.
  if v_n_facturas > 0 and v_restante > 1 then
    raise exception 'El pago (%) supera lo pendiente de las facturas vinculadas: sobran %. Otro pago las canceló mientras tanto; actualizá la pantalla y volvé a cargarlo.', v_importe, v_restante;
  end if;

  perform registrar_auditoria(u, 'PAGO_CARGADO', 'PAGO', v_id::text,
    v_medio || ' · ' || coalesce(p_datos ->> 'cuenta_origen', '') || ' · ' || v_n_facturas || ' factura(s)');
  if v_completas > 0 then
    insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle)
    values ('Sistema', 'ADMIN', 'MAIL_PENDIENTE', 'PAGO', v_id::text, 'Mail al proveedor pendiente de envío: ' || v_completas || ' factura(s) canceladas');
  end if;

  -- 1. (0041) La proyección del Flujo que cubre este pago.
  if v_proy is not null then
    perform aplicar_pago_a_proyeccion(v_id, v_proy, (p_datos ->> 'proyeccion_ocurrencia')::date, u);
  end if;

  -- 6. Aviso de posible duplicado (no bloquea) y 7. la fila del cheque.
  update pagos set posible_duplicado = posible_duplicado_pago(v_id), aviso_cheque = crear_cheque_de_pago(v_id, u) where id = v_id;
  if (select posible_duplicado from pagos where id = v_id) is not null then
    perform registrar_auditoria(u, 'POSIBLE_DUPLICADO', 'PAGO', v_id::text, (select posible_duplicado from pagos where id = v_id));
  end if;
  return v_id;
end $$;

-- ================================================================ [7] cierre_del_dia (0044): proyecciones con el criterio del Flujo

create or replace function cierre_del_dia(p_organizacion uuid, p_simular boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_hoy date := hoy_ar();
  v_habil date := dia_habil_desde(hoy_ar());
  v_res jsonb := '[]'::jsonb;
  e record;
  v_det jsonb; v_proy jsonb; v_n integer; v_imp numeric; v_pl jsonb;
begin
  if p_organizacion is null then raise exception 'Falta la organización'; end if;
  if not coalesce(p_simular, false) and not es_dia_habil(v_hoy) then
    return jsonb_build_object('fecha', v_hoy, 'saltado', 'no hábil', 'simulado', false, 'empresas', '[]'::jsonb);
  end if;

  -- (0049) Proyecciones vencidas de los últimos 7 días que el Flujo muestra hoy como NO cubiertas: son las líneas del Flujo de origen
  -- PROYECCION, vencidas y con importe (una ya cubierta por un pago queda en 0 o con lo que falta; una que la grilla movió o dio de baja
  -- no figura vencida). Se calcula una vez para toda la organización.
  select coalesce(jsonb_agg(jsonb_build_object('empresa_id', l.empresa_id, 'proyeccion_id', l.origen_id, 'fila', l.fila, 'concepto', l.concepto,
                                               'fecha', l.fecha_calculada, 'importe', l.importe) order by l.fecha_calculada, l.fila), '[]'::jsonb)
    into v_pl
  from flujo_lineas_entre(v_hoy, v_habil, null, false) l
  join empresas e2 on e2.id = l.empresa_id and e2.organizacion_id = p_organizacion
  where l.origen_tipo = 'PROYECCION' and l.naturaleza = 'PROYECTADO' and l.vencido
    and abs(l.importe) > 0.004 and l.fecha_calculada >= v_hoy - 7;

  -- El Flujo se calcula UNA vez para toda la organización (antes, una vez por empresa) y se reparte por empresa.
  for e in
    select em.id, em.nombre, coalesce(x.n, 0) as n, coalesce(x.imp, 0) as imp, coalesce(x.det, '[]'::jsonb) as det
    from empresas em
    left join (
      -- Facturas no pagadas con fecha vencida: el Flujo las pone hoy (vencido = true). Una fila por factura, con el saldo que queda.
      select y.empresa_id, count(*)::int as n, sum(y.saldo) as imp,
             jsonb_agg(jsonb_build_object('factura_id', y.origen_id, 'proveedor', y.contraparte, 'comprobante', y.concepto,
                                          'fecha_original', y.fecha_calculada, 'saldo', y.saldo) order by y.fecha_calculada, y.contraparte) as det
      from (
        select l.empresa_id, l.origen_id, min(l.contraparte) as contraparte, min(l.concepto) as concepto, min(l.fecha_calculada) as fecha_calculada,
               round(sum(-l.importe), 2) as saldo
        from flujo_lineas_entre(v_hoy, v_habil, null, false) l
        join empresas e2 on e2.id = l.empresa_id and e2.organizacion_id = p_organizacion
        where l.origen_tipo = 'FACTURA' and l.naturaleza = 'PROYECTADO' and l.vencido
        group by l.empresa_id, l.origen_id
      ) y
      group by y.empresa_id
    ) x on x.empresa_id = em.id
    where em.organizacion_id = p_organizacion
    order by em.nombre
  loop
    v_n := e.n; v_imp := e.imp; v_det := e.det;

    select coalesce(jsonb_agg(x.v - 'empresa_id' order by x.ord), '[]'::jsonb) into v_proy
    from jsonb_array_elements(v_pl) with ordinality as x(v, ord)
    where x.v ->> 'empresa_id' = e.id;

    if v_n = 0 and jsonb_array_length(v_proy) = 0 then continue; end if;

    if not coalesce(p_simular, false) then
      insert into cierres_dia (organizacion_id, empresa_id, fecha, facturas, importe, detalle, proyecciones)
      values (p_organizacion, e.id, v_hoy, v_n, v_imp, v_det, v_proy)
      on conflict (empresa_id, fecha) do update
        set facturas = excluded.facturas, importe = excluded.importe, detalle = excluded.detalle,
            proyecciones = excluded.proyecciones, creado_en = now();
    end if;

    v_res := v_res || jsonb_build_object('empresa_id', e.id, 'empresa', e.nombre, 'facturas', v_n, 'importe', v_imp,
                                         'detalle', v_det, 'proyecciones', v_proy);
  end loop;

  return jsonb_build_object('fecha', v_hoy, 'pasan_a', v_habil, 'simulado', coalesce(p_simular, false), 'empresas', v_res);
end $$;

-- ================================================================ Permisos (0021): los mismos que tenía cada función

revoke execute on function crear_cheque_de_pago(uuid, usuarios) from public, anon, authenticated;
grant execute on function crear_cheque_de_pago(uuid, usuarios) to service_role;
revoke execute on function registrar_pago(jsonb), anular_pago(uuid, text) from public, anon;
grant execute on function registrar_pago(jsonb), anular_pago(uuid, text) to authenticated, service_role;
revoke execute on function cierre_del_dia(uuid, boolean) from public, anon, authenticated;
grant execute on function cierre_del_dia(uuid, boolean) to service_role;

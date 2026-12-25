-- Reglas de texto de los extractos al día con la planilla del controller (Extractos_Reglas, leída el 25/12/2026) y con el
-- criterio de coincidencia del Apps Script (cbClasificar_, ConciliacionBancaria.js).
--
--   1. Las reglas globales (de la organización: sin empresa, sin cuenta, sin clase ni banco) quedan con los patrones, el orden,
--      el sentido, la categoría y la cuenta de la planilla. Se actualizan por (organización, orden): correrla de nuevo da lo
--      mismo y no duplica. No se tocan las que son solo de la app (8, 9, 12, 55, 85, 86, 87), las aprendidas por empresa
--      (orden 5 con empresa). Los destinos de Xubio (destino_xubio y componente) de las globales SÍ se reescriben: la
--      migración los pone en el valor de la planilla; en las que ya existían (0034) quedan con los mismos valores, salvo la 48, la 51 y
--      las demás que se agregan o cambian acá.
--        10  + DBCR 25413 (impuesto déb/créd de Macro)
--        45  nueva · REMUNERACIONES (débito de sueldos)
--        46  nueva · HONORARIOS (débito de honorarios). La planilla trae además el CUIT de una persona: ese dato NO va acá, se
--            carga aparte, como regla de la organización, por quien administra las reglas.
--        48  nueva · intereses por saldo deudor, descubierto o sobregiro → gasto bancario
--        50  sin el patrón suelto GASTO (una transferencia a una persona con "GASTON" quedaba como gasto bancario) y con
--            GASTOS BANC / GASTO BANC / GASTOS DE CUENTA
--        51  nueva · DEBITO EN CUENTA (Brubank) → gasto bancario
--        70  + SOL.RESC / LIQ.SUSC / SOL RESC / LIQ SUSC (Macro FCI)
--      Las demás (5, 15, 20, 30, 40, 60, 80) ya eran iguales a la planilla: se reafirman sin cambio.
--      La 60 y la 70 quedan con las categorías de la app (FCI_RENDIMIENTO / FCI): la planilla dice FCI en las dos.
--   2. Mismo criterio que el Apps Script: un patrón de hasta 4 letras A-Z se busca como palabra entera (IVA no se dispara
--      con ACTIVA ni PRIVADA); los demás, como pedazo de texto. Mayúsculas, sin tildes, espacios simples (texto_banco).
--      Diferencia que queda en esta migración: el Apps Script busca en descripción + referencia; la app, solo en la descripción (la 0063 lo iguala).
--   3. Categorías nuevas REMUNERACIONES y HONORARIOS (reglas y movimientos). No van al asiento ni al comprobante (destino
--      NINGUNO, como en el Apps Script) y el Flujo las cuenta como cualquier otro movimiento del banco.
--   4. Transferencias entre cuentas propias reconocidas también por el texto (COMPENSACION, DE UNA CUENTA TUYA,
--      TRANSFERENCIA DE CUENTA PROPIA, CUENTA REMUNERADA: cbxFaltantes del Apps Script), además del CUIT propio.
--
-- No reclasifica lo ya importado: el Flujo de lo cargado no cambia. Lo nuevo se clasifica con las reglas nuevas.
-- Ojo: apretar "reconocer cuentas propias" (reconocer_cuentas_propias) después de esta migración SÍ puede reclasificar historia:
-- ahora también reconoce por texto (COMPENSACION, DE UNA CUENTA TUYA…) los movimientos viejos que seguían "A revisar" sin clasificar.

-- ---------------------------------------------------------------- 3. Categorías nuevas

do $$
declare t text; n text;
begin
  foreach t in array array['reglas_extracto', 'movimientos_bancarios'] loop
    if not exists (select 1 from pg_constraint where conrelid = t::regclass and contype = 'c'
                   and pg_get_constraintdef(oid) like '%categoria%' and pg_get_constraintdef(oid) like '%REMUNERACIONES%') then
      for n in select conname from pg_constraint where conrelid = t::regclass and contype = 'c'
                 and pg_get_constraintdef(oid) like '%categoria%' and pg_get_constraintdef(oid) like '%TRANSFERENCIA_PROPIA%'
      loop
        execute format('alter table %I drop constraint %I', t, n);
      end loop;
      execute format('alter table %I add constraint %I check (categoria in (%s%s))', t, t || '_categoria_check',
        case when t = 'movimientos_bancarios' then '''SIN_CLASIFICAR'', ' else '' end,
        '''PAGO'', ''COBRO'', ''IMPUESTO'', ''GASTO_BANCARIO'', ''FCI'', ''FCI_RENDIMIENTO'', ''TRANSFERENCIA_PROPIA'', ''CHEQUE_PAGADO'', '
        || '''INTERESES'', ''PRESTAMO'', ''INFORMATIVO'', ''REMUNERACIONES'', ''HONORARIOS''');
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- 2. Criterio de coincidencia

-- Igual que cbClasificar_: el patrón (normalizado) de hasta 4 letras A-Z se busca como palabra entera; si no, como pedazo de texto.
-- Un patrón vacío no coincide con nada (el Apps Script los descarta).
create or replace function patron_en_texto(p_texto text, p_patron text)
returns boolean language sql immutable as $$
  select case
    when btrim(w) = '' then false
    when length(w) <= 4 and w ~ '^[A-Z]+$' then texto_banco(p_texto) ~ ('(^|[^A-Z])' || w || '([^A-Z]|$)')
    else position(w in texto_banco(p_texto)) > 0
  end
  from (select texto_banco(p_patron) as w) x
$$;

-- Igual que 0040, con el criterio de arriba.
create or replace function regla_para_movimiento(p_cuenta uuid, p_descripcion text, p_importe numeric)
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
    and exists (select 1 from unnest(r.patrones) x where patron_en_texto(p_descripcion, x))
  order by r.orden, (r.cuenta_origen_id is null), (r.empresa_id is null)
  limit 1
$$;

revoke execute on function patron_en_texto(text, text) from public, anon, authenticated;
grant execute on function patron_en_texto(text, text) to service_role;
revoke execute on function regla_para_movimiento(uuid, text, numeric) from public, anon, authenticated;
grant execute on function regla_para_movimiento(uuid, text, numeric) to service_role;

-- ---------------------------------------------------------------- 1. Reglas de la planilla (una vez por organización)

do $$
declare o record; r record; n integer;
begin
  for o in select id from organizaciones where es_proveedor loop
    for r in
      select * from (values
        (5,  array['DBCR S DB TASA GRAL'], 'AMBOS', 'IMPUESTO', 'IMPUESTO DEB/CRED BANCARIO', 'ASIENTO', null::text, 'Aprendida 25/11/2026'),
        (10, array['LEY 25413','25.413','IMP. DEB','IMP DEB','IMP.DEB','IMP. CRED','IMP CRED','IMP.CRED','IMPUESTO DEB','IMPUESTO CRED','DEB/CRED','DB/CR','IDCB',
                   'LEY25413','IMP.LEY','IMP S/DEB','IMP S/CRED','DBCR 25413'],
             'AMBOS', 'IMPUESTO', 'IMPUESTO DEB/CRED BANCARIO', 'ASIENTO', null, 'Impuesto al cheque'),
        (15, array['IIBB TUCUMAN','IB TUCUMAN','PCIA TUCUMAN','FINAN-TUCUMAN','FINAN TUCUMAN','RENTAS TUCUMAN'],
             'AMBOS', 'IMPUESTO', 'RETENCIÓN BANCARIA IIBB (SIRCREB)', 'ASIENTO', null, 'Recaudación IIBB Tucumán'),
        (20, array['SIRCREB','IIBB','INGRESOS BRUTOS','ING. BRUTOS','ING BRUTOS','RET. IB','RETENCION IB'],
             'AMBOS', 'IMPUESTO', 'RETENCIÓN BANCARIA IIBB (SIRCREB)', 'ASIENTO', null, 'Retención IIBB bancaria'),
        (30, array['PERCEPCION IVA','PERC. IVA','PERC IVA','RG 2408','RG2408','PERCEP. IVA'],
             'AMBOS', 'IMPUESTO', 'PERCEPCIÓN IVA DE PROVEEDORES', 'COMPROBANTE', 'PERCEPCION_IVA', 'Percepción IVA'),
        (40, array['IVA','I.V.A','I V A'], 'DEBITO', 'IMPUESTO', 'IVA COMPRAS', 'COMPROBANTE', 'IVA', 'IVA sobre comisiones'),
        (45, array['DB SUELDOS','PAGO REMUNERACIONES','PAGO DE SUELDOS','ACRED. HABERES','ACREDITACION HABERES','PAGO HABERES'],
             'DEBITO', 'REMUNERACIONES', 'SUELDOS A PAGAR', 'NINGUNO', null, 'Débito de sueldos (la tesorería no carga el pago)'),
        (46, array['DEB PAGO HONORARIOS','PAGO HONORARIOS'],
             'DEBITO', 'HONORARIOS', 'HONORARIOS PROFESIONALES INTERNOS', 'NINGUNO', null, 'Honorarios internos debitados por banco'),
        (48, array['INTERESES SOBRE SALDOS DEUDORES','INTERESES POR DESCUBIERTO','INTER.ADEL','INTERESE POR SOBREGIRO','INTERESES POR SOBREGIRO'],
             'DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', 'COMPROBANTE', 'NETO', 'Intereses por saldo deudor = gasto bancario'),
        (50, array['COMISION','COM.','MANTENIMIENTO','MANT.','GASTOS BANC','GASTO BANC','GASTOS DE CUENTA','CARGO','SEGURO','CHEQUERA','PAQUETE','SERVICIO DE CUENTA','ABONO'],
             'DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', 'COMPROBANTE', 'NETO', 'Gastos y comisiones'),
        (51, array['DEBITO EN CUENTA'], 'DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', 'COMPROBANTE', 'NETO',
             'Brubank: comisión; el IVA se separa solo por referencia (todavía no en la app)'),
        (60, array['RENDIMIENTO','RENTA FCI','INTERES FCI','UTILIDAD FCI'], 'AMBOS', 'FCI_RENDIMIENTO', 'Rendimientos FCI', 'ASIENTO', null, 'Rendimiento del fondo'),
        (70, array['FCI','FONDO COMUN','FIMA','SUSCRIPCION','RESCATE','SUPER AHORRO','PIONEER','CUOTAPARTE','SOL.RESC','LIQ.SUSC','SOL RESC','LIQ SUSC'],
             'AMBOS', 'FCI', 'Fondos Comun de Inversion Bancos', 'ASIENTO', null, 'Suscripción / rescate de FCI'),
        (80, array['ECHEQ','E-CHEQ','CHEQUE','CH/','CH CAMARA','CH.CAMARA','CLEARING','CLEAR.','CAMARA','CANJE','CHQ'],
             'DEBITO', 'CHEQUE_PAGADO', null, 'NINGUNO', null, 'Cheque propio debitado')
      ) as v(orden, patrones, sentido, categoria, cuenta, destino, componente, nota)
    loop
      -- Solo las reglas de toda la organización: no las de una empresa, una cuenta, una clase de cuenta ni un banco.
      update reglas_extracto x
      set patrones = r.patrones, sentido = r.sentido, categoria = r.categoria, cuenta_contable = r.cuenta,
          destino_xubio = r.destino, componente = r.componente, nota = r.nota
      where x.organizacion_id = o.id and x.orden = r.orden
        and x.empresa_id is null and x.cuenta_origen_id is null and x.solo_clase is null and x.solo_banco is null
        and (x.patrones, x.sentido, x.categoria, x.cuenta_contable, x.destino_xubio, x.componente, x.nota)
            is distinct from (r.patrones, r.sentido, r.categoria, r.cuenta, r.destino, r.componente, r.nota);
      get diagnostics n = row_count;
      if n = 0 and not exists (select 1 from reglas_extracto x where x.organizacion_id = o.id and x.orden = r.orden
                               and x.empresa_id is null and x.cuenta_origen_id is null and x.solo_clase is null and x.solo_banco is null) then
        insert into reglas_extracto (organizacion_id, orden, patrones, sentido, categoria, cuenta_contable, destino_xubio, componente, nota)
        values (o.id, r.orden, r.patrones, r.sentido, r.categoria, r.cuenta, r.destino, r.componente, r.nota);
      end if;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------- 4. Entre cuentas propias, también por el texto

-- Como 0041, más los textos que el Apps Script toma como "movimiento entre cuentas propias" (cbxFaltantes): sin CUIT.
-- propia_por_cuit (que impide que la conciliación le ponga de contraparte "el único fondo" de la cuenta) queda en true
-- también para los de texto, salvo los de "cuenta remunerada" (retiro / fondeo): esos sí son con el fondo de la propia cuenta.
create or replace function reconocer_cuentas_propias_interna(p_empresa text, p_extracto uuid, p_desde date)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  with propios as (
    select e2.cuit::text as cuit from empresas e1 join empresas e2 on e2.organizacion_id = e1.organizacion_id
    where e1.id = p_empresa and e2.cuit::text ~ '^[0-9]{11}$' and e2.cuit::text !~ '^0+[0-9]$'
    union
    select c.cuit from cuits_propios c join empresas e2 on e2.id = c.empresa_id join empresas e1 on e1.organizacion_id = e2.organizacion_id
    where e1.id = p_empresa and c.activo
  ), cand as (
    select m.id, x.t,
           (x.t ~ '(TRANSF|CBU)'
            and exists (select 1 from propios p
                        where regexp_replace(coalesce(m.descripcion, ''), '([0-9]{2})-([0-9]{8})-([0-9])', '\1\2\3', 'g') ~ ('(^|[^0-9])' || p.cuit || '([^0-9]|$)'))) as por_cuit
    from movimientos_bancarios m
    cross join lateral (select texto_banco(m.descripcion) as t) x
    where m.empresa_id = p_empresa and m.categoria = 'SIN_CLASIFICAR' and m.estado = 'A_REVISAR'
      and m.pago_id is null and m.cobro_id is null and m.cheque_id is null and m.factura_id is null and m.asiento_id is null
      and m.contraparte_cuenta_id is null and not movimiento_vinculado(m.id)
      and (p_extracto is null or m.extracto_id = p_extracto) and (p_desde is null or m.fecha >= p_desde)
      and x.t !~ '((^| )(VEP|AFIP|ARCA|DGR|ARBA|AGIP|DGI)( |$))|IMPUEST|RETENC|RENTAS|SIRCREB'
  )
  update movimientos_bancarios m
  set categoria = 'TRANSFERENCIA_PROPIA', estado = 'PENDIENTE', destino_xubio = 'NINGUNO',
      propia_por_cuit = (cand.por_cuit or cand.t !~ 'CUENTA REMUNERADA')
  from cand
  where m.id = cand.id
    and (cand.por_cuit or cand.t ~ '(COMPENSACION|DE UNA CUENTA TUYA|TRANSFERENCIA DE CUENTA PROPIA|CUENTA REMUNERADA)');
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function reconocer_cuentas_propias_interna(text, uuid, date) from public, anon, authenticated;
grant execute on function reconocer_cuentas_propias_interna(text, uuid, date) to service_role;

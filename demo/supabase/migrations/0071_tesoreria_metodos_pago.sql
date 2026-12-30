-- 0071 · Tesorería también puede cambiar con qué se paga una factura.
--
-- En el Apps Script lo editaba Tesorería desde "Para pagar". La 0066 lo había dejado solo para APROBADOR, ADMINISTRACION y ADMIN.
-- Es la definición de definir_metodos_pago_factura de la 0066 con un solo cambio: se suma TESORERIA a los roles.
--   - No cambia datos ni el Flujo al aplicarse. Sigue valiendo el aviso de la 0066: cambiar el método principal o los días del
--     cheque de una factura aprobada puede mover su fecha en el Flujo.

create or replace function definir_metodos_pago_factura(p_factura uuid, p_metodos jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  u usuarios; f facturas; v_n integer; v_i integer; x jsonb;
  v_met metodo_pago; v_txt text; v_dias integer; v_cbu text; v_cuit text; v_imp numeric; v_nota text;
  v_suma numeric := 0; v_primero metodo_pago; v_primero_dias integer; v_resumen text[] := '{}';
begin
  u := exigir_rol('APROBADOR', 'ADMIN', 'ADMINISTRACION', 'TESORERIA');   -- Dirección ve todo pero no modifica
  select * into f from facturas where id = p_factura for update;
  if f.id is null then raise exception 'Factura inexistente'; end if;
  perform exigir_empresa(f.empresa_id);
  if f.estado not in ('PENDIENTE_APROBACION', 'ERROR', 'PARA_PAGAR', 'PAGADA_PARCIAL') then
    raise exception 'Los métodos de pago solo se definen mientras la factura no está pagada ni cerrada';
  end if;
  p_metodos := coalesce(p_metodos, '[]'::jsonb);
  if jsonb_typeof(p_metodos) <> 'array' then raise exception 'La lista de métodos de pago tiene que ser una lista'; end if;
  v_n := jsonb_array_length(p_metodos);
  if v_n > 10 then raise exception 'Hay más de 10 métodos de pago en una factura'; end if;
  if v_n > 0 and f.tipo ilike 'nota de cr%' then raise exception 'Una nota de crédito no se paga: no lleva método de pago'; end if;

  delete from facturas_metodos_pago where factura_id = p_factura;
  for v_i in 0 .. v_n - 1 loop
    x := p_metodos -> v_i;
    if jsonb_typeof(x) <> 'object' then raise exception 'Cada método de pago tiene que ser un objeto'; end if;
    v_txt := upper(trim(coalesce(x ->> 'metodo', '')));
    begin
      v_met := v_txt::metodo_pago;
    exception when invalid_text_representation then
      raise exception 'Método de pago desconocido: %', coalesce(nullif(v_txt, ''), '(vacío)');
    end;
    begin
      v_dias := nullif(trim(coalesce(x ->> 'dias', '')), '')::integer;
    exception when others then
      raise exception 'Los días del cheque tienen que ser un número entero';
    end;
    if v_met not in ('CHEQUE', 'ECHEQ') then v_dias := null; end if;
    if v_dias is not null and (v_dias < 0 or v_dias > 365) then raise exception 'Los días del cheque van de 0 a 365'; end if;
    v_cbu := nullif(trim(coalesce(x ->> 'cbu', '')), '');
    v_cuit := nullif(regexp_replace(coalesce(x ->> 'cuit', ''), '\D', '', 'g'), '');
    if v_met <> 'TRANSFERENCIA' then v_cbu := null; v_cuit := null; end if;
    if length(coalesce(v_cbu, '')) > 60 then raise exception 'El CBU o alias es demasiado largo'; end if;
    if v_cuit is not null and length(v_cuit) <> 11 then raise exception 'El CUIT del método de pago tiene que tener 11 dígitos'; end if;
    begin
      v_imp := nullif(trim(coalesce(x ->> 'importe', '')), '')::numeric;
    exception when others then
      raise exception 'El importe de un método de pago tiene que ser un número';
    end;
    if v_imp is not null then
      v_imp := round(v_imp, 2);
      if v_imp <= 0 then raise exception 'El importe de un método de pago tiene que ser mayor a cero'; end if;
      v_suma := v_suma + v_imp;
    end if;
    v_nota := nullif(trim(coalesce(x ->> 'nota', '')), '');
    if length(coalesce(v_nota, '')) > 200 then raise exception 'La nota de un método de pago es demasiado larga (máximo 200 letras)'; end if;
    insert into facturas_metodos_pago (factura_id, orden, metodo, dias_cheque, cbu_alias, cuit, importe, nota)
    values (p_factura, v_i + 1, v_met, v_dias, v_cbu, v_cuit, v_imp, v_nota);
    if v_i = 0 then v_primero := v_met; v_primero_dias := v_dias; end if;
    v_resumen := v_resumen || (v_met::text || case when v_dias is not null then ' ' || v_dias || 'd' else '' end);
  end loop;
  if v_suma > f.total + 0.01 then raise exception 'Los importes de los métodos de pago suman más que el total de la factura'; end if;

  -- El método principal de la factura sigue a la primera línea (si no hay líneas, queda como estaba).
  if v_n > 0 then
    update facturas set metodo_pago = v_primero, dias_cheque = v_primero_dias, actualizado_en = now()
    where id = p_factura and (metodo_pago is distinct from v_primero or dias_cheque is distinct from v_primero_dias);
  end if;
  perform registrar_auditoria(u, 'METODOS_PAGO', 'FACTURA', p_factura::text,
    case when v_n = 0 then 'Se quitó el detalle de métodos de pago' else array_to_string(v_resumen, ' + ') end);
  return v_n;
end $$;

revoke execute on function definir_metodos_pago_factura(uuid, jsonb) from public, anon;
grant execute on function definir_metodos_pago_factura(uuid, jsonb) to authenticated, service_role;

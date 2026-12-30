-- 0070 · El plan de cuentas de Xubio se puede seguir actualizando después del pase.
--
-- La 0067 hizo que espejar_catalogos(p, organización) rechace toda copia cuando la convivencia con la hoja terminó (VH409), para que
-- un puente del Apps Script olvidado prendido no pise nada. Pero por esa misma función guarda la app lo que ELLA lee de Xubio (el
-- plan de cuentas y las cuentas de origen: botón "Actualizar cuentas desde Xubio" y tarea de los lunes), que no es una copia de la
-- hoja. Resultado: desde el pase, una cuenta contable creada en Xubio no llegaba nunca a la app.
--
-- Ahora la app marca lo suyo con "desde_xubio": true y eso pasa siempre; la copia de la hoja (sin la marca) se sigue rechazando.
-- Solo cambia esa condición. Sin datos. Se puede correr dos veces.

create or replace function espejar_catalogos(p jsonb, p_organizacion uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ajena text;
begin
  perform fijar_organizacion_del_proceso(p_organizacion);
  if not hoja_activa(p_organizacion) and coalesce(p ->> 'desde_xubio', '') <> 'true' then
    raise exception 'La convivencia con la hoja terminó: la copia de la hoja ya no se acepta (apagá el puente del Apps Script)' using errcode = 'VH409';
  end if;
  select x ->> 'empresa_id' into v_ajena
  from jsonb_array_elements(coalesce(p -> 'cuentas', '[]'::jsonb) || coalesce(p -> 'origen', '[]'::jsonb) || coalesce(p -> 'porEmpresa', '[]'::jsonb)) x
  where nullif(x ->> 'empresa_id', '') is not null and organizacion_de_empresa(x ->> 'empresa_id') is distinct from p_organizacion
  limit 1;
  if v_ajena is not null then
    raise exception 'Los catálogos traen la empresa %, que no existe o es de otra organización: no se copió nada', v_ajena;
  end if;
  return espejar_catalogos(p);
end $$;

revoke execute on function espejar_catalogos(jsonb, uuid) from public, anon, authenticated;
grant execute on function espejar_catalogos(jsonb, uuid) to service_role;

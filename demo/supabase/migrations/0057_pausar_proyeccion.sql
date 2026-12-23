-- 0057 · Pausar y volver a activar una proyección (tablero "Proyecciones", como el del Apps Script).
-- Una función nueva: cambiar_estado_proyeccion(id, estado). Solo pasa de ACTIVA a PAUSADA y de PAUSADA a ACTIVA; las
-- dadas de baja (CANCELADA) no se tocan. Los mismos roles que cancelar_proyeccion (0048): ADMINISTRACION, CONTROLLER y ADMIN.
-- Una PAUSADA ya no entra al Flujo: flujo_lineas_entre (0047) solo toma las proyecciones con estado = 'ACTIVA'.
-- No redefine ninguna función ni vista existente. Se puede correr dos veces.

create or replace function public.cambiar_estado_proyeccion(p_id uuid, p_estado text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare u usuarios; v_empresa text; v_actual text;
begin
  u := exigir_rol('ADMINISTRACION', 'CONTROLLER', 'ADMIN');
  if p_estado is null or p_estado not in ('ACTIVA', 'PAUSADA') then raise exception 'El estado tiene que ser ACTIVA o PAUSADA'; end if;
  select empresa_id, estado into v_empresa, v_actual from proyecciones where id = p_id for update;
  if v_empresa is null then raise exception 'Proyección inexistente'; end if;
  perform exigir_empresa(v_empresa);
  if v_actual = 'CANCELADA' then raise exception 'La proyección está dada de baja: no se puede pausar ni activar'; end if;
  if v_actual = p_estado then return; end if; -- ya estaba así: no cambia nada ni deja auditoría
  update proyecciones set estado = p_estado where id = p_id;
  perform registrar_auditoria(u, case when p_estado = 'PAUSADA' then 'PROYECCION_PAUSADA' else 'PROYECCION_ACTIVADA' end,
                              'PROYECCION', p_id::text, v_actual || ' → ' || p_estado);
end $function$;
revoke execute on function public.cambiar_estado_proyeccion(uuid, text) from public, anon;
grant execute on function public.cambiar_estado_proyeccion(uuid, text) to authenticated, service_role;

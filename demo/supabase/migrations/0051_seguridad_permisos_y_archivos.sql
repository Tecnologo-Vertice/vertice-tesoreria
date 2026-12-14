-- 0051 · Seguridad: funciones sin EXECUTE para anon/PUBLIC, rutas viejas apagadas y límites en los buckets · 14/12/2026
--
--   A) 34 funciones de public venían de antes de la 0021 y nunca se les hizo revoke: cualquiera con la clave anon (que viaja
--      en el navegador) podía ejecutarlas. Las que escriben ya llaman a exigir_rol, así que el riesgo real era bajo, pero se cierran.
--        · Las que usa la app, las vistas, las reglas RLS o el servidor quedan con EXECUTE para authenticated y service_role.
--        · Las de trigger no necesitan EXECUTE para nadie: Postgres lo mira al crear el trigger, no cuando se dispara.
--        · rls_auto_enable() es el event trigger de Supabase (ensure_rls): solo se le saca PUBLIC/anon; dueño y resto, intactos.
--      No se redefine ningún cuerpo: solo permisos. La lista se recorre con to_regprocedure, así que si falta alguna no rompe.
--   B) Funciones nuevas: por defecto, sin EXECUTE para PUBLIC ni anon (alter default privileges del dueño postgres; lo de PUBLIC
--      tiene que ser global, no por esquema, porque un default "in schema" solo puede sumar permisos, no sacar el de PUBLIC).
--   C) acepta_rutas_viejas() pasa a false (0019): el código nuevo ya sube siempre con carpeta de organización.
--   D) Buckets comprobantes y facturas: tope de 20 MB y solo los tipos que de verdad se suben.
--        comprobantes: PDF, JPG, PNG, WEBP, HEIC/HEIF (comprobantes de pago) y CSV, XLSX, XLS (extractos de importar-extracto).
--        facturas: PDF, JPG, PNG, WEBP (lo que acepta lib/entrada.ts).
--      Solo si existe storage.buckets con esas columnas (en PGlite no). Se puede correr dos veces.

do $$
declare
  v_firma text;
  v_oid regprocedure;
  -- Con trigger o event trigger: solo se cierra PUBLIC/anon.
  v_triggers text[] := array[
    'auditoria_inmutable()', 'auth_solo_habilitados()', 'facturas_gestion_sistema()', 'limpiar_ya_pagada()',
    'nc_saldo_inicial()', 'pagos_gestion_sistema()', 'rls_auto_enable()'];
  -- Normales: se cierra PUBLIC/anon y se deja authenticated + service_role.
  v_normales text[] := array[
    'anular_asiento(uuid,text)', 'anular_cheque(uuid,text)', 'aplicar_nota_credito(uuid,uuid,numeric)',
    'aprobar_factura_ya_pagada(uuid,text,metodo_pago,jsonb)', 'corregir_factura(uuid)',
    'definir_pago_factura(uuid,text,numeric,uuid)', 'descartar_documento(uuid,text)', 'dia_habil_anterior(date)',
    'dia_habil_desde(date)', 'emitir_cheque(jsonb)', 'es_dia_habil(date)', 'exigir_rol(rol[])',
    'guardar_email_proveedor(uuid,text)', 'liberar_factura_xubio(uuid,text)', 'marcar_cheque_debitado(uuid,text,date,uuid)',
    'marcar_factura_ralpharma(uuid)', 'marcar_mail_preparado(uuid[])', 'marcar_ralpharma(uuid)',
    'marcar_sin_movimientos(uuid,date,boolean)', 'proyeccion_ocurrencias(proyecciones,date,date)', 'puede_ver_empresa(text)',
    'rechazar_factura(uuid,text)', 'reintentar_documento(uuid)', 'texto_banco(text)', 'texto_comparable(text)',
    'usuario_actual()', 've_todas_las_empresas()'];
begin
  foreach v_firma in array v_triggers loop
    v_oid := to_regprocedure('public.' || v_firma);
    if v_oid is not null then
      execute format('revoke execute on function %s from public, anon', v_oid);
    end if;
  end loop;
  foreach v_firma in array v_normales loop
    v_oid := to_regprocedure('public.' || v_firma);
    if v_oid is not null then
      execute format('revoke execute on function %s from public, anon', v_oid);
      execute format('grant execute on function %s to authenticated, service_role', v_oid);
    end if;
  end loop;
end $$;

-- B) Funciones nuevas sin EXECUTE para PUBLIC ni anon. Si el rol no puede cambiar esto, no se frena la migración.
do $$
begin
  -- Los permisos por defecto de PUBLIC son globales: un alter default privileges "in schema" no puede quitarlos. Por eso van los dos.
  alter default privileges for role postgres revoke execute on functions from public;
  alter default privileges for role postgres in schema public revoke execute on functions from public, anon;
exception when others then
  raise notice 'No se pudo cambiar los permisos por defecto (%): hacerlo desde el panel', sqlerrm;
end $$;

-- C) Rutas viejas de archivos apagadas (0019).
create or replace function acepta_rutas_viejas()
returns boolean language sql stable as $$ select false $$;
revoke execute on function acepta_rutas_viejas() from public, anon;
grant execute on function acepta_rutas_viejas() to authenticated, service_role;

-- D) Límites y tipos en los buckets.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'file_size_limit')
     and exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
    update storage.buckets set file_size_limit = 20971520,
      allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
                                 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel']
    where id = 'comprobantes';
    update storage.buckets set file_size_limit = 20971520,
      allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
    where id = 'facturas';
  end if;
end $$;

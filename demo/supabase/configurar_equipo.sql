-- ============================================================================
-- CONFIGURAR EL EQUIPO · correr DESPUÉS de instalar_todo.sql, en el SQL Editor de Supabase.
-- Reemplazar todo lo que dice COMPLETAR. Se puede correr de nuevo sin duplicar nada.
-- ============================================================================

-- 0) Mails siempre en minúscula (ya viene en instalar_todo.sql; se repite por si la base se instaló antes).
alter table usuarios drop constraint if exists usuarios_email_minuscula;
update usuarios set email = lower(email) where email <> lower(email);
alter table usuarios add constraint usuarios_email_minuscula check (email = lower(email));

-- 1) Personas que pueden entrar, con su rol. Si un mail no está acá, Google no deja entrar.
--    Roles: ADMIN (todo) · ADMINISTRACION (aprueba, contabiliza en Xubio, confirma Ralpharma)
--           TESORERIA (carga pagos) · APROBADOR (solo aprueba facturas) · DIRECCION (ve todo, no modifica)
--    Los mails van siempre en minúscula: el login compara en minúscula (por eso el lower() de abajo).
--    Copia de la base al 30/12/2026. Si difiere de la base, vale la base: antes de volver a correr
--    este archivo, comparar con la tabla usuarios, porque pisa nombre, rol y empresas de estos mails.
insert into usuarios (email, nombre, rol)
select lower(trim(email)), nombre, rol::rol from (values
  ('tecnologia@verticebi.com',     'Brian',   'ADMIN'),
  ('controller@verticebi.com',     'Santi',   'ADMIN'),            -- Controller
  ('md@verticebi.com',             'Felipe',  'DIRECCION'),        -- ve todo, no modifica
  ('tesoreria@verticebi.com',      'Vivi',    'TESORERIA'),
  ('administracion@verticebi.com', 'Guido',   'ADMINISTRACION'),
  ('contabilidad@verticebi.com',   'Agustín', 'ADMINISTRACION')
) as equipo(email, nombre, rol)
on conflict (email) do update set nombre = excluded.nombre, rol = excluded.rol, activo = true;

-- 1b) Qué empresas ve cada persona (0010_aislamiento_por_empresa.sql).
--     todas_empresas = true → ve las 8. Si es false, ve SOLO las que figuren en usuarios_empresas;
--     un usuario nuevo arranca en false y sin empresas: no ve nada hasta que se le asignen.
--     Ids de empresa: beratung, india, controlb, ysd, vertice, robles, hrobles, farmacontrol.
update usuarios set todas_empresas = true where email in (
  'tecnologia@verticebi.com', 'controller@verticebi.com', 'md@verticebi.com', 'tesoreria@verticebi.com');
update usuarios set todas_empresas = false where email in (
  'administracion@verticebi.com', 'contabilidad@verticebi.com');

--     Guido: las dos Robles. Agustín: Control B, Farma Control, India, Vértice, YSD y, desde el 30/12/2026, también las dos Robles.
--     Beratung no la tiene ninguno de los dos: la ve quien tiene todas las empresas.
delete from usuarios_empresas where email in ('administracion@verticebi.com', 'contabilidad@verticebi.com');
insert into usuarios_empresas (email, empresa_id) values
  ('administracion@verticebi.com', 'hrobles'), ('administracion@verticebi.com', 'robles'),
  ('contabilidad@verticebi.com', 'controlb'), ('contabilidad@verticebi.com', 'farmacontrol'),
  ('contabilidad@verticebi.com', 'india'), ('contabilidad@verticebi.com', 'vertice'),
  ('contabilidad@verticebi.com', 'ysd'),
  ('contabilidad@verticebi.com', 'hrobles'), ('contabilidad@verticebi.com', 'robles')
on conflict do nothing;

-- 1c) Empresas a cargo (0048): acota "Pagos > Para contabilizar". null = todas las que ve la persona.
update usuarios set empresas_a_cargo = array['beratung'] where email = 'controller@verticebi.com';
update usuarios set empresas_a_cargo = null where email in (
  'tecnologia@verticebi.com', 'md@verticebi.com', 'tesoreria@verticebi.com',
  'administracion@verticebi.com', 'contabilidad@verticebi.com');

-- 2) CUIT reales de las empresas (11 dígitos, sin guiones). Sirven para que la IA reconozca la
--    empresa receptora de cada factura y nunca tome su CUIT como el del proveedor.
update empresas set cuit = '33716515929' where id = 'beratung';      -- Beratung S.A.
update empresas set cuit = '30718077180' where id = 'india';         -- INDIA ADV S.A.
update empresas set cuit = '30710392575' where id = 'controlb';      -- Control B
update empresas set cuit = '30718616596' where id = 'ysd';           -- YSD Pharma S.A.
update empresas set cuit = '30719561507' where id = 'vertice';       -- Vértice BI S.A.
update empresas set cuit = '30718833066' where id = 'robles';        -- Droguería Robles S.A.
update empresas set cuit = '20121602742' where id = 'hrobles';       -- Héctor Daniel Robles
update empresas set cuit = '33717962279' where id = 'farmacontrol';  -- Farma Control S.A.

-- 3) Cuentas de origen (bancos, cajas, cheques diferidos) con el NOMBRE EXACTO de Xubio.
--    Sin esto, Vivi no puede elegir desde dónde pagó. Agregar una línea por cuenta.
-- (Desactivado hasta tener los nombres exactos de Xubio: sacar los "-- " de estas líneas y completar.)
-- insert into cuentas_origen (empresa_id, nombre) values
--   ('beratung', 'COMPLETAR nombre exacto en Xubio, ej.: Banco Galicia CC $')
  -- ,('india', 'Cheque Diferido BRUBANK')
-- on conflict (empresa_id, nombre) do nothing;

-- Verificación: tiene que mostrar los mails reales activos y ningún CUIT 'COMPLETAR'.
select 'usuario' as que, email as detalle, rol::text || case when todas_empresas then ' · todas' else ' · ' || coalesce((select string_agg(empresa_id, ', ') from usuarios_empresas ue where ue.email = usuarios.email), 'SIN EMPRESAS') end as extra from usuarios where activo
union all select 'empresa', nombre, cuit from empresas
union all select 'cuenta origen', empresa_id, nombre from cuentas_origen;

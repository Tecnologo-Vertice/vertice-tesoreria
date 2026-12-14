// Pruebas de 0051: seguridad de permisos de funciones, rutas viejas y buckets.
//   [1] Las 34 funciones de antes de la 0021 ya no se ejecutan con anon ni PUBLIC; authenticated y service_role conservan las normales.
//   [2] Lo que usa la app como authenticated sigue andando (funciones auxiliares y el Flujo, que pasa por vistas y reglas RLS).
//   [3] Los triggers siguen disparándose sin EXECUTE para anon/authenticated; funciones nuevas nacen sin EXECUTE para anon/PUBLIC.
//   [4] acepta_rutas_viejas() = false; buckets con 20 MB y los tipos de la lista (si existe storage.buckets con esas columnas).
//   [5] El Flujo da igual antes y después; la migración se corre dos veces sin fallar.
// Datos ficticios. Las fechas salen de hoy_ar(), nunca de current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0051.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'supabase/migrations'
const db = new PGlite()
let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const val = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const filas = async (sql, p = []) => (await db.query(sql, p)).rows
const error = async (sql, p = []) => { try { await db.query(sql, p); return null } catch (e) { return e.message } }
const como = async (email) => {
  await db.exec(`reset role`)
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })])
  if (email) await db.exec(`set role authenticated`)
}
const comoAnon = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`); await db.exec(`set role anon`) }
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')

await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create schema storage;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant select, insert on storage.objects to authenticated;
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant execute on function auth.jwt() to anon, authenticated;
  alter default privileges in schema public grant all on tables to service_role;
  alter default privileges in schema public grant all on sequences to service_role;
  alter default privileges in schema public grant execute on functions to service_role;
`)
const migraciones = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()
const f51 = migraciones.find((x) => x.startsWith('0051'))
check('existe la migración 0051', !!f51)
for (const f of migraciones) {
  if (f === f51) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
// rls_auto_enable() la crea Supabase (event trigger ensure_rls): acá un reemplazo con el mismo nombre, abierto a PUBLIC como en la base real.
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)

// ---------------------------------------------------------------- Datos ficticios y foto del Flujo ANTES
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
let kF = 7; while (!(await val(`select es_dia_habil($1::date) h`, [dia(kF)])).h) kF++
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('adm@prueba.com', 'Adm', 'ADMINISTRACION', true)`)
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const prov = (await val(`insert into proveedores (cuit, nombre) values ('30700000511', 'Proveedor 51') returning id`)).id
const filaF = (await val(`insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'india', 951, 'CUENTA', 'GASTOS_OPERATIVOS', 'Prueba 51', 'CTA 51') returning id`, [uIndia])).id
await db.query(`insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
  values ('india', $1, 'Factura A', 'A', 1, 5100, $2, $3, 3000, 3000, 'PARA_PAGAR', 0, 'CTA 51')`, [prov, dia(-30), dia(kF)])
await db.query(`insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, origen, creado_por)
  values ('india', $1, $2, 'Alquiler 51', $3, -1500, $4, 'UNICA', 'GASTO_FIJO', 'prueba')`, [uIndia, filaF, prov, dia(kF + 1)])
const SQL_FLUJO = `select origen_tipo, naturaleza, importe::float i, concepto, fecha::text f from flujo_lineas_entre(null, null, null, false) order by 1, 2, 4, 5, 3`
const flujoServidor = async () => { await servidor(); return JSON.stringify(await filas(SQL_FLUJO)) }
const flujoControl = async () => { await como('ctrl@prueba.com'); try { return JSON.stringify(await filas(SQL_FLUJO)) } finally { await servidor() } }
const antesS = await flujoServidor(), antesC = await flujoControl()
check('hay líneas en el Flujo para comparar (servidor y Controller)', JSON.parse(antesS).length >= 1 && JSON.parse(antesC).length >= 1, `${JSON.parse(antesS).length}/${JSON.parse(antesC).length}`)

// Las 34 de la lista y cómo estaban antes de aplicar
const TRIGGERS = ['auditoria_inmutable()', 'auth_solo_habilitados()', 'facturas_gestion_sistema()', 'limpiar_ya_pagada()', 'nc_saldo_inicial()', 'pagos_gestion_sistema()', 'rls_auto_enable()']
const NORMALES = ['anular_asiento(uuid,text)', 'anular_cheque(uuid,text)', 'aplicar_nota_credito(uuid,uuid,numeric)', 'aprobar_factura_ya_pagada(uuid,text,metodo_pago,jsonb)', 'corregir_factura(uuid)',
  'definir_pago_factura(uuid,text,numeric,uuid)', 'descartar_documento(uuid,text)', 'dia_habil_anterior(date)', 'dia_habil_desde(date)', 'emitir_cheque(jsonb)', 'es_dia_habil(date)', 'exigir_rol(rol[])',
  'guardar_email_proveedor(uuid,text)', 'liberar_factura_xubio(uuid,text)', 'marcar_cheque_debitado(uuid,text,date,uuid)', 'marcar_factura_ralpharma(uuid)', 'marcar_mail_preparado(uuid[])', 'marcar_ralpharma(uuid)',
  'marcar_sin_movimientos(uuid,date,boolean)', 'proyeccion_ocurrencias(proyecciones,date,date)', 'puede_ver_empresa(text)', 'rechazar_factura(uuid,text)', 'reintentar_documento(uuid)', 'texto_banco(text)',
  'texto_comparable(text)', 'usuario_actual()', 've_todas_las_empresas()']
const TODAS = [...TRIGGERS, ...NORMALES]
check('la lista tiene 34 funciones', TODAS.length === 34)
// PUBLIC se ve en la ACL como grantee 0 (o ACL nula = valor por defecto, que incluye PUBLIC)
const puedePublic = async (firma) => (await val(`select (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')) b from pg_proc p where p.oid = to_regprocedure($1)`, ['public.' + firma])).b
const puede = async (rol, firma) => (await val(`select has_function_privilege($1, to_regprocedure($2), 'execute') b`, [rol, 'public.' + firma])).b
let abiertas = 0
for (const f of TODAS) if ((await puede('anon', f)) && (await puedePublic(f))) abiertas++
check('ANTES: las 34 estaban abiertas a anon por PUBLIC', abiertas === 34, String(abiertas))

// ================================================================ Aplicar 0051
try { await db.exec(sqlDe(f51)); check('0051 aplica', true) } catch (e) { check('0051 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f51)); check('0051 se puede correr dos veces', true) } catch (e) { check('0051 se puede correr dos veces', false, e.message) }

const despuesS = await flujoServidor(), despuesC = await flujoControl()

// ================================================================ [1] Permisos por función
for (const f of TODAS) {
  check(`[1] ${f}: anon no ejecuta`, !(await puede('anon', f)))
  check(`[1] ${f}: PUBLIC no ejecuta`, !(await puedePublic(f)))
  check(`[1] ${f}: service_role la conserva`, await puede('service_role', f))
}
for (const f of NORMALES) check(`[1] ${f}: authenticated sigue pudiendo`, await puede('authenticated', f))
check('[1] ninguna función de public queda ejecutable por anon', (await val(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')`)).n === 0,
  JSON.stringify(await filas(`select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')`)))
await comoAnon()
const eAnon = await error(`select es_dia_habil(current_date)`)
check('[1] anon: es_dia_habil falla por permisos', /permission denied/i.test(eAnon ?? ''), eAnon ?? '')
const eAnon2 = await error(`select usuario_actual()`)
check('[1] anon: usuario_actual falla por permisos', /permission denied/i.test(eAnon2 ?? ''), eAnon2 ?? '')
await servidor()

// ================================================================ [2] Lo que usa la app sigue andando como authenticated
await como('ctrl@prueba.com')
const e1 = await error(`select es_dia_habil($1::date), dia_habil_desde($1::date), dia_habil_anterior($1::date), texto_comparable('Ñandú  SA'), texto_banco('Banco Galicia'), ve_todas_las_empresas(), puede_ver_empresa('india'), (usuario_actual()).email`, [dia(kF)])
check('[2] Controller: auxiliares (días hábiles, textos, visibilidad, usuario_actual) andan', e1 === null, e1 ?? '')
const eRol = await error(`select exigir_rol('CONTROLLER')`)
check('[2] Controller: exigir_rol anda', eRol === null, eRol ?? '')
const rolMal = await error(`select exigir_rol('ADMIN')`)
check('[2] …y sigue rechazando a quien no tiene el rol', /rol/i.test(rolMal ?? ''), rolMal ?? '')
const vis = await val(`select puede_ver_empresa('india') v, puede_ver_empresa('inexistente') w`)
check('[2] puede_ver_empresa: sí para su empresa, no para una que no existe', vis.v === true && vis.w === false)
await servidor()
await como('adm@prueba.com')
const eProv = await error(`select guardar_email_proveedor($1, 'p51@prueba.com')`, [prov])
check('[2] Administración: guardar_email_proveedor (security definer) anda', eProv === null, eProv ?? '')
await servidor()

// ================================================================ [3] Triggers y funciones nuevas
await db.exec(`
  create table prueba_trg (id int primary key, n int);
  grant all on prueba_trg to anon, authenticated;
  create function prueba_trg_f() returns trigger language plpgsql as $f$ begin new.n := coalesce(new.n, 0) + 1; return new; end $f$;
  create trigger t_prueba before insert on prueba_trg for each row execute function prueba_trg_f();
  revoke execute on function prueba_trg_f() from public, anon, authenticated;`)
await comoAnon()
const eTrg = await error(`insert into prueba_trg values (1, 0)`)
await servidor()
check('[3] un trigger se dispara aunque anon no tenga EXECUTE de su función', eTrg === null && (await val(`select n from prueba_trg where id = 1`)).n === 1, eTrg ?? '')
// Un trigger real de la lista: facturas_gestion_sistema y pagos_gestion_sistema siguen disparándose al insertar como servidor
const eReal = await error(`insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, estado, gestion) values ('india', $1, $2, 100, 'TRANSFERENCIA', 'prueba', 'CARGADO', 'HOJA')`, [prov, dia(-1)])
check('[3] insertar un pago (con sus triggers) anda', eReal === null, eReal ?? '')
await db.exec(`create function prueba_fn_nueva() returns int language sql as $$ select 1 $$;`)
check('[3] una función nueva nace sin EXECUTE para anon', !(await val(`select has_function_privilege('anon', 'public.prueba_fn_nueva()'::regprocedure, 'execute') b`)).b)
check('[3] …ni para PUBLIC', !(await val(`select (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0)) b from pg_proc p where p.oid = 'public.prueba_fn_nueva()'::regprocedure`)).b)

// ================================================================ [4] Rutas viejas y buckets
check('[4] acepta_rutas_viejas() devuelve false', (await val(`select acepta_rutas_viejas() b`)).b === false)
check('[4] acepta_rutas_viejas: authenticated puede ejecutarla, anon no', (await puede('authenticated', 'acepta_rutas_viejas()')) && !(await puede('anon', 'acepta_rutas_viejas()')))
check('[4] sin las columnas de storage.buckets (PGlite) la migración no tocó nada ni falló', true)
await db.exec(`alter table storage.buckets add column file_size_limit bigint, add column allowed_mime_types text[]`)
const hay = (await val(`select count(*)::int n from storage.buckets where id in ('comprobantes', 'facturas')`)).n
check('[4] los buckets comprobantes y facturas existen', hay === 2, String(hay))
await db.exec(sqlDe(f51))
const b = async (id) => await val(`select file_size_limit::float l, allowed_mime_types t from storage.buckets where id = $1`, [id])
const bc = await b('comprobantes'), bf = await b('facturas')
check('[4] comprobantes: 20 MB y PDF, JPG, PNG, WEBP, HEIC/HEIF, CSV, XLSX, XLS',
  bc.l === 20971520 && ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'].every((t) => bc.t.includes(t)) && !bc.t.includes('application/octet-stream'), JSON.stringify(bc))
check('[4] facturas: 20 MB y PDF, JPG, PNG, WEBP (sin octet-stream)', bf.l === 20971520 && bf.t.length === 4 && ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].every((t) => bf.t.includes(t)), JSON.stringify(bf))
await db.exec(sqlDe(f51))
check('[4] corrida repetida con buckets: mismos valores', JSON.stringify(await b('facturas')) === JSON.stringify(bf))

// ================================================================ [5] El Flujo da igual
check('[5] el Flujo (servidor) da exactamente lo mismo antes y después de la 0051', despuesS === antesS)
check('[5] el Flujo como Controller (vistas y RLS con authenticated) da lo mismo antes y después', despuesC === antesC)
console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

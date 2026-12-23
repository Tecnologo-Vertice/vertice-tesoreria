// Pruebas de 0057: pausar y volver a activar una proyección (cambiar_estado_proyeccion).
//   [1] Pausar y activar con los roles permitidos (Administración, Controller, Admin); deja auditoría con quién y de qué a qué.
//   [2] Rechazos: Tesorería, Dirección y Aprobador (rol); un usuario sin acceso a la empresa; estado inválido; proyección inexistente.
//   [3] Una dada de baja (CANCELADA) no se puede pausar ni activar. Repetir el mismo estado no cambia nada ni duplica la auditoría.
//   [4] Combinación con flujo_lineas_entre: la pausada deja de contar en el Flujo y vuelve a contar al activarla.
//   [5] Permisos de la función, 0057 se corre dos veces y no usa current_date. Datos ficticios.
// Uso (desde demo/): node supabase/pruebas/probar_0057.mjs supabase/migrations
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
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p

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
const f57 = migraciones.find((x) => x.startsWith('0057'))
check('existe la migración 0057', !!f57)
for (const f of migraciones) {
  if (f > f57) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)
await servidor()

{ let e2 = null; try { await db.exec(sqlDe(f57)) } catch (e) { e2 = e.message }; check('0057 se puede correr otra vez', e2 === null, e2 ?? '') }


const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const ROL = /Tu rol \(/
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('adm@prueba.com', 'Adm', 'ADMINISTRACION', true),
    ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('admin@prueba.com', 'Admin', 'ADMIN', true),
    ('dir@prueba.com', 'Dirección', 'DIRECCION', true), ('aprob@prueba.com', 'Aprob', 'APROBADOR', true),
    ('ctrl.ind@prueba.com', 'Ctrl India', 'CONTROLLER', false);
  insert into usuarios_empresas (email, empresa_id) values ('ctrl.ind@prueba.com', 'india');`)
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
const fAlq = (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'x', 320, 'CUENTA', 'GASTOS_OPERATIVOS', 'Alquiler', 'ALQUILER DE OFICINA') returning id`, [uBer])).id
await como('ctrl@prueba.com')
const crear = async (extra = {}) => (await val(`select crear_proyeccion($1) id`, [{
  empresa_id: 'beratung', unidad_id: uBer, fila_id: fAlq, concepto: 'Alquiler de prueba', importe: -1000, fecha_inicio: dia(5), recurrencia: 'UNICA', ...extra }])).id
const estado = async (id) => (await val(`select estado from proyecciones where id = $1`, [id])).estado
const aud = async (accion, id) => filas(`select usuario, rol::text rol, detalle from auditoria where accion = $1 and entidad_id = $2 order by id`, [accion, id])
// Lo que el Flujo cuenta de esa proyección (flujo_lineas_entre, sin la parte real).
const enFlujo = async (id) => (await val(
  `select count(*)::int n from flujo_lineas_entre($1, $2, null, false) where origen_tipo = 'PROYECCION' and origen_id = $3`, [hoy, dia(30), id])).n

const p1 = await crear()
check('[1] la proyección nueva arranca ACTIVA', (await estado(p1)) === 'ACTIVA')

// [1] roles permitidos
for (const [email, rol] of [['adm@prueba.com', 'ADMINISTRACION'], ['ctrl@prueba.com', 'CONTROLLER'], ['admin@prueba.com', 'ADMIN']]) {
  await como(email)
  const e1 = await error(`select cambiar_estado_proyeccion($1, 'PAUSADA')`, [p1])
  check(`[1] ${rol} pausa`, e1 === null && (await estado(p1)) === 'PAUSADA', e1 ?? '')
  const e2 = await error(`select cambiar_estado_proyeccion($1, 'ACTIVA')`, [p1])
  check(`[1] ${rol} activa`, e2 === null && (await estado(p1)) === 'ACTIVA', e2 ?? '')
}
await servidor()
let a = await aud('PROYECCION_PAUSADA', p1)
check('[1] queda PROYECCION_PAUSADA por cada pausa, con quién y su rol', a.length === 3 && a[0].usuario === 'Adm' && a[0].rol === 'ADMINISTRACION' && a[2].rol === 'ADMIN', JSON.stringify(a))
check('[1] el detalle dice de qué estado a cuál', a[0].detalle === 'ACTIVA → PAUSADA', a[0]?.detalle)
a = await aud('PROYECCION_ACTIVADA', p1)
check('[1] queda PROYECCION_ACTIVADA por cada activación', a.length === 3 && a[1].detalle === 'PAUSADA → ACTIVA', JSON.stringify(a))

// [2] rechazos
for (const [email, rol] of [['teso@prueba.com', 'Tesorería'], ['dir@prueba.com', 'Dirección'], ['aprob@prueba.com', 'Aprobador']]) {
  await como(email)
  const e = await error(`select cambiar_estado_proyeccion($1, 'PAUSADA')`, [p1])
  check(`[2] ${rol} no puede pausar`, e !== null && ROL.test(e), e ?? 'no falló')
}
await como('ctrl.ind@prueba.com')
let e = await error(`select cambiar_estado_proyeccion($1, 'PAUSADA')`, [p1])
check('[2] un usuario sin acceso a la empresa no puede pausar', e !== null && /No tenés acceso a la empresa/.test(e), e ?? 'no falló')
await como('ctrl@prueba.com')
e = await error(`select cambiar_estado_proyeccion($1, 'CANCELADA')`, [p1])
check('[2] el estado tiene que ser ACTIVA o PAUSADA', e !== null && /ACTIVA o PAUSADA/.test(e), e ?? 'no falló')
e = await error(`select cambiar_estado_proyeccion($1, null)`, [p1])
check('[2] estado nulo: rechaza', e !== null && /ACTIVA o PAUSADA/.test(e), e ?? 'no falló')
e = await error(`select cambiar_estado_proyeccion('00000000-0000-0000-0000-000000000009', 'PAUSADA')`)
check('[2] proyección inexistente', e !== null && /inexistente/.test(e), e ?? 'no falló')
check('[2] después de los rechazos sigue ACTIVA', (await estado(p1)) === 'ACTIVA')

// [3] baja y repeticiones
const p2 = await crear({ concepto: 'Para dar de baja' })
await val(`select cancelar_proyeccion($1, 'ya no corresponde')`, [p2])
for (const est of ['PAUSADA', 'ACTIVA']) {
  e = await error(`select cambiar_estado_proyeccion($1, $2)`, [p2, est])
  check(`[3] una dada de baja no se puede pasar a ${est}`, e !== null && /dada de baja/.test(e), e ?? 'no falló')
}
check('[3] sigue CANCELADA', (await estado(p2)) === 'CANCELADA')
check('[3] no deja auditoría de pausa/activación', (await aud('PROYECCION_PAUSADA', p2)).length === 0 && (await aud('PROYECCION_ACTIVADA', p2)).length === 0)
await val(`select cambiar_estado_proyeccion($1, 'ACTIVA')`, [p1])
await servidor()
check('[3] activar una ya activa no duplica la auditoría', (await aud('PROYECCION_ACTIVADA', p1)).length === 3)

// [4] combinación con el Flujo
await como('ctrl@prueba.com')
const p3 = await crear({ concepto: 'Cuota que entra al Flujo', fecha_inicio: dia(7) })
check('[4] activa: el Flujo la cuenta', (await enFlujo(p3)) >= 1, String(await enFlujo(p3)))
await val(`select cambiar_estado_proyeccion($1, 'PAUSADA')`, [p3])
check('[4] pausada: el Flujo ya no la cuenta', (await enFlujo(p3)) === 0, String(await enFlujo(p3)))
await val(`select cambiar_estado_proyeccion($1, 'ACTIVA')`, [p3])
check('[4] activada otra vez: el Flujo la vuelve a contar', (await enFlujo(p3)) >= 1)
const p4 = await crear({ concepto: 'Mensual', importe: -500, recurrencia: 'MENSUAL', dia_mes: 10, fecha_inicio: dia(2), cuotas: 6 })
const n4 = await enFlujo(p4)
await val(`select cambiar_estado_proyeccion($1, 'PAUSADA')`, [p4])
const total = async () => (await val(`select count(*)::int n from flujo_lineas_entre($1, $2, null, false) where origen_tipo = 'PROYECCION' and origen_id = any($3::uuid[])`, [hoy, dia(200), [p3, p4]])).n
check('[4] recurrente pausada: no cuenta ninguna ocurrencia', (await enFlujo(p4)) === 0 && n4 >= 1)
await val(`select cambiar_estado_proyeccion($1, 'ACTIVA')`, [p4])
check('[4] recurrente activada: vuelven las mismas ocurrencias', (await enFlujo(p4)) === n4 && (await total()) >= 2)

// [5] permisos y forma de la migración
await servidor()
check('[5] authenticated y service_role ejecutan; anon no', (await priv('authenticated', 'cambiar_estado_proyeccion(uuid,text)')) && (await priv('service_role', 'cambiar_estado_proyeccion(uuid,text)')) && !(await priv('anon', 'cambiar_estado_proyeccion(uuid,text)')))
await comoAnon()
e = await error(`select cambiar_estado_proyeccion($1, 'PAUSADA')`, [p1])
check('[5] anon recibe permiso denegado', e !== null && /permission denied/i.test(e), e ?? 'no falló')
await servidor()
check('[5] es SECURITY DEFINER con search_path = public', (await val(`select prosecdef s, proconfig::text c from pg_proc where proname = 'cambiar_estado_proyeccion'`)).s === true && /search_path=public/.test((await val(`select proconfig::text c from pg_proc where proname = 'cambiar_estado_proyeccion'`)).c))
check('[5] no usa current_date', !/current_date/i.test(sqlDe(f57).replace(/--.*$/gm, '')))
check('[5] la migración no redefine funciones existentes', (sqlDe(f57).match(/create or replace function/gi) ?? []).length === 1)

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

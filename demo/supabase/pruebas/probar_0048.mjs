// Pruebas de 0048: Tesorería no modifica el Flujo ni las fechas, y usuarios.empresas_a_cargo.
//   [1] Como Tesorería, cada función del Flujo / saldos que perdió el rol falla con el error de rol; Dirección y Aprobador tampoco.
//   [2] Como Tesorería sigue andando todo lo de Pagos, cheques y "asociar el pago a una proyección"; no aprueba facturas ni las edita.
//   [3] Administración, Controller y Admin siguen modificando el Flujo (registrar_saldo: Administración y Admin, como antes).
//   [4] usuarios.empresas_a_cargo: se lee con usuario_actual() y es null por defecto.
//   [5] 0048 se aplica dos veces sin problema y anon no ejecuta lo redefinido.
// Datos ficticios. Las fechas salen siempre de hoy_ar(), nunca de current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0048.mjs supabase/migrations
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
const ROL = /Tu rol \(/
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
for (const f of migraciones) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
const f48 = migraciones.find((x) => x.startsWith('0048'))
check('migraciones aplican (con 0048)', !!f48)

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('adm@prueba.com', 'Adm', 'ADMINISTRACION', true),
    ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('admin@prueba.com', 'Admin', 'ADMIN', true),
    ('dir@prueba.com', 'Dirección', 'DIRECCION', true), ('aprob@prueba.com', 'Aprob', 'APROBADOR', true);
`)
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const fAlq = (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'x', 320, 'CUENTA', 'GASTOS_OPERATIVOS', 'Alquiler', 'ALQUILER DE OFICINA') returning id`, [uIndia])).id
await db.query(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id) values ('india', 'BANCO PRUEBA', 'BANCOPRUEBA', 'CC', $1)`, [uIndia])
const cuenta = (await val(`select id from cuentas_origen where nombre = 'BANCO PRUEBA'`)).id
const crear = async (extra = {}) => (await val(`select crear_proyeccion($1) id`, [{
  empresa_id: 'india', unidad_id: uIndia, fila_id: fAlq, concepto: 'Alquiler', importe: -1000, fecha_inicio: dia(5), recurrencia: 'UNICA', ...extra }])).id
const registrar = async (extra = {}) => (await val(`select registrar_pago($1) id`, [{
  empresa_id: 'india', fecha: hoy, importe: 100, medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO PRUEBA', forma_carga_xubio: 'SALIDA_FONDOS', ...extra }])).id
const U = '00000000-0000-0000-0000-000000000001'

// Las funciones que pierden TESORERIA, con argumentos de relleno: el rol se mira antes que cualquier otra cosa.
const PERDIDAS = {
  ajustar_linea_flujo: [`select ajustar_linea_flujo('FACTURA', $1, 'SALDO', $2, null, false, 'x')`, [U, dia(3)]],
  restaurar_linea_flujo: [`select restaurar_linea_flujo('FACTURA', $1, 'SALDO')`, [U]],
  cambiar_proyeccion: [`select cambiar_proyeccion($1, $2, 'SOLO_ESTA', 'EDITAR', 5, null, 'x')`, [U, dia(3)]],
  cancelar_proyeccion: [`select cancelar_proyeccion($1, 'x')`, [U]],
  crear_proyeccion: [`select crear_proyeccion($1)`, [{ empresa_id: 'india', unidad_id: uIndia, fila_id: fAlq, concepto: 'x', importe: -1, fecha_inicio: dia(5), recurrencia: 'UNICA' }]],
  marcar_fila_flujo: [`select marcar_fila_flujo($1, true, false)`, [U]],
  cargar_gastos_mes: [`select cargar_gastos_mes($1, 2026, 11, 'x', '[]'::jsonb)`, [uIndia]],
  sacar_foto_flujo_unidad: [`select sacar_foto_flujo_unidad($1)`, [uIndia]],
  sacar_fotos_flujo: [`select sacar_fotos_flujo()`, []],
  registrar_saldo: [`select registrar_saldo($1, $2, 1)`, [U, hoy]],
}

// ================================================================ 1. Tesorería (y los demás) no modifican el Flujo
await como('teso@prueba.com')
for (const [n, [sql, p]] of Object.entries(PERDIDAS)) {
  const e = await error(sql, p)
  // (0064) Tesorería volvió a poder mover y ajustar el Flujo, como en el Apps Script; el saldo manual sigue sin ser suyo.
  if (n === 'registrar_saldo') check(`[1] Tesorería no puede ${n}`, e !== null && ROL.test(e), e ?? 'no falló')
  else check(`[1] (0064) Tesorería puede ${n} (no falla por el rol)`, e === null || !ROL.test(e), e ?? '')
}
for (const quien of ['dir@prueba.com', 'aprob@prueba.com']) {
  await como(quien)
  let todas = true
  for (const [n, [sql, p]] of Object.entries(PERDIDAS)) { const e = await error(sql, p); if (!(e !== null && ROL.test(e))) { todas = false; console.log('   ', quien, n, e) } }
  check(`[1] ${quien.split('@')[0]} tampoco modifica el Flujo`, todas)
}

// ================================================================ 2. Tesorería sigue con Pagos, cheques y proyección al pagar
await como('ctrl@prueba.com')
const pProy = await crear({ concepto: 'Alquiler a pagar', importe: -1000, fecha_inicio: dia(5) })
await como('teso@prueba.com')
const lista = await filas(`select proyeccion_id, ocurrencia::text from proyecciones_para_pago('india')`)
check('[2] proyecciones_para_pago: ve la proyección que cargó el controller', lista.some((x) => x.proyeccion_id === pProy), JSON.stringify(lista))
const pg = await registrar({ importe: 400, proyeccion_id: pProy, proyeccion_ocurrencia: dia(5) })
check('[2] registrar_pago contra una proyección (queda asociado)', (await val(`select proyeccion_id from pagos where id = $1`, [pg])).proyeccion_id === pProy)
await servidor()
const pgSF = (await val(`insert into pagos (empresa_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, gestion)
  values ('india', $1, 50, 'TRANSFERENCIA', 'teso@prueba.com', 'SALIDA_FONDOS', 'CARGADO', 'SISTEMA') returning id`, [hoy])).id
await como('teso@prueba.com')
check('[2] asociar_pago_proyeccion (a un pago ya cargado)', (await error(`select asociar_pago_proyeccion($1, $2, $3)`, [pgSF, pProy, dia(5)])) === null)
check('[2] anular_pago', (await error(`select anular_pago($1, 'error de carga')`, [pg])) === null)
check('[2] ve el Flujo (flujo_control_entre y flujo_lineas_entre)',
  (await error(`select * from flujo_control_entre($1, $2)`, [hoy, dia(7)])) === null && (await error(`select * from flujo_lineas_entre($1, $2, null, false)`, [hoy, dia(10)])) === null)
// Cada una de estas pasa el chequeo de rol (después puede fallar por los argumentos de relleno: no importa).
const PERMITIDAS = {
  registrar_pago: [`select registrar_pago($1)`, [{}]],
  adjuntar_comprobante_pago: [`select adjuntar_comprobante_pago($1, 'a/b.pdf', null)`, [U]],
  quitar_comprobante_pago: [`select quitar_comprobante_pago($1)`, [U]],
  guardar_numero_op: [`select guardar_numero_op($1, '1', false)`, [U]],
  corregir_proveedor_pago: [`select corregir_proveedor_pago($1, $2)`, [U, U]],
  vincular_pago_sin_factura: [`select vincular_pago_sin_factura($1, $2)`, [U, U]],
  definir_pago_factura: [`select definir_pago_factura($1, 'CUENTA_CORRIENTE', null, null)`, [U]],
  emitir_cheque: [`select emitir_cheque($1)`, [{}]],
  anular_cheque: [`select anular_cheque($1, 'x')`, [U]],
  marcar_cheque_debitado: [`select marcar_cheque_debitado($1, '1', $2, null)`, [U, hoy]],
  asociar_pago_proyeccion: [`select asociar_pago_proyeccion($1, $2, $3)`, [U, U, hoy]],
  devolver_por_anular: [`select anular_pago($1, 'x')`, [U]],
}
for (const [n, [sql, p]] of Object.entries(PERMITIDAS)) {
  const e = await error(sql, p)
  check(`[2] Tesorería puede ${n} (no falla por el rol)`, e === null || !ROL.test(e), e ?? '')
}
// Aprobar y editar facturas (fecha de vencimiento): nunca fue de Tesorería.
for (const [n, sql, p] of [
  ['aprobar_factura_y_vincular', `select aprobar_factura_y_vincular($1, 'GASTOS', 'TRANSFERENCIA', null, $2)`, [U, dia(5)]],
  ['editar_factura', `select editar_factura($1, '{}'::jsonb)`, [U]],
]) {
  const e = await error(sql, p)
  check(`[2] Tesorería no puede ${n}`, e !== null && ROL.test(e), e ?? 'no falló')
}

// ================================================================ 3. Administración, Controller y Admin siguen igual
for (const [quien, sinSaldo] of [['adm@prueba.com', false], ['ctrl@prueba.com', true], ['admin@prueba.com', false]]) {
  await como(quien)
  for (const [n, [sql, p]] of Object.entries(PERDIDAS)) {
    const e = await error(sql, p)
    const debePoder = !(n === 'registrar_saldo' && sinSaldo)   // registrar_saldo nunca fue de Controller
    check(`[3] ${quien.split('@')[0]} ${debePoder ? 'sigue pudiendo' : 'sigue sin poder'} ${n}`, debePoder ? e === null || !ROL.test(e) : ROL.test(e ?? ''), e ?? '')
  }
}
await como('adm@prueba.com')
const pA = await crear({ concepto: 'Mover y restaurar', fecha_inicio: dia(10) })
check('[3] Administración mueve una línea del Flujo y la restaura',
  (await error(`select ajustar_linea_flujo('PROYECCION', $1, $2, null, 777, false, 'prueba')`, [pA, dia(10)])) === null
  && (await error(`select restaurar_linea_flujo('PROYECCION', $1, $2)`, [pA, dia(10)])) === null)
await como('admin@prueba.com')
check('[3] Admin registra un saldo manual', (await error(`select registrar_saldo($1, $2, 1234.5, 'MANUAL')`, [cuenta, hoy])) === null)

// ================================================================ 4. usuarios.empresas_a_cargo
await servidor()
check('[4] la columna existe y es null por defecto', (await val(`select count(*)::int n from usuarios where empresas_a_cargo is not null`)).n === 0
  && (await val(`select count(*)::int n from information_schema.columns where table_name = 'usuarios' and column_name = 'empresas_a_cargo'`)).n === 1)
await como('admin@prueba.com')
check('[4] usuario_actual() la devuelve (null)', (await val(`select (usuario_actual()).empresas_a_cargo as e`)).e === null)
await servidor()
await db.query(`update usuarios set empresas_a_cargo = array['beratung'] where email = 'admin@prueba.com'`)
await como('admin@prueba.com')
check('[4] …y con valor, también', JSON.stringify((await val(`select (usuario_actual()).empresas_a_cargo as e`)).e) === '["beratung"]')
check('[4] la app la lee de la tabla usuarios con su sesión', JSON.stringify((await val(`select empresas_a_cargo as e from usuarios where email = 'admin@prueba.com'`)).e) === '["beratung"]')
check('[4] no cambia lo que ve (empresas_visibles sigue igual)', (await val(`select count(*)::int n from empresas_visibles()`)).n === (await val(`select count(*)::int n from empresas`)).n)
await servidor()
await db.query(`update usuarios set empresas_a_cargo = null where email = 'admin@prueba.com'`)

// ================================================================ 5. Dos veces y anon
const antes = (await val(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p where p.proname = any($1)`, [Object.keys(PERDIDAS)])).h
await servidor()
let dosVeces = null
// Las migraciones posteriores a 0048 pueden redefinir alguna de estas funciones (0050 guarda importe_factura en cargar_gastos_mes):
// después de reaplicar 0048 se reaplican, para comparar contra el estado final y no contra el de 0048.
try { await db.exec(sqlDe(f48)); await db.exec(sqlDe(f48)); for (const f of migraciones.filter((x) => x > f48)) await db.exec(sqlDe(f)) } catch (e) { dosVeces = e.message }
check('[5] 0048 se aplica dos veces más sin errores', dosVeces === null, dosVeces ?? '')
const despues = (await val(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p where p.proname = any($1)`, [Object.keys(PERDIDAS)])).h
check('[5] y las funciones quedan idénticas', antes === despues)
const priv = await filas(`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') s
  from pg_proc p where p.proname = any($1)`, [Object.keys(PERDIDAS)])
check('[5] las 10 redefinidas: authenticated y service_role ejecutan, anon no', priv.length === 10 && priv.every((x) => x.a === false && x.u === true && x.s === true), JSON.stringify(priv.filter((x) => x.a || !x.u || !x.s)))
await comoAnon()
const eAnon = await error(PERDIDAS.ajustar_linea_flujo[0], PERDIDAS.ajustar_linea_flujo[1])
check('[5] anon no ejecuta ajustar_linea_flujo', eAnon !== null && /permission denied|permiso/i.test(eAnon), eAnon ?? '')
await servidor()
const q = await db.query(`select 1`)
check('[5] el servidor sigue andando', q.rows.length === 1)

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

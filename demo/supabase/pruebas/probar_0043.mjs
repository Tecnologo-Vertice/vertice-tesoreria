// Pruebas de 0043: lo vencido se proyecta al día hábil de HOY, no al de mañana (VBI+ v162, 01/12/2026).
//   [1] Tramo ANTICIPO de una factura con anticipo pendiente: hoy (si la factura ya se emitió); si es de fecha futura, su fecha.
//   [2] Planilla GASTOS del mes: el renglón vencido que coincide con una factura va a hoy.
//   + antes de 0043 iban a mañana, re-ejecución y permisos.
// Datos ficticios. Las fechas salen siempre de hoy_ar(), nunca de current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0043.mjs supabase/migrations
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
// Todas las migraciones menos la 0043 (y las que vengan después): con ellas se arma lo "de antes" para comparar.
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '0043').sort()) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
check('migraciones anteriores a 0043 aplican', true)

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const habil = async (d) => (await val(`select dia_habil_desde($1::date)::text d`, [d])).d
const habilHoy = await habil(hoy)
const habilManana = await habil(dia(1))
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('teso@prueba.com', 'Teso', 'TESORERIA', true)`)
const uDax = (await val(`select id from unidades where empresa_id = 'beratung' and nombre = 'Dax Salud'`)).id
const prov = async (cuit, nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuit, nombre])).id
let nro = 4300
const factura = async (empresa, proveedor, total, extra = {}) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, anticipo_pct, cuenta_contable, unidad_id)
   values ($1, $2, 'Factura A', 'A', 1, $3, $4, $5, $6, $6, 'PARA_PAGAR', 0, $7, 'HONORARIOS PROFESIONALES', $8) returning id`,
  [empresa, proveedor, extra.numero ?? nro++, extra.fecha ?? dia(-10), extra.vence ?? dia(30), total, extra.anticipo_pct ?? null, extra.unidad ?? null])).id
const tramo = async (id, oc) => (await val(
  `select fecha::text f, importe from flujo_lineas_entre(null, null, null, false) where origen_tipo = 'FACTURA' and origen_id = $1 and ocurrencia = $2`, [id, oc]))

const pA = await prov('30700000043', 'Proveedor Anticipo SA')
const fVieja = await factura('india', pA, 1000, { anticipo_pct: 30 })                         // emitida hace 10 días
const fFutura = await factura('india', pA, 2000, { anticipo_pct: 50, fecha: dia(5) })          // emitida dentro de 5 días
const antesVieja = await tramo(fVieja, 'ANTICIPO'), antesFutura = await tramo(fFutura, 'ANTICIPO')
check('[antes] el anticipo pendiente de una factura ya emitida iba al día hábil de mañana', antesVieja?.f === habilManana, JSON.stringify(antesVieja))

// Planilla GASTOS: un renglón vencido que coincide con una factura proyectada (número y proveedor).
const pG = await prov('20111111112', 'GOMEZ JUAN')
const fG = await factura('beratung', pG, 10000, { numero: 123, unidad: uDax, vence: dia(20) })
const lineas = [{ hoja: 'COLABORADORES', nombre: 'GOMEZ JUAN', factura: '00001-00000123', importe: 10000, fecha: dia(-3), fila: 'Honorarios profesionales' }]
const mes = await val(`select extract(month from $1::date)::int m, extract(year from $1::date)::int a`, [hoy])
await como('teso@prueba.com')
await db.query(`select cargar_gastos_mes($1, $2, $3, 'GASTOS.xlsx', $4)`, [uDax, mes.a, mes.m, JSON.stringify(lineas)])
await servidor()
const gAntes = (await val(`select fecha_flujo::text f from gastos_mes where nombre = 'GOMEZ JUAN'`)).f
check('[antes] planilla GASTOS: el renglón vencido iba al día hábil de mañana', gAntes === habilManana, gAntes)

// ---------------------------------------------------------------- 0043
try { await db.exec(sqlDe('0043_proyeccion_al_dia_actual.sql')); check('0043 aplica', true) } catch (e) { check('0043 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe('0043_proyeccion_al_dia_actual.sql')); check('0043 se puede correr dos veces', true) } catch (e) { check('0043 se puede correr dos veces', false, e.message) }

const vieja = await tramo(fVieja, 'ANTICIPO'), futura = await tramo(fFutura, 'ANTICIPO')
check('[1] el anticipo pendiente de una factura ya emitida va al día hábil de hoy', vieja?.f === habilHoy, JSON.stringify(vieja))
check('[1] …con el mismo importe (300 de 1.000 al 30 %)', vieja?.importe === '-300.00', JSON.stringify(vieja))
check('[1] el anticipo de una factura con fecha futura sigue en su fecha (día hábil)', futura?.f === antesFutura?.f && futura?.f === await habil(dia(5)), JSON.stringify([antesFutura, futura]))
check('[1] el SALDO sigue en su vencimiento', (await tramo(fVieja, 'SALDO'))?.f === dia(30), JSON.stringify(await tramo(fVieja, 'SALDO')))

await como('teso@prueba.com')
await db.query(`select cargar_gastos_mes($1, $2, $3, 'GASTOS.xlsx', $4)`, [uDax, mes.a, mes.m, JSON.stringify(lineas)])
await servidor()
const gDespues = await val(`select fecha_flujo::text f, resultado from gastos_mes where nombre = 'GOMEZ JUAN'`)
check('[2] planilla GASTOS: el renglón vencido va al día hábil de hoy', gDespues.f === habilHoy && gDespues.resultado === 'CON_FACTURA', JSON.stringify(gDespues))
const lG = await tramo(fG, 'SALDO')
check('[2] …y la factura queda en el Flujo ese día', lG?.f === habilHoy, JSON.stringify(lG))

// Permisos (0021)
await comoAnon()
check('anon no ejecuta cargar_gastos_mes', /permission denied/i.test(await error(`select cargar_gastos_mes(null, 2026, 11, 'x', '[]'::jsonb)`) ?? ''))
check('anon no ejecuta flujo_lineas_entre', /permission denied/i.test(await error(`select * from flujo_lineas_entre(null, null, null, false)`) ?? ''))
await servidor()

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

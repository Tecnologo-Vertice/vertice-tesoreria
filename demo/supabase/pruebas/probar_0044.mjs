// Pruebas de 0044: cierre del día (VBI+ cierreDelDia). Registro por empresa y día de las facturas vencidas que el Flujo pasa a hoy
// y de las proyecciones de la última semana; simulación sin guardar; re-ejecución en el día; permisos; procesos_log acepta CIERRE_DIA.
// Datos ficticios. Las fechas salen siempre de hoy_ar(), nunca de current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0044.mjs supabase/migrations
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
// Todas las migraciones menos la 0044 (y las que vengan después): con ellas se arma lo "de antes" para comparar.
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '0044').sort()) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
check('migraciones anteriores a 0044 aplican', true)
try { await db.exec(sqlDe('0044_cierre_del_dia.sql')); check('0044 aplica', true) } catch (e) { check('0044 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe('0044_cierre_del_dia.sql')); check('0044 se puede correr dos veces', true) } catch (e) { check('0044 se puede correr dos veces', false, e.message) }

await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const habil = (await val(`select es_dia_habil(hoy_ar()) h`)).h
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const org = (await val(`select organizacion_id o from empresas where id = 'india'`)).o
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const prov = (await val(`insert into proveedores (cuit, nombre) values ('30700000044', 'Proveedor Cierre SA') returning id`)).id
let nro = 4400
const factura = async (total, vence, extra = {}) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ('india', $1, 'Factura A', 'A', 1, $2, $3, $4, $5, $5, $6, $7, 'ALQUILER DE OFICINA') returning id`,
  [prov, nro++, dia(-20), vence, total, extra.estado ?? 'PARA_PAGAR', extra.pagado ?? 0])).id
const fVieja = await factura(1000, dia(-5))
const fParcial = await factura(2000, dia(-2), { estado: 'PAGADA_PARCIAL', pagado: 500 })
const fFutura = await factura(3000, dia(10))
const fPagada = await factura(4000, dia(-5), { estado: 'PAGADA', pagado: 4000 })
const fila = (await val(`select fila_especial($1, 'SIN_CLASIFICAR') id`, [uIndia])).id
await db.query(`insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, importe, fecha_inicio, recurrencia, origen, creado_por)
  values ('india', $1, $2, 'Honorarios estudio', -700, $3, 'UNICA', 'MANUAL', 'prueba'), ('india', $1, $2, 'Muy vieja', -10, $4, 'UNICA', 'MANUAL', 'prueba')`, [uIndia, fila, dia(-3), dia(-20)])

// ---------------------------------------------------------------- simulación
const sim = (await val(`select cierre_del_dia($1, true) r`, [org])).r
const simIndia = sim.empresas.find((e) => e.empresa_id === 'india')
check('simulación: devuelve el cierre aunque hoy no sea hábil', sim.simulado === true && !sim.saltado && !!simIndia, JSON.stringify(sim).slice(0, 300))
check('simulación: no guarda nada', (await val(`select count(*)::int n from cierres_dia`)).n === 0)
check('[1] facturas vencidas no pagadas: la vieja y la parcial (no la futura ni la pagada)',
  simIndia.facturas === 2 && simIndia.detalle.map((d) => d.factura_id).sort().join() === [fVieja, fParcial].sort().join(), JSON.stringify(simIndia.detalle))
check('[1] importe = saldo pendiente: 1.000 + 1.500 = 2.500 (control de totales)', Number(simIndia.importe) === 2500
  && simIndia.detalle.reduce((a, d) => a + Number(d.saldo), 0) === Number(simIndia.importe), String(simIndia.importe))
check('[1] cada factura con su fecha original (el vencimiento no se toca)', simIndia.detalle.some((d) => d.factura_id === fVieja && d.fecha_original === dia(-5))
  && (await val(`select vencimiento::text v from facturas where id = $1`, [fVieja])).v === dia(-5))
check('[2] proyecciones de la última semana: la de hace 3 días, no la de hace 20', simIndia.proyecciones.length === 1 && simIndia.proyecciones[0].concepto === 'Honorarios estudio'
  && simIndia.proyecciones[0].fecha === (await val(`select dia_habil_desde($1::date)::text d`, [dia(-3)])).d, JSON.stringify(simIndia.proyecciones))
check('empresas sin nada no aparecen', !sim.empresas.some((e) => e.facturas === 0 && e.proyecciones.length === 0))

// ---------------------------------------------------------------- cierre real
const real = (await val(`select cierre_del_dia($1, false) r`, [org])).r
if (habil) {
  check('cierre real en día hábil: guarda una fila por empresa con algo', (await val(`select count(*)::int n from cierres_dia where empresa_id = 'india' and fecha = hoy_ar()`)).n === 1)
  const g = await val(`select facturas, importe::float imp, jsonb_array_length(detalle) d, jsonb_array_length(proyecciones) p from cierres_dia where empresa_id = 'india'`)
  check('…con las 2 facturas, 2.500 y la proyección', g.facturas === 2 && g.imp === 2500 && g.d === 2 && g.p === 1, JSON.stringify(g))
  await db.query(`update facturas set estado = 'PAGADA', pagado = total where id = $1`, [fVieja])
  await val(`select cierre_del_dia($1, false) r`, [org])
  const g2 = await val(`select count(*)::int n, max(facturas) f, max(importe)::float imp from cierres_dia where empresa_id = 'india'`)
  check('re-ejecución en el día: reemplaza la fila (sigue una) con lo nuevo', g2.n === 1 && g2.f === 1 && g2.imp === 1500, JSON.stringify(g2))
} else {
  check('día no hábil: el cierre real se saltea y no guarda', real.saltado === 'no hábil' && (await val(`select count(*)::int n from cierres_dia`)).n === 0, JSON.stringify(real))
}
check('organización obligatoria', /organizaci/i.test(await error(`select cierre_del_dia(null, true)`) ?? ''))

// ---------------------------------------------------------------- procesos_log y permisos
check('procesos_log acepta CIERRE_DIA', (await error(`insert into procesos_log (organizacion_id, proceso, estado) values ($1, 'CIERRE_DIA', 'OK')`, [org])) === null)
check('procesos_log sigue rechazando procesos desconocidos', /check/i.test(await error(`insert into procesos_log (organizacion_id, proceso, estado) values ($1, 'OTRO', 'OK')`, [org]) ?? ''))
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('solober@prueba.com', 'Solo Ber', 'TESORERIA', false);
  insert into usuarios_empresas (email, empresa_id) values ('solober@prueba.com', 'beratung');`)
await como('ctrl@prueba.com')
check('authenticated no ejecuta cierre_del_dia (solo el servidor)', /permission denied/i.test(await error(`select cierre_del_dia($1, true)`, [org]) ?? ''))
if (habil) check('el Controller lee los cierres de sus empresas', (await val(`select count(*)::int n from cierres_dia`)).n >= 1)
await como('solober@prueba.com')
check('quien solo ve Beratung no lee los cierres de India', (await val(`select count(*)::int n from cierres_dia where empresa_id = 'india'`)).n === 0)
await comoAnon()
check('anon no lee cierres_dia', /permission denied/i.test(await error(`select * from cierres_dia`) ?? ''))
await servidor()

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

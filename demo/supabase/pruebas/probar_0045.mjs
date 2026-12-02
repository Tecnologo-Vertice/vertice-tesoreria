// Pruebas de 0045: comprobantes del banco que nacen aprobados (VBI+ v156) y que se rechazan si, antes de subir a Xubio,
// se reclasifica todo el día y no queda nada facturable (aunque ya estén aprobados). Los que subieron o se están enviando no se tocan.
// Datos ficticios. Las fechas salen de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0045.mjs supabase/migrations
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
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }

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
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
check('migraciones aplican (con 0045)', true)

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values ('teso@prueba.com', 'Teso', 'TESORERIA', true);
  insert into cuentas_contables (empresa_id, nombre) values (null, 'Banco Prueba CA');
`)
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const contable = (await val(`select id from cuentas_contables where nombre = 'Banco Prueba CA'`)).id
const ca = (await val(
  `insert into cuentas_origen (empresa_id, nombre, banco, clase, cuit_banco, cuenta_contable_id, unidad_id, digito_comprobante)
   values ('india', 'BANCO PRUEBA CA-0045', 'BANCOPRUEBA', 'CA', '30999999991', $1, $2, 0) returning id`, [contable, uIndia])).id
const importar = (hash, movs) => db.query(`select importar_extracto($1)`, [{ cuenta_origen_id: ca, usuario: 'teso@prueba.com', archivo: { nombre: hash, hash }, movimientos: movs }])
const factura = (id) => val(`select estado, estado_xubio, aprobado_en is not null as aprobada, total::text from facturas where id = $1`, [id])

// 1. Nace aprobado y pagado, pendiente de subir a Xubio
const D1 = dia(-6)
await importar('a1', [{ fecha: D1, descripcion: 'COMISION MANTENIMIENTO', importe: -100, saldo: 900 }, { fecha: D1, descripcion: 'I.V.A. BASE', importe: -21, saldo: 879 }])
await como('teso@prueba.com')
const f1 = (await val(`select generar_comprobante_gastos($1, $2) id`, [ca, D1])).id
let f = await factura(f1)
check('nace aprobado, PAGADA y pendiente de subir (121)', f.estado === 'PAGADA' && f.aprobada && f.estado_xubio === 'PENDIENTE' && f.total === '121.00', JSON.stringify(f))

// 2. Se reclasifica todo el día (ya no queda nada facturable): el comprobante aprobado que no subió se rechaza
await servidor()
await db.query(`update movimientos_bancarios set destino_xubio = 'ASIENTO', componente = null where cuenta_origen_id = $1 and fecha = $2`, [ca, D1])
await como('teso@prueba.com')
check('sin nada facturable: generar devuelve null', (await val(`select generar_comprobante_gastos($1, $2) id`, [ca, D1])).id === null)
f = await factura(f1)
check('el comprobante aprobado y sin subir queda RECHAZADO (no se sube con los importes viejos)', f.estado === 'RECHAZADA', JSON.stringify(f))
await servidor()
const sube = await val(`select count(*)::int n from facturas where id = $1 and tipo = 'Extracto Bancario' and estado_xubio = 'PENDIENTE'
                          and estado in ('PARA_PAGAR', 'PAGADA_PARCIAL', 'PAGADA') and xubio_envio_en is null`, [f1])
check('xubio-bancos ya no lo toma para subir', sube.n === 0)

// 3. Uno que ya subió a Xubio no se toca
const D2 = dia(-5)
await importar('a2', [{ fecha: D2, descripcion: 'COMISION MANTENIMIENTO', importe: -50, saldo: 829 }, { fecha: D2, descripcion: 'I.V.A. BASE', importe: -10.5, saldo: 818.5 }])
await como('teso@prueba.com')
const f2 = (await val(`select generar_comprobante_gastos($1, $2) id`, [ca, D2])).id
await servidor()
await db.query(`update facturas set estado_xubio = 'SUBIDA', xubio_id = '45' where id = $1`, [f2])
await db.query(`update movimientos_bancarios set destino_xubio = 'ASIENTO', componente = null where cuenta_origen_id = $1 and fecha = $2`, [ca, D2])
await como('teso@prueba.com')
await val(`select generar_comprobante_gastos($1, $2) id`, [ca, D2])
f = await factura(f2)
check('si ya subió a Xubio, no se rechaza', f.estado === 'PAGADA' && f.estado_xubio === 'SUBIDA', JSON.stringify(f))

// 4. Uno que se está enviando tampoco
const D3 = dia(-4)
await servidor()
await importar('a3', [{ fecha: D3, descripcion: 'COMISION MANTENIMIENTO', importe: -10, saldo: 808.5 }, { fecha: D3, descripcion: 'I.V.A. BASE', importe: -2.1, saldo: 806.4 }])
await como('teso@prueba.com')
const f3 = (await val(`select generar_comprobante_gastos($1, $2) id`, [ca, D3])).id
await servidor()
await db.query(`update facturas set xubio_envio_en = now() where id = $1`, [f3])
await db.query(`update movimientos_bancarios set destino_xubio = 'ASIENTO', componente = null where cuenta_origen_id = $1 and fecha = $2`, [ca, D3])
await como('teso@prueba.com')
await val(`select generar_comprobante_gastos($1, $2) id`, [ca, D3])
check('si se está enviando, no se rechaza', (await factura(f3)).estado === 'PAGADA')

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

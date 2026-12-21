// Pruebas de 0054: la auditoría registra la conciliación de un pago con su débito, los asientos bancarios y el comprobante de gastos.
//   [1] Vincular un débito con un pago deja PAGO_CONCILIADO en el pago, con quién; repetir el mismo vínculo no lo duplica.
//   [2] Un lote (un débito que cubre varios pagos) deja un registro por pago.
//   [3] Un asiento deja ASIENTO_BANCARIO con quien lo creó; un comprobante "Extracto Bancario" deja COMPROBANTE_GASTOS.
//   [4] Permisos: nadie llama a las funciones nuevas por RPC; se corre dos veces; no usa current_date. Datos ficticios.
// Uso (desde demo/): node supabase/pruebas/probar_0054.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { flujoComoControl } from './_flujo_como_control.mjs'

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
const f54 = migraciones.find((x) => x.startsWith('0054'))
check('existe la migración 0054', !!f54)
for (const f of migraciones) {
  if (f > f54) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)
await flujoComoControl(db)
await servidor()

{ let e2 = null; try { await db.exec(sqlDe(f54)) } catch (e) { e2 = e.message }; check('0054 se puede correr otra vez', e2 === null, e2 ?? '') }

const hoy = (await val(`select hoy_ar()::text d`)).d
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('teso@prueba.com', 'Teso', 'TESORERIA', true)`)
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
const cta = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, cuit_banco, unidad_id, requiere_extracto) values ('beratung', 'BANCO PRUEBA CC', 'PRUEBA', 'CC', '30999999991', $1, true) returning id`, [uBer])).id
const pagoDe = async (importe) => (await val(
  `insert into pagos (empresa_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, gestion)
   values ('beratung', $1, $2, 'TRANSFERENCIA', 'teso@prueba.com', 'ORDEN_PAGO', 'CARGADO', 'SISTEMA') returning id`, [hoy, importe])).id
const movDe = async (importe, ref) => (await val(
  `insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, referencia, huella) values ('beratung', $1, $2, $3, $4, $3, $3) returning id`, [cta, hoy, ref, importe])).id
const aud = (accion, id) => filas(`select usuario, rol::text rol, detalle, empresa_id from auditoria where accion = $1 and entidad_id = $2 order by id`, [accion, id])

// [1] uno a uno
const p1 = await pagoDe(1000), m1 = await movDe(-1000, 'DEB UNO')
await db.query(`update movimientos_bancarios set pago_id = $1 where id = $2`, [p1, m1])
let a = await aud('PAGO_CONCILIADO', p1)
check('[1] vincular deja PAGO_CONCILIADO en el pago', a.length === 1, JSON.stringify(a))
check('[1] lo hizo el servidor: usuario Sistema', a[0]?.usuario === 'Sistema' && a[0]?.empresa_id === 'beratung', JSON.stringify(a))
check('[1] el detalle dice fecha, importe y cuenta', /1\D?000/.test(a[0]?.detalle ?? '') && a[0].detalle.includes('BANCO PRUEBA CC'), a[0]?.detalle)
await db.query(`update movimientos_bancarios set pago_id = null where id = $1`, [m1])
await db.query(`update movimientos_bancarios set pago_id = $1 where id = $2`, [p1, m1])
check('[1] recalcular el mismo vínculo no duplica', (await aud('PAGO_CONCILIADO', p1)).length === 1)
await db.query(`update movimientos_bancarios set descripcion = 'otra' where id = $1`, [m1])
check('[1] cambiar otra columna no registra', (await aud('PAGO_CONCILIADO', p1)).length === 1)

// [2] lote
const p2 = await pagoDe(300), p3 = await pagoDe(700), m2 = await movDe(-1000, 'DEB LOTE')
await db.query(`insert into movimientos_pagos (movimiento_id, pago_id, importe) values ($1, $2, 300), ($1, $3, 700) on conflict do nothing`, [m2, p2, p3])
check('[2] lote: un registro por pago', (await aud('PAGO_CONCILIADO', p2)).length === 1 && (await aud('PAGO_CONCILIADO', p3)).length === 1)

// [3] asiento y comprobante de gastos
await db.query(`insert into asientos (empresa_id, cuenta_origen_id, fecha, tipo, descripcion, creado_por) values ('beratung', $1, $2, 'AJUSTE', 'Ajuste de prueba', 'ctrl@prueba.com')`, [cta, hoy])
a = await aud('ASIENTO_BANCARIO', cta)
check('[3] asiento: queda quién lo creó, con su rol', a.length === 1 && a[0].usuario === 'Ctrl' && a[0].rol === 'CONTROLLER', JSON.stringify(a))
const antes = (await val(`select count(*)::int n from auditoria where accion = 'COMPROBANTE_GASTOS'`)).n
const prov = (await val(`insert into proveedores (cuit, nombre) values ('30999999991', 'Banco Prueba') returning id`)).id
const e3 = await error(`insert into facturas (empresa_id, proveedor_id, tipo, punto_venta, numero, fecha, vencimiento, neto, iva, total, origen, estado, validacion_ok)
  values ('beratung', $1, 'Extracto Bancario', 1, 20260101, $2, $2, 100, 21, 121, 'EXTRACTO', 'PENDIENTE_APROBACION', true)`, [prov, hoy])
check('[3] se pudo crear el comprobante de prueba', e3 === null, e3 ?? '')
check('[3] comprobante de gastos: un registro', (await val(`select count(*)::int n from auditoria where accion = 'COMPROBANTE_GASTOS'`)).n === antes + 1)

// [4] permisos
for (const fn of ['auditoria_quien()', 'auditar_conciliacion()', 'auditar_asiento()', 'auditar_comprobante_gastos()'])
  check(`[4] ${fn}: ni anon ni authenticated la ejecutan`, !(await priv('anon', fn)) && !(await priv('authenticated', fn)))
check('[4] no usa current_date', !/current_date/i.test(sqlDe(f54).replace(/--.*$/gm, '')))

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

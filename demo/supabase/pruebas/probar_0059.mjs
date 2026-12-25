// Pruebas de 0059: vincular_pago_interno no pisa forma ni cuenta de un pago ya contabilizado o en envío.
//   [1] Antes de 0059 (hallazgo M1): al vincular, un pago contabilizado quedaba con forma ORDEN_PAGO y la cuenta de la factura.
//   [2] Después: CONTABILIZADO, CONCILIADO, con id de Xubio o con envío en curso conservan forma y cuenta; la vinculación en sí
//       (factura pagada, pagos_facturas, estado, descripción, auditoría) sigue igual.
//   [3] Un pago CARGADO o REVISADO sin envío se vincula exactamente como antes (forma ORDEN_PAGO y cuenta de la factura).
//   [4] Los pagos de la hoja (HOJA) siguen sin vincularse acá y espejar_pagos sigue andando; el Flujo corre.
//       (0059 no toca ninguna tabla ni vista del Flujo: solo cambia dos columnas de texto al vincular.)
//   + permisos (solo service_role; vincular_pago_sin_factura sigue para authenticated), dos veces, sin current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0059.mjs supabase/migrations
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
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const como = async (email) => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })]); await db.exec(`set role authenticated`) }
const T = async (email, sql, p = []) => { await como(email); try { return (await db.query(sql, p)).rows[0] } finally { await servidor() } }
const TError = async (email, sql, p = []) => { await como(email); try { await db.query(sql, p); return null } catch (e) { return e.message } finally { await servidor() } }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p
const dv = (c10) => { const p = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]; const s = p.reduce((a, x, i) => a + x * Number(c10[i]), 0); let d = 11 - (s % 11); if (d === 11) d = 0; if (d === 10) d = 9; return d }
const cuitOk = (c10) => c10 + dv(c10)
const TESO = 'teso@prueba.com'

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
const f59 = migraciones.find((x) => x.startsWith('0059'))
check('existe la migración 0059', !!f59)
for (const f of migraciones) {
  if (f >= f59) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)
await servidor()

// ---------------------------------------------------------------- Datos ficticios
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('${TESO}', 'Teso', 'TESORERIA', true)`)
await flujoComoControl(db)
const prov = (await val(`insert into proveedores (cuit, nombre) values ($1, 'Proveedor Ficticio SA') returning id`, [cuitOk('3070000053')])).id
await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces) values ($1, 'beratung', 'GASTOS', 'TRANSFERENCIA', 3)`, [prov])
let nro = 5900
const factura = async (total) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ('beratung', $1, 'Factura A', 'A', 1, $2, $3, $3, $4, $4, 'PARA_PAGAR', 0, 'CUENTA DE LA FACTURA') returning id`, [prov, nro++, dia(5), total])).id
const pago = async (o = {}) => (await val(
  `insert into pagos (empresa_id, fecha, importe, medio, cargado_por, proveedor_id, forma_carga_xubio, cuenta_contable, estado, xubio_id, contabilizado_por, envio_xubio_en, gestion, tipo_pago)
   values ('beratung', $1, 1000, 'TRANSFERENCIA', 'Prueba', $2, $3::forma_carga_xubio, $4, $5::estado_pago, $6, $7, $8::timestamptz, $9, 'SIN_FACTURA') returning id`,
  [dia(-1), o.proveedor ?? prov, o.forma ?? 'SALIDA_FONDOS', o.cuenta ?? 'CUENTA DEL PAGO', o.estado ?? 'CARGADO', o.xubio ?? null, o.xubio ? 'Prueba' : null, o.envio ?? null, o.gestion ?? 'SISTEMA'])).id
const flujoHash = async () => (await val(`select md5(coalesce(string_agg(concat_ws('|', origen_tipo, origen_id, naturaleza, importe::text, fecha_calculada::text, vencido::text, concepto), ';' order by origen_tipo, origen_id, naturaleza, fecha_calculada, importe), '')) h, count(*)::int n
  from flujo_lineas_entre(null, null, null, false)`))
const vincular = (p, f) => T(TESO, `select vincular_pago_sin_factura($1, $2) r`, [p, f])
const estadoPago = (id) => val(`select forma_carga_xubio::text forma, cuenta_contable cuenta, estado::text estado, tipo_pago, factura_asociada fa, descripcion from pagos where id = $1`, [id])

// Casos preparados antes de 0059
const casos = {
  contab: await pago({ estado: 'CONTABILIZADO', xubio: 'OP-1001', forma: 'ASIENTO_MANUAL' }),
  concil: await pago({ estado: 'CONCILIADO', xubio: 'OP-1002', forma: 'ASIENTO_MANUAL' }),
  conId: await pago({ estado: 'REVISADO', xubio: 'OP-1003', forma: 'SALIDA_FONDOS' }),
  envio: await pago({ estado: 'REVISADO', envio: new Date().toISOString(), forma: 'SALIDA_FONDOS' }),
  cargado: await pago({ estado: 'CARGADO' }),
  revisado: await pago({ estado: 'REVISADO' }),
  cargado2: await pago({ estado: 'CARGADO' }),
}
const fac = {}
for (const k of Object.keys(casos)) fac[k] = await factura(1000)
const hoja = await pago({ gestion: 'HOJA' })
const fHoja = await factura(1000)

// ---- [1] Antes de 0059 (con un contabilizado y con un cargado, para comparar)
const r0 = await vincular(casos.contab, fac.contab)
const a0 = await estadoPago(casos.contab)
check('[1] antes de 0059 se vinculaba y la forma/cuenta del pago contabilizado se pisaban (hallazgo M1)', r0.r.completa === true && a0.forma === 'ORDEN_PAGO' && a0.cuenta === 'CUENTA DE LA FACTURA', JSON.stringify(a0))
const rC0 = await vincular(casos.cargado2, fac.cargado2)
const aC0 = await estadoPago(casos.cargado2)
check('[1] antes de 0059 un pago CARGADO queda con ORDEN_PAGO y la cuenta de la factura', aC0.forma === 'ORDEN_PAGO' && aC0.cuenta === 'CUENTA DE LA FACTURA')

// ---- Aplicar 0059 (y otra vez)
try { await db.exec(sqlDe(f59)); check('[6] 0059 aplica', true) } catch (e) { check('[6] 0059 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f59)); check('[6] 0059 se puede correr dos veces', true) } catch (e) { check('[6] 0059 se puede correr dos veces', false, e.message) }
await servidor()

// ---- [2] Respeta lo contabilizado
const antes = {}
for (const k of ['concil', 'conId', 'envio']) antes[k] = await estadoPago(casos[k])
const res = {}
for (const k of ['concil', 'conId', 'envio']) res[k] = (await vincular(casos[k], fac[k])).r
for (const [k, formaEsperada] of [['concil', 'ASIENTO_MANUAL'], ['conId', 'SALIDA_FONDOS'], ['envio', 'SALIDA_FONDOS']]) {
  const d = await estadoPago(casos[k])
  check(`[2] ${k}: forma y cuenta quedan como estaban`, d.forma === formaEsperada && d.cuenta === 'CUENTA DEL PAGO' && d.estado === antes[k].estado, JSON.stringify(d))
  check(`[2] ${k}: igual se vincula (factura pagada, tipo FACTURA, descripción y pagos_facturas)`,
    res[k].completa === true && d.tipo_pago === 'FACTURA' && /^Pago 100(\.0+)?% Factura 00001-/.test(d.descripcion)
    && (await val(`select count(*)::int n from pagos_facturas where pago_id = $1 and factura_id = $2 and importe = 1000`, [casos[k], fac[k]])).n === 1
    && (await val(`select estado::text e, pagado from facturas where id = $1`, [fac[k]])).e === 'PAGADA', JSON.stringify(res[k]))
}
check('[2] el resultado avisa ya_en_xubio / en_envio', res.concil.ya_en_xubio === true && res.envio.en_envio === true && res.envio.ya_en_xubio === false && res.conId.ya_en_xubio === false, JSON.stringify([res.concil, res.envio]))
check('[2] queda la auditoría PAGO_VINCULADO de cada uno', (await val(`select count(*)::int n from auditoria where accion = 'PAGO_VINCULADO' and entidad = 'PAGO' and entidad_id = any($1::text[])`, [[casos.concil, casos.conId, casos.envio]])).n === 3)
// El contabilizado: vincular de nuevo sobre uno nuevo (el de [1] ya se vinculó con la versión vieja)
const pCon2 = await pago({ estado: 'CONTABILIZADO', xubio: 'OP-1004', forma: 'ASIENTO_MANUAL' })
const fCon2 = await factura(1000)
await vincular(pCon2, fCon2)
const dCon2 = await estadoPago(pCon2)
check('[2] CONTABILIZADO (cargado como asiento): sigue como asiento y con su cuenta', dCon2.forma === 'ASIENTO_MANUAL' && dCon2.cuenta === 'CUENTA DEL PAGO' && dCon2.estado === 'CONTABILIZADO', JSON.stringify(dCon2))

// ---- [3] Sin contabilizar: igual que antes
for (const k of ['cargado', 'revisado']) {
  await vincular(casos[k], fac[k])
  const d = await estadoPago(casos[k])
  check(`[3] ${k}: se vincula como siempre (ORDEN_PAGO y cuenta de la factura)`, d.forma === 'ORDEN_PAGO' && d.cuenta === 'CUENTA DE LA FACTURA' && d.tipo_pago === 'FACTURA', JSON.stringify(d))
}
const aC1 = await estadoPago(casos.cargado)
check('[3] el resultado para un CARGADO es el mismo antes y después (misma forma, cuenta, tipo y estado)', aC1.forma === aC0.forma && aC1.cuenta === aC0.cuenta && aC1.tipo_pago === aC0.tipo_pago && aC1.estado === aC0.estado)

// ---- [4] HOJA y el Flujo
const eH = await TError(TESO, `select vincular_pago_sin_factura($1, $2)`, [hoja, fHoja])
check('[4] un pago de la hoja sigue sin vincularse acá', /viene de la hoja/.test(eH ?? ''), eH ?? '')
check('[4] espejar_pagos sigue existiendo y solo para el servidor', (await priv('service_role', 'espejar_pagos(jsonb)')) && !(await priv('authenticated', 'espejar_pagos(jsonb)')) && !(await priv('anon', 'espejar_pagos(jsonb)')))
const vinc0 = await T(TESO, `select count(*)::int n from pagos where gestion = 'HOJA'`)
check('[4] el pago de la hoja no cambió', vinc0.n === 1 && (await val(`select count(*)::int n from pagos_facturas where pago_id = $1`, [hoja])).n === 0)
check('[4] el Flujo corre sin error después de 0059', (await flujoHash()).n >= 0)

// ---- Permisos y estilo
const FN = 'vincular_pago_interno(uuid, uuid, usuarios)'
check('[permisos] vincular_pago_interno sigue solo para el servidor', (await priv('service_role', FN)) && !(await priv('authenticated', FN)) && !(await priv('anon', FN)))
check('[permisos] vincular_pago_sin_factura sigue para authenticated y no para anon', (await priv('authenticated', 'vincular_pago_sin_factura(uuid, uuid)')) && !(await priv('anon', 'vincular_pago_sin_factura(uuid, uuid)')))
check('[estilo] la función es SECURITY DEFINER con search_path fijo y 0059 no usa current_date', (await val(`select count(*)::int n from pg_proc p where p.proname = 'vincular_pago_interno' and p.prosecdef and p.proconfig::text like '%search_path=public%'`)).n === 1
  && !/current_date/i.test(sqlDe(f59).replace(/--.*$/gm, '')))
check('[estilo] 0059 con fin de línea LF', !readFileSync(join(dir, f59), 'utf8').includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

// Pruebas de 0061: anular un pago ya contabilizado (B-P29 / B-X18).
//   [1] Antes de 0061 un pago CONTABILIZADO no se podía anular desde la app.
//   [2] Después: se anula (ANULADO + motivo), la factura vuelve a Para pagar y queda anulacion_xubio = 'PENDIENTE' si tiene id de Xubio;
//       el mismo proceso que ya anula OP/asientos lo toma (resultado_anulacion_xubio lo deja HECHA). Sin id de Xubio (Ralpharma): no queda pendiente.
//   [3] Siguen frenados: CONCILIADO, de la hoja (HOJA), ya anulado, envío en curso, sin motivo, sin permiso. CARGADO/REVISADO se anulan como antes.
//   [4] El Flujo corre; espejar_pagos sigue solo para el servidor.  + permisos, dos veces, sin current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0061.mjs supabase/migrations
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
const f61 = migraciones.find((x) => x.startsWith('0061'))
check('existe la migración 0061', !!f61)
for (const f of migraciones) {
  if (f >= f61) break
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


const anular = (p, motivo = 'duplicado') => T(TESO, `select anular_pago($1, $2)`, [p, motivo])
const anularError = (p, motivo = 'duplicado') => TError(TESO, `select anular_pago($1, $2)`, [p, motivo])
const est = (id) => val(`select estado::text estado, anulacion_xubio ax, motivo_anulacion mot from pagos where id = $1`, [id])
const conFactura = async (p, total = 1000) => {
  const f = await factura(total)
  await db.query(`update facturas set pagado = $2, estado = 'PAGADA' where id = $1`, [f, total])
  await db.query(`insert into pagos_facturas (pago_id, factura_id, importe) values ($1, $2, $3)`, [p, f, total])
  return f
}

const contab = await pago({ estado: 'CONTABILIZADO', xubio: 'OP-1001', forma: 'ORDEN_PAGO' })
const fContab = await conFactura(contab)
const ralph = await pago({ estado: 'CONTABILIZADO', xubio: 'RALPHARMA', forma: 'ORDEN_PAGO' })
const concil = await pago({ estado: 'CONCILIADO', xubio: 'OP-1002', forma: 'ASIENTO_MANUAL' })
const hoja = await pago({ estado: 'CONTABILIZADO', xubio: 'OP-1003', gestion: 'HOJA' })
const envio = await pago({ estado: 'REVISADO', envio: new Date().toISOString() })
const cargado = await pago({ estado: 'CARGADO' })
const fCargado = await conFactura(cargado)
const asiento = await pago({ estado: 'CONTABILIZADO', xubio: '5555', forma: 'SALIDA_FONDOS' })

// ---- [1] Antes de 0061
const e0 = await anularError(contab)
check('[1] antes de 0061 un pago CONTABILIZADO no se anulaba desde la app', /no se anula acá/.test(e0 ?? ''), e0 ?? '')

// ---- Aplicar 0061 (y otra vez)
try { await db.exec(sqlDe(f61)); check('[6] 0061 aplica', true) } catch (e) { check('[6] 0061 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f61)); check('[6] 0061 se puede correr dos veces', true) } catch (e) { check('[6] 0061 se puede correr dos veces', false, e.message) }
await servidor()
const hash0 = await flujoHash()

// ---- [2] Se anula
await anular(contab, 'se pagó dos veces')
let d = await est(contab)
check('[2] CONTABILIZADO con OP: queda ANULADO con el motivo y anulacion_xubio PENDIENTE', d.estado === 'ANULADO' && d.ax === 'PENDIENTE' && d.mot === 'se pagó dos veces', JSON.stringify(d))
const fa = await val(`select estado::text e, pagado::float p from facturas where id = $1`, [fContab])
check('[2] la factura vuelve a Para pagar sin pagado', fa.e === 'PARA_PAGAR' && fa.p === 0, JSON.stringify(fa))
check('[2] no quedan vínculos pago–factura', (await val(`select count(*)::int n from pagos_facturas where pago_id = $1`, [contab])).n === 0)
const au = await val(`select detalle from auditoria where accion = 'PAGO_ANULADO' and entidad_id = $1`, [contab])
check('[2] la auditoría dice que queda pendiente de anular en Xubio, con el id', /OP-1001/.test(au?.detalle ?? '') && /pendiente de anular en Xubio/.test(au?.detalle ?? '') && /se pagó dos veces/.test(au?.detalle ?? ''), au?.detalle ?? '')
await anular(asiento)
check('[2] un asiento / salida de fondos con id numérico también queda PENDIENTE', (await est(asiento)).ax === 'PENDIENTE')
await anular(ralph)
d = await est(ralph)
check('[2] cargado en Ralpharma (sin id de Xubio): se anula y no queda pendiente en Xubio', d.estado === 'ANULADO' && d.ax === null, JSON.stringify(d))
check('[2] …pero la auditoría avisa que hay que anularlo donde se cargó', /anularlo también donde se cargó/.test((await val(`select detalle from auditoria where accion = 'PAGO_ANULADO' and entidad_id = $1`, [ralph])).detalle))
await anular(cargado)
d = await est(cargado)
check('[2] un CARGADO se anula como antes (sin pendiente en Xubio) y devuelve su factura', d.estado === 'ANULADO' && d.ax === null && (await val(`select estado::text e from facturas where id = $1`, [fCargado])).e === 'PARA_PAGAR', JSON.stringify(d))
// Cruce con 0037: el proceso de Xubio lo toma y lo cierra
const pend = await val(`select count(*)::int n from pagos where anulacion_xubio = 'PENDIENTE' and id = any($1::uuid[])`, [[contab, asiento]])
check('[2] el proceso de anulación de Xubio los ve (PENDIENTE)', pend.n === 2)
const cerrado = await val(`select resultado_anulacion_xubio('pagos', $1, 'HECHA', 'Anulado en Xubio: orden de pago 1001') r`, [contab])
check('[2] cruce con 0037: resultado_anulacion_xubio lo deja HECHA', cerrado.r === true && (await est(contab)).ax === 'HECHA')

// ---- [3] Lo que sigue frenado
const frenos = [
  ['CONCILIADO', concil, /conciliado/], ['de la hoja', hoja, /viene de la hoja/], ['ya anulado', contab, /ya estaba anulado/], ['envío a Xubio en curso', envio, /se está enviando/],
]
for (const [nom, p, re] of frenos) {
  const e = await anularError(p)
  check(`[3] ${nom}: no se anula (${nom === 'ya anulado' ? 'mensaje claro' : 'con motivo claro'})`, re.test(e ?? ''), e ?? '(sin error)')
}
// Un contabilizado ya cruzado con un débito del banco: no se anula (el estado CONCILIADO no lo pone nadie; el cruce está en el movimiento).
const cruzado = await pago({ estado: 'CONTABILIZADO', xubio: 'OP-1009', forma: 'ORDEN_PAGO' })
const ctaBanco = (await val(`select id from cuentas_origen where empresa_id = 'beratung' limit 1`))?.id
  ?? (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, requiere_extracto) values ('beratung', 'BANCO PRUEBA61', 'BANCO61', 'CC', false) returning id`)).id
await db.query(`insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado, pago_id)
  values ('beratung', $1, $2, 'DEBITO FICTICIO', -1000, 'H61-cruzado', 'PAGO', 'PENDIENTE', $3)`, [ctaBanco, dia(-1), cruzado])
const eCr = await anularError(cruzado)
check('[3] contabilizado ya cruzado con el banco: no se anula', /cruzado con un movimiento del banco/.test(eCr ?? ''), eCr ?? '(sin error)')
check('[3] ...y queda CONTABILIZADO', (await est(cruzado)).estado === 'CONTABILIZADO')
const eM = await anularError(envio, '  ')
check('[3] sin motivo no se anula', /motivo/.test(eM ?? ''), eM ?? '')
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('lector@prueba.com', 'Lector', 'DIRECCION', true)`)
const eP = await TError('lector@prueba.com', `select anular_pago($1, 'x')`, [envio])
check('[3] sin permiso (otro rol) no se anula', !!eP, eP ?? '(sin error)')
check('[3] el pago de la hoja, el conciliado y el del envío en curso quedaron como estaban', (await est(hoja)).estado === 'CONTABILIZADO' && (await est(concil)).estado === 'CONCILIADO' && (await est(envio)).estado === 'REVISADO')

// ---- [4] Flujo y espejo
const hash1 = await flujoHash()
check('[4] el Flujo corre después de anular (y un pago anulado no suma)', hash1.n <= hash0.n)
check('[4] espejar_pagos sigue solo para el servidor', (await priv('service_role', 'espejar_pagos(jsonb)')) && !(await priv('authenticated', 'espejar_pagos(jsonb)')) && !(await priv('anon', 'espejar_pagos(jsonb)')))

// ---- Permisos y estilo
check('[permisos] anular_pago para authenticated y service_role, no para anon', (await priv('authenticated', 'anular_pago(uuid, text)')) && (await priv('service_role', 'anular_pago(uuid, text)')) && !(await priv('anon', 'anular_pago(uuid, text)')))
check('[estilo] SECURITY DEFINER con search_path fijo; 0061 sin current_date', (await val(`select count(*)::int n from pg_proc p where p.proname = 'anular_pago' and p.prosecdef and p.proconfig::text like '%search_path=public%'`)).n === 1
  && !/current_date/i.test(sqlDe(f61).replace(/--.*$/gm, '')))
check('[estilo] 0061 con fin de línea LF', !readFileSync(join(dir, f61), 'utf8').includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

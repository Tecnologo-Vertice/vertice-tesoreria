// Pruebas de 0073: confirmar pagos de Ralpharma que vinieron del sistema anterior, la factura ya no se vincula sola y
// corregir una factura que Xubio rechazó.
//   Datos ficticios; las fechas salen de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0073.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'supabase/migrations'
let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const migraciones = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()
const f73 = migraciones.find((x) => x.startsWith('0073'))
check('existe la migración 0073', !!f73)

const db = new PGlite()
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
for (const f of migraciones) {
  if (f >= f73) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)

const val = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const filas = async (sql, p = []) => (await db.query(sql, p)).rows
const error = async (sql, p = []) => { try { await db.query(sql, p); return null } catch (e) { return e.message } }
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const como = async (quien) => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: `${quien}@prueba.com` })]); await db.exec(`set role authenticated`) }
const rechaza = async (nombre, quien, sql, p, patron) => {
  await como(quien)
  const e = await error(sql, p)
  await servidor()
  check(nombre, e !== null && patron.test(e), e ?? 'no dio error')
}

for (const i of [1, 2]) {
  try { await db.exec(sqlDe(f73)); check(`0073 se aplica (vez ${i})`, true) }
  catch (e) { check(`0073 se aplica (vez ${i})`, false, e.message); process.exit(1) }
}

// ---------------------------------------------------------------- Datos ficticios
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const cuitOk = (diez) => { const s = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((a, k, i) => a + k * Number(diez[i]), 0); const d = 11 - (s % 11); return diez + (d === 11 ? 0 : d === 10 ? 9 : d) }
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('admi@prueba.com', 'Admi', 'ADMINISTRACION', true),
    ('jefe@prueba.com', 'Jefe', 'ADMIN', true), ('apro@prueba.com', 'Apro', 'APROBADOR', true),
    ('dire@prueba.com', 'Dire', 'DIRECCION', true), ('resp@prueba.com', 'Resp', 'RESPONSABLE_UNIDAD', false),
    ('solo@prueba.com', 'Solo Beratung', 'ADMINISTRACION', false);
  insert into usuarios_empresas (email, empresa_id) values ('solo@prueba.com', 'beratung'), ('resp@prueba.com', 'beratung');
`)
const erps = Object.fromEntries((await filas(`select id, erp::text erp from empresas`)).map((e) => [e.id, e.erp]))
check('la prueba usa una empresa de Ralpharma y una de Xubio', erps.robles === 'RALPHARMA' && erps.beratung === 'XUBIO', JSON.stringify(erps))
const prov = async (diez, nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuitOk(diez), nombre])).id
const pUno = await prov('3070000731', 'Proveedor Uno 73')
const pDos = await prov('3070000732', 'Proveedor Dos 73')
const pSolo = await prov('3070000733', 'Proveedor Tres 73')
const pago = async (empresa, proveedor, importe, estado = 'CARGADO', extra = {}) => (await val(
  `insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, tipo_pago, gestion, numero_cheque, fecha_acreditacion)
   values ($1, $2, hoy_ar(), $3, $4, 'prueba', 'ORDEN_PAGO', $5::estado_pago, 'SIN_FACTURA', $6, $7, $8) returning id`,
  [empresa, proveedor, importe, extra.medio ?? 'TRANSFERENCIA', estado, extra.gestion ?? 'SISTEMA', extra.cheque ?? null, extra.cheque ? dia(10) : null])).id
let nro = 7300
const factura = async (empresa, proveedor, total, extra = {}) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable, validacion_ok)
   values ($1, $2, $3, 'A', 1, $4, $5, $6, $7, $7, $8::estado_factura, 0, $9, true) returning id`,
  [empresa, proveedor, extra.tipo ?? 'Factura A', nro++, dia(-10), dia(10), total, extra.estado ?? 'PENDIENTE_APROBACION', extra.cuenta ?? null])).id
const fac = async (id) => val(`select *, estado::text estado, estado_xubio::text estado_xubio, fecha::text fecha, vencimiento::text vencimiento, fecha_contable::text fecha_contable, total::float total, pagado::float pagado from facturas where id = $1`, [id])
const pag = async (id) => val(`select estado::text estado, gestion, xubio_id, contabilizado_por from pagos where id = $1`, [id])
const vinculos = async (fid) => (await val(`select count(*)::int n from pagos_facturas where factura_id = $1`, [fid])).n
const auditado = async (accion, id) => (await val(`select count(*)::int n from auditoria where accion = $1 and entidad_id = $2`, [accion, String(id)])).n
const MARCAR = `select marcar_ralpharma($1)`
const marcar = async (quien, id) => { await como(quien); const e = await error(MARCAR, [id]); await servidor(); return e }

// La base real tiene la hoja apagada (0067); la hoja activa se prueba al final.
await como('jefe')
const eT = await error(`select terminar_convivencia_hoja()`)
await servidor()
check('[0067] se apaga la hoja', eT === null, eT ?? '')
const huella = async () => (await val(`select md5(coalesce(string_agg(concat_ws('|', origen_tipo, origen_id, naturaleza, fecha::text, importe::text), ';' order by origen_tipo, origen_id, naturaleza, fecha, importe), '')) h from flujo_lineas_entre(null, null, null, false)`)).h
const lineaPago = (id) => filas(`select naturaleza, fecha::text fecha, importe::float importe from flujo_lineas_entre(null, null, null, false) where origen_id = $1`, [id])

// ================================================================ [A] Ralpharma
const fjHoja = await pago('robles', pUno, 110, 'CARGADO', { gestion: 'HOJA' })
const h0 = await huella()
await marcar('admi', fjHoja)
check('[A] Flujo: confirmar un pago de la hoja no lo cambia', (await huella()) === h0 && (await lineaPago(fjHoja)).length === 0)
const fjSis = await pago('robles', pUno, 120, 'CARGADO')
const lA = await lineaPago(fjSis)
await marcar('admi', fjSis)
const lD = await lineaPago(fjSis)
check('[A] Flujo: un pago del sistema pasa de proyectado a real, con el mismo importe y fecha',
  lA.length === 1 && lD.length === 1 && lA[0].naturaleza === 'PROYECTADO' && lD[0].naturaleza === 'REAL' && lA[0].importe === lD[0].importe && lA[0].fecha === lD[0].fecha, JSON.stringify({ lA, lD }))
for (const estado of ['CARGADO', 'REVISADO', 'PENDIENTE_RALPHARMA']) {
  const id = await pago('robles', pUno, 100, estado, { gestion: 'HOJA' })
  const e = await marcar('admi', id)
  const p = await pag(id)
  check(`[A] pago ${estado} de Ralpharma que vino de la hoja: se confirma`, e === null && p.estado === 'CONTABILIZADO' && p.xubio_id === 'RALPHARMA' && p.contabilizado_por === 'Admi', e ?? JSON.stringify(p))
  check(`[A] …y sigue siendo de la hoja (gestion no cambia), con auditoría`, p.gestion === 'HOJA' && (await auditado('CARGADO_RALPHARMA', id)) === 1, p.gestion)
}
const propio = await pago('robles', pUno, 100, 'CARGADO')
check('[A] un pago del sistema sigue siendo del sistema (ADMIN también confirma)', (await marcar('jefe', propio)) === null && (await pag(propio)).gestion === 'SISTEMA')
await rechaza('[A] no se confirma dos veces', 'admi', MARCAR, [propio], /no está pendiente de Ralpharma/)
const deXubio = await pago('beratung', pUno, 100, 'CARGADO', { gestion: 'HOJA' })
await rechaza('[A] pago CARGADO de una empresa Xubio: rechazado', 'admi', MARCAR, [deXubio], /no está pendiente de Ralpharma/)
check('[A] …y queda como estaba', (await pag(deXubio)).estado === 'CARGADO')
const otroR = await pago('robles', pUno, 100, 'CARGADO', { gestion: 'HOJA' })
for (const quien of ['teso', 'apro', 'dire', 'resp']) await rechaza(`[A] ${quien} no puede`, quien, MARCAR, [otroR], /no puede hacer esta acción/)
await rechaza('[A] quien no ve la empresa no puede', 'solo', MARCAR, [otroR], /empresa|acceso|permiso/i)
check('[A] …el pago sigue CARGADO y de la hoja', (await pag(otroR)).estado === 'CARGADO' && (await pag(otroR)).gestion === 'HOJA')
// En la MISMA transacción, después de la función el disparador tiene que volver a marcar lo que se toca.
const testigo = await pago('robles', pUno, 100, 'CARGADO', { gestion: 'HOJA' })
await db.exec('begin')
await como('admi')
await db.query(MARCAR, [otroR])
await db.exec('reset role')
await db.query(`update pagos set estado = 'REVISADO' where id = $1`, [testigo])
const marca = await pag(testigo)
await db.exec('commit')
await servidor()
check('[A] después de la función, en la misma transacción, el disparador sigue andando', marca.gestion === 'SISTEMA' && (await pag(otroR)).gestion === 'HOJA', JSON.stringify(marca))

// ================================================================ [B] Aprobar sin vincular
const APROBAR = `select aprobar_factura_y_vincular($1, 'GASTOS', $2::metodo_pago, null::integer, $3::date) r`
const aprobar = async (id, metodo = 'TRANSFERENCIA') => { await como('apro'); const r = (await val(APROBAR, [id, metodo, metodo === 'ECHEQ' ? null : dia(5)])).r; await servidor(); return r }
const vincular = async (pid, fid) => { await como('teso'); const r = (await val(`select vincular_pago_sin_factura($1, $2) r`, [pid, fid])).r; await servidor(); return r }
const p1 = await pago('beratung', pSolo, 300)
const f1 = await factura('beratung', pSolo, 1000)
let r = await aprobar(f1)
check('[B] con un pago sin factura: no vincula', (await fac(f1)).estado === 'PARA_PAGAR' && (await fac(f1)).pagado === 0 && (await vinculos(f1)) === 0 && !r.vinculado, JSON.stringify(r))
check('[B] …lo avisa en singular', r.mensaje === 'Hay un pago sin factura de este proveedor: avisale a Tesorería para que lo vincule desde Para pagar.', r.mensaje)
check('[B] …y devuelve las claves de siempre', r.estado === 'PARA_PAGAR' && r.estado_xubio === 'PENDIENTE' && r.tarjeta === false && r.fecha_pago === dia(5), JSON.stringify(r))
const rv = await vincular(p1, f1)
check('[B] el vínculo a mano sigue andando', rv.monto === 300 && (await fac(f1)).estado === 'PAGADA_PARCIAL' && (await vinculos(f1)) === 1, JSON.stringify(rv))
await pago('beratung', pDos, 100); await pago('beratung', pDos, 120)
const f2 = await factura('beratung', pDos, 900)
r = await aprobar(f2)
check('[B] con dos: mensaje en plural y sin vincular', /^Hay 2 pagos sin factura de este proveedor:/.test(r.mensaje) && (await vinculos(f2)) === 0, r.mensaje)
const f3 = await factura('beratung', await prov('3070000734', 'Proveedor Sin Pagos 73'), 500)
r = await aprobar(f3)
check('[B] sin pagos sin factura: sin mensaje', r.mensaje === null && (await fac(f3)).estado === 'PARA_PAGAR', JSON.stringify(r))
const nc = await factura('beratung', pDos, 50, { tipo: 'Nota de Crédito A' })
r = await aprobar(nc)
check('[B] nota de crédito: sin mensaje', r.mensaje === null, JSON.stringify(r))
// Con cheque: el e-cheq cargado sin factura tampoco se vincula solo, y se vincula a mano.
const pCh = await prov('3070000735', 'Proveedor Cheque 73')
const pagoCh = await pago('beratung', pCh, 400, 'CARGADO', { medio: 'ECHEQ', cheque: '73001' })
const fCh = await factura('beratung', pCh, 400)
r = await aprobar(fCh, 'ECHEQ')
check('[B] e-cheq: no vincula solo y avisa', (await vinculos(fCh)) === 0 && /pago sin factura/.test(r.mensaje ?? ''), JSON.stringify(r))
await vincular(pagoCh, fCh)
check('[B] e-cheq: el vínculo a mano paga la factura', (await fac(fCh)).estado === 'PAGADA' && (await vinculos(fCh)) === 1)
// La firma de 4 argumentos (solo servidor) tampoco vincula.
await pago('beratung', pCh, 90)
const f4 = await factura('beratung', pCh, 90)
await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: 'apro@prueba.com' })])
r = (await val(`select aprobar_factura_y_vincular($1, 'GASTOS', 'TRANSFERENCIA') r`, [f4])).r
await servidor()
check('[B] la de 4 argumentos tampoco vincula', (await vinculos(f4)) === 0 && /pago sin factura/.test(r.mensaje ?? ''), JSON.stringify(r))

const fAdm = await factura('beratung', pDos, 70)
await como('admi')
r = (await val(APROBAR, [fAdm, 'TRANSFERENCIA', dia(5)])).r
await servidor()
check('[B] a quien puede vincular se le dice que lo vincule', /si corresponde, vinculalo desde la factura/.test(r.mensaje), r.mensaje)

// ================================================================ [C] Corregir y reintentar
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
let orden = 900
for (const c of ['Insumos 73', 'Servicios 73']) await db.query(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'beratung', $2, 'CUENTA', 'GASTOS_OPERATIVOS', $3, $3)`, [uBer, orden++, c])
const pC = await prov('3070000736', 'Proveedor Corrección 73')
const rechazada = async (extra = {}) => {
  const id = await factura('beratung', pC, 800, { estado: 'PARA_PAGAR', cuenta: 'Insumos 73', ...extra })
  await db.query(`update facturas set estado_xubio = 'ERROR', xubio_error = 'No hay producto', codigo_producto = 'COD-73' where id = $1`, [id])
  return id
}
const CORREGIR = `select corregir_factura_xubio($1, $2::jsonb)`
const corregir = async (quien, id, p) => { await como(quien); const e = await error(CORREGIR, [id, JSON.stringify(p)]); await servidor(); return e }
const linea = async (id) => filas(`select fila_id, fecha::text fecha, importe::float importe from flujo_lineas_entre(null, null, null, false) where origen_id = $1`, [id])

const c1 = await rechazada()
await db.query(`update facturas set gestion = 'HOJA' where id = $1`, [c1])
const antes = await fac(c1)
const lAntes = await linea(c1)
let e = await corregir('admi', c1, { cuenta_contable: 'Servicios 73' })
let f = await fac(c1)
check('[C] Administración corrige la cuenta: queda PENDIENTE y sin error', e === null && f.estado_xubio === 'PENDIENTE' && f.xubio_error === null && f.cuenta_contable === 'Servicios 73', e ?? JSON.stringify(f))
check('[C] al cambiar la cuenta se borra el código de producto', f.codigo_producto === null, f.codigo_producto)
check('[C] conserva lo que no vino', f.tipo === antes.tipo && f.letra === antes.letra && f.punto_venta === antes.punto_venta && f.numero === antes.numero && f.fecha_contable === null)
check('[C] no cambian fecha, vencimiento, total, pagado, estado, proveedor, empresa ni gestion',
  ['fecha', 'vencimiento', 'total', 'pagado', 'estado', 'proveedor_id', 'empresa_id', 'gestion'].every((k) => f[k] === antes[k]) && f.gestion === 'HOJA', JSON.stringify(f))
const lDespues = await linea(c1)
check('[C] Flujo: la misma línea, con el mismo importe y fecha (cambia solo la fila)',
  lAntes.length === 1 && lDespues.length === 1 && lAntes[0].fecha === lDespues[0].fecha && lAntes[0].importe === lDespues[0].importe && lAntes[0].fila_id !== lDespues[0].fila_id, JSON.stringify({ lAntes, lDespues }))
const a = await val(`select usuario, antes, despues, detalle from auditoria where accion = 'CORRECCION_XUBIO' and entidad_id = $1`, [c1])
check('[C] auditoría con antes y después', a?.usuario === 'Admi' && a.antes.cuenta_contable === 'Insumos 73' && a.despues.cuenta_contable === 'Servicios 73' && /No hay producto/.test(a.detalle), JSON.stringify(a))
check('[C] no toca la memoria del proveedor', (await val(`select count(*)::int n from proveedores_empresa where proveedor_id = $1`, [pC])).n === 0)

const c2 = await rechazada()
e = await corregir('jefe', c2, { fecha_contable: hoy, tipo: 'Factura B', letra: 'b', punto_venta: 3, numero: 999001 })
f = await fac(c2)
check('[C] ADMIN corrige tipo, letra, número y fecha contable', e === null && f.tipo === 'Factura B' && f.letra === 'B' && f.punto_venta === 3 && f.numero === 999001 && f.fecha_contable === hoy && f.fecha === dia(-10), e ?? JSON.stringify(f))
check('[C] sin cambiar la cuenta, el código de producto queda', f.codigo_producto === 'COD-73', f.codigo_producto)
await db.query(`update facturas set estado_xubio = 'ERROR' where id = $1`, [c2])
e = await corregir('admi', c2, { fecha_contable: '' })
check('[C] fecha contable vacía: se borra', e === null && (await fac(c2)).fecha_contable === null, e ?? '')
e = await corregir('admi', await rechazada(), { fecha_contable: dia(-10) })
check('[C] fecha contable igual a la del comprobante: vale', e === null, e ?? '')

const c3 = await rechazada()
await rechaza('[C] fecha contable anterior a la del comprobante', 'admi', CORREGIR, [c3, JSON.stringify({ fecha_contable: dia(-11) })], /no puede ser anterior/)
await rechaza('[C] fecha contable futura', 'admi', CORREGIR, [c3, JSON.stringify({ fecha_contable: dia(1) })], /posterior a hoy/)
await rechaza('[C] número en cero', 'admi', CORREGIR, [c3, JSON.stringify({ numero: 0 })], /número del comprobante/)
await rechaza('[C] a nota de crédito no', 'admi', CORREGIR, [c3, JSON.stringify({ tipo: 'Nota de Crédito A' })], /nota de crédito/)
const otra = await fac(c1)
await rechaza('[C] número repetido: mensaje claro', 'admi', CORREGIR, [c3, JSON.stringify({ tipo: otra.tipo, punto_venta: otra.punto_venta, numero: otra.numero })], /Ya hay otra factura de ese proveedor/)
check('[C] …y la factura sigue en ERROR', (await fac(c3)).estado_xubio === 'ERROR')

for (const quien of ['teso', 'dire', 'resp', 'apro']) await rechaza(`[C] ${quien} no puede`, quien, CORREGIR, [c3, '{}'], /no puede hacer esta acción/)
const deIndia = await factura('india', pC, 100, { estado: 'PARA_PAGAR', cuenta: 'Insumos 73' })
await db.query(`update facturas set estado_xubio = 'ERROR' where id = $1`, [deIndia])
await rechaza('[C] empresa ajena no', 'solo', CORREGIR, [deIndia, '{}'], /empresa|acceso|permiso/i)

const casos = [
  ['ya subida', `estado_xubio = 'SUBIDA'`],
  ['pendiente', `estado_xubio = 'PENDIENTE'`],
  ['con id de Xubio', `xubio_id = '123'`],
  ['con envío sin confirmar', `xubio_envio_en = now()`],
  ['sin aprobar', `estado = 'PENDIENTE_APROBACION'`],
  ['rechazada', `estado = 'RECHAZADA'`],
]
for (const [nombre, set] of casos) {
  const id = await rechazada()
  await db.query(`update facturas set ${set} where id = $1`, [id])
  await rechaza(`[C] factura ${nombre}: no se corrige`, 'admi', CORREGIR, [id, JSON.stringify({ cuenta_contable: 'Servicios 73' })], /Solo se corrige/)
}
for (const estado of ['PAGADA', 'PAGADA_PARCIAL']) {
  const id = await rechazada()
  await db.query(`update facturas set estado = $2::estado_factura where id = $1`, [id, estado])
  check(`[C] factura ${estado}: se corrige`, (await corregir('admi', id, {})) === null)
}

// ================================================================ Más casos de C
const nums = async (id) => (await fac(id)).numeros_anteriores
const n1 = await rechazada()
const orig = await fac(n1)
check('[C] de entrada no hay números anteriores', orig.numeros_anteriores.length === 0)
await corregir('admi', n1, { cuenta_contable: 'Servicios 73' })
check('[C] si no cambia letra, punto de venta ni número, no se guarda nada', (await nums(n1)).length === 0)
const rech = (id) => db.query(`update facturas set estado_xubio = 'ERROR' where id = $1`, [id])
await rech(n1); await corregir('admi', n1, { numero: 888001 })
const ant = await nums(n1)
check('[C] se guarda el número anterior', ant.length === 1 && ant[0].numero === orig.numero && ant[0].punto_venta === orig.punto_venta && ant[0].letra === 'A', JSON.stringify(ant))
await rech(n1); await corregir('admi', n1, { numero: orig.numero })
await rech(n1); await corregir('admi', n1, { numero: 888001 })
check('[C] no se repite uno que ya está', (await nums(n1)).length === 2, JSON.stringify(await nums(n1)))
await rech(n1); await corregir('admi', n1, {})
check('[C] sin cambios ({}) queda PENDIENTE para reintentar', (await fac(n1)).estado_xubio === 'PENDIENTE' && (await nums(n1)).length === 2)
await rech(n1); e = await corregir('admi', n1, { tipo: 'Recibo A' })
check('[C] tipo que termina en letra sin mandar la letra', e === null && (await fac(n1)).letra === 'A', e ?? '')
await rech(n1); e = await corregir('admi', n1, { tipo: 'Factura C' })
check('[C] cambiar el tipo cambia la letra y guarda la anterior', e === null && (await fac(n1)).letra === 'C' && (await nums(n1)).some((x) => x.letra === 'A' && x.numero === 888001), e ?? JSON.stringify(await fac(n1)))
await rech(n1); e = await corregir('admi', n1, { tipo: 'Sin tipo' })
check('[C] tipo sin letra: se deja la que estaba', e === null && (await fac(n1)).letra === 'C', e ?? '')
await rech(n1); e = await corregir('admi', n1, { punto_venta: 0 })
check('[C] punto de venta 0 se acepta, como al editar', e === null && (await fac(n1)).punto_venta === 0, e ?? '')
await rech(n1)
await rechaza('[C] punto de venta negativo', 'admi', CORREGIR, [n1, JSON.stringify({ punto_venta: -1 })], /negativo/)

const ext = await rechazada()
const cta = (await val(`insert into cuentas_origen (empresa_id, nombre, tipo_cuenta, unidad_id) values ('beratung', 'Banco Extracto 73', 2, $1) returning id`, [uBer])).id
await db.query(`update facturas set cuenta_origen_extracto_id = $2 where id = $1`, [ext, cta])
await db.query(`update facturas set estado_xubio = 'ERROR' where id = $1`, [ext])
await rechaza('[C] comprobante del extracto: se corrige desde Bancos', 'admi', CORREGIR, [ext, '{}'], /se corrigen desde Bancos/)
const ralph = await factura('robles', pC, 100, { estado: 'PARA_PAGAR', cuenta: 'Insumos 73' })
await rech(ralph)
await rechaza('[C] empresa sin Xubio: no', 'admi', CORREGIR, [ralph, '{}'], /no usa Xubio/)

// En la MISMA transacción, después de corregir el disparador de facturas sigue andando.
const t1 = await rechazada()
const t2 = await rechazada()
await db.query(`update facturas set gestion = 'HOJA' where id in ($1, $2)`, [t1, t2])
await db.exec('begin')
await como('admi')
await db.query(CORREGIR, [t1, JSON.stringify({ cuenta_contable: 'Servicios 73' })])
await db.exec('reset role')
await db.query(`update facturas set cuenta_contable = 'Servicios 73' where id = $1`, [t2])
const marcaF = (await fac(t2)).gestion
await db.exec('commit')
await servidor()
check('[C] el disparador de gestion de facturas sigue andando después', marcaF === 'SISTEMA' && (await fac(t1)).gestion === 'HOJA', marcaF)

// ================================================================ Con la hoja apagada (0067)
const hojaR = await pago('robles', pUno, 100, 'CARGADO', { gestion: 'HOJA' })
check('[0067] con la hoja apagada también se confirma y gestion no cambia', (await marcar('admi', hojaR)) === null && (await pag(hojaR)).gestion === 'HOJA')
const pH = await prov('3070000737', 'Proveedor Hoja 73')
const pagoHoja = await pago('beratung', pH, 60, 'CARGADO', { gestion: 'HOJA' })
const fH = await factura('beratung', pH, 400)
r = await aprobar(fH)
check('[0067] pago de la hoja: tampoco se vincula solo', (await vinculos(fH)) === 0 && /pago sin factura/.test(r.mensaje ?? ''), JSON.stringify(r))
await vincular(pagoHoja, fH)
check('[0067] …y se vincula a mano', (await vinculos(fH)) === 1 && (await fac(fH)).pagado === 60)

// ================================================================ Con la hoja activa: lo de la hoja se hace ahí
await como('jefe')
const eR = await error(`select reanudar_convivencia_hoja()`)
await servidor()
check('[hoja] se vuelve a activar', eR === null, eR ?? '')
for (const estado of ['CARGADO', 'REVISADO']) {
  const id = await pago('robles', pUno, 100, estado, { gestion: 'HOJA' })
  await rechaza(`[hoja] activa: un ${estado} de la hoja no se confirma acá`, 'admi', MARCAR, [id], /Mientras la hoja del sistema anterior esté activa/)
  check('[hoja] …y queda igual', (await pag(id)).estado === estado && (await pag(id)).gestion === 'HOJA')
}
const pend = await pago('robles', pUno, 100, 'PENDIENTE_RALPHARMA', { gestion: 'HOJA' })
check('[hoja] activa: un PENDIENTE_RALPHARMA se confirma como antes', (await marcar('admi', pend)) === null && (await pag(pend)).estado === 'CONTABILIZADO')
const delSis = await pago('robles', pUno, 100, 'CARGADO')
check('[hoja] activa: un CARGADO del sistema se confirma', (await marcar('admi', delSis)) === null)
const hj = await rechazada()
await db.query(`update facturas set gestion = 'HOJA' where id = $1`, [hj])
await rechaza('[hoja] activa: una factura de la hoja no se corrige acá', 'admi', CORREGIR, [hj, '{}'], /Mientras la hoja del sistema anterior esté activa/)
check('[hoja] activa: una del sistema sí', (await corregir('admi', await rechazada(), {})) === null)

// ================================================================ Permisos
for (const fn of ['marcar_ralpharma(uuid)', 'aprobar_factura_y_vincular(uuid, text, metodo_pago, integer, date)', 'corregir_factura_xubio(uuid, jsonb)']) {
  const p = await val(`select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`, [fn])
  check(`permisos de ${fn}: anon no, authenticated sí`, p.a === false && p.u === true && p.s === true, JSON.stringify(p))
}
const p4 = await val(`select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u`, ['aprobar_factura_y_vincular(uuid, text, metodo_pago, integer)'])
check('permisos de la de 4 argumentos: solo el servidor', p4.a === false && p4.u === false, JSON.stringify(p4))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

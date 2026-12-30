// Pruebas de 0074: cambiar la Categoría Vértice de una factura y marcar como pagada una factura ya aprobada.
//   Datos ficticios; las fechas salen de hoy_ar(). Como la base real: hoja apagada y sin la 0065.
// Uso (desde demo/): node supabase/pruebas/probar_0074.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'supabase/migrations'
let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const migraciones = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()
const f74 = migraciones.find((x) => x.startsWith('0074'))
check('existe la migración 0074', !!f74)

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
  if (f >= f74) break
  if (f.startsWith('0065')) continue   // la base real no la tiene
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
const llamar = async (quien, sql, p) => { await como(quien); const e = await error(sql, p); await servidor(); return e }
const rechaza = async (nombre, quien, sql, p, patron) => { const e = await llamar(quien, sql, p); check(nombre, e !== null && patron.test(e), e ?? 'no dio error') }

// ---------------------------------------------------------------- Datos ficticios
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const suma = (diez) => [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((a, k, i) => a + k * Number(diez[i]), 0)
const cuitOk = (diez) => { const d = 11 - (suma(diez) % 11); return diez + (d === 11 ? 0 : d === 10 ? 9 : d) }
const cuitMal = (diez) => { const bueno = cuitOk(diez); return diez + ((Number(bueno[10]) + 1) % 10) }
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('admi@prueba.com', 'Admi', 'ADMINISTRACION', true),
    ('jefe@prueba.com', 'Jefe', 'ADMIN', true), ('apro@prueba.com', 'Apro', 'APROBADOR', true),
    ('dire@prueba.com', 'Dire', 'DIRECCION', true), ('resp@prueba.com', 'Resp', 'RESPONSABLE_UNIDAD', false),
    ('solo@prueba.com', 'Solo Beratung', 'ADMINISTRACION', false);
  insert into usuarios_empresas (email, empresa_id) values ('solo@prueba.com', 'beratung'), ('resp@prueba.com', 'beratung');
`)
await como('jefe')
const eT = await error(`select terminar_convivencia_hoja()`)
await servidor()
check('la hoja arranca apagada', eT === null, eT ?? '')

const prov = async (diez, nombre, cuit = cuitOk) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuit(diez), nombre])).id
const unidad = async (e) => (await val(`select id from unidades where empresa_id = $1 and por_defecto`, [e])).id
const uBer = await unidad('beratung'), uInd = await unidad('india')
let orden = 900
for (const [u, e] of [[uBer, 'beratung'], [uInd, 'india']]) await db.query(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, $2, $3, 'CUENTA', 'GASTOS_OPERATIVOS', 'Sueldos 74', 'Sueldos 74')`, [u, e, orden++])
const cuenta = async (e, u) => db.query(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ($1, 'BANCO 74', 'BANCO74', 'CC', $2, false)`, [e, u])
await cuenta('beratung', uBer); await cuenta('india', uInd)

let nro = 7400
const factura = async (empresa, proveedor, total, extra = {}) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable, validacion_ok, categoria_vertice)
   values ($1, $2, $3, 'A', 1, $4, $5, $6, $7, $7, $8::estado_factura, $9, 'Sueldos 74', true, 'PROVEEDOR') returning id`,
  [empresa, proveedor, extra.tipo ?? 'Factura A', nro++, dia(-10), dia(10), total, extra.estado ?? 'PARA_PAGAR', extra.pagado ?? 0])).id
const fac = async (id) => val(`select *, estado::text estado, total::float total, pagado::float pagado from facturas where id = $1`, [id])
const pagosDe = async (fid) => filas(`select p.*, p.estado::text estado, p.medio::text medio, p.importe::float importe, p.fecha::text fecha, p.fecha_acreditacion::text fecha_acreditacion, pf.importe::float aplicado
  from pagos p join pagos_facturas pf on pf.pago_id = p.id where pf.factura_id = $1 order by p.cargado_en, p.id`, [fid])
const auditado = async (accion, id) => (await val(`select count(*)::int n from auditoria where accion = $1 and entidad_id = $2`, [accion, String(id)])).n

// Todo el cálculo del Flujo, línea por línea.
const lineas = async () => (await filas(`select concat_ws('|', unidad_id, fila_id, origen_tipo, origen_id, naturaleza, fecha::text, importe::text) l from flujo_lineas_entre(null, null, null, false) order by 1`)).map((x) => x.l)
const SALTEAR = new Set(['id', 'cargado_en', 'contabilizado_en', 'actualizado_en', 'creado_en', 'aprobado_en'])
const limpio = (o, numero) => JSON.stringify(Object.keys(o).filter((k) => !SALTEAR.has(k)).sort().map((k) => [k, typeof o[k] === 'string' && (k === 'descripcion') ? o[k].replace(String(numero), 'N') : k === 'numero' ? 'N' : o[k]]))
/** Aprueba como ya pagada una factura nueva y devuelve cómo quedaron el pago, la factura y el renglón de auditoría. */
const aprobarYaPagada = async (empresa, proveedor, extra) => {
  const id = await factura(empresa, proveedor, 700, { estado: 'PENDIENTE_APROBACION' })
  const e = await llamar('admi', `select aprobar_factura_ya_pagada($1, 'Sueldos 74', 'TRANSFERENCIA', $2::jsonb)`, [id, JSON.stringify(extra)])
  const p = (await pagosDe(id))[0]
  const fa = await fac(id)
  const au = await val(`select usuario, rol::text rol, accion, detalle from auditoria where entidad_id = $1 and entidad = 'PAGO'`, [p?.id])
  return { id, e, numero: fa.numero, pago: p ? limpio(p, fa.numero) : 'sin pago', factura: limpio(fa, fa.numero), auditoria: JSON.stringify(au) }
}

// Datos cargados ANTES de aplicar la 0074: facturas aprobadas, un pago sin factura, una proyección y un débito del banco.
const pPrevio = await prov('3070000740', 'Proveedor Previo 74')
await factura('beratung', pPrevio, 321)
await factura('india', pPrevio, 654)
await db.query(`insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, tipo_pago, gestion) values ('india', $1, hoy_ar(), 111, 'TRANSFERENCIA', 'prueba', 'ORDEN_PAGO', 'CARGADO', 'SIN_FACTURA', 'SISTEMA')`, [pPrevio])
await db.query(`insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, importe, fecha_inicio, recurrencia, origen, creado_por)
  select 'beratung', $1, id, 'Proy 74', -999, $2, 'UNICA', 'GASTO_FIJO', 'prueba' from flujo_filas where unidad_id = $1 and etiqueta = 'Sueldos 74'`, [uBer, dia(15)])
const ctaBer = (await val(`select id from cuentas_origen where empresa_id = 'beratung' and nombre = 'BANCO 74'`)).id
let hn = 0
const debito = (cta, fecha, importe) => db.query(`insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado) values ('beratung', $1, $2, 'DB SUELDOS', $3, $4, 'SIN_CLASIFICAR', 'PENDIENTE')`, [cta, fecha, -importe, 'S74-' + hn++])
await debito(ctaBer, dia(-2), 222)
const pRef = await prov('3070000748', 'Proveedor Referencia 74')
const CASOS = [['transferencia', 'beratung', { fecha: hoy, cuenta_origen: 'BANCO 74', observaciones: 'igual' }], ['ya en Xubio', 'beratung', { fecha: hoy, cuenta_origen: 'BANCO 74', ya_en_xubio: true }], ['Ralpharma', 'robles', { fecha: hoy, cuenta_origen: 'Caja chica' }]]
const de53 = []
for (const [, empresa, p] of CASOS) de53.push(await aprobarYaPagada(empresa, pRef, p))
check('antes de la 0074 los tres casos crean su pago', de53.every((x) => !x.e && x.pago !== 'sin pago'), JSON.stringify(de53.map((x) => x.e)))
const antesDe74 = await lineas()
check('la foto de antes tiene líneas', antesDe74.length >= 4, String(antesDe74.length))
for (const i of [1, 2]) {
  try { await db.exec(sqlDe(f74)); check(`0074 se aplica (vez ${i})`, true) }
  catch (e) { check(`0074 se aplica (vez ${i})`, false, e.message); process.exit(1) }
}
check('aplicar 0074 no cambia el Flujo', JSON.stringify(antesDe74) === JSON.stringify(await lineas()))
for (const [i, [nombre, empresa, p]] of CASOS.entries()) {
  const x = await aprobarYaPagada(empresa, pRef, p), y = de53[i]
  check(`aprobar ya pagada queda igual que con la 0053: pago, factura y auditoría (${nombre})`, !x.e && x.pago === y.pago && x.factura === y.factura && x.auditoria === y.auditoria, x.e ?? [x.pago, y.pago, x.factura, y.factura, x.auditoria, y.auditoria].join('\n'))
}

// ================================================================ [A] Categoría Vértice
const CAT = `select definir_categoria_factura($1, $2)`
const pCat = await prov('3070000741', 'Proveedor Categoría 74')
const fPend = await factura('beratung', pCat, 100, { estado: 'PENDIENTE_APROBACION' })
const fApr = await factura('beratung', pCat, 200)
let antes = await lineas()
const g = await fac(fApr)
await db.query(`update facturas set gestion = 'HOJA' where id = $1`, [fApr])
let e = await llamar('apro', CAT, [fApr, 'INSUMOS_MEDICOS'])
let f = await fac(fApr)
check('[A] APROBADOR cambia una aprobada', e === null && f.categoria_vertice === 'INSUMOS_MEDICOS', e ?? f.categoria_vertice)
check('[A] no cambian estado, importes ni gestion (hoja apagada)', f.estado === g.estado && f.total === g.total && f.pagado === g.pagado && f.gestion === 'HOJA', JSON.stringify([f.estado, f.gestion]))
check('[A] el proveedor y su memoria de la empresa quedan con la categoría',
  (await val(`select categoria_vertice c from proveedores where id = $1`, [pCat])).c === 'INSUMOS_MEDICOS' && (await val(`select categoria_vertice c from proveedores_empresa where proveedor_id = $1 and empresa_id = 'beratung'`, [pCat])).c === 'INSUMOS_MEDICOS')
const a = await val(`select antes, despues from auditoria where accion = 'CATEGORIA_VERTICE' and entidad_id = $1`, [fApr])
check('[A] auditoría con antes y después', a?.antes.categoria_vertice === 'PROVEEDOR' && a.despues.categoria_vertice === 'INSUMOS_MEDICOS', JSON.stringify(a))
check('[A] el Flujo no cambia', JSON.stringify(antes) === JSON.stringify(await lineas()))
for (const quien of ['admi', 'jefe']) check(`[A] ${quien} puede (pendiente)`, (await llamar(quien, CAT, [fPend, 'FINANCIERA'])) === null && (await fac(fPend)).categoria_vertice === 'FINANCIERA' && (await fac(fPend)).estado === 'PENDIENTE_APROBACION')
for (const quien of ['teso', 'dire', 'resp']) await rechaza(`[A] ${quien} no puede`, quien, CAT, [fPend, 'PROVEEDOR'], /no puede hacer esta acción/)
const fInd = await factura('india', pCat, 100)
await rechaza('[A] empresa ajena no', 'solo', CAT, [fInd, 'FINANCIERA'], /empresa|acceso/i)
await rechaza('[A] categoría inventada', 'admi', CAT, [fPend, 'OTRA'], /inválida/)
await rechaza('[A] categoría vacía', 'admi', CAT, [fPend, ''], /inválida/)
await rechaza('[A] factura rechazada', 'admi', CAT, [await factura('beratung', pCat, 1, { estado: 'RECHAZADA' }), 'FINANCIERA'], /rechazada/)
// La próxima factura del proveedor la hereda (guardar_factura_leida).
const doc = (await val(`insert into documentos (origen, nombre_archivo, mime_type, storage_path) values ('MANUAL', 'x.pdf', 'application/pdf', 'x/x.pdf') returning id`)).id
const datos = { empresa_id: 'beratung', cuit_proveedor: cuitOk('3070000741'), proveedor: 'Proveedor Categoría 74', tipo: 'Factura A', letra: 'A', punto_venta: 9, numero: 1, fecha: dia(-1), neto: 50, total: 50, validacion_ok: true }
const nueva = (await val(`select guardar_factura_leida($1, $2::jsonb) r`, [doc, JSON.stringify(datos)])).r
const heredada = await val(`select categoria_vertice c from facturas where proveedor_id = $1 and punto_venta = 9`, [pCat])
check('[A] una factura nueva del proveedor entra con la categoría', heredada?.c === 'FINANCIERA', JSON.stringify([nueva, heredada]))

// Una pendiente de un proveedor que no está en el catálogo de la empresa: no se crea la fila (el control de CUIT no cambia).
const pNuevo = await prov('3070000751', 'Homónimo 74')
const pViejo = await prov('3070000752', 'Homónimo 74')
const fNuevo = await factura('beratung', pNuevo, 40, { estado: 'PENDIENTE_APROBACION' })
const control = async () => JSON.stringify((await val(`select control_cuit('beratung', $1, 'A') r`, [pViejo])).r)
const fila = async () => val(`select categoria_vertice c from proveedores_empresa where proveedor_id = $1 and empresa_id = 'beratung'`, [pNuevo])
const ctlAntes = await control()
e = await llamar('admi', CAT, [fNuevo, 'INSUMOS_MEDICOS'])
check('[A] pendiente sin catálogo: cambia la factura y el proveedor, no crea la fila', e === null && !(await fila()) && (await fac(fNuevo)).categoria_vertice === 'INSUMOS_MEDICOS', e ?? '')
check('[A] …y el control de CUIT de un homónimo no cambia', (await control()) === ctlAntes)
e = await llamar('apro', `select aprobar_factura_y_vincular($1, 'Sueldos 74', 'TRANSFERENCIA', null::integer, $2::date)`, [fNuevo, dia(5)])
check('[A] al aprobarla, la fila se crea con la categoría de la factura', e === null && (await fila())?.c === 'INSUMOS_MEDICOS' && (await fac(fNuevo)).categoria_vertice === 'INSUMOS_MEDICOS', e ?? JSON.stringify(await fila()))
const pSolo = await prov('3070000753', 'Proveedor Aprobada Sin Fila 74')
const fSolo = await factura('beratung', pSolo, 41)
e = await llamar('admi', CAT, [fSolo, 'FINANCIERA'])
check('[A] aprobada sin fila en el catálogo: se crea', e === null && (await val(`select categoria_vertice c from proveedores_empresa where proveedor_id = $1 and empresa_id = 'beratung'`, [pSolo]))?.c === 'FINANCIERA', e ?? '')

// ================================================================ [B] Marcar como pagada
const MARCAR = `select marcar_factura_ya_pagada($1, $2::jsonb) r`
const marcar = async (quien, id, p) => { await como(quien); try { const r = (await val(MARCAR, [id, JSON.stringify(p)])).r; return { r } } catch (x) { return { e: x.message } } finally { await servidor() } }
const PAGO = { fecha: hoy, medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO 74', ya_en_xubio: false }
const pB = await prov('3070000742', 'Proveedor Sueldos 74')

const f1 = await factura('beratung', pB, 1000)
let x = await marcar('admi', f1, PAGO)
let pg = (await pagosDe(f1))[0]
check('[B] PARA_PAGAR queda PAGADA con un pago por el total', x.r === 'PARA_CONTABILIZAR' && (await fac(f1)).estado === 'PAGADA' && (await fac(f1)).pagado === 1000 && pg.importe === 1000 && pg.aplicado === 1000 && pg.estado === 'CARGADO' && pg.falta_comprobante === true && pg.fecha === hoy, JSON.stringify([x, pg]))
check('[B] auditoría', (await auditado('MARCADA_YA_PAGADA', pg.id)) === 1)
x = await marcar('admi', f1, PAGO)
check('[B] la segunda vez se rechaza y no hay pago doble', /no está para pagar/.test(x.e ?? '') && (await pagosDe(f1)).length === 1, JSON.stringify(x))

const f2 = await factura('beratung', pB, 1000, { estado: 'PAGADA_PARCIAL', pagado: 400 })
x = await marcar('jefe', f2, { fecha: dia(-3), ya_en_xubio: true })
pg = (await pagosDe(f2))[0]
check('[B] parcial + ya en Xubio: paga el resto, contabilizado sin enviar; sin cuenta y medio por defecto',
  x.r === 'CONTABILIZADO' && (await fac(f2)).pagado === 1000 && pg.importe === 600 && pg.estado === 'CONTABILIZADO' && pg.xubio_id === 'CARGADO_A_MANO' && pg.contabilizado_por === 'Jefe' && pg.medio === 'TRANSFERENCIA' && pg.cuenta_origen === null && pg.fecha === dia(-3), JSON.stringify([x, pg]))

const fR = await factura('robles', pB, 300)
x = await marcar('admi', fR, { fecha: hoy })
pg = (await pagosDe(fR))[0]
check('[B] Ralpharma: el pago queda pendiente de Ralpharma', x.r === 'PARA_CONTABILIZAR' && pg.estado === 'PENDIENTE_RALPHARMA' && (await fac(fR)).estado === 'PAGADA', JSON.stringify([x, pg]))
const fCaja = await factura('beratung', pB, 50)
await marcar('admi', fCaja, { fecha: hoy, medio: 'CAJA' })
pg = (await pagosDe(fCaja))[0]
check('[B] caja: cuenta Caja y sin falta de comprobante', pg.cuenta_origen === 'Caja' && pg.falta_comprobante === false, JSON.stringify(pg))
const nPagos = async () => (await val(`select (select count(*) from pagos)::int + (select count(*) from cheques)::int n`)).n
for (const medio of ['CHEQUE', 'ECHEQ']) {
  const fCh = await factura('beratung', pB, 80)
  const n0 = await nPagos()
  x = await marcar('admi', fCh, { fecha: hoy, medio, cuenta_origen: 'BANCO 74', numero_cheque: '74001', fecha_acreditacion: dia(20) })
  check(`[B] ${medio}: se rechaza y no queda nada escrito`, /no se marca desde acá/.test(x.e ?? '') && (await nPagos()) === n0 && (await fac(fCh)).estado === 'PARA_PAGAR' && (await fac(fCh)).pagado === 0, JSON.stringify(x))
}
x = await marcar('admi', await factura('robles', pB, 33), { fecha: hoy, ya_en_xubio: true })
check('[B] Ralpharma con "ya en Xubio": no', /se confirma desde Ralpharma/.test(x.e ?? ''), JSON.stringify(x))
const fVieja = await factura('beratung', pB, 34)
check('[B] fecha infinita: no', /no es válida|posterior a hoy/.test((await marcar('admi', fVieja, { fecha: '-infinity' })).e ?? ''))
check('[B] fecha más de 90 días antes de la factura: no', /demasiado anterior/.test((await marcar('admi', fVieja, { fecha: dia(-101) })).e ?? ''))
check('[B] justo 90 días antes de la factura: sí', !(await marcar('admi', fVieja, { fecha: dia(-100) })).e)

// Con un pago sin factura del proveedor hay que confirmar.
const pSf = await prov('3070000754', 'Proveedor Con Pago Suelto 74')
for (const importe of [60, 61]) await db.query(`insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, tipo_pago, gestion) values ('beratung', $1, hoy_ar(), $2, 'TRANSFERENCIA', 'prueba', 'ORDEN_PAGO', 'CARGADO', 'SIN_FACTURA', 'SISTEMA')`, [pSf, importe])
const fSf = await factura('beratung', pSf, 60)
x = await marcar('admi', fSf, PAGO)
check('[B] con pagos sin factura: se rechaza diciendo cuántos', /tiene 2 pago\(s\) cargado\(s\) sin factura/.test(x.e ?? '') && (await pagosDe(fSf)).length === 0, JSON.stringify(x))
x = await marcar('admi', fSf, { ...PAGO, confirmar_pago_sin_factura: true })
pg = (await pagosDe(fSf))[0]
const aud = await val(`select detalle from auditoria where accion = 'MARCADA_YA_PAGADA' and entidad_id = $1`, [pg?.id])
check('[B] confirmado: se marca y la auditoría lo dice', !x.e && /confirmado aunque hay 2 pago\(s\) sin factura del proveedor/.test(aud?.detalle ?? '') && pg.descripcion.endsWith('marcada como pagada'), JSON.stringify([x, aud]))

const fNo = await factura('beratung', pB, 500)
check('[B] sin fecha: no', /Falta la fecha/.test((await marcar('admi', fNo, {})).e ?? ''))
check('[B] fecha futura: no', /posterior a hoy/.test((await marcar('admi', fNo, { fecha: dia(1) })).e ?? ''))
for (const quien of ['teso', 'apro', 'dire', 'resp']) check(`[B] ${quien} no puede`, /no puede hacer esta acción/.test((await marcar(quien, fNo, PAGO)).e ?? ''))
check('[B] sin sesión (anon) no', await (async () => { await db.exec('set role anon'); const x = await error(MARCAR, [fNo, JSON.stringify(PAGO)]); await servidor(); return /permission denied/.test(x ?? '') })())
const fIndia = await factura('india', pB, 500)
check('[B] empresa ajena: no', /empresa|acceso/i.test((await marcar('solo', fIndia, PAGO)).e ?? ''))
check('[B] nota de crédito: no', /nota de crédito/.test((await marcar('admi', await factura('beratung', pB, 10, { tipo: 'Nota de Crédito A' }), PAGO)).e ?? ''))
for (const estado of ['PENDIENTE_APROBACION', 'PAGADA', 'RECHAZADA']) {
  const id = await factura('beratung', pB, 10, { estado, pagado: estado === 'PAGADA' ? 10 : 0 })
  check(`[B] ${estado}: no`, /no está para pagar/.test((await marcar('admi', id, PAGO)).e ?? ''))
}
const fCuit = await factura('beratung', await prov('3070000743', 'Proveedor CUIT Malo 74', cuitMal), 90)
x = await marcar('admi', fCuit, PAGO)
check('[B] control de CUIT que bloquea: no, y no queda nada', /Control de CUIT: no se puede marcar como pagada/.test(x.e ?? '') && (await pagosDe(fCuit)).length === 0 && (await fac(fCuit)).estado === 'PARA_PAGAR', JSON.stringify(x))
check('[B] las rechazadas siguen para pagar y sin pagos', (await fac(fNo)).estado === 'PARA_PAGAR' && (await pagosDe(fNo)).length === 0)

// ---- El mismo pago que crea aprobar_factura_ya_pagada (cambia solo cómo se describe)
for (const [nombre, empresa, p] of CASOS) {
  const viejo = await aprobarYaPagada(empresa, pB, p)
  const nuevo = await factura(empresa, pB, 700)
  x = await marcar('admi', nuevo, p)
  const n = (await fac(nuevo)).numero
  const pago = x.e ? 'error' : limpio((await pagosDe(nuevo))[0], n)
  check(`[B] mismo pago que al aprobar ya pagada (${nombre})`, !viejo.e && pago.replace('marcada como pagada', 'pagada antes de aprobar') === viejo.pago && pago.includes('marcada como pagada'), viejo.e ?? x.e ?? `${viejo.pago}\n${pago}`)
}

// ---- El Flujo
const diferencia = (a, b) => ({ sale: a.filter((l) => !b.includes(l)), entra: b.filter((l) => !a.includes(l)) })
const verFlujo = async (nombre, datosPago, naturaleza) => {
  const id = await factura('beratung', pB, 1234)
  const antes = await lineas()
  const x = await marcar('admi', id, datosPago)
  const d = diferencia(antes, await lineas())
  const pago = (await pagosDe(id))[0]
  check(`[B] Flujo (${nombre}): sale la proyectada de la factura y entra el pago, por el mismo importe; nada más`,
    !x.e && d.sale.length === 1 && d.sale[0].includes(`|${id}|PROYECTADO|`) && d.entra.length === 1 && d.entra[0].includes(`|${pago?.id}|${naturaleza}|${datosPago.fecha}|`)
    && d.sale[0].split('|').at(-1) === d.entra[0].split('|').at(-1), x.e ?? JSON.stringify(d))
}
await verFlujo('ya en Xubio', { ...PAGO, ya_en_xubio: true }, 'REAL')
// Sin contabilizar todavía se ve como "Pago cargado, falta Xubio", igual que cualquier pago.
await verFlujo('para contabilizar', PAGO, 'PROYECTADO')

// El caso real: cuenta con extracto y el débito ya importado.
const ctaExt = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ('beratung', 'BANCO EXT 74', 'BANCOEXT74', 'CC', $1, true) returning id`, [uBer])).id
const conImporte = async (importe) => (await lineas()).filter((l) => l.split('|').at(-1) === `-${importe}.00`).map((l) => l.split('|')[2]).sort().join()
for (const [ya, importe] of [[true, 8101], [false, 8102]]) {
  const id = await factura('beratung', pB, importe)
  await debito(ctaExt, hoy, importe)
  x = await marcar('admi', id, { fecha: hoy, cuenta_origen: 'BANCO EXT 74', ya_en_xubio: ya })
  const pago = (await pagosDe(id))[0]
  const unido = (await val(`select count(*)::int n from movimientos_bancarios m where m.importe = $2 and (m.pago_id = $1 or exists (select 1 from movimientos_pagos mp where mp.movimiento_id = m.id and mp.pago_id = $1))`, [pago?.id, -importe])).n
  const quedan = await conImporte(importe)
  check(`[B] débito ya importado en la fecha de pago (${ya ? 'ya en Xubio' : 'para contabilizar'}): el pago se une y no hay doble conteo`, !x.e && unido === 1 && !quedan.includes(','), x.e ?? JSON.stringify({ unido, quedan }))
}
// Con una fecha de pago lejos del débito (fuera de fecha−2..fecha+5) no se unen y quedan los dos. Es lo conocido: por eso el modal
// pide la fecha real.
for (const [ya, importe] of [[true, 8103], [false, 8104]]) {
  const id = await factura('beratung', pB, importe)
  await debito(ctaExt, hoy, importe)
  x = await marcar('admi', id, { fecha: dia(-20), cuenta_origen: 'BANCO EXT 74', ya_en_xubio: ya })
  const quedan = await conImporte(importe)
  check(`[B] débito lejos de la fecha de pago (${ya ? 'ya en Xubio' : 'para contabilizar'}): quedan los dos`, !x.e && quedan === 'MOVIMIENTO,PAGO', x.e ?? quedan)
}

// Con historial hasta ayer en India: el pago con fecha de ayer no se muestra (manda la planilla), solo sale el proyectado.
const fH = await factura('india', pB, 4321)
const filaInd = (await val(`select id from flujo_filas where unidad_id = $1 and etiqueta = 'Sueldos 74'`, [uInd])).id
e = await llamar('jefe', `select cargar_flujo_historico($1, $2, $3::jsonb)`, [uInd, dia(-1), JSON.stringify([{ fila_id: filaInd, fecha: dia(-5), importe: -1 }])])
check('[B] se carga el historial de la unidad', e === null, e ?? '')
const antesH = await lineas()
x = await marcar('admi', fH, { fecha: dia(-1), medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO 74', ya_en_xubio: true })
const dh = diferencia(antesH, await lineas())
check('[B] Flujo con historial: solo desaparece la proyectada', !x.e && dh.sale.length === 1 && dh.sale[0].includes(`|${fH}|PROYECTADO|`) && dh.entra.length === 0, x.e ?? JSON.stringify(dh))

// Sin contabilizar y con fecha dentro del historial: se ve como proyectado de hoy.
const habil = (await val(`select dia_habil_desde(hoy_ar())::text d`)).d
const fH2 = await factura('india', pB, 4322)
const antesH2 = await lineas()
x = await marcar('admi', fH2, { fecha: dia(-1), medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO 74' })
const dh2 = diferencia(antesH2, await lineas())
const pH2 = (await pagosDe(fH2))[0]
check('[B] Flujo con historial y sin contabilizar: el pago aparece proyectado hoy por el mismo importe',
  !x.e && dh2.sale.length === 1 && dh2.entra.length === 1 && dh2.entra[0].includes(`|PAGO|${pH2.id}|PROYECTADO|${habil}|-4322.00`), x.e ?? JSON.stringify(dh2))

// ---- Con la hoja activa
await como('jefe')
const eR = await error(`select reanudar_convivencia_hoja()`)
await servidor()
check('se reactiva la hoja', eR === null, eR ?? '')
const fHoja = await factura('beratung', pB, 60)
await db.query(`update facturas set gestion = 'HOJA' where id = $1`, [fHoja])
check('[B] hoja activa: una factura de la hoja no', /Mientras la hoja/.test((await marcar('admi', fHoja, PAGO)).e ?? ''))
await rechaza('[A] hoja activa: tampoco se cambia la categoría', 'admi', CAT, [fHoja, 'FINANCIERA'], /Mientras la hoja/)
check('[B] hoja activa: una del sistema sí', !(await marcar('admi', await factura('beratung', pB, 60), PAGO)).e)

// ================================================================ Permisos
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p
for (const fn of ['definir_categoria_factura(uuid, text)', 'marcar_factura_ya_pagada(uuid, jsonb)', 'aprobar_factura_ya_pagada(uuid, text, metodo_pago, jsonb)']) {
  check(`permisos de ${fn}: anon no, authenticated sí`, (await priv('anon', fn)) === false && (await priv('authenticated', fn)) === true)
}
const interna = 'crear_pago_ya_pagada(uuid, metodo_pago, text, jsonb, usuarios, text, text, text, text, text)'
check('la del disparador tampoco se llama a mano', !(await priv('anon', 'categoria_al_catalogo()')) && !(await priv('authenticated', 'categoria_al_catalogo()')))
check('la interna no la ejecuta nadie más que el dueño', !(await priv('anon', interna)) && !(await priv('authenticated', interna)) && !(await priv('service_role', interna)))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

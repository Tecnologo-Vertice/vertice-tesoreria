// Pruebas de 0067: fin de la convivencia con la hoja ("la app toma el control").
//   [1] Con la convivencia activa (hoy), todo se comporta EXACTAMENTE como antes: los mismos bloqueos con los mismos mensajes y la copia de la hoja funciona.
//   [2] Solo ADMIN acciona el interruptor; deja auditoría; es idempotente y se puede reanudar.
//   [3] Con la convivencia terminada: cada bloqueo "se hace en la hoja" se levanta y el registro queda SISTEMA (anular, vincular, corregir proveedor,
//       asociar a proyección, revisado en seco); la copia de la hoja se rechaza sin tocar nada; el N° de OP automático toma también los de la hoja.
//   [4] El Flujo no se mueve: la definición de flujo_lineas_entre y su resultado son idénticos antes de aplicar, después de aplicar y después de accionar el interruptor.
//   [5] Otra organización no se ve afectada; permisos; la migración corre dos veces; sin current_date; LF.
// Uso (desde demo/): node supabase/pruebas/probar_0067.mjs supabase/migrations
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
const SError = async (sql, p = []) => { await servidor(); try { await db.query(sql, p); return null } catch (e) { return e } }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p
const dv = (c10) => { const p = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]; const s = p.reduce((a, x, i) => a + x * Number(c10[i]), 0); let d = 11 - (s % 11); if (d === 11) d = 0; if (d === 10) d = 9; return d }
const cuitOk = (c10) => c10 + dv(c10)
const TESO = 'teso@prueba.com', ADMIN = 'admin@prueba.com', CONTR = 'contr@prueba.com'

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
const f67 = migraciones.find((x) => x.startsWith('0067'))
check('existe la migración 0067', !!f67)
for (const f of migraciones) {
  if (f >= f67) break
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
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('${TESO}', 'Teso', 'TESORERIA', true), ('${ADMIN}', 'Admin', 'ADMIN', true)`)
await flujoComoControl(db)
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('${CONTR}', 'Contr', 'CONTROLLER', true)`)
const ORG = (await val(`select id from organizaciones where slug = 'vertice'`)).id
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
const fAlq = (await val(`insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'x', 500, 'CUENTA', 'GASTOS_OPERATIVOS', 'Alquiler', 'ALQUILER DE OFICINA') returning id`, [uBer])).id
await db.query(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id) values ('beratung', 'BANCO PRUEBA', 'BANCOPRUEBA', 'CC', $1)`, [uBer])
const mkProv = async (nombre, c10) => {
  const id = (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuitOk(c10), nombre])).id
  await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces) values ($1, 'beratung', 'GASTOS', 'TRANSFERENCIA', 3)`, [id])
  return id
}
const pA = await mkProv('Proveedor A Ficticio', '3070000061'), pB = await mkProv('Proveedor B Ficticio', '3070000088')
let nro = 6700
const factura = async (total, gestion = 'SISTEMA') => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable, gestion)
   values ('beratung', $1, 'Factura A', 'A', 1, $2, $3, $3, $4, $4, 'PARA_PAGAR', 0, 'GASTOS', $5) returning id`, [pA, nro++, dia(5), total, gestion])).id
const pago = async (o = {}) => (await val(
  `insert into pagos (empresa_id, fecha, importe, medio, cargado_por, proveedor_id, forma_carga_xubio, cuenta_contable, estado, xubio_id, contabilizado_por, gestion, tipo_pago)
   values ('beratung', $1, $2, 'TRANSFERENCIA', 'Prueba', $3, 'ORDEN_PAGO', 'CUENTA DEL PAGO', $4::estado_pago, $5, $6, $7, $8) returning id`,
  [o.fecha ?? dia(-1), o.importe ?? 1000, o.proveedor ?? pA, o.estado ?? 'CARGADO', o.xubio ?? null, o.xubio ? 'Prueba' : null, o.gestion ?? 'HOJA', o.tipo ?? 'SIN_FC_ESPERA'])).id
const crearProy = (importe) => T(CONTR, `select crear_proyeccion($1) id`, [{ empresa_id: 'beratung', unidad_id: uBer, fila_id: fAlq, concepto: 'Alquiler', importe, fecha_inicio: dia(7), recurrencia: 'UNICA' }])
const gest = async (id) => (await val(`select gestion, estado::text estado, proveedor_id from pagos where id = $1`, [id]))
const defFlujo = async () => (await val(`select md5(pg_get_functiondef('flujo_lineas_entre(date,date,uuid,boolean)'::regprocedure)) h`)).h
const resFlujo = async () => (await val(`select md5(coalesce(string_agg(concat_ws('|', origen_tipo, origen_id, naturaleza, importe::text, fecha_calculada::text, vencido::text, concepto), ';' order by origen_tipo, origen_id, naturaleza, fecha_calculada, importe), '')) h, count(*)::int n
  from flujo_lineas_entre(null, null, null, false)`))
const huella = async () => ({ def: await defFlujo(), ...(await resFlujo()) })

// HOJA: un pago de cada caso, una factura de la hoja, y los del sistema de control.
const hAnular = await pago({ importe: 500 })
const hVincular = await pago({ importe: 1000 })
const fVincular = await factura(1500)
const hCorregir = await pago({ importe: 200 })
const hProy = await pago({ importe: 300 })
const hRevisar = await pago({ importe: 400, tipo: 'FACTURA' })
const hRevisar2 = await pago({ importe: 410, tipo: 'FACTURA' })
const hOP = await pago({ importe: 700, estado: 'CONTABILIZADO', xubio: 'OP-7001', fecha: dia(-3) })
const hDup = await pago({ importe: 710, estado: 'CONTABILIZADO', xubio: 'OP-9001', fecha: dia(-4) })
await pago({ importe: 720, estado: 'CONTABILIZADO', xubio: 'OP-9001', fecha: dia(-4), gestion: 'SISTEMA' })
const sOP = await pago({ importe: 730, estado: 'CONTABILIZADO', xubio: 'OP-7002', fecha: dia(-3), gestion: 'SISTEMA' })
const sCargado = await pago({ importe: 90, gestion: 'SISTEMA' })
await factura(300, 'HOJA')
const pProy = await crearProy(-1000)

// La copia de la hoja con la forma real (misma traducción que usa /api/espejo).
const espejo = await import('../../netlify/functions/lib/espejo.ts')
const EMPRESAS_BASE = (await db.query(`select id, nombre, cuit, erp::text erp, alias, alias_emisor, alias_orden from empresas`)).rows
const filaP = (id) => ({ _fila: 5, ID_PAGO: id, TIPO_PAGO: 'SIN_FACTURA', FACTURA_ASOCIADA: '', PROVEEDOR_DESTINO: 'Proveedor A Ficticio', DESCRIPCION_PAGO: 'Pago de prueba', REALIZADO_POR: '',
  EMPRESA: 'Beratung', BANCO_ORIGEN: 'Banco Prueba', FECHA_PAGO: dia(-2), IMPORTE: 1234, URL_COMPROBANTE: '', ESTADO_CONTABLE: 'PENDIENTE', FORMA_CARGA: 'ORDEN_PAGO', CUENTA_CONTABLE: 'Gastos', CARGADO_POR: 'x' })
const trad = (id) => { const r = espejo.pagoDesdeFila(filaP(id), 5, EMPRESAS_BASE); return r.ok ? [r.dato] : [] }
const espPag = async (id, org = ORG) => { try { return { r: (await val(`select espejar_pagos($1, $2) r`, [JSON.stringify(trad(id)), org])).r } } catch (e) { return { e } } }
const espFact = async (org = ORG) => { try { return { r: (await val(`select espejar_facturas($1, $2) r`, ['[]', org])).r } } catch (e) { return { e } } }
const espCat = async (org = ORG) => { try { return { r: (await val(`select espejar_catalogos($1, $2) r`, ['{}', org])).r } } catch (e) { return { e } } }
check('la fila de prueba de la hoja se traduce', trad('PAGO-0067-A').length === 1)

// Qué pasa con cada bloqueo (mensaje o resultado), para comparar antes y después de aplicar.
const bloqueos = async () => ({
  anular: await TError(TESO, `select anular_pago($1, 'duplicado')`, [hAnular]),
  vincular: await TError(TESO, `select vincular_pago_sin_factura($1, $2)`, [hVincular, fVincular]),
  corregir: await TError(TESO, `select corregir_proveedor_pago($1, $2)`, [hCorregir, pB]),
  asociar: await TError(TESO, `select asociar_pago_proyeccion($1, $2, $3)`, [hProy, pProy.id, dia(7)]),
})
const esperados = { anular: /viene de la hoja.*se anula ahí/, vincular: /viene de la hoja.*se vincula ahí/, corregir: /viene de la hoja.*se corrige ahí/, asociar: /viene de la hoja.*se asocia ahí/ }

// ---------------------------------------------------------------- [1] Antes de aplicar
const b0 = await bloqueos()
for (const k of Object.keys(esperados)) check(`[1] antes de 0067: ${k} de un pago de la hoja está bloqueado`, esperados[k].test(b0[k] ?? ''), b0[k] ?? '(sin error)')
const e0 = await espPag('PAGO-0067-A')
check('[1] antes de 0067: la copia de pagos de la hoja funciona', !e0.e && e0.r.nuevas === 1, JSON.stringify(e0.e?.message ?? e0.r))
const h0 = await huella()
check('[4] el Flujo de la prueba no está vacío (la comparación vale algo)', h0.n > 0, JSON.stringify(h0))
await servidor()
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('lector@prueba.com', 'Lector', 'DIRECCION', true) on conflict do nothing`)
const pend0 = (await val(`select numero_op_pendientes($1) r`, [ORG])).r.pendientes.map((x) => x.id)
check('[1] antes de 0067: el N° de OP automático solo toma pagos del sistema', pend0.includes(sOP) && !pend0.includes(hOP))

// ---------------------------------------------------------------- Aplicar 0067 (y otra vez)
try { await db.exec(sqlDe(f67)); check('[5] 0067 aplica', true) } catch (e) { check('[5] 0067 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f67)); check('[5] 0067 se puede correr dos veces', true) } catch (e) { check('[5] 0067 se puede correr dos veces', false, e.message) }
await servidor()
const h1 = await huella()
check('[4] flujo_lineas_entre: definición y resultado idénticos antes y después de aplicar la migración', h0.def === h1.def && h0.h === h1.h && h0.n === h1.n, JSON.stringify([h0, h1]))

// ---------------------------------------------------------------- [1] Con la convivencia activa todo igual
check('[1] por defecto la hoja sigue activa (hoja_activa() y hoja_activa(org))', (await val(`select hoja_activa(null::uuid) a, hoja_activa($1) b`, [ORG])).b === true && (await T(TESO, `select hoja_activa() a`)).a === true)
const b1 = await bloqueos()
for (const k of Object.keys(esperados)) check(`[1] con la hoja activa: ${k} da el MISMO mensaje que antes`, b1[k] === b0[k], `${b0[k]} | ${b1[k]}`)
const e1 = await espPag('PAGO-0067-B')
check('[1] con la hoja activa: la copia de pagos sigue funcionando', !e1.e && e1.r.nuevas === 1, JSON.stringify(e1.e?.message ?? e1.r))
check('[1] con la hoja activa: la copia de facturas y de catálogos siguen funcionando', !(await espFact()).e && !(await espCat()).e)
await servidor()
await db.query(`select marcar_pago_revisado($1, 'CUENTA X', 'ORDEN_PAGO', 'prueba en seco', 'Guido', 'ADMINISTRACION')`, [hRevisar])
let g = await gest(hRevisar)
check('[1] con la hoja activa: la prueba en seco no cambia quién gestiona el pago (sigue HOJA, ahora REVISADO)', g.gestion === 'HOJA' && g.estado === 'REVISADO', JSON.stringify(g))
const pend1 = (await val(`select numero_op_pendientes($1) r`, [ORG])).r.pendientes.map((x) => x.id)
check('[1] con la hoja activa: el N° de OP automático sigue sin tomar los de la hoja', pend1.includes(sOP) && !pend1.includes(hOP) && !pend1.includes(hDup))
check('[1] con la hoja activa: aplicar_numero_op_xubio no escribe en un pago de la hoja', (await val(`select aplicar_numero_op_xubio($1, '501') r`, [hOP])).r === false)
const estado1 = (await T(TESO, `select estado_convivencia_hoja() r`)).r
check('[1] el estado cuenta lo que es de la hoja', estado1.hoja_activa === true && estado1.facturas_hoja >= 1 && estado1.pagos_hoja >= 8 && estado1.terminada_en === null, JSON.stringify(estado1))

// ---------------------------------------------------------------- [2] El interruptor
const eT = await TError(TESO, `select terminar_convivencia_hoja()`)
check('[2] Tesorería no puede terminar la convivencia', /rol/.test(eT ?? ''), eT ?? '(sin error)')
const eR = await TError('lector@prueba.com', `select terminar_convivencia_hoja()`)
check('[2] Dirección tampoco', /rol/.test(eR ?? ''), eR ?? '(sin error)')
const eAnon = await TError(ADMIN, `select reanudar_convivencia_hoja()`)
check('[2] reanudar con la convivencia activa no hace nada (sin error, sigue activa)', eAnon === null && (await val(`select hoja_activa($1) a`, [ORG])).a === true)
check('[2] reanudar sin haber terminado no deja auditoría', (await val(`select count(*)::int n from auditoria where accion = 'CONVIVENCIA_HOJA_REANUDADA'`)).n === 0)

const h1b = await huella()
const rT = (await T(ADMIN, `select terminar_convivencia_hoja() r`)).r
check('[2] ADMIN termina la convivencia: queda registrada quién y cuándo', rT.hoja_activa === false && rT.terminada_por === 'Admin' && !!rT.terminada_en && rT.ya_estaba_terminada === false, JSON.stringify(rT))
check('[2] el aviso de OP repetidas cuenta el pago de la hoja con una OP que ya tiene otro del sistema', rT.op_repetidas === 1, JSON.stringify(rT))
check('[2] auditoría: CONVIVENCIA_HOJA_TERMINADA (una vez, con la persona)', (await val(`select count(*)::int n from auditoria where accion = 'CONVIVENCIA_HOJA_TERMINADA' and usuario = 'Admin'`)).n === 1)
const h2 = await huella()
check('[4] flujo_lineas_entre: definición y resultado idénticos después de accionar el interruptor', h1b.def === h2.def && h1b.h === h2.h && h1b.n === h2.n && h0.def === h2.def, JSON.stringify([h1b, h2]))
check('[2] hoja_activa() y hoja_activa(org) dicen que no', (await val(`select hoja_activa($1) a`, [ORG])).a === false && (await T(TESO, `select hoja_activa() a`)).a === false)
const rT2 = (await T(ADMIN, `select terminar_convivencia_hoja() r`)).r
check('[2] accionarlo otra vez es inofensivo: sin segunda auditoría', rT2.ya_estaba_terminada === true && (await val(`select count(*)::int n from auditoria where accion = 'CONVIVENCIA_HOJA_TERMINADA'`)).n === 1)
check('[2] la migración no convirtió nada en masa: los pagos de la hoja siguen siendo HOJA', (await val(`select count(*)::int n from pagos where gestion = 'HOJA' and id = any($1::uuid[])`, [[hAnular, hVincular, hCorregir, hProy, hRevisar2, hOP, hDup]])).n === 7)

// ---------------------------------------------------------------- [3] Con la convivencia terminada
const antes = (await val(`select count(*)::int n, coalesce(sum(importe), 0)::float s from pagos`))
for (const [nombre, r] of [['espejar_pagos', await espPag('PAGO-0067-C')], ['espejar_facturas', await espFact()], ['espejar_catalogos', await espCat()]]) {
  check(`[3] ${nombre} rechaza la copia con el error VH409`, r.e?.code === 'VH409' && /convivencia con la hoja terminó/.test(r.e?.message ?? ''), JSON.stringify(r.e?.message ?? r.r))
}
const despues = (await val(`select count(*)::int n, coalesce(sum(importe), 0)::float s from pagos`))
check('[3] la copia rechazada no escribió ni pisó nada', antes.n === despues.n && antes.s === despues.s)

// 0070: lo que la app lee de Xubio (plan de cuentas) se guarda aunque la convivencia haya terminado; la copia de la hoja sigue rechazada.
const f70 = migraciones.find((x) => x.startsWith('0070'))
check('existe la migración 0070', !!f70)
try { await db.exec(sqlDe(f70)); await db.exec(sqlDe(f70)); check('[0070] aplica y se puede correr dos veces', true) } catch (e) { check('[0070] aplica', false, e.message) }
{
  await servidor()
  const hoja = await espCat()
  check('[0070] la copia de la hoja (sin marca) se sigue rechazando con VH409', hoja.e?.code === 'VH409', JSON.stringify(hoja.e?.message ?? hoja.r))
  let deXubio
  try { deXubio = { r: (await val(`select espejar_catalogos($1, $2) r`, [JSON.stringify({ desde_xubio: true, cuentas: [], origen: [] }), ORG])).r } } catch (e) { deXubio = { e } }
  check('[0070] lo leído de Xubio por la app se guarda con la convivencia terminada', !deXubio.e, JSON.stringify(deXubio.e?.message ?? ''))
  let otraMarca
  try { otraMarca = { r: (await val(`select espejar_catalogos($1, $2) r`, [JSON.stringify({ desde_xubio: 'si' }), ORG])).r } } catch (e) { otraMarca = { e } }
  check('[0070] una marca que no es true no alcanza', otraMarca.e?.code === 'VH409')
  const g = await filas(`select grantee from information_schema.routine_privileges where routine_name='espejar_catalogos' and specific_name in (select specific_name from information_schema.parameters where parameter_name='p_organizacion') and grantee in ('anon','authenticated','PUBLIC')`)
  check('[0070] espejar_catalogos con organización sigue siendo solo del servidor', g.length === 0, JSON.stringify(g))
}
check('[3] y el pago que había llegado de la hoja antes sigue como estaba', (await val(`select count(*)::int n from pagos where hoja_id in ('PAGO-0067-A', 'PAGO-0067-B')`)).n === 2 && (await val(`select count(*)::int n from pagos where hoja_id = 'PAGO-0067-C'`)).n === 0)

// anular
await T(TESO, `select anular_pago($1, 'se cargó dos veces')`, [hAnular])
g = await gest(hAnular)
check('[3] anular un pago de la hoja ya no está bloqueado: queda ANULADO y SISTEMA', g.estado === 'ANULADO' && g.gestion === 'SISTEMA', JSON.stringify(g))
check('[3] …con su auditoría', (await val(`select count(*)::int n from auditoria where accion = 'PAGO_ANULADO' and entidad_id = $1`, [hAnular])).n === 1)
// vincular
const rv = (await T(TESO, `select vincular_pago_sin_factura($1, $2) r`, [hVincular, fVincular])).r
g = await gest(hVincular)
const fv = await val(`select estado::text e, pagado::float p from facturas where id = $1`, [fVincular])
check('[3] vincular un pago de la hoja a una factura ya no está bloqueado: factura baja por lo pagado y el pago queda SISTEMA', g.gestion === 'SISTEMA' && fv.p === 1000 && fv.e === 'PAGADA_PARCIAL' && Number(rv.monto) === 1000, JSON.stringify([g, fv, rv]))
// corregir proveedor
await T(TESO, `select corregir_proveedor_pago($1, $2)`, [hCorregir, pB])
g = await gest(hCorregir)
check('[3] corregir el proveedor de un pago de la hoja ya no está bloqueado: cambia el proveedor y queda SISTEMA', g.gestion === 'SISTEMA' && g.proveedor_id === pB, JSON.stringify(g))
// asociar a proyección
const ra = (await T(TESO, `select asociar_pago_proyeccion($1, $2, $3) r`, [hProy, pProy.id, dia(7)])).r
g = await gest(hProy)
check('[3] asociar un pago de la hoja a una proyección ya no está bloqueado: queda SISTEMA', g.gestion === 'SISTEMA' && !!ra, JSON.stringify([g, ra]))
check('[3] …y el pago quedó apuntando a la proyección', (await val(`select proyeccion_id::text p from pagos where id = $1`, [hProy])).p === pProy.id)
// revisado en seco
await servidor()
await db.query(`select marcar_pago_revisado($1, 'CUENTA X', 'ORDEN_PAGO', 'prueba en seco', 'Guido', 'ADMINISTRACION')`, [hRevisar2])
g = await gest(hRevisar2)
check('[3] la prueba en seco de un pago CARGADO de la hoja lo deja REVISADO y SISTEMA', g.estado === 'REVISADO' && g.gestion === 'SISTEMA', JSON.stringify(g))
await db.query(`select marcar_pago_revisado($1, 'CUENTA Y', 'ORDEN_PAGO', 'otra vez', 'Guido', 'ADMINISTRACION')`, [hRevisar])
g = await gest(hRevisar)
check('[3] …y uno que ya estaba REVISADO como HOJA también pasa a SISTEMA', g.estado === 'REVISADO' && g.gestion === 'SISTEMA', JSON.stringify(g))
// N° de OP automático
const pend2 = (await val(`select numero_op_pendientes($1) r`, [ORG])).r.pendientes.map((x) => x.id)
check('[3] el N° de OP automático toma ahora también los pagos que eran de la hoja', pend2.includes(sOP) && pend2.includes(hOP))
check('[3] aplicar_numero_op_xubio escribe el N° en un pago de la hoja', (await val(`select aplicar_numero_op_xubio($1, '7001') r`, [hOP])).r === true && (await val(`select numero_op from pagos where id = $1`, [hOP])).numero_op === '7001')
check('[3] …y no pisa uno ya cargado', (await val(`select aplicar_numero_op_xubio($1, '7777') r`, [hOP])).r === false)
// OP repetida
const eDup = await SError(`select pasar_pago_a_sistema($1)`, [hDup])
check('[3] pasar a SISTEMA un pago de la hoja con una OP ya usada por otro del sistema da un mensaje claro y no cambia nada', /ya está asignada a otro pago/.test(eDup?.message ?? '') && (await gest(hDup)).gestion === 'HOJA', eDup?.message ?? '(sin error)')
// quien no tiene rol sigue sin poder
check('[3] los permisos por rol siguen igual: Dirección no anula', /rol/.test((await TError('lector@prueba.com', `select anular_pago($1, 'x')`, [sCargado])) ?? ''))
check('[3] un pago del sistema se anula como siempre', (await T(TESO, `select anular_pago($1, 'prueba') r`, [sCargado])) !== undefined && (await gest(sCargado)).estado === 'ANULADO')
const hAnula = await pago({ importe: 55 })
const eConc = await TError(TESO, `select anular_pago($1, 'x')`, [hAnula])
check('[3] los demás frenos de anular_pago siguen (aquí se anula bien un CARGADO de la hoja; el conciliado y el cruzado con el banco se frenan como siempre)', eConc === null)
const hConc = await pago({ importe: 56, estado: 'CONCILIADO', xubio: 'OP-8001' })
const eConc2 = await TError(TESO, `select anular_pago($1, 'x')`, [hConc])
check('[3] un pago de la hoja CONCILIADO sigue frenado (por conciliado, no por la hoja)', /conciliado/.test(eConc2 ?? ''), eConc2 ?? '(sin error)')
const h3 = await defFlujo()
check('[4] la definición de flujo_lineas_entre sigue idéntica después de usar todas las funciones', h3 === h0.def)

// ---------------------------------------------------------------- Reanudar
const eRe = await TError(TESO, `select reanudar_convivencia_hoja()`)
check('[2] solo ADMIN puede reanudar', /rol/.test(eRe ?? ''), eRe ?? '(sin error)')
const rr = (await T(ADMIN, `select reanudar_convivencia_hoja() r`)).r
check('[2] ADMIN reanuda: vuelve la hoja activa y se borra quién/cuándo', rr.hoja_activa === true && rr.terminada_en === null && rr.terminada_por === null, JSON.stringify(rr))
check('[2] auditoría: CONVIVENCIA_HOJA_REANUDADA', (await val(`select count(*)::int n from auditoria where accion = 'CONVIVENCIA_HOJA_REANUDADA'`)).n === 1)
const hNuevo = await pago({ importe: 77 })
const eNuevo = await TError(TESO, `select anular_pago($1, 'x')`, [hNuevo])
check('[2] reanudada la convivencia, un pago de la hoja vuelve a estar bloqueado', /viene de la hoja/.test(eNuevo ?? ''), eNuevo ?? '(sin error)')
check('[2] …y la copia de la hoja vuelve a aceptarse', !(await espPag('PAGO-0067-D')).e)
check('[2] lo que ya había pasado a SISTEMA queda como estaba', (await gest(hVincular)).gestion === 'SISTEMA' && (await gest(hAnular)).gestion === 'SISTEMA')
// vuelve a terminar (con otra corrida de la migración en medio: no reinicia el interruptor)
await T(ADMIN, `select terminar_convivencia_hoja()`)
try { await db.exec(sqlDe(f67)); check('[5] 0067 corrida de nuevo con la convivencia terminada no la reinicia', (await val(`select hoja_activa($1) a`, [ORG])).a === false) } catch (e) { check('[5] 0067 otra vez', false, e.message) }
await servidor()

// ---------------------------------------------------------------- [5] Otra organización, permisos y estilo
await db.query(`insert into organizaciones (slug, nombre) values ('otra', 'Otra organización')`)
const ORG2 = (await val(`select id from organizaciones where slug = 'otra'`)).id
check('[5] otra organización sigue con la hoja activa (el interruptor es por organización)', (await val(`select hoja_activa($1) a`, [ORG2])).a === true && (await val(`select hoja_activa($1) a`, [ORG])).a === false)
check('[5] una organización inexistente se trata como activa (comportamiento de siempre)', (await val(`select hoja_activa(gen_random_uuid()) a`)).a === true)
for (const [fn, quien] of [['hoja_activa()', ['authenticated', 'service_role']], ['hoja_activa(uuid)', ['service_role']], ['estado_convivencia_hoja()', ['authenticated', 'service_role']],
  ['terminar_convivencia_hoja()', ['authenticated', 'service_role']], ['reanudar_convivencia_hoja()', ['authenticated', 'service_role']]]) {
  check(`[permisos] ${fn} para ${quien.join(' y ')} y no para anon`, (await priv('anon', fn)) === false && (await Promise.all(quien.map((r) => priv(r, fn)))).every(Boolean))
}
for (const fn of ['espejar_facturas(jsonb,uuid)', 'espejar_pagos(jsonb,uuid)', 'espejar_catalogos(jsonb,uuid)', 'vincular_pago_interno(uuid,uuid,usuarios)', 'marcar_pago_revisado(uuid,text,forma_carga_xubio,text,text,rol)', 'numero_op_pendientes(uuid,integer)', 'aplicar_numero_op_xubio(uuid,text,text)']) {
  check(`[permisos] ${fn} solo para el servidor`, (await priv('service_role', fn)) && !(await priv('authenticated', fn)) && !(await priv('anon', fn)))
}
check('[permisos] pasar_pago_a_sistema no se llama desde afuera', !(await priv('authenticated', 'pasar_pago_a_sistema(uuid)')) && !(await priv('anon', 'pasar_pago_a_sistema(uuid)')))
for (const fn of ['anular_pago(uuid,text)', 'corregir_proveedor_pago(uuid,uuid)', 'asociar_pago_proyeccion(uuid,uuid,date)']) {
  check(`[permisos] ${fn} para authenticated y service_role, no para anon`, (await priv('authenticated', fn)) && (await priv('service_role', fn)) && !(await priv('anon', fn)))
}
const cuerpo = sqlDe(f67).replace(/--.*$/gm, '')
check('[estilo] las funciones nuevas o redefinidas son SECURITY DEFINER con search_path fijo', (await val(`select count(*)::int n from pg_proc p where p.proname in ('hoja_activa', 'estado_convivencia_hoja', 'terminar_convivencia_hoja', 'reanudar_convivencia_hoja', 'pasar_pago_a_sistema', 'anular_pago', 'vincular_pago_interno', 'corregir_proveedor_pago', 'asociar_pago_proyeccion', 'marcar_pago_revisado', 'numero_op_pendientes', 'aplicar_numero_op_xubio') and p.prosecdef and p.proconfig::text like '%search_path=public%'`)).n >= 13)
check('[estilo] 0067 sin current_date (fechas con hoy_ar)', !/current_date/i.test(cuerpo))
check('[estilo] 0067 no toca flujo_lineas_entre', !/flujo_lineas_entre/i.test(cuerpo))
check('[estilo] 0067 con fin de línea LF', !readFileSync(join(dir, f67), 'utf8').includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

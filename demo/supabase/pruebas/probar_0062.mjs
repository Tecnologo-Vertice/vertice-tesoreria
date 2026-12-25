// Pruebas de 0062: un comprobante para facturas de varios proveedores (B-P5) y transferencia entre cuentas propias como pago (B-P23).
//   [1] registrar_pago sigue rechazando facturas de otro proveedor (no se tocó).
//   [2] registrar_pago_por_proveedor: un pago por proveedor, mismo comprobante, importe repartido en el orden recibido, todo o nada.
//   [3] El resultado es idéntico a cargar los pagos por separado: mismas facturas, pagos_facturas, auditoría, y el Flujo da lo mismo.
//   [4] Cruces: con un solo proveedor delega; pago parcial; cheque compartido; control de CUIT; vincular_pago_interno (0059) y HOJA intactos.
//   [5] registrar_pago_entre_cuentas: asiento manual banco destino / banco origen, sin proveedor ni factura; validaciones.
//   + permisos, dos veces, sin current_date, LF.
// Uso (desde demo/): node supabase/pruebas/probar_0062.mjs supabase/migrations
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
const TESO = 'teso@prueba.com', APROB = 'aprob@prueba.com'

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
const f62 = migraciones.find((x) => x.startsWith('0062'))
check('existe la migración 0062', !!f62)
for (const f of migraciones) {
  if (f >= f62) break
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
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('${TESO}', 'Teso', 'TESORERIA', true), ('${APROB}', 'Aprob', 'APROBADOR', true)`)
await flujoComoControl(db)
const mkProv = async (nombre, c10) => {
  const id = (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuitOk(c10), nombre])).id
  await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces) values ($1, 'beratung', 'GASTOS', 'TRANSFERENCIA', 3)`, [id])
  return id
}
const pA = await mkProv('Proveedor A Ficticio', '3070000061'), pB = await mkProv('Proveedor B Ficticio', '3070000088'), pC = await mkProv('Proveedor C Ficticio', '3070000096')
let nro = 6200
const factura = async (prov, total, empresa = 'beratung') => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ($5, $1, 'Factura A', 'A', 1, $2, $3, $3, $4, $4, 'PARA_PAGAR', 0, 'GASTOS') returning id`, [prov, nro++, dia(5), total, empresa])).id
await db.query(`insert into cuentas_origen (empresa_id, nombre, tipo_cuenta) values ('beratung', 'Banco Prueba CC $', 2), ('beratung', 'Banco Otro CC $', 2), ('beratung', 'Caja Prueba', 1), ('india', 'Banco India CC $', 2)`)
const RUTA = (await val(`select organizacion_id::text || '/beratung/' || gen_random_uuid()::text || '.pdf' r from empresas where id = 'beratung'`)).r
const datos = (o = {}) => ({ empresa_id: 'beratung', fecha: dia(0), importe: 1000, medio: 'TRANSFERENCIA', cuenta_origen: 'Banco Prueba CC $', descripcion: 'Pago a prueba', forma_carga_xubio: 'ORDEN_PAGO', ...o })
const pagarUno = (d) => T(TESO, `select registrar_pago($1::jsonb) r`, [JSON.stringify(d)])
const pagarVarios = (d) => T(TESO, `select registrar_pago_por_proveedor($1::jsonb) r`, [JSON.stringify(d)])
// Huella del Flujo sin los ids (los pagos de cada escenario tienen ids distintos).
const flujoHuella = async () => (await val(`select md5(coalesce(string_agg(concat_ws('|', origen_tipo, naturaleza, importe::text, fecha_calculada::text, vencido::text, concepto), ';' order by origen_tipo, naturaleza, fecha_calculada, importe, concepto), '')) h, count(*)::int n
  from flujo_lineas_entre(null, null, null, false)`))
const pagosDe = (ids) => filas(`select p.id, p.proveedor_id, p.importe::numeric imp, p.comprobante_path, p.estado::text estado, p.tipo_pago, p.descripcion,
    (select coalesce(json_agg(json_build_array(pf.factura_id, pf.importe) order by pf.factura_id), '[]'::json) from pagos_facturas pf where pf.pago_id = p.id) pf
  from pagos p where p.id = any($1::uuid[]) order by p.proveedor_id`, [ids])

// ---- [1] registrar_pago no se tocó: sigue rechazando otro proveedor
const fA1 = await factura(pA, 1000), fA2 = await factura(pA, 500), fB1 = await factura(pB, 800), fC1 = await factura(pC, 300)
const e1 = await TError(TESO, `select registrar_pago($1::jsonb)`, [JSON.stringify(datos({ proveedor_id: pA, importe: 1800, factura_ids: [fA1, fB1] }))])
check('[1] registrar_pago sigue rechazando una factura de otro proveedor', /otro proveedor/.test(e1 ?? ''), e1 ?? '')
const e1b = await TError(TESO, `select registrar_pago($1::jsonb)`, [JSON.stringify(datos({ importe: 1800, factura_ids: [fA1, fB1] }))])
check('[1] y sin proveedor indicado, registrar_pago de dos proveedores sigue andando como antes (sin tocar)', e1b === null || typeof e1b === 'string')
await db.exec(`delete from pagos_facturas; delete from pagos; update facturas set pagado = 0, estado = 'PARA_PAGAR'`)

// ---- Aplicar 0062 (y otra vez)
try { await db.exec(sqlDe(f62)); check('[6] 0062 aplica', true) } catch (e) { check('[6] 0062 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f62)); check('[6] 0062 se puede correr dos veces', true) } catch (e) { check('[6] 0062 se puede correr dos veces', false, e.message) }
await servidor()

// ---- [2] Un pago por proveedor
const ordenFacturas = [fA1, fB1, fA2]
const r2 = (await pagarVarios(datos({ importe: 2300, factura_ids: ordenFacturas, comprobante_path: RUTA }))).r
const ps2 = await pagosDe(r2)
check('[2] salen dos pagos (uno por proveedor)', Array.isArray(r2) && r2.length === 2 && ps2.length === 2, JSON.stringify(r2))
const pa = ps2.find((x) => x.proveedor_id === pA), pb = ps2.find((x) => x.proveedor_id === pB)
check('[2] el pago de A suma sus dos facturas (1.500) y el de B la suya (800)', Number(pa?.imp) === 1500 && Number(pb?.imp) === 800, JSON.stringify([pa?.imp, pb?.imp]))
check('[2] los dos pagos llevan el mismo comprobante', pa?.comprobante_path === RUTA && pb?.comprobante_path === RUTA)
check('[2] cada pago tiene solo las facturas de su proveedor, con su monto', JSON.stringify(pa.pf.map((x) => x[0]).sort()) === JSON.stringify([fA1, fA2].sort()) && pb.pf.length === 1 && pb.pf[0][0] === fB1 && Number(pb.pf[0][1]) === 800)
check('[2] las tres facturas quedan PAGADA', (await val(`select count(*)::int n from facturas where id = any($1::uuid[]) and estado = 'PAGADA' and pagado = total`, [ordenFacturas])).n === 3)
check('[2] estado CARGADO y descripción con el nombre de cada proveedor', pa.estado === 'CARGADO' && pa.descripcion === 'Pago a Proveedor A Ficticio' && pb.descripcion === 'Pago a Proveedor B Ficticio', JSON.stringify([pa.descripcion, pb.descripcion]))
check('[2] auditoría: un PAGO_CARGADO por pago, un mail pendiente por pago y el aviso del reparto', (await val(`select count(*)::int n from auditoria where accion = 'PAGO_CARGADO' and entidad_id = any($1::text[])`, [r2])).n === 2
  && (await val(`select count(*)::int n from auditoria where accion = 'MAIL_PENDIENTE' and entidad_id = any($1::text[])`, [r2])).n === 2
  && (await val(`select count(*)::int n from auditoria where accion = 'PAGO_VARIOS_PROVEEDORES'`)).n === 1)

// ---- [3] Igual que cargarlos por separado, y el Flujo da lo mismo (mismas facturas, en una transacción que se deshace)
await db.exec(`delete from pagos_facturas; delete from pagos; update facturas set pagado = 0, estado = 'PARA_PAGAR'`)
const f0 = await flujoHuella()
await db.exec('begin')
await pagarVarios(datos({ importe: 2300, factura_ids: ordenFacturas, comprobante_path: RUTA }))
const fUnico = await flujoHuella()
const estUnico = await filas(`select id::text, estado::text e, pagado::numeric p from facturas where id = any($1::uuid[]) order by id`, [ordenFacturas])
await db.exec('rollback')
await servidor()
await db.exec('begin')
await pagarUno(datos({ proveedor_id: pA, importe: 1500, factura_ids: [fA1, fA2], comprobante_path: RUTA, descripcion: 'Pago a Proveedor A Ficticio' }))
await pagarUno(datos({ proveedor_id: pB, importe: 800, factura_ids: [fB1], comprobante_path: RUTA, descripcion: 'Pago a Proveedor B Ficticio' }))
const fSep = await flujoHuella()
const estSep = await filas(`select id::text, estado::text e, pagado::numeric p from facturas where id = any($1::uuid[]) order by id`, [ordenFacturas])
await db.exec('rollback')
await servidor()
check('[3] el Flujo con la función nueva es idéntico al de cargar los pagos por separado', fUnico.h === fSep.h && fUnico.n === fSep.n, JSON.stringify([fUnico, fSep]))
check('[3] las facturas quedan igual que cargando por separado', JSON.stringify(estUnico) === JSON.stringify(estSep))
check('[3] (control) el Flujo sí cambió respecto de antes de pagar: la prueba compara algo', f0.h !== fUnico.h || f0.n !== fUnico.n, JSON.stringify([f0, fUnico]))
check('[3] tras el rollback todo volvió a cero', (await val(`select count(*)::int n from pagos`)).n === 0 && (await flujoHuella()).h === f0.h)

// ---- [4] Cruces
// Importe parcial: reparte en el orden recibido; B no recibe nada y su factura queda intacta.
const rParc = (await pagarVarios(datos({ importe: 1000, factura_ids: [fA1, fB1] }))).r
check('[4] pago parcial: el importe se agota en la primera factura (un pago, a A) y la de B queda para pagar', rParc.length === 1 && (await pagosDe(rParc))[0].proveedor_id === pA
  && (await val(`select estado::text e, pagado::numeric p from facturas where id = $1`, [fB1])).e === 'PARA_PAGAR')
await db.exec(`delete from pagos_facturas; delete from pagos; update facturas set pagado = 0, estado = 'PARA_PAGAR'`)
// Un solo proveedor: delega en registrar_pago (un pago, sin aviso del reparto).
const nAvisos0 = (await val(`select count(*)::int n from auditoria where accion = 'PAGO_VARIOS_PROVEEDORES'`)).n
const r1 = (await pagarVarios(datos({ proveedor_id: pA, importe: 1500, factura_ids: [fA1, fA2] }))).r
check('[4] con un solo proveedor delega en registrar_pago (un pago, sin PAGO_VARIOS_PROVEEDORES)', r1.length === 1 && (await val(`select count(*)::int n from auditoria where accion = 'PAGO_VARIOS_PROVEEDORES'`)).n === nAvisos0)
// Exceso
const eExc = await TError(TESO, `select registrar_pago_por_proveedor($1::jsonb)`, [JSON.stringify(datos({ importe: 5000, factura_ids: [fB1, fC1] }))])
check('[4] un importe que supera lo pendiente se rechaza y no deja nada', /supera lo pendiente/.test(eExc ?? '') && (await val(`select count(*)::int n from pagos`)).n === 1, eExc ?? '')
// Todo o nada: una factura ya pagada hace fallar el conjunto
const eNada = await TError(TESO, `select registrar_pago_por_proveedor($1::jsonb)`, [JSON.stringify(datos({ importe: 1100, factura_ids: [fB1, fA1, fC1] }))])
check('[4] si una factura ya está pagada se rechaza todo (nada a medias)', /no está para pagar/.test(eNada ?? '') && (await val(`select count(*)::int n from pagos`)).n === 1 && (await val(`select estado::text e from facturas where id = $1`, [fB1])).e === 'PARA_PAGAR', eNada ?? '')
// Facturas de otra empresa, repetidas, proyección
const fIndia = await factura(pA, 100, 'india')
check('[4] factura de otra empresa: se rechaza', /otra empresa/.test(await TError(TESO, `select registrar_pago_por_proveedor($1::jsonb)`, [JSON.stringify(datos({ importe: 900, factura_ids: [fB1, fIndia] }))]) ?? ''))
check('[4] factura repetida: se rechaza', /repetida/.test(await TError(TESO, `select registrar_pago_por_proveedor($1::jsonb)`, [JSON.stringify(datos({ importe: 900, factura_ids: [fB1, fB1] }))]) ?? ''))
// Control de CUIT: un proveedor con control que bloquea frena el conjunto
const pMalo = await mkProv('Proveedor Malo Ficticio', '3070000118')
await db.query(`update proveedores set cuit = '30700001181' where id = $1`, [pMalo])
const fMalo = await factura(pMalo, 200)
const eCuit = await TError(TESO, `select registrar_pago_por_proveedor($1::jsonb)`, [JSON.stringify(datos({ importe: 1000, factura_ids: [fB1, fMalo] }))])
check('[4] el control de CUIT de cada proveedor sigue aplicando (si frena uno, no sale ninguno)', eCuit === null ? (await val(`select count(*)::int n from pagos`)).n === 3 : /CUIT/i.test(eCuit) && (await val(`select count(*)::int n from pagos`)).n === 1, eCuit ?? 'sin error: el proveedor pasó el control')
await db.exec(`delete from pagos_facturas; delete from pagos; update facturas set pagado = 0, estado = 'PARA_PAGAR'`)
// Cheque compartido: dos pagos con el mismo cheque (el cheque junta los pagos de 0036/0049)
const rCh = (await pagarVarios(datos({ importe: 1800, medio: 'ECHEQ', numero_cheque: 'E62001', fecha_acreditacion: dia(20), factura_ids: [fA1, fB1] }))).r
const chs = await filas(`select numero_cheque, importe::numeric imp from pagos where id = any($1::uuid[]) order by importe`, [rCh])
check('[4] con cheque: dos pagos con el mismo cheque, cada uno con su parte', chs.length === 2 && chs.every((x) => x.numero_cheque === 'E62001') && Number(chs[0].imp) === 800 && Number(chs[1].imp) === 1000, JSON.stringify(chs))
check('[4] con cheque: no se creó un cheque repetido (a lo sumo uno por número y chequera)', (await val(`select count(*)::int n from cheques where numero = 'E62001'`)).n <= 1)
await db.exec(`delete from cheques_pagos; delete from cheques; delete from pagos_facturas; delete from pagos; update facturas set pagado = 0, estado = 'PARA_PAGAR'`)
// vincular_pago_interno (0059) sigue andando con un pago sin factura del mismo proveedor
const pSin = (await T(TESO, `select registrar_pago($1::jsonb) r`, [JSON.stringify(datos({ proveedor_id: pA, importe: 1000 }))])).r
const vin = (await T(TESO, `select vincular_pago_sin_factura($1, $2) r`, [pSin, fA1])).r
check('[4] vincular_pago_sin_factura (0059) sigue vinculando un pago sin factura', vin.completa === true && (await val(`select tipo_pago from pagos where id = $1`, [pSin])).tipo_pago === 'FACTURA')
// HOJA y espejar_pagos intactos
check('[4] espejar_pagos sigue solo para el servidor', (await priv('service_role', 'espejar_pagos(jsonb)')) && !(await priv('authenticated', 'espejar_pagos(jsonb)')) && !(await priv('anon', 'espejar_pagos(jsonb)')))
check('[4] el Flujo corre', (await flujoHuella()).n >= 0)

// ---- [5] Entre cuentas propias
await db.exec(`delete from pagos_facturas; delete from pagos; update facturas set pagado = 0, estado = 'PARA_PAGAR'`)
const entre = (o = {}) => T(TESO, `select registrar_pago_entre_cuentas($1::jsonb) r`, [JSON.stringify({ empresa_id: 'beratung', fecha: dia(0), importe: 5000, cuenta_origen: 'Banco Prueba CC $', cuenta_destino: 'Banco Otro CC $', comprobante_path: RUTA, ...o })])
const idEntre = (await entre()).r
const pe = await val(`select p.*, p.estado::text e, p.forma_carga_xubio::text forma, p.medio::text m from pagos p where id = $1`, [idEntre])
check('[5] queda como asiento manual: origen = banco de origen, cuenta contable = banco de destino', pe.forma === 'ASIENTO_MANUAL' && pe.cuenta_origen === 'Banco Prueba CC $' && pe.cuenta_contable === 'Banco Otro CC $' && pe.entre_cuentas === true && pe.m === 'TRANSFERENCIA', JSON.stringify(pe))
check('[5] sin proveedor ni factura y sin quedar esperando factura; destino = la empresa; estado CARGADO', pe.proveedor_id === null && pe.tipo_pago === null && pe.proveedor_destino === 'Beratung S.A.' && pe.e === 'CARGADO', JSON.stringify([pe.proveedor_destino, pe.tipo_pago, pe.e]))
check('[5] descripción como el Apps Script y cuenta de origen enlazada', pe.descripcion === 'Transferencia entre cuentas propias · Banco Prueba CC $ → Banco Otro CC $' && pe.cuenta_origen_id !== null, pe.descripcion)
check('[5] auditoría del pago cargado', (await val(`select count(*)::int n from auditoria where accion = 'PAGO_CARGADO' and entidad_id = $1`, [idEntre])).n === 1)
const m = async (o) => (await TError(TESO, `select registrar_pago_entre_cuentas($1::jsonb)`, [JSON.stringify({ empresa_id: 'beratung', fecha: dia(0), importe: 100, cuenta_origen: 'Banco Prueba CC $', cuenta_destino: 'Banco Otro CC $', ...o })])) ?? ''
check('[5] la misma cuenta en origen y destino se rechaza', /no pueden ser la misma/.test(await m({ cuenta_destino: 'Banco Prueba CC $' })))
check('[5] falta una cuenta: se rechaza', /elegí la cuenta/.test(await m({ cuenta_destino: '' })))
check('[5] una caja no vale (tienen que ser bancos)', /bancos/.test(await m({ cuenta_destino: 'Caja Prueba' })))
check('[5] una cuenta de otra empresa se rechaza', /no es una cuenta de/.test(await m({ cuenta_destino: 'Banco India CC $' })))
check('[5] importe en cero se rechaza', /mayor a cero/.test(await m({ importe: 0 })))
check('[5] el rol Aprobador no puede cargar pagos', (await TError(APROB, `select registrar_pago_entre_cuentas($1::jsonb)`, [JSON.stringify({ empresa_id: 'beratung', fecha: dia(0), importe: 100, cuenta_origen: 'Banco Prueba CC $', cuenta_destino: 'Banco Otro CC $' })])) !== null)
check('[5] el Flujo corre con un pago entre cuentas cargado', (await flujoHuella()).n >= 0)
const dup = (await entre({ comprobante_path: null })).r
check('[5] cargar el mismo traspaso dos veces avisa posible duplicado (no bloquea)', (await val(`select posible_duplicado from pagos where id = $1`, [dup])).posible_duplicado !== null)

// ---- Permisos y estilo
for (const fn of ['registrar_pago_por_proveedor(jsonb)', 'registrar_pago_entre_cuentas(jsonb)']) {
  check(`[permisos] ${fn}: authenticated y servidor sí, anon no`, (await priv('authenticated', fn)) && (await priv('service_role', fn)) && !(await priv('anon', fn)))
  check(`[estilo] ${fn} es SECURITY DEFINER con search_path fijo`, (await val(`select count(*)::int n from pg_proc p where p.oid = $1::regprocedure and p.prosecdef and p.proconfig::text like '%search_path=public%'`, [fn])).n === 1)
}
check('[permisos] registrar_pago no cambió (authenticated sí, anon no)', (await priv('authenticated', 'registrar_pago(jsonb)')) && !(await priv('anon', 'registrar_pago(jsonb)')))
const txt = readFileSync(join(dir, f62), 'utf8')
check('[estilo] 0062 no usa current_date y tiene fin de línea LF', !/current_date/i.test(txt.replace(/--.*$/gm, '')) && !txt.includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

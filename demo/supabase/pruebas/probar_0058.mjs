// Pruebas de 0058: reglas de texto de los extractos al día con la planilla del controller y con el criterio del Apps Script.
//   [1] Las reglas globales quedan con los patrones, sentido, categoría y cuenta de la planilla (sin el patrón suelto GASTO, sin CUIT de
//       ninguna persona); lo que es solo de la app y las reglas aprendidas por empresa no se tocan; una regla ya cargada se actualiza, no se duplica.
//   [2] Palabra entera para los patrones de hasta 4 letras (IVA no se dispara con ACTIVA ni PRIVADA) y casos de PruebasReglas.js del Apps Script.
//   [3] Lo ya importado no cambia: Flujo, conciliación, asientos y categorías dan igual antes y después de aplicar.
//   [4] Extracto nuevo (importar_extracto): las reglas nuevas clasifican; el Flujo cuenta lo mismo que con el mismo extracto importado antes.
//   [5] Entre cuentas propias por el texto (compensación de saldos, de una cuenta tuya…) además del CUIT propio; el VEP/AFIP no.
//   [6] Categorías nuevas REMUNERACIONES y HONORARIOS: reclasificar a mano, regla propia, y una categoría inventada sigue rechazada.
//   + 0058 se corre dos veces con el mismo resultado, permisos, sin current_date. Datos ficticios; las fechas salen de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0058.mjs supabase/migrations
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
const f58 = migraciones.find((x) => x.startsWith('0058'))
check('existe la migración 0058', !!f58)
for (const f of migraciones) {
  if (f >= f58) break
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

// ---------------------------------------------------------------- Datos ficticios (estado de antes de 0058)
const hoy = (await val(`select hoy_ar()::text d`)).d
const hab = (await filas(`select d::date::text f from generate_series(hoy_ar() - 40, hoy_ar() - 1, interval '1 day') d where es_dia_habil(d::date) order by d`)).map((r) => r.f)
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('teso@prueba.com', 'Teso', 'TESORERIA', true)`)
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
const cuenta = async (nombre, clase = 'CC', madre = null) => (await val(
  `insert into cuentas_origen (empresa_id, nombre, banco, clase, cuit_banco, unidad_id, cuenta_madre_id, requiere_extracto)
   values ('beratung', $1, 'HIPOTECARIO', $2, '30999999991', $3, $4, true) returning id`, [nombre, clase, uBer, madre])).id
const cA = await cuenta('HIPOTECARIO CC A (antes de 0058)')
const cB = await cuenta('HIPOTECARIO CC B (después de 0058)')
const importar = async (cuentaId, hash, movs) => (await val(`select importar_extracto($1) r`, [{ cuenta_origen_id: cuentaId, usuario: 'teso@prueba.com', archivo: { nombre: hash, hash }, movimientos: movs }])).r
const movs = async (cuentaId) => filas(`select descripcion, categoria, estado, destino_xubio, componente, cuenta_contable, regla_id, contraparte_cuenta_id, propia_por_cuit from movimientos_bancarios where cuenta_origen_id = $1 order by descripcion`, [cuentaId])
const clasifica = async (cuentaId, desc, importe) => {
  const r = await val(`select r.id, r.orden, r.categoria from regla_para_movimiento($1, $2, $3) r`, [cuentaId, desc, importe])
  return { orden: r.id ? r.orden : null, categoria: r.id ? r.categoria : 'SIN_CLASIFICAR' }
}

// Casos de PruebasReglas.js (Apps Script), sin datos de personas: [descripción, importe, categoría esperada, regla que gana, categoría que no puede ser]
const CASOS = [
  ['Intereses Sobre Saldos Deudores · 000814 - Intereses · 907118 - INTERESES SOBRE SALDOS DEUDORES · Noviembre 2026 · Imputado', -71.33, 'GASTO_BANCARIO', 48],
  ['Intereses por descubierto excedido - Del 01/10/26 al 31/10/26', -913.22, 'GASTO_BANCARIO', 48],
  ['Cobro Interese por Sobregiro', -6.36, 'GASTO_BANCARIO', 48],
  ['IVA s/ intereses por sobregiro', -0.67, 'IMPUESTO', 40],
  ['N/D - COMISION PAGO A PROVEEDORES', -9100, 'GASTO_BANCARIO', 50],
  ['N/D - COMISION MANT PAQUETE', -80890, 'GASTO_BANCARIO', 50],
  ['N/D - COMISION MANTENIMIENTO DE CUENTA', -15197.58, 'GASTO_BANCARIO', 50],
  ['N/D - TRANSF ENV INMEDIATA COELSA | 20111111112 JUAN GASTON PEREZ', -610000, 'SIN_CLASIFICAR', null, 'GASTO_BANCARIO'],
  ['IMP S/DEB CT', -87452.14, 'IMPUESTO', 10],
  ['IMPUESTO. IMP.LEY25413 S/DE', -90010.64, 'IMPUESTO', 10],
  ['IMPUESTO. IMP.LEY 25413 S/CRE', -107668.64, 'IMPUESTO', 10],
  ['DBCR 25413 S/DB TASA GRAL', -4512.9, 'IMPUESTO', 10],
  ['DBCR 25413 S/CR TASA GRAL', -180516, 'IMPUESTO', 10],
  ['Transferencia De Cuenta Propia · 000907 - Transferencias · 917152 - TRANSFERENCIA DE CUENTA PROPIA · EMPRESA DE PRUEBA SA · Imputado', 70000, 'SIN_CLASIFICAR', null, 'GASTO_BANCARIO'],
  ['De una cuenta tuya - Macro', 25000, 'SIN_CLASIFICAR', null],
  ['N/D - TRANSF COMPENSACION SALDOS', -24301.31, 'SIN_CLASIFICAR', null, 'CHEQUE_PAGADO'],
  ['N/D - SUSCRIPCION A FONDOS COMUNES DE INVERSION', -26500000, 'FCI', 70],
  ['N/C - RESCATE DE FONDOS COMUNES DE INVERSION', 55000000, 'FCI', 70],
  ['Rescate', -3500000, 'FCI', 70],
  ['Proveedor - PROVEEDOR UNO', -423500, 'SIN_CLASIFICAR', null],
  ['AFIP-20111111112', -66041.63, 'SIN_CLASIFICAR', null, 'GASTO_BANCARIO'],
  ['PAGO IMP.AFIP', -1466703.08, 'SIN_CLASIFICAR', null, 'IMPUESTO'],
  ['ARCA Autónomos', -156541.75, 'SIN_CLASIFICAR', null, 'CHEQUE_PAGADO'],
  ['CH CAMARA06464', -330330, 'CHEQUE_PAGADO', 80],
  ['Pago de Cheque Emitido', -453145, 'CHEQUE_PAGADO', 80],
  // Los que hoy tienen regla 45 / 46 (el Apps Script los dejaba como "falla conocida" hasta tener las categorías)
  ['N/D - DB SUELDOS OB BH', -1500000, 'REMUNERACIONES', 45],
  ['DEB PAGO HONORARIOS', -5100000, 'HONORARIOS', 46],
  // Variantes del resto de las reglas nuevas
  ['PAGO DE SUELDOS ENERO', -800, 'REMUNERACIONES', 45],
  ['ACREDITACION HABERES', -900, 'REMUNERACIONES', 45],
  ['PAGO HONORARIOS PROFESIONALES', -700, 'HONORARIOS', 46],
  ['INTER.ADEL SOBRE CTA CTE', -50, 'GASTO_BANCARIO', 48],
  ['DEBITO EN CUENTA', -80, 'GASTO_BANCARIO', 51],
  ['SOL.RESC FCI MACRO', 100, 'FCI', 70],
  ['LIQ.SUSC CUOTAPARTES', -100, 'FCI', 70],
  ['GASTOS BANC VARIOS', -33, 'GASTO_BANCARIO', 50],
  ['GASTOS DE CUENTA', -34, 'GASTO_BANCARIO', 50],
]
const antes = []
for (const [d, imp] of CASOS) antes.push(await clasifica(cA, d, imp))
check('[0] antes de 0058 "GASTON" caía en gasto bancario (el caso real) y "DBCR 25413" no tenía regla', antes[7].categoria === 'GASTO_BANCARIO' && antes[11].categoria === 'SIN_CLASIFICAR' && antes[25].categoria === 'SIN_CLASIFICAR')
check('[0] antes de 0058 "ACTIVA PRIVADA" (débito) se tomaba como IVA', (await clasifica(cA, 'N/D - ACTIVA PRIVADA', -10)).categoria === 'IMPUESTO')

// Un extracto antes de 0058 (en la cuenta A) y los mismos movimientos, para después, en la cuenta B.
const EXTRACTO = (d) => [
  { fecha: d, descripcion: 'N/D - DB SUELDOS OB BH', importe: -1500000 },
  { fecha: d, descripcion: 'DEB PAGO HONORARIOS', importe: -5100000 },
  { fecha: d, descripcion: 'DBCR 25413 S/DB TASA GRAL', importe: -4512.9 },
  { fecha: d, descripcion: 'Intereses por descubierto excedido - Del 01/10/26 al 31/10/26', importe: -913.22 },
  { fecha: d, descripcion: 'DEBITO EN CUENTA', importe: -80 },
  { fecha: d, descripcion: 'N/D - TRANSF ENV INMEDIATA COELSA | 20111111112 JUAN GASTON PEREZ', importe: -610000 },
  { fecha: d, descripcion: 'N/D - ACTIVA PRIVADA', importe: -10 },
  { fecha: d, descripcion: 'N/D - TRANSF COMPENSACION SALDOS', importe: -24301.31 },
  { fecha: d, descripcion: 'De una cuenta tuya - Macro', importe: 25000 },
  { fecha: d, descripcion: 'N/D - IMP S/DEB LEY 25413', importe: -60 },
  { fecha: d, descripcion: 'N/D - COMISION MANTENIMIENTO CUENTA', importe: -300 },
  { fecha: d, descripcion: 'N/D - VEP AFIP TRANSF 30700000001', importe: -800 },
  { fecha: d, descripcion: 'N/D - SUSCRIPCION FCI ALFA', importe: -10000 },
].map((m, i) => ({ ...m, saldo: 100000000 - (i + 1) * 1000 }))
await importar(cA, 'H58-A', EXTRACTO(hab[0]))
const movsA0 = await movs(cA)

// Una regla ya cargada (a medias) y una aprendida por una empresa: la migración actualiza la primera y respeta la segunda.
await db.exec(`insert into reglas_extracto (organizacion_id, orden, patrones, sentido, categoria, cuenta_contable, destino_xubio, componente, nota)
  select o.id, 48, array['INTERESES POR DESCUBIERTO'], 'DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', 'COMPROBANTE', 'NETO', 'cargada antes, a medias' from organizaciones o where o.es_proveedor`)
await db.exec(`insert into reglas_extracto (organizacion_id, empresa_id, orden, patrones, sentido, categoria, cuenta_contable, destino_xubio, nota)
  select o.id, 'beratung', 5, array['PATRON APRENDIDO POR LA EMPRESA'], 'DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', 'NINGUNO', 'aprendida' from organizaciones o where o.es_proveedor`)
const orgs = (await val(`select count(*)::int n from organizaciones where es_proveedor`)).n
const SOLO_APP = [8, 9, 12, 55, 85, 86, 87]
const reglasApp = async () => JSON.stringify(await filas(`select orden, patrones, sentido, categoria, cuenta_contable, destino_xubio, componente, solo_clase, solo_banco, empresa_id from reglas_extracto where orden = any($1::int[]) order by organizacion_id, orden, coalesce(empresa_id, '')`, [SOLO_APP]))
const app0 = await reglasApp()
const aprend0 = JSON.stringify(await filas(`select orden, patrones, empresa_id, nota from reglas_extracto where empresa_id is not null order by orden`))

// ---------------------------------------------------------------- Fotos del Flujo, conciliación y asientos
const SQL_FLUJO = `select origen_tipo, naturaleza, importe::float i, concepto, fecha::text f, cuenta_origen_id from flujo_lineas_entre(null, null, null, false) order by 1, 2, 4, 5, 3`
const SQL_CONC = `select cuenta_origen_id, fecha::text f, estado, saldo_calculado::float sc, saldo_extracto::float se, diferencia::float d from conciliacion_bancaria order by 1, 2`
const SQL_ASIENTOS = `select count(*)::int n, (count(*) filter (where destino_xubio = 'ASIENTO' and asiento_id is null))::int pend_asiento, (count(*) filter (where destino_xubio = 'COMPROBANTE'))::int comp from movimientos_bancarios`
const flujo = async () => { await como('ctrl@prueba.com'); try { return JSON.stringify(await filas(SQL_FLUJO)) } finally { await servidor() } }
const foto = async () => ({ flujo: await flujo(), flujoS: JSON.stringify(await filas(SQL_FLUJO)), conc: JSON.stringify(await filas(SQL_CONC)), asientos: JSON.stringify(await val(SQL_ASIENTOS)) })
const totalFlujo = async (cuentaId) => (await val(`select coalesce(sum(importe), 0)::float s, count(*)::int n from flujo_lineas_entre(null, null, null, false) where origen_tipo = 'MOVIMIENTO' and cuenta_origen_id = $1`, [cuentaId]))
const F0 = await foto()
const tA0 = await totalFlujo(cA)
check('hay líneas del Flujo y filas de conciliación de la cuenta A para comparar', JSON.parse(F0.flujo).length >= 10 && tA0.n >= 10, JSON.stringify(tA0))
check('[0] antes de 0058 las reglas nuevas no existen (45, 46, 51) y la 48 está a medias', (await val(`select count(*)::int n from reglas_extracto where orden in (45, 46, 51)`)).n === 0 && (await val(`select count(*)::int n from reglas_extracto where orden = 48`)).n === orgs)

// ---------------------------------------------------------------- Aplicar 0058
try { await db.exec(sqlDe(f58)); check('0058 aplica', true) } catch (e) { check('0058 aplica', false, e.message); process.exit(1) }

// [1] Las reglas quedan como la planilla
const PLANILLA = {
  5: ['AMBOS', 'IMPUESTO', 'IMPUESTO DEB/CRED BANCARIO', ['DBCR S DB TASA GRAL']],
  10: ['AMBOS', 'IMPUESTO', 'IMPUESTO DEB/CRED BANCARIO', ['LEY 25413', '25.413', 'IMP. DEB', 'IMP DEB', 'IMP.DEB', 'IMP. CRED', 'IMP CRED', 'IMP.CRED', 'IMPUESTO DEB', 'IMPUESTO CRED', 'DEB/CRED', 'DB/CR', 'IDCB', 'LEY25413', 'IMP.LEY', 'IMP S/DEB', 'IMP S/CRED', 'DBCR 25413']],
  15: ['AMBOS', 'IMPUESTO', 'RETENCIÓN BANCARIA IIBB (SIRCREB)', ['IIBB TUCUMAN', 'IB TUCUMAN', 'PCIA TUCUMAN', 'FINAN-TUCUMAN', 'FINAN TUCUMAN', 'RENTAS TUCUMAN']],
  20: ['AMBOS', 'IMPUESTO', 'RETENCIÓN BANCARIA IIBB (SIRCREB)', ['SIRCREB', 'IIBB', 'INGRESOS BRUTOS', 'ING. BRUTOS', 'ING BRUTOS', 'RET. IB', 'RETENCION IB']],
  30: ['AMBOS', 'IMPUESTO', 'PERCEPCIÓN IVA DE PROVEEDORES', ['PERCEPCION IVA', 'PERC. IVA', 'PERC IVA', 'RG 2408', 'RG2408', 'PERCEP. IVA']],
  40: ['DEBITO', 'IMPUESTO', 'IVA COMPRAS', ['IVA', 'I.V.A', 'I V A']],
  45: ['DEBITO', 'REMUNERACIONES', 'SUELDOS A PAGAR', ['DB SUELDOS', 'PAGO REMUNERACIONES', 'PAGO DE SUELDOS', 'ACRED. HABERES', 'ACREDITACION HABERES', 'PAGO HABERES']],
  46: ['DEBITO', 'HONORARIOS', 'HONORARIOS PROFESIONALES INTERNOS', ['DEB PAGO HONORARIOS', 'PAGO HONORARIOS']],
  48: ['DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', ['INTERESES SOBRE SALDOS DEUDORES', 'INTERESES POR DESCUBIERTO', 'INTER.ADEL', 'INTERESE POR SOBREGIRO', 'INTERESES POR SOBREGIRO']],
  50: ['DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', ['COMISION', 'COM.', 'MANTENIMIENTO', 'MANT.', 'GASTOS BANC', 'GASTO BANC', 'GASTOS DE CUENTA', 'CARGO', 'SEGURO', 'CHEQUERA', 'PAQUETE', 'SERVICIO DE CUENTA', 'ABONO']],
  51: ['DEBITO', 'GASTO_BANCARIO', 'GASTOS BANCARIOS', ['DEBITO EN CUENTA']],
  60: ['AMBOS', 'FCI_RENDIMIENTO', 'Rendimientos FCI', ['RENDIMIENTO', 'RENTA FCI', 'INTERES FCI', 'UTILIDAD FCI']],
  70: ['AMBOS', 'FCI', 'Fondos Comun de Inversion Bancos', ['FCI', 'FONDO COMUN', 'FIMA', 'SUSCRIPCION', 'RESCATE', 'SUPER AHORRO', 'PIONEER', 'CUOTAPARTE', 'SOL.RESC', 'LIQ.SUSC', 'SOL RESC', 'LIQ SUSC']],
  80: ['DEBITO', 'CHEQUE_PAGADO', null, ['ECHEQ', 'E-CHEQ', 'CHEQUE', 'CH/', 'CH CAMARA', 'CH.CAMARA', 'CLEARING', 'CLEAR.', 'CAMARA', 'CANJE', 'CHQ']],
}
const globales = () => filas(`select orden, patrones, sentido, categoria, cuenta_contable, destino_xubio, componente, organizacion_id from reglas_extracto
  where empresa_id is null and cuenta_origen_id is null and solo_clase is null and solo_banco is null and orden = any($1::int[]) order by organizacion_id, orden`, [Object.keys(PLANILLA).map(Number)])
const g = await globales()
check('[1] cada orden de la planilla tiene una sola regla global por organización', Object.keys(PLANILLA).every((o) => g.filter((r) => String(r.orden) === o).length === orgs) && g.length === orgs * Object.keys(PLANILLA).length, String(g.length))
for (const [o, [sentido, cat, cta, pats]] of Object.entries(PLANILLA)) {
  const r = g.find((x) => String(x.orden) === o)
  check(`[1] regla ${o}: mismos patrones en el mismo orden, sentido ${sentido}, categoría ${cat}, cuenta ${cta ?? '(vacía)'}`,
    !!r && JSON.stringify(r.patrones) === JSON.stringify(pats) && r.sentido === sentido && r.categoria === cat && r.cuenta_contable === cta, JSON.stringify(r))
}
check('[1] el patrón suelto GASTO ya no está en ninguna regla', (await val(`select count(*)::int n from reglas_extracto where 'GASTO' = any(patrones)`)).n === 0)
check('[1] ninguna regla lleva un CUIT (11 dígitos seguidos) ni nada de la persona de la regla 46', (await val(`select count(*)::int n from reglas_extracto r, unnest(r.patrones) p where p ~ '[0-9]{2}-?[0-9]{8}-?[0-9]'`)).n === 0)
check('[1] los destinos de Xubio de 5, 10, 15, 20 siguen siendo asiento; 30, 40, 48, 50 y 51 comprobante; 45 y 46 ninguno', g.filter((r) => [5, 10, 15, 20, 60, 70].includes(r.orden)).every((r) => r.destino_xubio === 'ASIENTO')
  && g.filter((r) => [30, 40, 48, 50, 51].includes(r.orden)).every((r) => r.destino_xubio === 'COMPROBANTE') && g.filter((r) => [45, 46, 80].includes(r.orden)).every((r) => r.destino_xubio === 'NINGUNO'))
check('[1] la regla 48 que estaba a medias se actualizó, no se duplicó', (await val(`select count(*)::int n from reglas_extracto where orden = 48`)).n === orgs)
check('[1] las reglas solo de la app (8, 9, 12, 55, 85, 86, 87) no cambian', (await reglasApp()) === app0)
check('[1] la regla aprendida por una empresa (orden 5 con empresa) no cambia', JSON.stringify(await filas(`select orden, patrones, empresa_id, nota from reglas_extracto where empresa_id is not null order by orden`)) === aprend0)
const snapReglas = async () => JSON.stringify(await filas(`select organizacion_id, empresa_id, cuenta_origen_id, orden, patrones, sentido, categoria, cuenta_contable, destino_xubio, componente, nota, activa, solo_clase, solo_banco from reglas_extracto order by organizacion_id, orden, coalesce(empresa_id, ''), nota`))
const R1 = await snapReglas()
const n1 = (await val(`select count(*)::int n from reglas_extracto`)).n

// [2] El criterio de coincidencia y los casos del Apps Script
const pt = async (t, p) => (await val(`select patron_en_texto($1, $2) v`, [t, p])).v
check('[2] IVA es palabra entera: "IVA", "IVA 21%", "COM. IVA" sí; ACTIVA, PRIVADA, "NOMINATIVA" no', (await pt('IVA', 'IVA')) && (await pt('N/D - IVA 21%', 'IVA')) && (await pt('COM.IVA', 'IVA')) && !(await pt('ACTIVA', 'IVA')) && !(await pt('PRIVADA', 'IVA')) && !(await pt('NOMINATIVA', 'IVA')))
check('[2] FCI, FIMA, CHQ, IDCB (hasta 4 letras) también son palabra entera; "CHQ: 123" sí', (await pt('SUSCRIPCION FCI ALFA', 'FCI')) && !(await pt('ESFCIX', 'FCI')) && (await pt('CHQ: 123', 'CHQ')) && !(await pt('ACHQ', 'CHQ')) && (await pt('FIMA PREMIUM', 'FIMA')) && !(await pt('PIONEERFIMAX', 'FIMA')) && (await pt('IDCB 25413', 'IDCB')))
check('[2] los de más de 4 letras, con espacio, punto o número se buscan como pedazo de texto', (await pt('COMISIONES VARIAS', 'COMISION')) && (await pt('XX LEY25413 YY', 'LEY25413')) && (await pt('N/D COM.MANT', 'COM.')) && (await pt('RG 2408 X', 'RG 2408')) && (await pt('DEBITO EN CUENTA', 'DEBITO EN CUENTA')))
check('[2] sin tildes ni mayúsculas, como el Apps Script; un patrón vacío no coincide con nada', (await pt('Suscripción a fondos', 'SUSCRIPCION')) && (await pt('Ñandú iva', 'IVA')) && !(await pt('cualquier cosa', '')) && !(await pt('cualquier cosa', '   ')))
check('[2] "MP " (con el espacio, regla 87 de Mercado Pago, que va solo con el banco MP) sigue como pedazo de texto: igual que antes', (await pt('MP PAGO X', 'MP ')) && (await pt('IMP LEY', 'MP ')) && !(await pt('MPX', 'MP ')))
const despues = []
for (const [d, imp] of CASOS) despues.push(await clasifica(cA, d, imp))
CASOS.forEach(([d, , esperada, orden, noEs], i) => {
  const x = despues[i]
  check(`[2] caso del Apps Script: "${d.slice(0, 55)}" → ${esperada}${orden ? ' (regla ' + orden + ')' : ''}`,
    x.categoria === esperada && (orden ? x.orden === orden : x.orden === null) && (!noEs || x.categoria !== noEs), JSON.stringify(x))
})
check('[2] ACTIVA PRIVADA ya no se toma como IVA', (await clasifica(cA, 'N/D - ACTIVA PRIVADA', -10)).categoria === 'SIN_CLASIFICAR')
check('[2] un crédito "IVA" no cae en la 40 (solo débito) y un "SUELDOS" acreditado no es remuneración (solo débito)', (await clasifica(cA, 'IVA DEVOLUCION', 10)).orden !== 40 && (await clasifica(cA, 'N/D - DB SUELDOS OB BH', 1500000)).categoria !== 'REMUNERACIONES')
const cambian = CASOS.map(([d], i) => ({ d, de: antes[i].categoria, a: despues[i].categoria })).filter((x) => x.de !== x.a)
console.log(`INFO si se reclasificara lo ya importado, de los ${CASOS.length} tipos de movimiento de prueba cambiarían de categoría ${cambian.length}:`)
for (const x of cambian) console.log(`   ${x.de} → ${x.a} · ${x.d.slice(0, 60)}`)

// [3] Lo ya importado no cambia
const F1 = await foto()
check('[3] el Flujo (Controller y servidor) de lo ya importado da igual antes y después', F1.flujo === F0.flujo && F1.flujoS === F0.flujoS)
check('[3] la conciliación (Ok/F) da igual', F1.conc === F0.conc)
check('[3] los asientos y comprobantes pendientes dan igual', F1.asientos === F0.asientos)
check('[3] los movimientos ya importados conservan su categoría, estado y destino (no se reclasifica nada)', JSON.stringify(await movs(cA)) === JSON.stringify(movsA0))
check('[3] "SUELDOS" y "HONORARIOS" ya importados siguen sin clasificar hasta que Tesorería los reclasifique', movsA0.filter((m) => /SUELDOS|HONORARIOS/.test(m.descripcion)).every((m) => m.categoria === 'SIN_CLASIFICAR'))

// 0058 dos veces
try { await db.exec(sqlDe(f58)); check('0058 se puede correr dos veces', true) } catch (e) { check('0058 se puede correr dos veces', false, e.message) }
check('[1] la segunda corrida deja las reglas exactamente igual y sin duplicar', (await snapReglas()) === R1 && (await val(`select count(*)::int n from reglas_extracto`)).n === n1)
check('[1] la restricción de categorías no se duplica', (await val(`select count(*)::int n from pg_constraint where conrelid = 'movimientos_bancarios'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%REMUNERACIONES%'`)).n === 1
  && (await val(`select count(*)::int n from pg_constraint where conrelid = 'reglas_extracto'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%REMUNERACIONES%'`)).n === 1)

// [4] Extracto nuevo: las reglas nuevas clasifican y el Flujo cuenta lo mismo
const rB = await importar(cB, 'H58-B', EXTRACTO(hab[0]))
const mB = Object.fromEntries((await movs(cB)).map((m) => [m.descripcion, m]))
const mA = Object.fromEntries(movsA0.map((m) => [m.descripcion, m]))
const dd = (k) => mB[k]
check('[4] sueldos → REMUNERACIONES, sin asiento ni comprobante, pendiente', dd('N/D - DB SUELDOS OB BH').categoria === 'REMUNERACIONES' && dd('N/D - DB SUELDOS OB BH').destino_xubio === 'NINGUNO' && dd('N/D - DB SUELDOS OB BH').estado === 'PENDIENTE' && dd('N/D - DB SUELDOS OB BH').cuenta_contable === 'SUELDOS A PAGAR')
check('[4] honorarios → HONORARIOS, sin asiento ni comprobante', dd('DEB PAGO HONORARIOS').categoria === 'HONORARIOS' && dd('DEB PAGO HONORARIOS').destino_xubio === 'NINGUNO' && dd('DEB PAGO HONORARIOS').cuenta_contable === 'HONORARIOS PROFESIONALES INTERNOS')
check('[4] el impuesto de Macro (DBCR 25413) ya no queda a revisar: IMPUESTO al asiento', mA['DBCR 25413 S/DB TASA GRAL'].estado === 'A_REVISAR' && dd('DBCR 25413 S/DB TASA GRAL').categoria === 'IMPUESTO' && dd('DBCR 25413 S/DB TASA GRAL').destino_xubio === 'ASIENTO')
check('[4] los intereses por descubierto y "DEBITO EN CUENTA" son gasto bancario (neto del comprobante)', ['Intereses por descubierto excedido - Del 01/10/26 al 31/10/26', 'DEBITO EN CUENTA'].every((k) => mA[k].estado === 'A_REVISAR' && dd(k).categoria === 'GASTO_BANCARIO' && dd(k).componente === 'NETO'))
check('[4] la transferencia a una persona con GASTON ya no es gasto bancario', mA['N/D - TRANSF ENV INMEDIATA COELSA | 20111111112 JUAN GASTON PEREZ'].categoria === 'GASTO_BANCARIO' && dd('N/D - TRANSF ENV INMEDIATA COELSA | 20111111112 JUAN GASTON PEREZ').categoria === 'SIN_CLASIFICAR')
check('[4] ACTIVA PRIVADA ya no es IVA', mA['N/D - ACTIVA PRIVADA'].categoria === 'IMPUESTO' && dd('N/D - ACTIVA PRIVADA').categoria === 'SIN_CLASIFICAR')
check('[4] lo que ya andaba da igual (impuesto de siempre, comisión, FCI, VEP/AFIP)', ['N/D - IMP S/DEB LEY 25413', 'N/D - COMISION MANTENIMIENTO CUENTA', 'N/D - SUSCRIPCION FCI ALFA', 'N/D - VEP AFIP TRANSF 30700000001'].every((k) => mA[k].categoria === dd(k).categoria && mA[k].estado === dd(k).estado && mA[k].destino_xubio === dd(k).destino_xubio))
const tB = await totalFlujo(cB)
check('[4] el Flujo cuenta por la cuenta B lo mismo que por la A con el mismo extracto (total e importe de cada movimiento)', tB.s === tA0.s && tB.n === tA0.n, `${JSON.stringify(tA0)} / ${JSON.stringify(tB)}`)
const imp = async (c) => JSON.stringify((await filas(`select importe::float i from flujo_lineas_entre(null, null, null, false) where origen_tipo = 'MOVIMIENTO' and cuenta_origen_id = $1 order by 1`, [c])).map((r) => r.i))
check('[4] y línea por línea los mismos importes', (await imp(cA)) === (await imp(cB)))
check('[4] el resultado de importar informa a revisar menos que antes (solo quedan los que siguen sin regla)', rB.nuevos === 13 && rB.a_revisar <= 3, JSON.stringify(rB))

// [5] Entre cuentas propias por el texto
check('[5] la compensación de saldos y "de una cuenta tuya" se reconocen como entre cuentas propias (antes quedaban a revisar)',
  mA['N/D - TRANSF COMPENSACION SALDOS'].categoria === 'SIN_CLASIFICAR' && mA['De una cuenta tuya - Macro'].categoria === 'SIN_CLASIFICAR'
  && ['N/D - TRANSF COMPENSACION SALDOS', 'De una cuenta tuya - Macro'].every((k) => dd(k).categoria === 'TRANSFERENCIA_PROPIA' && dd(k).estado === 'PENDIENTE' && dd(k).destino_xubio === 'NINGUNO'),
  JSON.stringify([dd('N/D - TRANSF COMPENSACION SALDOS'), dd('De una cuenta tuya - Macro')]))
check('[5] el VEP/AFIP con la palabra TRANSF sigue sin ser propia', dd('N/D - VEP AFIP TRANSF 30700000001').categoria !== 'TRANSFERENCIA_PROPIA')
check('[5] el importar informa las cuentas propias', rB.cuentas_propias === 2, JSON.stringify(rB))
const hoyHab = hab[1]
const remu = await cuenta('REMUNERADA HIPOTECARIO', 'REMUNERADA', cB)
await importar(cB, 'H58-B2', [
  { fecha: hoyHab, descripcion: 'N/D - TRANSFERENCIA DE CUENTA PROPIA 000123', importe: -2000, saldo: 1 },
  { fecha: hoyHab, descripcion: 'N/C - RETIRO DE TU CUENTA REMUNERADA', importe: 3000, saldo: 2 },
  { fecha: hoyHab, descripcion: 'N/D - COMPENSACION DE IMPUESTOS AFIP', importe: -4000, saldo: 3 },
  { fecha: hoyHab, descripcion: 'N/D - TRANSF A CUENTA CUIT 30-71807718-0 INDIA ADV', importe: -5000, saldo: 4 },
])
const b2 = Object.fromEntries((await movs(cB)).map((m) => [m.descripcion, m]))
check('[5] "transferencia de cuenta propia" (Galicia) y "retiro de tu cuenta remunerada" también', b2['N/D - TRANSFERENCIA DE CUENTA PROPIA 000123'].categoria === 'TRANSFERENCIA_PROPIA' && b2['N/C - RETIRO DE TU CUENTA REMUNERADA'].categoria === 'TRANSFERENCIA_PROPIA')
check('[5] una "compensación" de AFIP no se toma como propia (la exclusión de impuestos vale también para el texto)', b2['N/D - COMPENSACION DE IMPUESTOS AFIP'].categoria !== 'TRANSFERENCIA_PROPIA')
check('[5] el reconocimiento por CUIT propio sigue andando', b2['N/D - TRANSF A CUENTA CUIT 30-71807718-0 INDIA ADV'].categoria === 'TRANSFERENCIA_PROPIA')
check('[5] la de texto común no se empareja sola con el fondo (como la de CUIT); la de la remunerada sí puede', b2['N/D - TRANSFERENCIA DE CUENTA PROPIA 000123'].propia_por_cuit === true && b2['N/C - RETIRO DE TU CUENTA REMUNERADA'].propia_por_cuit === false)

// Un pago cargado de sueldos y su débito del banco: el Flujo cuenta la plata una sola vez
await db.exec(`insert into pagos (empresa_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, gestion) values ('beratung', '${hab[2]}', 1234.5, 'TRANSFERENCIA', 'teso@prueba.com', 'ORDEN_PAGO', 'CARGADO', 'HOJA')`)
const cC = await cuenta('HIPOTECARIO CC C')
const antesC = JSON.stringify(await totalFlujo(cC))
await importar(cC, 'H58-C', [{ fecha: hab[2], descripcion: 'N/D - PAGO DE SUELDOS CON PAGO CARGADO', importe: -1234.5, saldo: 1 }])
const dC = (await movs(cC))[0]
const tC = await totalFlujo(cC)
console.log(`INFO sueldos con un pago cargado del mismo importe: categoría ${dC.categoria}, pago vinculado: ${(await val(`select pago_id is not null v from movimientos_bancarios where cuenta_origen_id = $1`, [cC])).v}; Flujo ${antesC} → ${JSON.stringify(tC)}`)
check('[4] un sueldo con un pago cargado cuenta una sola vez en el Flujo por esa cuenta (el débito)', dC.categoria === 'REMUNERACIONES' && tC.s === -1234.5 && tC.n === 1, JSON.stringify(tC))

// [6] Categorías nuevas
await como('teso@prueba.com')
const xid = (await val(`select id from movimientos_bancarios where cuenta_origen_id = $1 and descripcion = 'N/D - ACTIVA PRIVADA'`, [cB])).id
let e = await error(`select reclasificar_movimiento($1, 'HONORARIOS', 'HONORARIOS PROFESIONALES INTERNOS', 'ACTIVA PRIVADA')`, [xid])
check('[6] Tesorería puede reclasificar a mano a HONORARIOS (y enseñarle la regla)', e === null, e ?? '')
await servidor()
const mx = await val(`select categoria, destino_xubio, estado from movimientos_bancarios where id = $1`, [xid])
check('[6] queda HONORARIOS, pendiente y sin destino en Xubio', mx.categoria === 'HONORARIOS' && mx.destino_xubio === 'NINGUNO' && mx.estado === 'PENDIENTE', JSON.stringify(mx))
e = await error(`update movimientos_bancarios set categoria = 'INVENTADA' where id = $1`, [xid])
check('[6] una categoría inventada sigue rechazada (movimientos)', e !== null && /check/i.test(e), e ?? 'no falló')
e = await error(`insert into reglas_extracto (organizacion_id, orden, patrones, categoria) select id, 999, array['X'], 'INVENTADA' from organizaciones limit 1`)
check('[6] una categoría inventada sigue rechazada (reglas)', e !== null && /check/i.test(e), e ?? 'no falló')
check('[6] SIN_CLASIFICAR sigue sin poder ser categoría de una regla', (await error(`insert into reglas_extracto (organizacion_id, orden, patrones, categoria) select id, 999, array['X'], 'SIN_CLASIFICAR' from organizaciones limit 1`)) !== null)

// Permisos y estilo
await servidor()
const FN = ['patron_en_texto(text, text)', 'regla_para_movimiento(uuid, text, numeric)', 'reconocer_cuentas_propias_interna(text, uuid, date)']
check('[permisos] las tres funciones son solo del servidor (service_role sí; anon y authenticated no)', (await Promise.all(FN.map(async (f) => (await priv('service_role', f)) && !(await priv('anon', f)) && !(await priv('authenticated', f))))).every(Boolean))
check('[permisos] importar_extracto y reconocer_cuentas_propias siguen como estaban', !(await priv('authenticated', 'importar_extracto(jsonb)')) && (await priv('service_role', 'importar_extracto(jsonb)')) && (await priv('authenticated', 'reconocer_cuentas_propias(text, date)')) && !(await priv('anon', 'reconocer_cuentas_propias(text, date)')))
await comoAnon()
check('[permisos] anon no puede clasificar ni importar', (await error(`select regla_para_movimiento('${cA}', 'X', -1)`)) !== null && (await error(`select importar_extracto('{}'::jsonb)`)) !== null)
await como('teso@prueba.com')
check('[permisos] Tesorería no puede ejecutar el clasificador directamente (es del servidor)', (await error(`select patron_en_texto('A', 'A')`)) !== null)
await servidor()
check('[estilo] las funciones de 0058 son SECURITY DEFINER con search_path fijo (las que lo eran) y no usan current_date', (await val(`select count(*)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('regla_para_movimiento', 'reconocer_cuentas_propias_interna') and p.prosecdef and p.proconfig::text like '%search_path=public%'`)).n === 2
  && !/current_date/i.test(sqlDe(f58).replace(/--.*$/gm, '')))
check('[estilo] 0058 no deja ningún CUIT escrito', !/[0-9]{2}-?[0-9]{8}-?[0-9]/.test(sqlDe(f58)))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

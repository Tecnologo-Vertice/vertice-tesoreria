// Pruebas de 0063: bancos al día con el Apps Script, tanda 2.
//   [1] Aprender una regla valida con patron_en_texto (palabra entera hasta 4 letras); patron_en_texto con search_path fijo.
//   [2] Las reglas miran descripción + referencia y sacan "Chq: 0"; los llamadores de 3 parámetros siguen andando.
//   [3] Tolerancia de $1 al cruzar cheque debitado, pago y cobranza con el extracto (el exacto gana al aproximado).
//   [4] Freno de duplicados entre cuentas del mismo banco y empresa (solo con saldo; otro banco o sin saldo, entra).
//   [5] IVA por proporción (10,5 % y 21 %, misma fecha y referencia) al importar.
//   [6] Saldo intermedio: un saldo parcial del día solo se toma si cierra con la cadena; el próximo cierre real queda en OK.
//   [7] Producto del comprobante del banco por alícuota (apagado hasta configurarlo).
//   [8] FCI_Ajustes: cargar, anular, conciliacion_calculo (sin ajustes, igual; con ajuste, el tránsito se cuenta en la fecha del saldo).
//   + permisos, sin current_date, 0063 se corre dos veces. Datos ficticios; las fechas salen de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0063.mjs supabase/migrations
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
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p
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
const migraciones = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()
const f63 = migraciones.find((x) => x.startsWith('0063'))
check('existe la migración 0063', !!f63)
for (const f of migraciones) {
  if (f > f63) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) } catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
check('las migraciones hasta la 0063 aplican', true)
check('0063 se puede correr dos veces', (await error(`select 1`)) === null && await db.exec(sqlDe(f63)).then(() => true, () => false))
check('sin current_date en 0063', !/current_date/i.test(sqlDe(f63).replace(/--.*$/gm, '')))

// ---------------------------------------------------------------- Datos ficticios
const hoy = (await val(`select hoy_ar()::text d`)).d
const hab = (await filas(`select d::date::text f from generate_series(hoy_ar() - 40, hoy_ar() - 1, interval '1 day') d where es_dia_habil(d::date) order by d`)).map((r) => r.f)
const dia = (k) => hab[hab.length - 1 + k] // último hábil = 0, anteriores negativos
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('teso@prueba.com', 'Teso', 'TESORERIA', true)`)
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
await db.exec(`insert into cuentas_contables (empresa_id, nombre) values (null, 'Banco Prueba 0063')`)
const contable = (await val(`select id from cuentas_contables where nombre = 'Banco Prueba 0063'`)).id
const cuenta = async (nombre, banco, clase = 'CC', madre = null) => (await val(
  `insert into cuentas_origen (empresa_id, nombre, banco, clase, cuit_banco, cuenta_contable_id, unidad_id, cuenta_madre_id, digito_comprobante, requiere_extracto)
   values ('beratung', $1, $2, $3, '30999999991', $4, $5, $6, $7, true) returning id`, [nombre, banco, clase, contable, uBer, madre, banco === 'BANCOPRUEBA' ? 0 : null])).id
const importar = async (cuentaId, hash, movs, extra = {}) => (await val(`select importar_extracto($1) r`, [{ cuenta_origen_id: cuentaId, usuario: 'teso@prueba.com', archivo: { nombre: hash, hash }, movimientos: movs, ...extra }])).r
const clasifica = async (cuentaId, desc, importe, ref = null) => {
  const r = await val(`select r.id, r.orden, r.categoria from regla_para_movimiento($1, $2, $3, $4) r`, [cuentaId, desc, importe, ref])
  return r.id ? r.orden : null
}

// ---------------------------------------------------------------- [1] y [2] Reglas
const cH = await cuenta('HIPOTECARIO CC 0063', 'HIPOTECARIO')
check('[1] patron_en_texto tiene search_path fijo', (await val(`select coalesce(proconfig::text, '') c from pg_proc where proname = 'patron_en_texto'`)).c.includes('search_path'))
check('[2] "N/D DEBITO" sin referencia no tiene regla', (await clasifica(cH, 'N/D - DEBITO VARIOS', -100)) === null)
check('[2] con la referencia "Chq: 12345" es cheque pagado (regla 80), como en el Apps Script', (await clasifica(cH, 'N/D - DEBITO VARIOS', -100, 'Chq: 12345')) === 80)
check('[2] con "Chq: 0" (transferencia sin cheque) no es cheque', (await clasifica(cH, 'N/D - DEBITO VARIOS', -100, 'Chq: 0')) === null)
check('[2] "Chq: 000" tampoco', (await clasifica(cH, 'N/D - DEBITO VARIOS', -100, 'Chq:000')) === null)
check('[2] "Chq: 012" sí es un cheque (número real)', (await clasifica(cH, 'N/D - DEBITO VARIOS', -100, 'Chq: 012')) === 80)
check('[2] la llamada de 3 parámetros sigue andando', (await val(`select (regla_para_movimiento($1, 'COMISION MANTENIMIENTO', -5)).orden o`, [cH])).o === 50)
check('[2] el patrón de hasta 4 letras sigue siendo palabra entera sobre descripción + referencia', (await clasifica(cH, 'N/D - ACTIVA', -5, 'PRIVADA')) === null)

// Aprender: ya no vale por subcadena
const dA = dia(-12)
await importar(cH, 'r1', [{ fecha: dA, descripcion: 'N/D - ACTIVA PRIVADA', importe: -10, saldo: 990 }, { fecha: dA, descripcion: 'N/D - OTRO CARGO RARO', referencia: 'Chq: 9', importe: -20, saldo: 970 }])
const mA = (await val(`select id from movimientos_bancarios where cuenta_origen_id = $1 and descripcion like '%ACTIVA%'`, [cH])).id
const mB = (await val(`select id from movimientos_bancarios where cuenta_origen_id = $1 and descripcion like '%RARO%'`, [cH])).id
await como('teso@prueba.com')
check('[1] aprender "IVA" de "ACTIVA PRIVADA" se rechaza (no es palabra entera)', /no está en la descripción/.test((await error(`select reclasificar_movimiento($1, 'IMPUESTO', 'IVA COMPRAS', 'IVA')`, [mA])) ?? ''))
check('[1] aprender "ACTIVA PRIVADA" sí', (await error(`select reclasificar_movimiento($1, 'GASTO_BANCARIO', 'GASTOS BANCARIOS', 'ACTIVA PRIVADA')`, [mA])) === null)
check('[1] aprender un texto que solo está en la referencia ("CHQ") también vale', (await error(`select reclasificar_movimiento($1, 'CHEQUE_PAGADO', null, 'CHQ')`, [mB])) === null)
await servidor()

// ---------------------------------------------------------------- [3] Tolerancia de $1
const cT = await cuenta('HIPOTECARIO CC TOLERANCIA', 'HIPOTECARIO')
const mov = async (c, fecha, importe, desc = 'MOVIMIENTO PRUEBA') => (await val(
  `insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado)
   values ('beratung', $1, $2, $3, $4, md5(random()::text), 'SIN_CLASIFICAR', 'INFORMATIVO') returning id`, [c, fecha, desc, importe])).id
const cheque = async (c, numero, importe, fecha) => (await val(
  `insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, debitado_en, creado_por)
   values ('beratung', $1, 'ECHEQ', $2, 'Beneficiario Ficticio', $3, $4, $4, 'DEBITADO', $4, 'prueba') returning id`, [c, numero, importe, fecha])).id
const pago = async (importe, fecha, cuentaId = null) => (await val(
  `insert into pagos (empresa_id, fecha, importe, medio, cargado_por, cuenta_origen_id, proveedor_destino, estado)
   values ('beratung', $1, $2, 'TRANSFERENCIA', 'prueba', $3, 'Proveedor Ficticio SA', 'CARGADO') returning id`, [fecha, importe, cuentaId])).id
const cobro = async (importe, fecha) => (await val(
  `insert into cobros (empresa_id, fecha, importe, cliente) values ('beratung', $1, $2, 'Cliente Ficticio SA') returning id`, [fecha, importe])).id
const dT = dia(-8)
const ch1 = await cheque(cT, '00004001', 500, dT)
const mc1 = await mov(cT, dT, -500.4)
check('[3] cheque debitado de 500,00 contra un débito de 500,40: se vincula (tolerancia $1)', (await val(`select cheque_id from movimientos_bancarios where id = $1`, [mc1])).cheque_id === ch1)
const ch2 = await cheque(cT, '00004002', 700, dT)
const mc2 = await mov(cT, dT, -701.2)
check('[3] con 1,20 de diferencia no se vincula', (await val(`select cheque_id from movimientos_bancarios where id = $1`, [mc2])).cheque_id === null)
const pX = await pago(1000, dT, cT)
const pExacto = await pago(1000.7, dT, cT)
const mp1 = await mov(cT, dT, -1000.7)
check('[3] entre un pago aproximado y uno exacto, gana el exacto', (await val(`select pago_id from movimientos_bancarios where id = $1`, [mp1])).pago_id === pExacto)
const mp2 = await mov(cT, dT, -999.8)
check('[3] el otro débito (0,20 de diferencia) toma el pago de 1.000', (await val(`select pago_id from movimientos_bancarios where id = $1`, [mp2])).pago_id === pX)
const cb = await cobro(250, dT)
const mcb = await mov(cT, dT, 250.5, 'TRANSFERENCIA RECIBIDA')
check('[3] cobranza de 250,00 contra un crédito de 250,50: se vincula', (await val(`select cobro_id from movimientos_bancarios where id = $1`, [mcb])).cobro_id === cb)
const mcb2 = await mov(cT, dT, 252, 'TRANSFERENCIA RECIBIDA 2')
check('[3] un crédito con más de $1 de diferencia no toma ninguna cobranza', (await val(`select cobro_id from movimientos_bancarios where id = $1`, [mcb2])).cobro_id === null)

// ---------------------------------------------------------------- [4] Freno de duplicados entre cuentas del mismo banco
const cBrCC = await cuenta('BRUBANK CC 0063', 'BRUBANK')
const cBrRem = await cuenta('BRUBANK REMUNERADA 0063', 'BRUBANK', 'REMUNERADA', cBrCC)
const cOtroBanco = await cuenta('GALICIA CC 0063', 'GALICIA')
const dD = dia(-7)
const unico = (ref) => ({ fecha: dD, descripcion: 'Transferencia recibida ficticia', referencia: ref, importe: 5000, saldo: 105000 })
const r1 = await importar(cBrCC, 'd1', [unico('REF-1')])
check('[4] la primera carga entra', r1.nuevos === 1 && r1.en_otra_cuenta === 0, JSON.stringify(r1))
const r2 = await importar(cBrRem, 'd2', [unico('REF-1')])
check('[4] el mismo movimiento (con saldo) en otra cuenta del mismo banco no entra y se avisa', r2.nuevos === 0 && r2.en_otra_cuenta === 1, JSON.stringify(r2))
const r3 = await importar(cBrRem, 'd3', [unico('REF-2')])
check('[4] con otra referencia sí entra', r3.nuevos === 1 && r3.en_otra_cuenta === 0, JSON.stringify(r3))
const r4 = await importar(cOtroBanco, 'd4', [unico('REF-1')])
check('[4] en una cuenta de otro banco entra', r4.nuevos === 1, JSON.stringify(r4))
const sinSaldo = { fecha: dD, descripcion: 'Gasto ficticio sin saldo', referencia: null, importe: -40 }
await importar(cBrCC, 'd5', [sinSaldo])
const r5 = await importar(cBrRem, 'd6', [sinSaldo])
check('[4] sin saldo no se frena (dos cuentas pueden tener el mismo gasto)', r5.nuevos === 1 && r5.en_otra_cuenta === 0, JSON.stringify(r5))
check('[4] queda en la auditoría', (await val(`select count(*)::int n from auditoria where accion = 'IMPORTAR_EXTRACTO' and detalle like '%ya estaban en otra cuenta del mismo banco%'`)).n === 1)

// ---------------------------------------------------------------- [5] IVA por proporción
const cIva = await cuenta('BRUBANK CC IVA 0063', 'BRUBANK')
const dI = dia(-6), dI2 = dia(-5)
const rI = await importar(cIva, 'i1', [
  { fecha: dI, descripcion: 'Débito en cuenta', referencia: 'RA', importe: -1000, saldo: 99000 },
  { fecha: dI, descripcion: 'Débito en cuenta', referencia: 'RA', importe: -105, saldo: 98895 },
  { fecha: dI, descripcion: 'Débito en cuenta', referencia: 'RB', importe: -2000, saldo: 96895 },
  { fecha: dI, descripcion: 'Débito en cuenta', referencia: 'RB', importe: -420.01, saldo: 96474.99 },
  { fecha: dI2, descripcion: 'Débito en cuenta', referencia: 'RC', importe: -1000, saldo: 95474.99 },
  { fecha: dI2, descripcion: 'Débito en cuenta', referencia: 'RC', importe: -150, saldo: 95324.99 },
  { fecha: dI2, descripcion: 'Débito en cuenta', referencia: 'RD', importe: -500, saldo: 94824.99 },
  { fecha: dI2, descripcion: 'Débito en cuenta', referencia: 'RE', importe: -52.5, saldo: 94772.49 },
])
check('[5] se separan 2 IVA', rI.iva_por_proporcion === 2, JSON.stringify(rI))
const cat = async (ref, imp) => val(`select categoria, componente, destino_xubio, cuenta_contable from movimientos_bancarios where cuenta_origen_id = $1 and referencia = $2 and importe = $3`, [cIva, ref, imp])
check('[5] 105 de 1.000 (10,5 %) es IVA: IMPUESTO / componente IVA / va al comprobante', JSON.stringify(await cat('RA', -105)) === JSON.stringify({ categoria: 'IMPUESTO', componente: 'IVA', destino_xubio: 'COMPROBANTE', cuenta_contable: 'IVA COMPRAS' }), JSON.stringify(await cat('RA', -105)))
check('[5] el grande queda como gasto bancario', (await cat('RA', -1000)).categoria === 'GASTO_BANCARIO')
check('[5] 420,01 de 2.000 (21 % con 1 centavo, dentro de $0,02) es IVA', (await cat('RB', -420.01)).categoria === 'IMPUESTO')
check('[5] 150 de 1.000 (15 %) no es IVA', (await cat('RC', -150)).categoria === 'GASTO_BANCARIO')
check('[5] referencias distintas (500 y 52,5) no se juntan', (await cat('RD', -500)).categoria === 'GASTO_BANCARIO' && (await cat('RE', -52.5)).categoria === 'GASTO_BANCARIO')

// ---------------------------------------------------------------- [6] Saldo intermedio
const cCh = await cuenta('CHUBUT CC 0063', 'CHUBUT')
const d1 = dia(-4), d2 = dia(-3), d3 = dia(-2), d4 = dia(-1)
// Día 1: todos con saldo (cierre 10.000). Día 2: saldo solo en el primero y NO coincide (intermedio). Día 3: cierre completo coherente.
await importar(cCh, 's1', [{ fecha: d1, descripcion: 'Deposito ficticio', referencia: 'A1', importe: 10000, saldo: 10000 }])
const rS = await importar(cCh, 's2', [
  { fecha: d2, descripcion: 'Cheque ficticio', referencia: 'B1', importe: -9000, saldo: 777 },   // intermedio: no es el cierre
  { fecha: d2, descripcion: 'Deposito B2', referencia: 'B2', importe: 500 },
  { fecha: d2, descripcion: 'Deposito B3', referencia: 'B3', importe: 300 },
])
check('[6] el saldo parcial que no cierra no se toma y se informa el día', JSON.stringify(rS.saldos_intermedios) === JSON.stringify([d2]), JSON.stringify(rS))
check('[6] no queda saldo guardado de ese día', (await val(`select count(*)::int n from saldos_bancarios where cuenta_origen_id = $1 and fecha = $2`, [cCh, d2])).n === 0)
await importar(cCh, 's3', [{ fecha: d3, descripcion: 'Deposito C1', referencia: 'C1', importe: 200, saldo: 2000 }])
let est = await val(`select estado, saldo_anterior::text sa, creditos::text cr, debitos::text de from conciliacion_calculo() where cuenta_origen_id = $1 and fecha = $2`, [cCh, d3])
check('[6] el cierre real del día siguiente valida la cadena (10.000 − 9.000 + 500 + 300 + 200 = 2.000): OK', est?.estado === 'OK', JSON.stringify(est))
// Día con saldo parcial que SÍ coincide con la cadena: se toma
const rS2 = await importar(cCh, 's4', [
  { fecha: d4, descripcion: 'Deposito D1', referencia: 'D1', importe: 100 },
  { fecha: d4, descripcion: 'Deposito D2', referencia: 'D2', importe: 50, saldo: 2150 },
])
check('[6] un saldo parcial que coincide con la cadena (2.000 + 100 + 50 = 2.150) se toma', (rS2.saldos_intermedios ?? []).length === 0 && (await val(`select saldo::text s from saldos_bancarios where cuenta_origen_id = $1 and fecha = $2`, [cCh, d4])).s === '2150.00', JSON.stringify(rS2))
// Un banco que informa todos los saldos no cambia
const cOk = await cuenta('HIPOTECARIO CC SALDOS 0063', 'HIPOTECARIO')
await importar(cOk, 's5', [{ fecha: d1, descripcion: 'Uno', referencia: 'X1', importe: 100, saldo: 100 }, { fecha: d1, descripcion: 'Dos', referencia: 'X2', importe: 50, saldo: 150 }])
check('[6] con todos los saldos informados se toma el último del día, como siempre', (await val(`select saldo::text s from saldos_bancarios where cuenta_origen_id = $1 and fecha = $2`, [cOk, d1])).s === '150.00')

// ---------------------------------------------------------------- [7] Producto del comprobante por alícuota
const cF = await cuenta('BANCO PRUEBA CA-0063', 'BANCOPRUEBA', 'CA')
const dF1 = dia(-10), dF2 = dia(-9), dF3 = dia(-11)
await importar(cF, 'f1', [{ fecha: dF1, descripcion: 'COMISION MANTENIMIENTO', importe: -100, saldo: 900 }, { fecha: dF1, descripcion: 'I.V.A. BASE', importe: -21, saldo: 879 }])
await importar(cF, 'f2', [{ fecha: dF2, descripcion: 'COMISION MANTENIMIENTO', importe: -100, saldo: 779 }, { fecha: dF2, descripcion: 'I.V.A. BASE', importe: -10.5, saldo: 768.5 }])
await como('teso@prueba.com')
const fa = (await val(`select generar_comprobante_gastos($1, $2) id`, [cF, dF1])).id
const fb = (await val(`select generar_comprobante_gastos($1, $2) id`, [cF, dF2])).id
const prod = (id) => val(`select codigo_producto p from facturas where id = $1`, [id]).then((r) => r.p)
check('[7] sin configurar, ninguno trae código de producto (queda el de siempre)', (await prod(fa)) === null && (await prod(fb)) === null)
check('[7] Tesorería no puede definir el producto', /rol/.test((await error(`select definir_producto_comprobante_banco('10,5', 'GASTOS_BANCARIOS_AL_10,5')`)) ?? ''))
await como('ctrl@prueba.com')
check('[7] una alícuota inventada se rechaza', (await error(`select definir_producto_comprobante_banco('15', 'X')`)) !== null)
check('[7] el controller define el producto del 10,5 %', (await error(`select definir_producto_comprobante_banco('10,5', 'GASTOS_BANCARIOS_AL_10,5')`)) === null)
await como('teso@prueba.com')
await val(`select generar_comprobante_gastos($1, $2)`, [cF, dF1])
await val(`select generar_comprobante_gastos($1, $2)`, [cF, dF2])
check('[7] el de 10,5 % lleva el producto configurado', (await prod(fb)) === 'GASTOS_BANCARIOS_AL_10,5', await prod(fb))
check('[7] el de 21 % sigue sin código (producto de siempre)', (await prod(fa)) === null)
await servidor()

// ---------------------------------------------------------------- [8] FCI_Ajustes
const cMadre = await cuenta('MACRO CC 0063', 'MACRO')
const cFondo = await cuenta('MACRO FCI 0063', 'MACRO', 'FCI', cMadre)
const dS = dia(-14), dSus = dia(-13), dBanco = dia(-12)
await db.query(`insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, cargado_por) values ($1, $2, 'beratung', 1000, 'TENENCIA', 'prueba')`, [cFondo, dS])
const base = await filas(`select fecha::text f, estado, diferencia::text d from conciliacion_calculo() where cuenta_origen_id = $1 order by fecha`, [cFondo])
// El fondo ya muestra la suscripción de 500 el día dSus; el banco la debita recién el día dBanco.
await db.query(`insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, cargado_por) values ($1, $2, 'beratung', 1500, 'TENENCIA', 'prueba')`, [cFondo, dSus])
await importar(cMadre, 'm1', [{ fecha: dBanco, descripcion: 'N/D - SUSCRIPCION A FONDOS COMUNES', importe: -500, saldo: 9500 }])
await db.query(`insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, cargado_por) values ($1, $2, 'beratung', 1500, 'TENENCIA', 'prueba')`, [cFondo, dBanco])
const sin = async (f) => val(`select estado, diferencia::text d, creditos::text c from conciliacion_calculo() where cuenta_origen_id = $1 and fecha = $2`, [cFondo, f])
const antes1 = await sin(dSus)
check('[8] sin ajuste: el día del saldo el fondo "rinde" 500 que no explica ningún movimiento', antes1?.d === '500.00', JSON.stringify(antes1))
await como('ctrl@prueba.com')
check('[8] un ajuste en una cuenta que no es fondo se rechaza', (await error(`select cargar_fci_ajuste($1, $2, $3, 'SUSCRIPCION', 500)`, [cMadre, dSus, dBanco])) !== null)
check('[8] fechas iguales se rechazan', (await error(`select cargar_fci_ajuste($1, $2, $2, 'SUSCRIPCION', 500)`, [cFondo, dSus])) !== null)
check('[8] importe cero se rechaza', (await error(`select cargar_fci_ajuste($1, $2, $3, 'SUSCRIPCION', 0)`, [cFondo, dSus, dBanco])) !== null)
const aj = (await val(`select cargar_fci_ajuste($1, $2, $3, 'SUSCRIPCION', 500, 'Partida en tránsito de prueba') id`, [cFondo, dSus, dBanco])).id
await servidor()
const desp1 = await sin(dSus)
check('[8] con el ajuste, el día del saldo la suscripción de 500 se cuenta y la diferencia es 0', desp1?.d === '0.00' && desp1?.c === '500.00', JSON.stringify(desp1))
const desp2 = await sin(dBanco)
check('[8] el día del banco no se cuenta dos veces: diferencia 0', desp2?.d === '0.00', JSON.stringify(desp2))
await como('ctrl@prueba.com')
await db.query(`select anular_fci_ajuste($1)`, [aj])
await servidor()
check('[8] anulado el ajuste, vuelve a dar como antes', (await sin(dSus))?.d === '500.00')
check('[8] Tesorería ve los ajustes de su empresa; un anónimo no ejecuta nada', await priv('authenticated', 'cargar_fci_ajuste(uuid, date, date, text, numeric, text)') && !(await priv('anon', 'cargar_fci_ajuste(uuid, date, date, text, numeric, text)')))

// ---------------------------------------------------------------- Permisos
check('permisos: texto_para_regla y patron_en_texto solo para el servidor', !(await priv('authenticated', 'texto_para_regla(text, text)')) && await priv('service_role', 'texto_para_regla(text, text)') && !(await priv('anon', 'patron_en_texto(text, text)')))
check('permisos: regla_para_movimiento (4 parámetros) solo servidor', !(await priv('authenticated', 'regla_para_movimiento(uuid, text, numeric, text)')) && await priv('service_role', 'regla_para_movimiento(uuid, text, numeric, text)'))
check('permisos: importar_extracto solo servidor', !(await priv('authenticated', 'importar_extracto(jsonb)')) && await priv('service_role', 'importar_extracto(jsonb)'))
check('permisos: conciliar_movimientos solo servidor; reclasificar_movimiento, no anónimos', !(await priv('authenticated', 'conciliar_movimientos(text)')) && !(await priv('anon', 'conciliar_movimientos(text)')) && !(await priv('anon', 'reclasificar_movimiento(uuid, text, text, text, text)')))
check('permisos: definir_producto_comprobante_banco, no anónimo', !(await priv('anon', 'definir_producto_comprobante_banco(text, text, boolean)')))

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

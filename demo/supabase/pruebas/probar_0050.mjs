// Pruebas de 0050: control ±1 % de la planilla GASTOS (vista) y alertas del Flujo (VBI+ verificarAlertasFlujo).
//   [1] cargar_gastos_mes guarda el importe de la factura con la que cruzó y la vista dice qué cuadra (±1 % o $1) y qué no.
//   [2] Permisos: Tesorería y Dirección no cargan la planilla (0048); anon no ejecuta nada de lo nuevo.
//   [3] alertas_flujo: control en F de los últimos 10 días hábiles, falta de extracto y extracto atrasado (con sus bordes);
//       no avisa de cuentas abandonadas, con saldo manual o que no piden extracto. Cada persona ve solo sus empresas.
//   [4] alertas_flujo_avisos y procesos_log: solo el servidor; ALERTAS_FLUJO es un proceso válido. 0050 se aplica dos veces.
// Datos ficticios. Las fechas salen siempre de hoy_ar() y de los días hábiles (dia_habil_anterior), nunca de current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0050.mjs supabase/migrations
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
const ROL = /Tu rol \(/
const como = async (email) => {
  await db.exec(`reset role`)
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })])
  if (email) await db.exec(`set role authenticated`)
}
const comoAnon = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`); await db.exec(`set role anon`) }
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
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
for (const f of migraciones) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
const f50 = migraciones.find((x) => x.startsWith('0050'))
check('migraciones aplican (con 0050)', !!f50)
try { await db.exec(sqlDe(f50)); check('0050 se puede correr dos veces', true) } catch (e) { check('0050 se puede correr dos veces', false, e.message) }

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const habilesAtras = async (n) => {
  let d = hoy
  for (let i = 0; i < n; i++) d = (await val(`select dia_habil_anterior($1::date)::text d`, [d])).d
  return d
}
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('adm@prueba.com', 'Adm', 'ADMINISTRACION', true),
    ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('admin@prueba.com', 'Admin', 'ADMIN', true),
    ('dir@prueba.com', 'Dirección', 'DIRECCION', true), ('solober@prueba.com', 'Solo Ber', 'CONTROLLER', false);
  insert into usuarios_empresas (email, empresa_id) values ('solober@prueba.com', 'beratung');
`)
const org = (await val(`select organizacion_id o from empresas where id = 'india'`)).o

// ================================================================ [1] Planilla GASTOS: el control ±1 %
const uDax = (await val(`select id from unidades where empresa_id = 'beratung' and nombre = 'Dax Salud'`)).id
const prov = async (cuit, nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuit, nombre])).id
const factura = async (proveedor, total, numero, vence) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable, unidad_id)
   values ('beratung', $1, 'Factura A', 'A', 1, $2, $3, $4, $5, $5, 'PARA_PAGAR', 0, 'HONORARIOS PROFESIONALES', $6) returning id`,
  [proveedor, numero, dia(-5), vence, total, uDax])).id
const pAlfa = await prov('20100000001', 'ALFA SERVICIOS')
const pBravo = await prov('20100000002', 'BRAVO CONSULTORES')
const pCharly = await prov('20100000003', 'CHARLY ASOCIADOS')
const pDelta = await prov('20100000004', 'DELTA INFORMATICA')
const pEco = await prov('20100000005', 'ECO LOGISTICA')
const pFoxtrot = await prov('20100000006', 'FOXTROT MEDICA')
await factura(pAlfa, 10000, 601, dia(20))      // borde: la planilla dice 10.100 = exactamente 1 %
await factura(pBravo, 10000, 602, dia(21))     // un centavo más del 1 %
await factura(pCharly, 20000, 603, dia(22))    // 0,75 %, cruza por proveedor e importe
await factura(pDelta, 10000, 604, dia(23))     // cruza por número pero el importe se pasa (20 %)
await factura(pEco, 500, 605, dia(24))         // importe chico: vale la tolerancia de $1 (1,00 sobre 500 es 0,2 %)
await factura(pFoxtrot, 10000, 606, dia(25))   // control igual y el importe se pierde después (carga vieja)
const mes = await val(`select extract(month from $1::date)::int m, extract(year from $1::date)::int a`, [hoy])
const lineas = [
  { hoja: 'COLAB', nombre: 'ALFA SERVICIOS', factura: '00001-00000601', importe: 10100, fecha: dia(10), fila: 'Honorarios profesionales' },
  { hoja: 'COLAB', nombre: 'BRAVO CONSULTORES', factura: '00001-00000602', importe: 10100.01, fecha: dia(10), fila: 'Honorarios profesionales' },
  { hoja: 'COLAB', nombre: 'CHARLY ASOCIADOS', factura: '', importe: 20150, fecha: dia(11), fila: 'Honorarios profesionales' },
  { hoja: 'COLAB', nombre: 'DELTA INFORMATICA', factura: '00001-00000604', importe: 12000, fecha: dia(12), fila: 'Insumos' },
  { hoja: 'COLAB', nombre: 'ECO LOGISTICA', factura: '', importe: 501, fecha: dia(12), fila: 'Insumos' },
  { hoja: 'COLAB', nombre: 'FOXTROT MEDICA', factura: '00001-00000606', importe: 10000, fecha: dia(13), fila: 'Insumos' },
  { hoja: 'HONOR', nombre: 'SIN FACTURA SRL', factura: '', importe: 3000, fecha: dia(14), fila: 'Insumos' },       // pendiente de factura
  { hoja: 'HONOR', nombre: 'VENCIDO SRL', factura: '', importe: 4000, fecha: dia(-3), fila: 'Insumos' },           // vencido: se toma como pagado
]
const cargar = () => db.query(`select cargar_gastos_mes($1, $2, $3, 'GASTOS.xlsx', $4) r`, [uDax, mes.a, mes.m, JSON.stringify(lineas)])
await como('ctrl@prueba.com')
const res = (await cargar()).rows[0].r
await servidor()
check('[1] la carga cruzó 6 con factura, 1 pendiente y 1 salteada', res.con_factura === 6 && res.pendientes === 1 && res.salteadas === 1, JSON.stringify(res))
const vista = async (nombre) => (await val(`select * from gastos_mes_control_vista where nombre = $1`, [nombre]))
const alfa = await vista('ALFA SERVICIOS'), bravo = await vista('BRAVO CONSULTORES'), charly = await vista('CHARLY ASOCIADOS')
const delta = await vista('DELTA INFORMATICA'), eco = await vista('ECO LOGISTICA')
check('[1] guarda el importe de la factura con que cruzó', Number(alfa.importe_factura) === 10000 && Number(charly.importe_factura) === 20000, JSON.stringify([alfa.importe_factura, charly.importe_factura]))
check('[1] borde exacto: 10.100 contra 10.000 (1 %) cuadra', alfa.estado === 'CUADRA' && alfa.cuadra === true && Number(alfa.diferencia) === 100 && Number(alfa.diferencia_pct) === 1, JSON.stringify(alfa))
check('[1] borde: 10.100,01 contra 10.000 ya no cuadra', bravo.estado === 'DIFERENCIA' && bravo.cuadra === false && Number(bravo.diferencia) === 100.01, JSON.stringify(bravo))
check('[1] 0,75 % cuadra', charly.estado === 'CUADRA' && Number(charly.diferencia_pct) === 0.75, JSON.stringify(charly))
check('[1] cruzó por número pero el importe se pasa (20 %): DIFERENCIA', delta.estado === 'DIFERENCIA' && Number(delta.diferencia_pct) === 20, JSON.stringify(delta))
check('[1] importe chico: vale el $1 de tolerancia', eco.estado === 'CUADRA' && Number(eco.diferencia) === 1, JSON.stringify(eco))
check('[1] muestra número y proveedor de la factura', alfa.factura_numero === '1-601' && alfa.factura_proveedor === 'ALFA SERVICIOS', JSON.stringify([alfa.factura_numero, alfa.factura_proveedor]))
const sinF = await vista('SIN FACTURA SRL'), venc = await vista('VENCIDO SRL')
check('[1] sin factura: SIN_FACTURA (queda pendiente en el Flujo), sin diferencia', sinF.estado === 'SIN_FACTURA' && sinF.diferencia === null && sinF.cuadra === null, JSON.stringify(sinF))
check('[1] vencido sin factura: SALTEADA', venc.estado === 'SALTEADA', JSON.stringify(venc))
await db.query(`update gastos_mes set importe_factura = null where nombre = 'FOXTROT MEDICA'`)
check('[1] carga anterior a 0050 (sin importe de factura): SIN_DATO, ni cuadra ni diferencia', (await vista('FOXTROT MEDICA')).estado === 'SIN_DATO')
check('[1] el control de filas y meses sigue anotándose', Number((await val(`select count(*)::int n from gastos_mes_control where unidad_id = $1`, [uDax])).n) > 0)
const aud = await val(`select count(*)::int n from auditoria where accion = 'GASTOS_MES'`)
check('[1] la carga queda en la auditoría', aud.n >= 1, JSON.stringify(aud))
// Recargar reemplaza la carga anterior (editar = volver a cargar con los cambios)
await como('adm@prueba.com')
await db.query(`select cargar_gastos_mes($1, $2, $3, 'GASTOS.xlsx', $4)`, [uDax, mes.a, mes.m, JSON.stringify(lineas.map((l) => (l.nombre === 'DELTA INFORMATICA' ? { ...l, importe: 10000 } : l)))])
await servidor()
check('[1] editar el renglón y recargar: pasa a cuadrar', (await vista('DELTA INFORMATICA')).estado === 'CUADRA' && Number((await val(`select count(*)::int n from gastos_mes where unidad_id = $1`, [uDax])).n) === 8)

// ---------------------------------------------------------------- [2] Permisos
for (const email of ['teso@prueba.com', 'dir@prueba.com']) {
  await como(email)
  check(`[2] ${email.split('@')[0]} no carga la planilla`, ROL.test(await error(`select cargar_gastos_mes($1, $2, $3, 'x', '[]'::jsonb)`, [uDax, mes.a, mes.m]) ?? ''))
  check(`[2] ${email.split('@')[0]} sí ve el control de la planilla`, Number((await val(`select count(*)::int n from gastos_mes_control_vista`)).n) === 8)
}
await como('admin@prueba.com')
check('[2] Admin carga la planilla', (await error(`select cargar_gastos_mes($1, $2, $3, 'x', '[]'::jsonb)`, [uDax, mes.a, mes.m])) === null)
await como('solober@prueba.com')
check('[2] quien ve solo Beratung la carga (la unidad es de Beratung)', (await error(`select cargar_gastos_mes($1, $2, $3, 'x', '[]'::jsonb)`, [uDax, mes.a, mes.m])) === null)
await como('adm@prueba.com')
await db.query(`select cargar_gastos_mes($1, $2, $3, 'GASTOS.xlsx', $4)`, [uDax, mes.a, mes.m, JSON.stringify(lineas)])
await comoAnon()
check('[2] anon no ve la vista del control', /permission denied/i.test(await error(`select * from gastos_mes_control_vista`) ?? ''))
check('[2] anon no ejecuta cargar_gastos_mes', /permission denied/i.test(await error(`select cargar_gastos_mes(null, 2026, 11, 'x', '[]'::jsonb)`) ?? ''))
check('[2] anon no ejecuta alertas_flujo', /permission denied/i.test(await error(`select * from alertas_flujo(null)`) ?? ''))
await servidor()

// ================================================================ [3] Alertas del Flujo
const h = {}
for (const n of [1, 2, 3, 4, 5, 6, 12, 13]) h[n] = await habilesAtras(n)
const unidadIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const cuenta = async (nombre, extra = {}) => (await val(
  `insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto, activa) values ($1, $2, 'BANCOPRUEBA', 'CC', $3, $4, true) returning id`,
  [extra.empresa ?? 'india', nombre, extra.unidad ?? unidadIndia, extra.requiere ?? true])).id
const saldo = (cta, fecha, monto, origen = 'EXTRACTO', empresa = 'india') =>
  db.query(`insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, cargado_por) values ($1, $2, $3, $4, $5, 'prueba')`, [cta, fecha, empresa, monto, origen])
const cA = await cuenta('CUENTA ATRASADA 5')      // último extracto hace 5 días hábiles
const cB = await cuenta('CUENTA AL DIA')          // hace 1 día hábil
const cL = await cuenta('CUENTA EN EL LIMITE')    // hace exactamente 2 días hábiles: todavía no avisa
const cC = await cuenta('CUENTA ATRASADA 3')      // hace 3 días hábiles
const cD = await cuenta('CUENTA ABANDONADA')      // hace 40 días: no la avisa
const cM = await cuenta('CUENTA SOLO MANUAL')     // solo un saldo copiado a mano: no cuenta como extracto
const cN = await cuenta('CUENTA SIN EXTRACTO', { requiere: false })
await saldo(cA, h[5], 100); await saldo(cB, h[1], 100); await saldo(cL, h[2], 100); await saldo(cC, h[3], 100)
await saldo(cD, dia(-40), 100); await saldo(cM, h[5], 100, 'MANUAL'); await saldo(cN, h[5], 100)
const alertas = async (email, p = org) => { if (email) await como(email); else await servidor(); const r = await filas(`select * from alertas_flujo($1)`, [p]); await servidor(); return r }
const sA = await alertas(null)
const de = (tipo, fragmento) => sA.filter((a) => a.tipo === tipo && (a.clave.includes(fragmento) || a.detalle.includes(fragmento) || a.sujeto.includes(fragmento)))
check('[3] extracto atrasado: la cuenta de 5 días hábiles', de('EXTRACTO_ATRASADO', cA).length === 1)
check('[3] extracto atrasado: la de 3 días hábiles', de('EXTRACTO_ATRASADO', cC).length === 1)
check('[3] borde: la de exactamente 2 días hábiles todavía no avisa', de('EXTRACTO_ATRASADO', cL).length === 0)
check('[3] la de 1 día hábil no avisa', de('EXTRACTO_ATRASADO', cB).length === 0)
check('[3] la abandonada (40 días) no avisa', de('EXTRACTO_ATRASADO', cD).length === 0 && !sA.some((a) => a.detalle.includes('ABANDONADA')))
check('[3] un saldo cargado a mano no es extracto: la cuenta no avisa', de('EXTRACTO_ATRASADO', cM).length === 0)
check('[3] una cuenta que no pide extracto no avisa', de('EXTRACTO_ATRASADO', cN).length === 0)
check('[3] el detalle dice el día del último extracto', de('EXTRACTO_ATRASADO', cA)[0]?.detalle.includes(`${h[5].slice(8, 10)}/${h[5].slice(5, 7)}`), JSON.stringify(de('EXTRACTO_ATRASADO', cA)[0]))
// Falta el extracto: días hábiles posteriores al último extracto hasta hace 2 días hábiles (por unidad y día, con las cuentas que faltan)
const faltan = sA.filter((a) => a.tipo === 'SIN_EXTRACTO')
const diasFaltan = faltan.map((a) => a.fecha.toISOString?.().slice(0, 10) ?? String(a.fecha).slice(0, 10)).sort()
const esperados = [h[4], h[3], h[2]].sort()
check('[3] falta el extracto: los días hábiles después del último y hasta hace 2 días hábiles', JSON.stringify(diasFaltan) === JSON.stringify(esperados), JSON.stringify([diasFaltan, esperados]))
check('[3] el día de hace 4 hábiles faltan solo las cuentas que no llegaron (la de 5)', faltan.find((a) => a.clave.endsWith(h[4]))?.detalle === 'Falta el extracto de CUENTA ATRASADA 5')
check('[3] el día de hace 2 hábiles faltan las dos atrasadas', faltan.find((a) => a.clave.endsWith(h[2]))?.detalle === 'Falta el extracto de CUENTA ATRASADA 3, CUENTA ATRASADA 5')
check('[3] ni hoy ni ayer se avisan como faltantes (el extracto de ayer se sube hoy)', !diasFaltan.includes(hoy) && !diasFaltan.includes(h[1]))
check('[3] gravedad: falta de extracto urgente, atrasado para revisar', faltan.every((a) => a.gravedad === 1) && sA.filter((a) => a.tipo === 'EXTRACTO_ATRASADO').every((a) => a.gravedad === 2))

// Control del Flujo en F: una unidad aparte con una sola cuenta, para que los saldos estén completos.
const uF = (await val(`insert into unidades (empresa_id, codigo, nombre, orden) values ('india', 'prueba-f', 'Unidad F', 900) returning id`)).id
const cF = await cuenta('CUENTA F', { unidad: uF })
await saldo(cF, h[13], 1000); await saldo(cF, h[12], 2000)   // F pero hace más de 10 días hábiles: no avisa
await saldo(cF, h[6], 2000)                                   // sin cambio: OK
await saldo(cF, h[5], 5000)                                   // +3.000 sin movimientos reales: F
await saldo(cF, h[3], 5000)                                   // OK
const aF = (await alertas(null)).filter((a) => a.tipo === 'FLUJO_F')
check('[3] control del Flujo en F: avisa el día con diferencia real', aF.length === 1 && String(aF[0].fecha.toISOString?.().slice(0, 10) ?? aF[0].fecha) === h[5] && Number(aF[0].importe) === 3000, JSON.stringify(aF))
check('[3] …el de hace más de 10 días hábiles no, ni los días en OK', !aF.some((a) => a.clave.includes(h[12])))
check('[3] …con el nombre de la unidad y gravedad urgente', aF[0]?.sujeto === 'Unidad F' && aF[0]?.gravedad === 1)
// Hoy no cuenta aunque el control dé F
await saldo(cF, hoy, 9000)
check('[3] el control de hoy no se avisa (el día no cerró)', (await alertas(null)).filter((a) => a.tipo === 'FLUJO_F').length === 1)
await db.query(`delete from saldos_bancarios where cuenta_origen_id = $1 and fecha = $2`, [cF, hoy])

// Visibilidad: cada persona ve solo las alertas de sus empresas
const aBer = await alertas('solober@prueba.com', null)
check('[3] quien ve solo Beratung no ve alertas de India', aBer.length === 0, JSON.stringify(aBer.map((a) => a.clave)))
const aTeso = await alertas('teso@prueba.com', null)
const aServidor = await alertas(null)
check('[3] Tesorería (todas las empresas) ve las mismas alertas que el servidor', aTeso.length === aServidor.length && aTeso.length > 0, `${aTeso.length} vs ${aServidor.length}`)
const aOtraOrg = await alertas(null, (await val(`select gen_random_uuid() o`)).o)
check('[3] otra organización: ninguna', aOtraOrg.length === 0)
check('[3] el servidor sin organización ve todas', (await alertas(null, null)).length === aTeso.length)

// Sin nada que avisar: la cuenta atrasada manda su extracto
await saldo(cA, hoy, 100); await saldo(cC, hoy, 100); await saldo(cF, h[1], 5000)
const sinCuentas = (await alertas(null)).filter((a) => a.tipo !== 'FLUJO_F')
check('[3] al subir los extractos, las alertas de cuentas desaparecen', sinCuentas.length === 0, JSON.stringify(sinCuentas.map((a) => a.clave)))

// ---------------------------------------------------------------- [4] Avisos y registro
await comoAnon()
check('[4] anon no lee alertas_flujo_avisos', /permission denied/i.test(await error(`select * from alertas_flujo_avisos`) ?? ''))
await como('adm@prueba.com')
check('[4] una persona logueada tampoco lee ni escribe los avisos', /permission denied/i.test(await error(`select * from alertas_flujo_avisos`) ?? '') && /permission denied/i.test(await error(`insert into alertas_flujo_avisos (organizacion_id, fecha, huella) values ($1, $2, 'x')`, [org, hoy]) ?? ''))
await servidor()
await db.query(`insert into alertas_flujo_avisos (organizacion_id, fecha, huella, cantidad) values ($1, $2, 'abc', 2)`, [org, hoy])
check('[4] el servidor guarda el último aviso (una fila por organización)', (await error(`insert into alertas_flujo_avisos (organizacion_id, fecha, huella) values ($1, $2, 'x')`, [org, hoy])) !== null)
check('[4] procesos_log acepta ALERTAS_FLUJO', (await error(`insert into procesos_log (organizacion_id, proceso, estado) values ($1, 'ALERTAS_FLUJO', 'OK')`, [org])) === null)
check('[4] procesos_log sigue rechazando procesos desconocidos', /check/i.test(await error(`insert into procesos_log (organizacion_id, proceso, estado) values ($1, 'OTRO', 'OK')`, [org]) ?? ''))

// ---------------------------------------------------------------- [5] control_bancos usa hoy_ar() (no current_date, que es UTC)
// La definición vigente (0042) ya usa hoy_ar() y días hábiles; 0050 no la toca. Se comprueba con un hoy_ar() simulado: la fecha que
// exige el control tiene que ser el día hábil anterior al hoy_ar() simulado, sin importar qué día es en UTC.
const defVista = (await val(`select pg_get_viewdef('control_bancos'::regclass) d`)).d
check('[5] control_bancos no usa current_date', !/current_date/i.test(defVista))
const habilesAtras1 = await habilesAtras(1)
const antesFalta = await filas(`select sujeto, fecha::text f from control_bancos where control = 'FALTA_EXTRACTO' order by sujeto`)
check('[5] con el hoy_ar() real exige el día hábil anterior', antesFalta.length > 0 && antesFalta.every((x) => x.f === habilesAtras1))
const hoyFijo = dia(-60)
await db.exec(`create or replace function hoy_ar() returns date language sql stable as $$ select '${hoyFijo}'::date $$`)
const esperado = (await val(`select dia_habil_anterior($1::date)::text d`, [hoyFijo])).d
const conFijo = await filas(`select fecha::text f from control_bancos where control = 'FALTA_EXTRACTO'`)
check('[5] con un hoy_ar() simulado (el día de Argentina, aunque en UTC sea otro) exige el hábil anterior a ese día', conFijo.length > 0 && conFijo.every((x) => x.f === esperado), JSON.stringify([esperado, conFijo.slice(0, 2)]))
check('[5] alertas_flujo también sigue a hoy_ar()', (await filas(`select clave from alertas_flujo(null)`)).every((a) => !a.clave.includes(hoy)))

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

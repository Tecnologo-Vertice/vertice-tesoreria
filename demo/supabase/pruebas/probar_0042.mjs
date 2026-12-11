// Pruebas de 0042: saldo actual del Flujo, posible duplicado en facturas y facturas que no aparecen en el Flujo (01/12/2026).
//   [1] Saldo actual = bancos del día hábil anterior − cheques del día − pagos del día (transferencia y débito).
//       Cheque marcado como debitado cuenta el día del débito; anulados, rechazados, pagos de cheque, caja, tarjeta y
//       anulados no cuentan; pago sin cuenta va a la unidad por defecto; sin todos los saldos del día anterior no hay
//       saldo actual; nunca días futuros; cada uno ve solo sus empresas.
//   [2] Posible duplicado: mismo proveedor, total ±$1, fecha ±5 días, misma empresa y clase; rechazadas no cuentan;
//       hasta 3; si la otra se rechaza, el aviso se va solo; solo para pendientes y con error.
//   [3] Facturas fuera del Flujo: sin renglón (Sin clasificar), sin aprobar (con el aviso de duplicado), borradas a
//       propósito no se avisan, las que están bien no aparecen. Todo llega a control_bancos (mail diario) con gravedad 2.
//   + re-ejecución, el Flujo no cambia, control_bancos conserva lo de antes, permisos.
// Datos ficticios. Las fechas salen siempre de hoy_ar(), nunca de current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0042.mjs supabase/migrations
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
// Todas las migraciones menos la 0042 (y las que vengan después): con ellas se arma lo "de antes" para comparar.
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '0042').sort()) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
check('migraciones anteriores a 0042 aplican', true)

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const ant = (await val(`select dia_habil_anterior(hoy_ar())::text d`)).d
const ant2 = (await val(`select dia_habil_anterior(dia_habil_anterior(hoy_ar()))::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const hoyHabil = (await val(`select es_dia_habil(hoy_ar()) h`)).h
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('solober@prueba.com', 'Solo Beratung', 'TESORERIA', false);
  insert into usuarios_empresas (email, empresa_id) values ('solober@prueba.com', 'beratung');
`)
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
const cuenta = async (empresa, nombre, unidad, extra = {}) => (await val(
  `insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ($1, $2, 'BANCOPRUEBA', 'CC', $3, $4) returning id`,
  [empresa, nombre, unidad, extra.requiere ?? true])).id
const c1 = await cuenta('india', 'PRUEBA CC 1 INDIA', uIndia)
const c2 = await cuenta('india', 'PRUEBA CC 2 INDIA', uIndia)
const cCaja = await cuenta('india', 'PRUEBA CAJA INDIA', uIndia, { requiere: false })
const cBer = await cuenta('beratung', 'PRUEBA CC BER', uBer)
const saldo = (cuentaId, empresa, fecha, importe) => db.query(
  `insert into saldos_bancarios (cuenta_origen_id, fecha, empresa_id, saldo, origen, cargado_por) values ($1, $2, $3, $4, 'EXTRACTO', 'prueba')
   on conflict (cuenta_origen_id, fecha) do update set saldo = excluded.saldo`, [cuentaId, fecha, empresa, importe])
await saldo(c1, 'india', ant, 1000)
await saldo(c2, 'india', ant, 500)
await saldo(c1, 'india', ant2, 900)          // el día anterior al anterior: falta c2 → incompleto
await saldo(cBer, 'beratung', ant, 7000)
const prov = (await val(`insert into proveedores (cuit, nombre) values ('30710000042', 'Proveedor Cuarenta y Dos SA') returning id`)).id
const prov2 = (await val(`insert into proveedores (cuit, nombre) values ('30710000043', 'Otro Proveedor SA') returning id`)).id
let nch = 100
const cheque = (cuentaId, empresa, importe, fechaPago, extra = {}) => db.query(
  `insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, debitado_en, creado_por)
   values ($1, $2, 'ECHEQ', $3, 'Beneficiario', $4, $5, $6, $7, $8, 'prueba')`,
  [empresa, cuentaId, String(nch++), importe, dia(-20), fechaPago, extra.estado ?? 'EMITIDO', extra.debitado ?? null])
await cheque(c1, 'india', 200, hoy)                                          // se debita hoy (sin marcar)
await cheque(c2, 'india', 50, dia(-3), { estado: 'DEBITADO', debitado: hoy }) // marcado como debitado hoy
await cheque(c1, 'india', 999, hoy, { estado: 'ANULADO' })                   // no cuenta
await cheque(c1, 'india', 888, hoy, { estado: 'RECHAZADO' })                 // no cuenta
await cheque(c1, 'india', 777, dia(5))                                       // otro día
const pago = (empresa, importe, medio, cuentaId, extra = {}) => db.query(
  `insert into pagos (empresa_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, gestion, cuenta_origen_id)
   values ($1, $2, $3, $4, 'prueba', 'SALIDA_FONDOS', $5, 'SISTEMA', $6)`,
  [empresa, extra.fecha ?? hoy, importe, medio, extra.estado ?? 'CARGADO', cuentaId])
await pago('india', 100, 'TRANSFERENCIA', c1)
await pago('india', 30, 'DEBITO', null)                       // sin cuenta: unidad por defecto
await pago('india', 400, 'CHEQUE', c1)                        // cuenta por el cheque, no acá
await pago('india', 500, 'CAJA', cCaja)                       // no toca bancos
await pago('india', 600, 'TARJETA', c1)                       // no toca bancos
await pago('india', 700, 'TRANSFERENCIA', c1, { estado: 'ANULADO' })
await pago('india', 800, 'TRANSFERENCIA', cCaja)              // cuenta sin extracto
await pago('india', 900, 'TRANSFERENCIA', c1, { fecha: ant })   // el día hábil anterior (con dia(-1) fallaba los lunes y después de feriados)

// Flujo: una fila con cuenta para India; lo que no tiene fila va a "Sin clasificar".
const fAlq = (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'x', 320, 'CUENTA', 'GASTOS_OPERATIVOS', 'Alquiler', 'ALQUILER DE OFICINA') returning id`,
  [uIndia])).id
let nro = 4200
const factura = async (empresa, total, extra = {}) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ($1, $2, $3, 'A', 1, $4, $5, $6, $7, $7, $8, 0, $9) returning id`,
  [empresa, extra.prov ?? prov, extra.tipo ?? 'Factura A', extra.numero ?? nro++, extra.fecha ?? dia(-10), extra.vence ?? dia(10), total,
   extra.estado ?? 'PENDIENTE_APROBACION', extra.cuenta ?? 'ALQUILER DE OFICINA'])).id

const fBien = await factura('india', 5000, { estado: 'PARA_PAGAR', cuenta: 'ALQUILER DE OFICINA' })
const fSinFila = await factura('india', 6000, { estado: 'PARA_PAGAR', cuenta: 'CUENTA QUE NO TIENE FILA', prov: prov2 })
const fBorrada = await factura('india', 6500, { estado: 'PARA_PAGAR', cuenta: 'OTRA CUENTA SIN FILA', prov: prov2 })

// Lo de antes de 0042, para comparar
const lineasFlujo = async () => val(
  `select count(*)::int n, md5(coalesce(string_agg(t::text, E'\n' order by t::text), '')) h from flujo_lineas_entre(hoy_ar() - 45, hoy_ar() + 200, null, false) t`)
const defFlujo = async () => (await val(`select md5(pg_get_functiondef('flujo_lineas_entre(date,date,uuid,boolean)'::regprocedure)) h`)).h
const controlViejo = async () => val(
  `select count(*)::int n, md5(coalesce(string_agg(t::text, E'\n' order by t::text), '')) h from control_bancos t where control not like 'FACTURA_%'`)
const antes = await lineasFlujo()
const defAntes = await defFlujo()
const ctlAntes = await controlViejo()

// ---------------------------------------------------------------- Se aplica 0042 (dos veces)
const f42 = readdirSync(dir).find((x) => x.startsWith('0042'))
check('existe 0042_saldo_actual_duplicados_control.sql', f42 === '0042_saldo_actual_duplicados_control.sql', f42)
try { await db.exec(sqlDe(f42)); check('0042 aplica', true) } catch (e) { check('0042 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f42)); check('0042 se puede ejecutar dos veces', true) } catch (e) { check('0042 se puede ejecutar dos veces', false, e.message) }
check('0042 no cambia flujo_lineas_entre (misma definición)', (await defFlujo()) === defAntes)
const despues = await lineasFlujo()
check('el Flujo no cambia con 0042', despues.n === antes.n && despues.h === antes.h, JSON.stringify({ antes, despues }))
const ctlDespues = await controlViejo()
check('control_bancos conserva todo lo de antes', ctlDespues.n === ctlAntes.n && ctlDespues.h === ctlAntes.h, JSON.stringify({ ctlAntes, ctlDespues }))
check('facturas no tiene columnas nuevas (0042 no toca tablas)', !(await val(`select count(*)::int n from information_schema.columns where table_name = 'facturas' and column_name = 'posible_duplicado'`)).n)

// ================================================================ 1. Saldo actual
await servidor()
const sa = async (desde = dia(-10), hasta = null) => filas(
  `select unidad_id, fecha::text, fecha_anterior::text, saldo_bancos_anterior::float, cuentas, cuentas_con_saldo,
          cheques_del_dia::float, pagos_del_dia::float, saldo_actual::float, completo from flujo_saldo_actual_entre($1, $2)`, [desde, hasta])
const todos = await sa()
const hoyIndia = todos.find((r) => r.unidad_id === uIndia && r.fecha === hoy)
if (hoyHabil) {
  check('[1] hay saldo actual de India para hoy', !!hoyIndia, JSON.stringify(todos.filter((r) => r.unidad_id === uIndia)))
  check('[1] usa los bancos del día hábil anterior (1.000 + 500)', hoyIndia?.fecha_anterior === ant && hoyIndia?.saldo_bancos_anterior === 1500, JSON.stringify(hoyIndia))
  check('[1] cheques del día: 200 sin marcar + 50 marcado hoy (anulados y rechazados afuera)', hoyIndia?.cheques_del_dia === 250, JSON.stringify(hoyIndia))
  check('[1] pagos del día: transferencia 100 + débito sin cuenta 30 (cheque, caja, tarjeta, anulado y sin extracto afuera)', hoyIndia?.pagos_del_dia === 130, JSON.stringify(hoyIndia))
  check('[1] saldo actual = 1.500 − 250 − 130 = 1.120', hoyIndia?.saldo_actual === 1120 && hoyIndia?.completo === true, JSON.stringify(hoyIndia))
  const ber = todos.find((r) => r.unidad_id === uBer && r.fecha === hoy)
  check('[1] Beratung por separado: 7.000 sin movimientos del día', ber?.saldo_actual === 7000, JSON.stringify(ber))
} else {
  check('[1] (hoy no es hábil: no hay fila de hoy)', !hoyIndia)
}
const ayerIndia = todos.find((r) => r.unidad_id === uIndia && r.fecha === ant)
check('[1] sin todos los saldos del día anterior: incompleto y sin saldo actual', ayerIndia && ayerIndia.completo === false && ayerIndia.saldo_actual === null && ayerIndia.cuentas === 2 && ayerIndia.cuentas_con_saldo === 1, JSON.stringify(ayerIndia))
check('[1] el pago de ayer cuenta ayer (900)', ayerIndia?.pagos_del_dia === 900, JSON.stringify(ayerIndia))
check('[1] nunca días futuros', (await sa(dia(-2), dia(30))).every((r) => r.fecha <= hoy))
check('[1] solo días hábiles', (await val(`select bool_and(es_dia_habil(fecha)) b from flujo_saldo_actual_entre($1, null)`, [dia(-20)])).b === true)
const rango = (await val(`select flujo_saldo_actual_rango($1, null) j`, [dia(-10)])).j
check('[1] flujo_saldo_actual_rango devuelve lo mismo en una llamada', Array.isArray(rango) && rango.length === todos.length, `${rango?.length} vs ${todos.length}`)
check('[1] la unidad sin cuentas con extracto no aparece', !(await sa()).some((r) => r.cuentas === 0))
await como('solober@prueba.com')
const deSolober = await filas(`select distinct empresa_id from flujo_saldo_actual_entre($1, null)`, [dia(-10)])
check('[1] Solo Beratung ve solo Beratung', deSolober.length >= 1 && deSolober.every((r) => r.empresa_id === 'beratung'), JSON.stringify(deSolober))
await comoAnon()
check('[1] anon no puede llamar flujo_saldo_actual_entre', (await error(`select * from flujo_saldo_actual_entre(null, null)`)) !== null)
check('[1] anon no puede llamar flujo_saldo_actual_rango', (await error(`select flujo_saldo_actual_rango(null, null)`)) !== null)
await servidor()

// ================================================================ 2. Posible duplicado
const dup = async (id) => (await val(`select posible_duplicado, parecidas from facturas_posible_duplicado where factura_id = $1`, [id])) ?? null
const fA = await factura('india', 1000, { estado: 'PARA_PAGAR', fecha: dia(-10), numero: 11 })
const fB = await factura('india', 1000.5, { fecha: dia(-8), numero: 12 })                  // pendiente, parecida a A
const fLejos = await factura('india', 1000, { fecha: dia(-30), numero: 13 })               // 20 días: no
const fOtroImp = await factura('india', 1002, { fecha: dia(-9), numero: 14 })              // $2 de diferencia: no
const fOtraEmp = await factura('beratung', 1000, { fecha: dia(-9), numero: 15 })           // otra empresa: no
const fNc = await factura('india', 1000, { fecha: dia(-9), numero: 16, tipo: 'Nota de Crédito A' }) // nota de crédito: no con facturas
const fOtroProv = await factura('india', 1000, { fecha: dia(-9), numero: 17, prov: prov2 }) // otro proveedor: no
const dB = await dup(fB)
check('[2] B pendiente se parece a A (mismo proveedor, $0,50, 2 días)', dB?.parecidas === 1 && /00001-00000011/.test(dB?.posible_duplicado ?? ''), JSON.stringify(dB))
check('[2] el aviso trae fecha, importe a la argentina y estado', /\(\d{2}\/\d{2}\/\d{4}, \$ 1\.000,00, PARA_PAGAR\)/.test(dB?.posible_duplicado ?? ''), dB?.posible_duplicado)
check('[2] A no figura (está para pagar: el aviso es para pendientes)', (await dup(fA)) === null)
check('[2] la de 20 días, la de $2, la de otra empresa, la NC y la de otro proveedor no se cruzan con B',
  !/0000001[3-7]/.test(dB?.posible_duplicado ?? ''), dB?.posible_duplicado)
const dNc = await dup(fNc)
check('[2] la nota de crédito no se parece a ninguna factura', dNc === null, JSON.stringify(dNc))
const fC = await factura('india', 999.7, { fecha: dia(-11), numero: 18 })
const fD = await factura('india', 1000.2, { fecha: dia(-7), numero: 19 })
await factura('india', 1000, { fecha: dia(-6), numero: 20 })
const dC = await dup(fC)
check('[2] hasta 3 parecidas, la más cercana primero', dC?.parecidas === 3 && (dC?.posible_duplicado ?? '').split(' | ').length === 3 && /00000011/.test((dC?.posible_duplicado ?? '').split(' | ')[0]), JSON.stringify(dC))
await db.query(`update facturas set estado = 'RECHAZADA' where id = $1`, [fA])
const dB2 = await dup(fB)
check('[2] si la otra se rechaza ("es la misma"), deja de aparecer en el aviso', !/00000011/.test(dB2?.posible_duplicado ?? ''), JSON.stringify(dB2))
await db.query(`update facturas set estado = 'ERROR' where id = $1`, [fD])
check('[2] las que tienen error también llevan el aviso', (await dup(fD)) !== null)
await como('solober@prueba.com')
check('[2] Solo Beratung no ve avisos de India', (await val(`select count(*)::int n from facturas_posible_duplicado where empresa_id = 'india'`)).n === 0)
await comoAnon()
check('[2] anon no lee facturas_posible_duplicado', (await error(`select * from facturas_posible_duplicado`)) !== null)
await servidor()
check('[2] pesos_ar: $ 1.370.000,00', (await val(`select pesos_ar(1370000) t`)).t === '$ 1.370.000,00')
check('[2] pesos_ar con negativos y centavos', (await val(`select pesos_ar(-1234.5) t`)).t === '$ -1.234,50')

// ================================================================ 3. Facturas fuera del Flujo
const fuera = async () => filas(`select factura_id, motivo, unidad_id, fecha::text, importe::float, detalle from facturas_fuera_del_flujo`)
let x = await fuera()
const motivosDe = (id) => x.filter((r) => r.factura_id === id).map((r) => r.motivo)
check('[3] la que tiene renglón no aparece', motivosDe(fBien).length === 0, JSON.stringify(motivosDe(fBien)))
check('[3] la que no tiene renglón: FACTURA_SIN_FILA', motivosDe(fSinFila).includes('FACTURA_SIN_FILA'), JSON.stringify(x.filter((r) => r.factura_id === fSinFila)))
const sinFila = x.find((r) => r.factura_id === fSinFila)
check('[3] trae la cuenta que falta y el importe positivo', /CUENTA QUE NO TIENE FILA/.test(sinFila?.detalle ?? '') && sinFila?.importe === 6000, JSON.stringify(sinFila))
// Sacarla del Flujo a propósito (eliminar en la grilla) = no se avisa.
const lin = await val(`select ocurrencia from flujo_lineas_entre(hoy_ar(), null, null, false) where origen_tipo = 'FACTURA' and origen_id = $1 limit 1`, [fBorrada])
check('[3] la factura a borrar tiene su línea en el Flujo', !!lin?.ocurrencia)
await db.query(`insert into flujo_ajustes (empresa_id, origen_tipo, origen_id, ocurrencia, eliminada, motivo, creado_por) values ('india', 'FACTURA', $1, $2, true, 'prueba', 'prueba')`, [fBorrada, lin.ocurrencia])
x = await fuera()
check('[3] la que se sacó del Flujo a propósito no se avisa', motivosDe(fBorrada).length === 0, JSON.stringify(x.filter((r) => r.factura_id === fBorrada)))
check('[3] las pendientes de aprobación: FACTURA_SIN_APROBAR', motivosDe(fB).includes('FACTURA_SIN_APROBAR'))
const sinAp = x.find((r) => r.factura_id === fC)
check('[3] la pendiente con parecidas trae el aviso de duplicado', /posible duplicado de/.test(sinAp?.detalle ?? ''), sinAp?.detalle)
check('[3] la que tiene error dice "Con error"', /^Con error/.test(x.find((r) => r.factura_id === fD)?.detalle ?? ''))
check('[3] las rechazadas no aparecen', motivosDe(fA).length === 0)
check('[3] la nota de crédito pendiente aparece como sin aprobar (no se proyecta)', motivosDe(fNc).includes('FACTURA_SIN_APROBAR'))
// FACTURA_FUERA_FLUJO: para pagar con saldo y sin ninguna línea. Caso real: el banco ya muestra un débito sin documento
// por el mismo importe (el Flujo no la proyecta para no contarla dos veces): hay que registrar el pago.
const fSinLinea = await factura('beratung', 3300, { estado: 'PARA_PAGAR', numero: 77 })
await db.query(`insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado)
                values ('beratung', $1, $2, 'DEBITO SIN DOCUMENTO', -3300, 'H42-1', 'PAGO', 'PENDIENTE')`, [cBer, dia(-1)])
x = await fuera()
const fueraF = x.find((r) => r.factura_id === fSinLinea && r.motivo === 'FACTURA_FUERA_FLUJO')
const hayLinea = (await val(`select count(*)::int n from flujo_lineas_entre(hoy_ar(), null, null, false) where origen_tipo = 'FACTURA' and origen_id = $1`, [fSinLinea])).n
check('[3] con el débito sin documento, la factura no tiene línea proyectada', hayLinea === 0, String(hayLinea))
check('[3] para pagar sin ninguna línea en el Flujo: FACTURA_FUERA_FLUJO con el saldo', !!fueraF && fueraF.importe === 3300, JSON.stringify(fueraF))
check('[3] el detalle explica qué revisar (débito del banco o pago sin factura)', /débito/.test(fueraF?.detalle ?? ''), fueraF?.detalle)
await db.query(`update facturas set pagado = total, estado = 'PAGADA' where id = $1`, [fSinLinea])
x = await fuera()
check('[3] pagada: ya no aparece', motivosDe(fSinLinea).length === 0)

// control_bancos (lo lee el mail diario)
const ctl = await filas(`select control, sujeto, detalle, importe::float, gravedad from control_bancos where control like 'FACTURA_%'`)
check('[3] los avisos de facturas llegan a control_bancos', ['FACTURA_SIN_FILA', 'FACTURA_SIN_APROBAR'].every((c) => ctl.some((r) => r.control === c)), JSON.stringify(ctl.map((r) => r.control)))
check('[3] con gravedad 2 (revisar, no urgente)', ctl.every((r) => r.gravedad === 2))
const ctlSinFila = ctl.find((r) => r.control === 'FACTURA_SIN_FILA')
check('[3] el detalle del mail trae unidad, comprobante y motivo', /00001-0000\d{4}/.test(ctlSinFila?.detalle ?? '') && /Sin clasificar/.test(ctlSinFila?.detalle ?? '') && ctlSinFila?.sujeto === 'Otro Proveedor SA', JSON.stringify(ctlSinFila))
await como('solober@prueba.com')
check('[3] Solo Beratung no ve facturas de India en control_bancos', (await val(`select count(*)::int n from control_bancos where empresa_id = 'india'`)).n === 0)
await comoAnon()
check('[3] anon no lee facturas_fuera_del_flujo ni control_bancos', (await error(`select * from facturas_fuera_del_flujo`)) !== null && (await error(`select * from control_bancos`)) !== null)
await servidor()

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

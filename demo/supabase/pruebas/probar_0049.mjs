// Pruebas de 0049: arreglos de la revisión de Pagos y Flujo (11/12/2026).
//   [1] Índice único de N° de OP (solo pagos del sistema, no anulados, xubio_id numérico): no se crea si ya hay repetidos (queda el
//       NOTICE), se crea cuando no los hay; lo que se repite legítimamente (RALPHARMA, CARGADO_A_MANO, FC-, hoja, anulados) no choca.
//   [2] Anular un pago con cheque: el cheque se anula (y el Flujo no lo cuenta), la proyección vuelve UNA vez, recargar el mismo N° anda;
//       cheque compartido por dos pagos (solo se desvincula); cheque DEBITADO bloquea anular; v_ya no suma pagos anulados.
//   [3] registrar_pago: dos pagos que juntos superan lo pendiente (el segundo falla claro y no deja un pago suelto); tolerancia de $ 1;
//       las facturas se bloquean antes de validar.
//   [4] cierre_del_dia: con una proyección vencida cubierta y otra no, solo lista la no cubierta (mismo criterio que el Flujo).
//   [5] 0049 corre dos veces; anon no ejecuta lo redefinido; authenticated sí (registrar_pago, anular_pago), el servidor el resto.
// (El rechazo de e-cheq CARGAR_A_MANO y la OP repetida en Xubio son de la función de Netlify: netlify/pruebas/contabilizar.prueba.mts.)
// Combina 0036 (cheques), 0041 (anular, proyección), 0044 (cierre), 0046/0047 (Flujo) y 0048 (roles). Datos ficticios; fechas de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0049.mjs supabase/migrations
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
const comoAnon = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`); await db.exec(`set role anon`) }
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const comoTeso = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: 'teso@prueba.com' })]); await db.exec(`set role authenticated`) }
// Llama a una función de la app como Tesorería y vuelve al servidor (el resto de las consultas corre sin RLS).
const T = async (sql, p = []) => { await comoTeso(); try { return (await db.query(sql, p)).rows[0] } finally { await servidor() } }
const TError = async (sql, p = []) => { await comoTeso(); try { await db.query(sql, p); return null } catch (e) { return e.message } finally { await servidor() } }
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
// Todas las migraciones menos la 0049 (y las que vengan después): primero se prueba el índice contra datos con repetidos.
const migraciones = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()
for (const f of migraciones.filter((x) => x < '0049')) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
const f49 = migraciones.find((x) => x.startsWith('0049'))
check('migraciones anteriores a 0049 aplican y existe 0049', !!f49)

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const esHabil = async (d) => (await val(`select es_dia_habil($1::date) h`, [d])).h
let kF = 7; while (!(await esHabil(dia(kF)))) kF++          // un día hábil futuro
let kV = -1; while (!(await esHabil(dia(kV)))) kV--         // un día hábil pasado, dentro de la última semana
const dF = dia(kF), dV = dia(kV)
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('teso@prueba.com', 'Teso', 'TESORERIA', true)`)
await flujoComoControl(db)   // desde 0048 Tesorería no toca el Flujo: lo que lo toque sale como Controller
const org = (await val(`select organizacion_id from empresas where id = 'india'`)).organizacion_id
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const cuenta = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ('india', 'BANCO PRUEBA', 'BANCO49', 'CC', $1, false) returning id`, [uIndia])).id
const prov = async (cuit, nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuit, nombre])).id
const pGomez = await prov('30700000491', 'Estudio Gomez SRL'), pZapa = await prov('30700000492', 'Zapateria Norte SA')
let nf = 0
const fila = async (etiqueta, cuentaC) => (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'india', $2, 'CUENTA', 'GASTOS_OPERATIVOS', $3, $4) returning id`,
  [uIndia, 900 + nf++, etiqueta, cuentaC])).id
let nro = 4900
const factura = async (proveedor, total, vence, cuentaC) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ('india', $1, 'Factura A', 'A', 1, $2, $3, $4, $5, $5, 'PARA_PAGAR', 0, $6) returning id`, [proveedor, nro++, dia(-60), vence, total, cuentaC])).id
const proy = async (filaId, concepto, importe, fecha, proveedor) => (await val(
  `insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, origen, creado_por)
   values ('india', $1, $2, $3, $4, $5, $6, 'UNICA', 'GASTO_FIJO', 'prueba') returning id`, [uIndia, filaId, concepto, proveedor, importe, fecha])).id
const registrar = async (extra) => (await T(`select registrar_pago($1) id`, [{
  empresa_id: 'india', fecha: dF, importe: 1000, medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO PRUEBA', forma_carga_xubio: 'SALIDA_FONDOS', ...extra }])).id
const anular = (id, motivo = 'Se cargó mal') => T(`select anular_pago($1, $2)`, [id, motivo])
const chequeDe = async (numero) => (await val(`select id, estado, motivo_anulacion, anulacion_xubio, importe::float imp from cheques where numero = $1`, [numero]))
const lineas = (filtro, p = []) => filas(`select origen_tipo, origen_id, naturaleza, importe::float i, concepto from flujo_lineas_entre(null, null, null, false) where ${filtro}`, p)
const pagoSuelto = (empresa, xubioId, extra = {}) => db.query(
  `insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, estado, gestion, xubio_id, contabilizado_por)
   values ($1, $2, $3, 100, 'TRANSFERENCIA', 'prueba', $4, $5, $6, 'prueba')`, [empresa, pGomez, dF, extra.estado ?? 'CONTABILIZADO', extra.gestion ?? 'SISTEMA', xubioId])

// ================================================================ [1] Índice único de N° de OP
await pagoSuelto('india', 'OP-9001')
await pagoSuelto('india', '9001')    // la misma OP, sin el prefijo: repetida
const indice = async () => (await val(`select count(*)::int n from pg_indexes where indexname = 'pagos_empresa_op_sistema_unico'`)).n
try { await db.exec(sqlDe(f49)); check('[1] 0049 aplica aunque haya OP repetidas (solo avisa)', true) } catch (e) { check('[1] 0049 aplica aunque haya OP repetidas', false, e.message); process.exit(1) }
check('[1] con OP repetidas entre pagos del sistema NO crea el índice (deja un NOTICE)', (await indice()) === 0)
await db.query(`delete from pagos where xubio_id = '9001'`)
await db.exec(sqlDe(f49))
check('[1] sin repetidos, al volver a correr crea el índice', (await indice()) === 1)
check('[1] la misma OP en otro pago del sistema ya no entra (con o sin "OP-")', /ya está asignada|unique|duplicate|pagos_empresa_op_sistema_unico/i.test((await error(`insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, estado, gestion, xubio_id, contabilizado_por)
  values ('india', $1, $2, 100, 'TRANSFERENCIA', 'prueba', 'CONTABILIZADO', 'SISTEMA', '9001', 'prueba')`, [pGomez, dF])) ?? ''))
let e1 = await error(`select 1`)
for (const [rotulo, empresa, xid, extra] of [
  ['RALPHARMA (marca, no un número)', 'india', 'RALPHARMA', {}], ['RALPHARMA otra vez', 'india', 'RALPHARMA', {}],
  ['CARGADO_A_MANO dos veces', 'india', 'CARGADO_A_MANO', {}], ['CARGADO_A_MANO', 'india', 'CARGADO_A_MANO', {}],
  ['FC-77 (varios pagos dentro de la misma factura)', 'india', 'FC-77', {}], ['FC-77 otra vez', 'india', 'FC-77', {}],
  ['un pago de la hoja con la OP ya usada', 'india', 'OP-9001', { gestion: 'HOJA' }],
  ['un pago anulado con la OP ya usada', 'india', 'OP-9001', { estado: 'ANULADO' }],
  ['la misma OP en otra empresa', 'beratung', 'OP-9001', {}],
]) {
  e1 = await error(`insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, estado, gestion, xubio_id, contabilizado_por)
    values ($1, $2, $3, 100, 'TRANSFERENCIA', 'prueba', $4, $5, $6, 'prueba')`, [empresa, pGomez, dF, extra.estado ?? 'CONTABILIZADO', extra.gestion ?? 'SISTEMA', xid])
  check(`[1] se puede repetir: ${rotulo}`, e1 === null, e1 ?? '')
}
await db.query(`delete from pagos where proveedor_id = $1`, [pGomez])
// Mensaje claro (no un unique_violation crudo) al contabilizar o liberar con una OP que ya tiene otro pago
const pOp1 = await registrar({ importe: 100, proveedor_id: pZapa }), pOp2 = await registrar({ importe: 100, proveedor_id: pZapa })
await db.query(`select marcar_pago_contabilizado($1, 'GASTOS', 'SALIDA_FONDOS', 'OP-5555', 'sistema', 'ADMIN')`, [pOp1])
const eOp = await error(`select marcar_pago_contabilizado($1, 'GASTOS', 'SALIDA_FONDOS', '5555', 'sistema', 'ADMIN')`, [pOp2])
check('[1] marcar_pago_contabilizado con una OP ya usada: error claro, no un unique_violation crudo', /La OP 5555 ya está asignada a otro pago de la empresa/.test(eOp ?? ''), eOp ?? '')
check('[1] …y el segundo pago sigue pendiente', (await val(`select estado, xubio_id from pagos where id = $1`, [pOp2])).estado === 'CARGADO')
await db.query(`update pagos set envio_xubio_en = now() - interval '1 hour' where id = $1`, [pOp2])
await db.query(`insert into usuarios (email, nombre, rol, todas_empresas) values ('adm@prueba.com', 'Adm', 'ADMINISTRACION', true) on conflict do nothing`)
await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: 'adm@prueba.com' })]); await db.exec(`set role authenticated`)
const eLib = await error(`select liberar_pago_xubio($1, 'OP-5555', 'GASTOS', 'SALIDA_FONDOS')`, [pOp2])
await servidor()
check('[1] liberar_pago_xubio con una OP ya usada: el mismo error claro', /La OP 5555 ya está asignada/.test(eLib ?? ''), eLib ?? '')

// ================================================================ [2] Anular un pago con cheque
const fCh = await fila('Prueba 49 cheque con proyección', 'CTA 49 CH')
const pCh = await proy(fCh, 'Alquiler 49', -1000, dF, pGomez)
const pagoCh = await registrar({ importe: 1000, medio: 'ECHEQ', numero_cheque: 'E49001', fecha_acreditacion: dia(20), proveedor_id: pGomez, cuenta_contable: 'CTA 49 CH', proyeccion_id: pCh, proyeccion_ocurrencia: dF })
let ch = await chequeDe('E49001')
check('[2] el pago con e-cheq creó su cheque EMITIDO vinculado al pago', ch?.estado === 'EMITIDO' && (await val(`select count(*)::int n from cheques_pagos where cheque_id = $1 and pago_id = $2`, [ch.id, pagoCh])).n === 1)
const proyHoy = async () => (await lineas(`origen_tipo = 'PROYECCION' and origen_id = $1`, [pCh])).reduce((a, l) => a + l.i, 0)
check('[2] antes de anular: el cheque proyecta su salida y la proyección quedó en 0 (una sola salida)',
  (await lineas(`origen_tipo = 'CHEQUE' and origen_id = $1`, [ch.id])).reduce((a, l) => a + l.i, 0) === -1000 && Math.abs(await proyHoy()) < 0.005)
await anular(pagoCh)
ch = await chequeDe('E49001')
check('[2] al anular el pago el cheque queda ANULADO, con motivo y sin pendiente en Xubio', ch.estado === 'ANULADO' && /^Pago anulado: Se cargó mal/.test(ch.motivo_anulacion) && ch.anulacion_xubio === 'HECHA', JSON.stringify(ch))
check('[2] el Flujo ya no tiene la salida del cheque', (await lineas(`origen_tipo = 'CHEQUE' and origen_id = $1`, [ch.id])).length === 0)
check('[2] la proyección volvió UNA sola vez (-1000, no -2000): no hay doble salida', (await proyHoy()) === -1000, String(await proyHoy()))
check('[2] el pago anulado no queda en el Flujo', (await lineas(`origen_tipo = 'PAGO' and origen_id = $1`, [pagoCh])).length === 0)
check('[2] anular dos veces no repone la proyección otra vez', /no se anula acá|ANULADO/.test((await TError(`select anular_pago($1, 'otra vez')`, [pagoCh])) ?? '') && (await proyHoy()) === -1000)
// Recargar el mismo N° de cheque
const pagoCh2 = await registrar({ importe: 1000, medio: 'ECHEQ', numero_cheque: 'E49001', fecha_acreditacion: dia(20), proveedor_id: pGomez, cuenta_contable: 'CTA 49 CH' })
const av2 = (await val(`select aviso_cheque from pagos where id = $1`, [pagoCh2])).aviso_cheque
ch = await chequeDe('E49001')
check('[2] recargar el mismo N°: anda (reactiva el cheque anulado, sin "no alcanza" ni duplicarlo)',
  ch.estado === 'EMITIDO' && ch.anulacion_xubio === null && /volvió a cargar/.test(av2 ?? '') && (await val(`select count(*)::int n from cheques where numero = 'E49001'`)).n === 1, `${av2} · ${JSON.stringify(ch)}`)
check('[2] …y el cheque cubre al pago nuevo (el viejo anulado no suma)',
  (await val(`select count(*)::int n from cheques_pagos where cheque_id = $1 and pago_id = $2`, [ch.id, pagoCh2])).n === 1)
// Un cheque que ya salió a Xubio queda con la anulación pendiente y no se reactiva solo
const pagoX = await registrar({ importe: 500, medio: 'CHEQUE', numero_cheque: 'C49002', fecha_acreditacion: dia(15), proveedor_id: pGomez })
await db.query(`update cheques set xubio_emision_id = 'XCH-1' where numero = 'C49002'`)
await anular(pagoX)
ch = await chequeDe('C49002')
check('[2] cheque ya emitido en Xubio: queda ANULADO con anulacion_xubio PENDIENTE', ch.estado === 'ANULADO' && ch.anulacion_xubio === 'PENDIENTE', JSON.stringify(ch))
const pagoX2 = await registrar({ importe: 500, medio: 'CHEQUE', numero_cheque: 'C49002', fecha_acreditacion: dia(15), proveedor_id: pGomez })
check('[2] recargar ese N°: no lo reactiva (avisa que figura anulado) y el pago se carga igual', /figura anulado/.test((await val(`select aviso_cheque from pagos where id = $1`, [pagoX2])).aviso_cheque ?? '') && (await chequeDe('C49002')).estado === 'ANULADO')
// Administración marca a mano la anulación en Xubio (pasa a HECHA): el N° sigue usado en Xubio, no se reactiva
await db.query(`insert into usuarios (email, nombre, rol, todas_empresas) values ('adm@prueba.com', 'Adm', 'ADMINISTRACION', true) on conflict do nothing`)
await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: 'adm@prueba.com' })]); await db.exec(`set role authenticated`)
await db.query(`select marcar_anulacion_xubio_manual('CHEQUE', $1, 'Anulado en Xubio a mano')`, [(await chequeDe('C49002')).id])
await servidor()
check('[2] la anulación pasó a HECHA a mano', (await chequeDe('C49002')).anulacion_xubio === 'HECHA')
const pagoX3 = await registrar({ importe: 500, medio: 'CHEQUE', numero_cheque: 'C49002', fecha_acreditacion: dia(15), proveedor_id: pGomez })
check('[2] …y recargar ese N° sigue sin reactivarlo: avisa que figura anulado', /figura anulado/.test((await val(`select aviso_cheque from pagos where id = $1`, [pagoX3])).aviso_cheque ?? '') && (await chequeDe('C49002')).estado === 'ANULADO')
// Un cheque cargado por el robot (sin xubio_emision_id) tampoco se reactiva, y al anular su pago queda PENDIENTE
const pagoR = await registrar({ importe: 400, medio: 'ECHEQ', numero_cheque: 'E49006', fecha_acreditacion: dia(15), proveedor_id: pGomez })
await db.query(`update cheques set robot_numero_op = 'OP-ROBOT-1', robot_op_estado = 'SUBIDO' where numero = 'E49006'`)
await anular(pagoR)
check('[2] cheque cargado por el robot en Xubio: al anular su pago queda con la anulación PENDIENTE', (await chequeDe('E49006')).anulacion_xubio === 'PENDIENTE')

// Cheque compartido por dos pagos
const pagoS1 = await registrar({ importe: 1000, proveedor_id: pZapa }), pagoS2 = await registrar({ importe: 1000, proveedor_id: pZapa })
const cs = (await val(`insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, creado_por)
  values ('india', $1, 'ECHEQ', 'E49003', 'Zapateria', 2000, $2, $3, 'EMITIDO', 'prueba') returning id`, [cuenta, dia(-1), dia(20)])).id
await db.query(`insert into cheques_pagos (cheque_id, pago_id, importe) values ($1, $2, 1000), ($1, $3, 1000)`, [cs, pagoS1, pagoS2])
await anular(pagoS1)
check('[2] cheque compartido: al anular un pago el cheque sigue EMITIDO y solo se desvincula ese pago',
  (await chequeDe('E49003')).estado === 'EMITIDO' && (await val(`select string_agg(pago_id::text, ',') p from cheques_pagos where cheque_id = $1`, [cs])).p === pagoS2)
check('[2] …y el Flujo sigue con su salida', (await lineas(`origen_tipo = 'CHEQUE' and origen_id = $1`, [cs])).length === 1)
await anular(pagoS2)
check('[2] al anular también el otro pago, el cheque se anula', (await chequeDe('E49003')).estado === 'ANULADO')

// Cheque DEBITADO bloquea anular
const pagoD = await registrar({ importe: 700, medio: 'CHEQUE', numero_cheque: 'C49004', fecha_acreditacion: dia(5), proveedor_id: pZapa })
await db.query(`update cheques set estado = 'DEBITADO', debitado_en = $1 where numero = 'C49004'`, [hoy])
const eD = await TError(`select anular_pago($1, 'quería anular')`, [pagoD])
check('[2] con el cheque DEBITADO no se puede anular el pago (error claro)', /ya se debitó/.test(eD ?? ''), eD ?? '')
check('[2] …y no cambió nada: pago CARGADO, cheque DEBITADO', (await val(`select estado from pagos where id = $1`, [pagoD])).estado === 'CARGADO' && (await chequeDe('C49004')).estado === 'DEBITADO')

// v_ya no suma pagos anulados: un cheque vivo con un pago anulado todavía vinculado (como quedaba antes de 0049)
const cv = (await val(`insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, creado_por)
  values ('india', $1, 'ECHEQ', 'E49005', 'Zapateria', 1000, $2, $3, 'EMITIDO', 'prueba') returning id`, [cuenta, dia(-1), dia(20)])).id
const pagoViejo = await registrar({ importe: 1000, proveedor_id: pZapa })
await db.query(`insert into cheques_pagos (cheque_id, pago_id, importe) values ($1, $2, 1000)`, [cv, pagoViejo])
await db.query(`update pagos set estado = 'ANULADO' where id = $1`, [pagoViejo])
const pagoNuevo = await registrar({ importe: 1000, medio: 'ECHEQ', numero_cheque: 'E49005', fecha_acreditacion: dia(20), proveedor_id: pZapa })
const avN = (await val(`select aviso_cheque from pagos where id = $1`, [pagoNuevo])).aviso_cheque
check('[2] crear_cheque_de_pago no suma los pagos anulados: se vincula en vez de "no alcanza"', /quedó vinculado/.test(avN ?? ''), avN ?? '')

// ================================================================ [3] registrar_pago
const fR = await fila('Prueba 49 carrera', 'CTA 49 R')
const facR = await factura(pZapa, 1000, dF, 'CTA 49 R')
const antesPagos = (await val(`select count(*)::int n from pagos`)).n
const pr1 = await registrar({ importe: 800, proveedor_id: pZapa, cuenta_contable: 'CTA 49 R', factura_ids: [facR] })
const eR = await TError(`select registrar_pago($1)`, [{ empresa_id: 'india', fecha: dF, importe: 800, medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO PRUEBA', proveedor_id: pZapa, factura_ids: [facR] }])
check('[3] el segundo pago que junto con el primero supera lo pendiente falla claro', /supera lo pendiente/.test(eR ?? ''), eR ?? '')
check('[3] …y no deja un pago suelto: solo se agregó el primero, con su factura aplicada',
  (await val(`select count(*)::int n from pagos`)).n === antesPagos + 1 && (await val(`select count(*)::int n from pagos_facturas where pago_id = $1`, [pr1])).n === 1
  && (await val(`select pagado::float p from facturas where id = $1`, [facR])).p === 800)
const pr3 = await registrar({ importe: 200.8, proveedor_id: pZapa, cuenta_contable: 'CTA 49 R', factura_ids: [facR] })
check('[3] la tolerancia de $ 1 se mantiene (200,80 contra 200 pendientes)', (await val(`select count(*)::int n from pagos_facturas where pago_id = $1`, [pr3])).n === 1
  && (await val(`select estado from facturas where id = $1`, [facR])).estado === 'PAGADA')
const defReg = (await val(`select pg_get_functiondef('registrar_pago(jsonb)'::regprocedure) d`)).d
check('[3] registrar_pago bloquea las facturas (en orden por id) antes de validar y corta si queda importe sin aplicar',
  defReg.indexOf('for update') < defReg.indexOf('Validar todas las facturas') && /order by id for update/.test(defReg) && /v_restante > 1/.test(defReg))

// ================================================================ [4] cierre_del_dia
const fC1 = await fila('Prueba 49 cierre cubierta', 'CTA 49 C1'), fC2 = await fila('Prueba 49 cierre sin cubrir', 'CTA 49 C2')
await proy(fC1, 'Cubierta 49', -1000, dV, pGomez)
await proy(fC2, 'SinCubrir 49', -700, dV, pGomez)
const cuentaBanco = cuenta
await db.query(  // un pago de la hoja ya en Xubio (cuenta como REAL) que consume la proyección de la fila 1
  `insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, cuenta_origen_id, estado_xubio_pago, estado, gestion, cuenta_contable)
   values ('india', $1, $2, 1000, 'TRANSFERENCIA', 'prueba', $3, 'SUBIDO', 'CARGADO', 'HOJA', 'CTA 49 C1')`, [pGomez, dV, cuentaBanco])
const flujoC1 = await lineas(`origen_tipo = 'PROYECCION' and concepto = 'Cubierta 49'`), flujoC2 = await lineas(`origen_tipo = 'PROYECCION' and concepto = 'SinCubrir 49'`)
check('[4] el Flujo muestra la cubierta sin importe y la otra completa (hoy)', flujoC1.every((l) => Math.abs(l.i) < 0.005) && flujoC2.reduce((a, l) => a + l.i, 0) === -700, JSON.stringify([flujoC1, flujoC2]))
const cierre = (await val(`select cierre_del_dia($1, true) r`, [org])).r
const pIndia = (cierre.empresas.find((e) => e.empresa_id === 'india') ?? { proyecciones: [] }).proyecciones
check('[4] el cierre lista solo la proyección vencida no cubierta', pIndia.length === 1 && pIndia[0].concepto === 'SinCubrir 49' && Number(pIndia[0].importe) === -700, JSON.stringify(pIndia))
check('[4] …con fecha, fila y sin el empresa_id suelto', pIndia[0]?.fila === 'Prueba 49 cierre sin cubrir' && pIndia[0]?.fecha === dV && !('empresa_id' in (pIndia[0] ?? {})), JSON.stringify(pIndia[0]))
// Una proyección que alguien movió al futuro en la grilla ya no es vencida: no se lista
const pMov = await proy(await fila('Prueba 49 cierre movida', 'CTA 49 C3'), 'Movida 49', -300, dV, pZapa)
await T(`select ajustar_linea_flujo('PROYECCION', $1, $2, $3, null, false, 'la movió Santi')`, [pMov, dV, dF])
const cierre2 = (await val(`select cierre_del_dia($1, true) r`, [org])).r
const pIndia2 = (cierre2.empresas.find((e) => e.empresa_id === 'india') ?? { proyecciones: [] }).proyecciones
check('[4] la lista sigue la regla del Flujo: no aparece lo que el Flujo ya no muestra vencido', pIndia2.some((p) => p.concepto === 'SinCubrir 49') && !pIndia2.some((p) => p.concepto === 'Cubierta 49'), JSON.stringify(pIndia2))

// ================================================================ [5] Dos veces y permisos
const firmas = ['crear_cheque_de_pago', 'registrar_pago', 'anular_pago', 'cierre_del_dia']
const defs = async () => (await val(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p where p.proname = any($1)`, [firmas])).h
const antesDef = await defs()
let dos = null
try { await db.exec(sqlDe(f49)); await db.exec(sqlDe(f49)) } catch (e) { dos = e.message }
check('[5] 0049 se aplica dos veces más sin errores', dos === null, dos ?? '')
check('[5] …y las funciones quedan idénticas', antesDef === (await defs()))
const priv = await filas(`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') s
  from pg_proc p where p.proname = any($1)`, [firmas])
const esperado = { crear_cheque_de_pago: false, registrar_pago: true, anular_pago: true, cierre_del_dia: false }
check('[5] anon no ejecuta ninguna; authenticated solo registrar_pago y anular_pago; el servidor todas',
  priv.length === 4 && priv.every((x) => x.a === false && x.s === true && x.u === esperado[x.proname]), JSON.stringify(priv))
await comoAnon()
const eAnon = await error(`select anular_pago('00000000-0000-0000-0000-000000000000', 'x')`)
check('[5] anon no anula pagos', eAnon !== null && /permission denied|permiso/i.test(eAnon), eAnon ?? '')
await servidor()

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

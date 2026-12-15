// Pruebas de 0052: "otro movimiento" (transferencias y movimientos ya vinculados con su pago) no va a "A revisar", como en VBI+.
//   [1] Antes de 0052 el caso real: transferencias enviadas, compensación de saldos y un débito con pago quedaban A_REVISAR.
//   [2] 0052 corrige los ya importados: transferencias y vinculados pasan a INFORMATIVO (categoría SIN_CLASIFICAR, "Otro movimiento");
//       lo desconocido, el VEP/AFIP, la remunerada, los impuestos, el FCI y los gastos no cambian.
//   [3] Extracto nuevo (importar_extracto): mismo criterio; informa otros_movimientos; las cuentas propias por CUIT siguen reconociéndose.
//   [4] Vínculo posterior: con un pago, un cheque debitado o un lote lo saca de "A revisar"; si el pago se anula vuelve.
//   [5] Flujo, conciliación (Ok/F) y asientos dan igual antes y después; el control "A_REVISAR" cuenta solo lo que sigue a revisar.
//   + permisos, se corre dos veces, no usa current_date. Datos ficticios; las fechas salen de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0052.mjs supabase/migrations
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
const f52 = migraciones.find((x) => x.startsWith('0052'))
check('existe la migración 0052', !!f52)
for (const f of migraciones) {
  if (f === f52) break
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

// ---------------------------------------------------------------- Datos ficticios (estado de antes de 0052)
const hoy = (await val(`select hoy_ar()::text d`)).d
const hab = (await filas(`select d::date::text f from generate_series(hoy_ar() - 40, hoy_ar() - 1, interval '1 day') d where es_dia_habil(d::date) order by d`)).map((r) => r.f)
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values ('ctrl@prueba.com', 'Ctrl', 'CONTROLLER', true), ('teso@prueba.com', 'Teso', 'TESORERIA', true)`)
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
const hipo = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, cuit_banco, unidad_id, requiere_extracto) values ('beratung', 'HIPOTECARIO CC 0319', 'HIPOTECARIO', 'CC', '30999999991', $1, true) returning id`, [uBer])).id
const remu = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, cuit_banco, unidad_id, cuenta_madre_id, requiere_extracto) values ('beratung', 'REMUNERADA HIPOTECARIO', 'HIPOTECARIO', 'REMUNERADA', '30999999991', $1, $2, true) returning id`, [uBer, hipo])).id
const pagoDe = async (importe, fecha) => (await val(
  `insert into pagos (empresa_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, gestion)
   values ('beratung', $1, $2, 'TRANSFERENCIA', 'teso@prueba.com', 'ORDEN_PAGO', 'CARGADO', 'HOJA') returning id`, [fecha, importe])).id
const importar = async (cuenta, hash, movs) => (await val(`select importar_extracto($1) r`, [{ cuenta_origen_id: cuenta, usuario: 'teso@prueba.com', archivo: { nombre: hash, hash }, movimientos: movs }])).r
const mov = async (desc) => val(`select id, categoria, estado, regla_id, pago_id, cheque_id, destino_xubio, contraparte_cuenta_id from movimientos_bancarios where descripcion = $1`, [desc])
const D = {
  t1: 'N/D - TRANSF ENV INMEDIATA COELSA | 30700000001 PROVEEDOR UNO',
  t2: 'N/D - ENVIASTE UNA TRANSFERENCIA | 20111111112 JUAN PEREZ',
  t3: 'N/D - ENVIASTE TRANSF CASH OUT | 20222222223 ANA GOMEZ',
  t4: 'N/D - TRANSF COMPENSACION SALDOS',
  x1: 'N/D - DEBITO MISTERIOSO XYZ',
  x2: 'N/D - DEBITO RARO CON PAGO',
  v1: 'N/D - VEP AFIP TRANSF 30700000001',
  c1: 'C/D - TRANSF RECIBIDA CBU 20333333334',
  i1: 'N/D - IMP S/DEB LEY 25413',
  g1: 'N/D - COMISION MANTENIMIENTO CUENTA',
  f1: 'N/D - SUSCRIPCION FCI ALFA',
  p1: 'N/D - TRANSF A CUENTA CUIT 30-71807718-0 INDIA ADV',
}
await pagoDe(1000, hab[0]); await pagoDe(2000, hab[0]); await pagoDe(770, hab[0])
const r0 = await importar(hipo, 'H52-ANTES', [
  { fecha: hab[0], descripcion: D.t1, importe: -1000, saldo: 99000 },
  { fecha: hab[0], descripcion: D.t2, importe: -2000, saldo: 97000 },
  { fecha: hab[0], descripcion: D.t3, importe: -3000, saldo: 94000 },
  { fecha: hab[0], descripcion: D.t4, importe: -4000, saldo: 90000 },
  { fecha: hab[0], descripcion: D.x1, importe: -500, saldo: 89500 },
  { fecha: hab[0], descripcion: D.x2, importe: -770, saldo: 88730 },
  { fecha: hab[0], descripcion: D.v1, importe: -800, saldo: 87930 },
  { fecha: hab[0], descripcion: D.c1, importe: 900, saldo: 88830 },
  { fecha: hab[0], descripcion: D.i1, importe: -60, saldo: 88770 },
  { fecha: hab[0], descripcion: D.g1, importe: -300, saldo: 88470 },
  { fecha: hab[0], descripcion: D.f1, importe: -10000, saldo: 78470 },
  { fecha: hab[0], descripcion: D.p1, importe: -5000, saldo: 73470 }])
await importar(remu, 'R52-ANTES', [{ fecha: hab[0], descripcion: 'TRANSF RECIBIDA CBU 20444444445', importe: 100, saldo: 100 }])
const antes = {}
for (const k of Object.keys(D)) antes[k] = await mov(D[k])
const antesRem = await mov('TRANSF RECIBIDA CBU 20444444445')
check('[1] antes de 0052 las transferencias sin regla quedaban A_REVISAR (el caso real)', ['t1', 't2', 't3', 't4'].every((k) => antes[k].categoria === 'SIN_CLASIFICAR' && antes[k].estado === 'A_REVISAR'), JSON.stringify(['t1', 't2', 't3', 't4'].map((k) => antes[k].estado)))
check('[1] t1, t2 y x2 ya estaban enganchados con su pago', !!antes.t1.pago_id && !!antes.t2.pago_id && !!antes.x2.pago_id)
check('[1] la transferencia a un CUIT propio ya era "entre cuentas propias" (0041)', antes.p1.categoria === 'TRANSFERENCIA_PROPIA')

const SQL_FLUJO = `select origen_tipo, naturaleza, importe::float i, concepto, fecha::text f from flujo_lineas_entre(null, null, null, false) order by 1, 2, 4, 5, 3`
const SQL_CONC = `select cuenta_origen_id, fecha::text f, estado, saldo_calculado::float sc, saldo_extracto::float se, diferencia::float d from conciliacion_bancaria order by 1, 2`
const SQL_ASIENTOS = `select count(*)::int n, (count(*) filter (where destino_xubio = 'ASIENTO' and asiento_id is null))::int pend_asiento, (count(*) filter (where destino_xubio = 'COMPROBANTE'))::int comp from movimientos_bancarios`
const flujo = async () => { await como('ctrl@prueba.com'); try { return JSON.stringify(await filas(SQL_FLUJO)) } finally { await servidor() } }
const foto = async () => ({ flujo: await flujo(), flujoS: JSON.stringify(await filas(SQL_FLUJO)), conc: JSON.stringify(await filas(SQL_CONC)), asientos: JSON.stringify(await val(SQL_ASIENTOS)) })
const F0 = await foto()
check('hay líneas en el Flujo y filas de conciliación para comparar', JSON.parse(F0.flujo).length >= 1 && JSON.parse(F0.conc).length >= 1)
const ctrlRev = async () => (await val(`select count(*)::int n from control_bancos where control = 'A_REVISAR' and empresa_id = 'beratung'`)).n
const revAntes = await ctrlRev()

// ---------------------------------------------------------------- Aplicar 0052 (y dos veces)
try { await db.exec(sqlDe(f52)); check('0052 aplica', true) } catch (e) { check('0052 aplica', false, e.message); process.exit(1) }
const despues = {}
for (const k of Object.keys(D)) despues[k] = await mov(D[k])
const otro = (m) => m.categoria === 'SIN_CLASIFICAR' && m.estado === 'INFORMATIVO'
check('[2] las transferencias enviadas CON pago y la recibida sin regla quedan "otro movimiento" (INFORMATIVO)', ['t1', 't2', 'c1'].every((k) => otro(despues[k])), JSON.stringify(['t1', 't2', 'c1'].map((k) => despues[k].estado)))
check('[2] decisión de Brian: la enviada SIN pago y la compensación de saldos (débito sin pago) quedan A_REVISAR', ['t3', 't4'].every((k) => despues[k].categoria === 'SIN_CLASIFICAR' && despues[k].estado === 'A_REVISAR' && !despues[k].pago_id), JSON.stringify(['t3', 't4'].map((k) => despues[k].estado)))
check('[2] un débito sin ser transferencia pero ya vinculado con su pago también', otro(despues.x2))
check('[2] lo desconocido sin pago sigue A_REVISAR', despues.x1.estado === 'A_REVISAR' && despues.x1.categoria === 'SIN_CLASIFICAR')
check('[2] un VEP/AFIP con la palabra TRANSF no es una transferencia: sigue su regla de impuesto', despues.v1.categoria === antes.v1.categoria && despues.v1.estado === antes.v1.estado, JSON.stringify(despues.v1))
check('[2] impuesto, gasto, FCI y la transferencia propia no cambian', ['i1', 'g1', 'f1', 'p1'].every((k) => despues[k].categoria === antes[k].categoria && despues[k].estado === antes[k].estado && despues[k].destino_xubio === antes[k].destino_xubio))
const remD = await mov('TRANSF RECIBIDA CBU 20444444445')
check('[2] en una remunerada la transferencia sin pago no se toca (los intereses se clasifican desde A_REVISAR)', antesRem.estado === 'A_REVISAR' && remD.estado === 'A_REVISAR', JSON.stringify(remD))
check('[2] la corrección deja una auditoría con la cantidad', (await val(`select count(*)::int n from auditoria where accion = 'OTRO_MOVIMIENTO' and empresa_id = 'beratung'`)).n === 1)
const F1 = await foto()
check('[5] el Flujo (Controller y servidor) da igual antes y después', F1.flujo === F0.flujo && F1.flujoS === F0.flujoS)
check('[5] la conciliación (Ok/F) da igual', F1.conc === F0.conc)
check('[5] los asientos y comprobantes pendientes dan igual', F1.asientos === F0.asientos)
check('[5] el control "A_REVISAR" baja solo en lo que dejó de revisarse', (await ctrlRev()) === revAntes - 4, `${revAntes} -> ${await ctrlRev()}`)
try { await db.exec(sqlDe(f52)); check('0052 se puede correr dos veces', true) } catch (e) { check('0052 se puede correr dos veces', false, e.message) }
check('[2] la segunda corrida no cambia nada ni duplica la auditoría', JSON.stringify(await mov(D.t3)) === JSON.stringify(despues.t3) && (await val(`select count(*)::int n from auditoria where accion = 'OTRO_MOVIMIENTO'`)).n === 1)

// ---------------------------------------------------------------- 3. Extracto nuevo
const hab1 = hab[1], hab2 = hab[2]
const N = {
  t5: 'N/D - TRANSF ENV INMEDIATA COELSA | 30700000009 PROVEEDOR NUEVE',
  t6: 'N/D - ENVIASTE UNA TRANSFERENCIA | 20555555556 MARIA',
  x3: 'N/D - DEBITO SIN REGLA 1',
  x4: 'N/D - DEBITO SIN REGLA 2 NUMERADO',
  x5: 'N/D - DEBITO SIN REGLA 3 LOTE',
  p2: 'TRANSFERENCIA A 33716515929 BERATUNG',
  i2: 'N/D - IMP S/DEB LEY 25413 BIS',
  r1: 'C/D - TRANSF RECIBIDA 30700000077 CLIENTE',
  fp1: 'C/D - COMISION TRANSFERENCIA',
  fp2: 'C/D - DEB EMBARGO 123 TRANSF',
  fp3: 'C/D - ACRED PRESTAMO TRANSF',
}
const pagoT5 = await pagoDe(1500, hab1)
const r1 = await importar(hipo, 'H52-NUEVO', [
  { fecha: hab1, descripcion: N.t5, importe: -1500, saldo: 1 },
  { fecha: hab1, descripcion: N.t6, importe: -2500, saldo: 2 },
  { fecha: hab1, descripcion: N.x3, importe: -1234, saldo: 3 },
  { fecha: hab1, descripcion: N.x4, importe: -555, saldo: 4 },
  { fecha: hab1, descripcion: N.x5, importe: -1000, saldo: 5 },
  { fecha: hab1, descripcion: N.p2, importe: -777, saldo: 6 },
  { fecha: hab1, descripcion: N.i2, importe: -20, saldo: 7 },
  { fecha: hab1, descripcion: N.r1, importe: 300, saldo: 8 },
  { fecha: hab1, descripcion: N.fp1, importe: 50, saldo: 9 },
  { fecha: hab1, descripcion: N.fp2, importe: 60, saldo: 10 },
  { fecha: hab1, descripcion: N.fp3, importe: 70, saldo: 11 }])
const n = {}
for (const k of Object.keys(N)) n[k] = await mov(N[k])
check('[3] el extracto nuevo: la enviada con pago y la recibida sin regla son otro movimiento; la enviada sin pago se revisa', otro(n.t5) && !!n.t5.pago_id && otro(n.r1) && n.t6.estado === 'A_REVISAR' && n.t6.categoria === 'SIN_CLASIFICAR', JSON.stringify([n.t5, n.t6, n.r1]))
check('[3] comisión, embargo y préstamo con la palabra TRANSF (sin regla) quedan A_REVISAR', ['fp1', 'fp2', 'fp3'].every((k) => n[k].categoria === 'SIN_CLASIFICAR' && n[k].estado === 'A_REVISAR'), JSON.stringify(['fp1', 'fp2', 'fp3'].map((k) => n[k].estado)))
check('[3] lo desconocido sin pago queda A_REVISAR', n.x3.estado === 'A_REVISAR' && n.x4.estado === 'A_REVISAR' && n.x5.estado === 'A_REVISAR')
check('[3] el CUIT propio se sigue reconociendo como entre cuentas propias (no se lo come el otro movimiento)', n.p2.categoria === 'TRANSFERENCIA_PROPIA' && n.p2.estado === 'PENDIENTE', JSON.stringify(n.p2))
check('[3] el impuesto queda clasificado', n.i2.categoria === 'IMPUESTO' && n.i2.estado === 'PENDIENTE')
check('[3] el resultado informa a_revisar sin los otros movimientos y los otros_movimientos', r1.nuevos === 11 && r1.a_revisar === 7 && r1.otros_movimientos === 2 && r1.cuentas_propias === 1, JSON.stringify(r1))

// ---------------------------------------------------------------- 4. Vínculo posterior
const pagoX3 = await pagoDe(1234, hab1)
await db.query(`select conciliar_movimientos('beratung')`)
check('[4] el vínculo posterior con un pago saca el movimiento de "A revisar"', otro(await mov(N.x3)) && !!(await mov(N.x3)).pago_id)
await db.query(`update pagos set estado = 'ANULADO' where id = $1`, [pagoX3])
check('[4] si el pago se anula y no cumple más el criterio, vuelve a "A revisar"', (await mov(N.x3)).estado === 'A_REVISAR' && (await mov(N.x3)).pago_id === null)
const pagoX3b = await pagoDe(1234, hab1)
await db.query(`select conciliar_movimientos('beratung')`)
check('[4] con otro pago vuelve a "otro movimiento"', otro(await mov(N.x3)))
// Cheque debitado
const chq = (await val(`insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, debitado_en, creado_por)
  values ('beratung', $1, 'ECHEQ', '88880001', 'PROVEEDOR CHEQUE', 555, $2, $2, 'DEBITADO', $2, 'prueba') returning id`, [hipo, hab1])).id
await db.query(`select conciliar_movimientos('beratung')`)
check('[4] el cheque debitado vinculado también lo saca de "A revisar"', (await mov(N.x4)).cheque_id === chq && otro(await mov(N.x4)), JSON.stringify(await mov(N.x4)))
// Lote: un débito con 2 pagos (lo arma la conciliación; si no, se vincula a mano para probar el disparador)
const pa = await pagoDe(400, hab1), pb = await pagoDe(600, hab1)
await db.query(`select conciliar_movimientos('beratung')`)
const x5id = (await mov(N.x5)).id
const nLote = async () => (await val(`select count(*)::int n from movimientos_pagos where movimiento_id = $1`, [x5id])).n
if ((await nLote()) === 0) {
  await db.query(`insert into movimientos_pagos (movimiento_id, pago_id, importe) values ($1, $2, 400), ($1, $3, 600)`, [x5id, pa, pb])
}
check('[4] un débito cubierto por un lote de pagos sale de "A revisar"', (await nLote()) === 2 && otro(await mov(N.x5)), JSON.stringify(await mov(N.x5)))
await db.query(`delete from movimientos_pagos where movimiento_id = $1`, [x5id])
check('[4] si el lote se deshace vuelve a "A revisar"', (await mov(N.x5)).estado === 'A_REVISAR')
// La enviada sin pago (t6): con pago sale de A revisar; si el pago se anula vuelve
const pagoT6 = await pagoDe(2500, hab1)
await db.query(`select conciliar_movimientos('beratung')`)
check('[4] la transferencia enviada: al vincularle un pago sale de "A revisar"', otro(await mov(N.t6)) && !!(await mov(N.t6)).pago_id)
await db.query(`update pagos set estado = 'ANULADO' where id = $1`, [pagoT6])
check('[4] …y si se anula el pago vuelve a "A revisar"', (await mov(N.t6)).estado === 'A_REVISAR')
// El criterio por texto, directo
const tf = async (t) => (await val(`select es_transferencia_banco($1) v`, [t])).v
check('[3] es_transferencia_banco: palabras de transferencia sí; comisión, embargo, préstamo, IVA, cheque, 25413, VEP y subcadenas no', (await tf('TRANSFERENCIA RECIBIDA')) && (await tf('TRANSF. 30-71 VARIOS')) && (await tf('CBU 2850')) && !(await tf('RETRANSFERIDO X')) && !(await tf('COMISION TRANSFERENCIA')) && !(await tf('DEB EMBARGO TRANSF')) && !(await tf('ACRED PRESTAMO TRANSF')) && !(await tf('IVA TRANSF')) && !(await tf('CHEQUE TRANSF')) && !(await tf('IMP LEY 25413 TRANSF')) && !(await tf('VEP AFIP TRANSF')) && !(await tf('SEGURO TRANSF')) && !(await tf('SELLOS TRANSF')) && !(await tf('INTERESES TRANSF')) && !(await tf('PERCEPCION TRANSF')))
// Reclasificar sigue funcionando sobre un "otro movimiento"
await como('teso@prueba.com')
await db.query(`select reclasificar_movimiento($1, 'GASTO_BANCARIO', 'GASTOS BANCARIOS', null, 'NETO')`, [(await mov(N.t6)).id])
await servidor()
check('[4] reclasificar un "otro movimiento" lo pasa a clasificado como siempre', (await mov(N.t6)).categoria === 'GASTO_BANCARIO' && (await mov(N.t6)).estado === 'PENDIENTE')

// ---------------------------------------------------------------- Permisos y estilo
check('[permisos] las funciones nuevas no las ejecuta anon ni authenticated', !(await priv('anon', 'marcar_otros_movimientos(text, uuid)')) && !(await priv('authenticated', 'marcar_otros_movimientos(text, uuid)'))
  && !(await priv('authenticated', 'reevaluar_otro_movimiento(uuid)')) && !(await priv('anon', 'es_transferencia_banco(text)')) && !(await priv('authenticated', 'trg_otro_movimiento_vinculo()')))
check('[permisos] service_role sí', await priv('service_role', 'marcar_otros_movimientos(text, uuid)') && await priv('service_role', 'es_transferencia_banco(text)'))
check('[permisos] importar_extracto sigue siendo solo del servidor', !(await priv('authenticated', 'importar_extracto(jsonb)')) && !(await priv('anon', 'importar_extracto(jsonb)')) && (await priv('service_role', 'importar_extracto(jsonb)')))
check('[permisos] reconocer_cuentas_propias: authenticated sí, anon no', (await priv('authenticated', 'reconocer_cuentas_propias(text, date)')) && !(await priv('anon', 'reconocer_cuentas_propias(text, date)')))
await comoAnon()
check('[permisos] anon no puede importar ni marcar', (await error(`select marcar_otros_movimientos('beratung', null)`)) !== null && (await error(`select importar_extracto('{}'::jsonb)`)) !== null)
await servidor()
check('[estilo] ninguna función nueva usa current_date', (await val(`select count(*)::int n from pg_proc p where p.proname in ('es_transferencia_banco', 'es_otro_movimiento', 'marcar_otros_movimientos', 'reevaluar_otro_movimiento', 'trg_otro_movimiento_vinculo', 'importar_extracto', 'reconocer_cuentas_propias') and p.pronamespace = 'public'::regnamespace and p.prosrc ~* 'current_date'`)).n === 0)
check('[estilo] las nuevas son SECURITY DEFINER con search_path fijo', (await val(`select count(*)::int n from pg_proc p where p.proname in ('es_otro_movimiento', 'marcar_otros_movimientos', 'reevaluar_otro_movimiento', 'trg_otro_movimiento_vinculo') and p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proconfig::text like '%search_path=public%'`)).n === 4)

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

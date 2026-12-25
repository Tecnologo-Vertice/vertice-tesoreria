// Pruebas de 0064: Tesorería en el Flujo (C-29), estados de cheque Devolución / Vencido / Roll (B-C6), cheque debitado sin vincular
// contado una sola vez en el Flujo, marcar_ralpharma con exigir_empresa y robot_subidos (acción "subidos" del robot).
//   [1] Antes de 0064 Tesorería no puede mover ni ajustar el Flujo; después sí (misma lista que Administración y Controller), con auditoría
//       y respetando sus empresas; Dirección y Aprobador siguen sin poder; el saldo manual sigue siendo de Administración y Admin.
//   [2] Cheques: Devolución, Vencido y Roll salen del Flujo y de "ya cubierto"; no se marcan debitados; se vuelven a abrir; Tesorería puede,
//       Dirección no; un cheque debitado no cambia de estado.
//   [3] Flujo: un cheque emitido y el movimiento del banco sin vínculo que es su débito se cuentan UNA vez; el resto no cambia
//       (hash de todas las líneas que no son de esta prueba, antes y después).
//   [4] marcar_ralpharma respeta las empresas de la persona.
//   [5] robot_subidos: agrupa por empresa y N° de OP, respeta ventana, anulados y empresas sin robot; solo la ejecuta el servidor.
//   + 0064 se corre dos veces, permisos, sin current_date (fechas desde hoy_ar() y días hábiles).
// Uso (desde demo/): node supabase/pruebas/probar_0064.mjs supabase/migrations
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
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const como = async (email) => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })]); if (email) await db.exec(`set role authenticated`) }
const ROL = /Tu rol \(/
const ACCESO = /No tenés acceso/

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
const f64 = migraciones.find((x) => x.startsWith('0064'))
check('existe la migración 0064', !!f64)
for (const f of migraciones) {
  if (f >= f64) break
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
const esHabil = async (d) => (await val(`select es_dia_habil($1::date) h`, [d])).h
let kF = 6; while (!(await esHabil(dia(kF)))) kF++
const dF = dia(kF)                                                   // un día hábil futuro
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('adm@prueba.com', 'Adm', 'ADMINISTRACION', true),
    ('dir@prueba.com', 'Dirección', 'DIRECCION', true), ('aprob@prueba.com', 'Aprob', 'APROBADOR', true),
    ('tesober@prueba.com', 'Teso Beratung', 'TESORERIA', false), ('admber@prueba.com', 'Adm Beratung', 'ADMINISTRACION', false);
  insert into usuarios_empresas (email, empresa_id) values ('tesober@prueba.com', 'beratung'), ('admber@prueba.com', 'beratung');
`)
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const fAlq = (await val(`insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'india', 320, 'CUENTA', 'GASTOS_OPERATIVOS', 'Alquiler 64', 'ALQUILER 64') returning id`, [uIndia])).id
const cuenta = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ('india', 'BANCO PRUEBA64', 'BANCO64', 'CC', $1, false) returning id`, [uIndia])).id
const U = '00000000-0000-0000-0000-000000000001'
const proyArgs = { empresa_id: 'india', unidad_id: uIndia, fila_id: fAlq, concepto: 'Alquiler 64', importe: -1000, fecha_inicio: dF, recurrencia: 'UNICA' }

// ---- Datos del punto [3], armados ANTES de 0064 (para comparar el Flujo antes y después)
const cheque = async (numero, importe, estado, extra = {}) => (await val(
  `insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, debitado_en, creado_por)
   values ('india', $1, 'ECHEQ', $2, 'Beneficiario 64', $3, $4, $5, $6, $7, 'prueba') returning id`,
  [cuenta, numero, importe, dia(-30), extra.fechaPago ?? dia(kF), estado, estado === 'DEBITADO' ? (extra.debitado ?? dia(-3)) : null])).id
let hn = 0
const mov = async (desc, importe, fecha, extra = {}) => (await val(
  `insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado, numero_cheque, cheque_id)
   values ('india', $1, $2, $3, $4, $5, 'CHEQUE_PAGADO', 'PENDIENTE', $6, $7) returning id`,
  [cuenta, fecha, desc, importe, 'H64-' + hn++, extra.numero ?? null, extra.cheque ?? null])).id
await mov('DEB 6401', -100000, dia(-3)); await cheque('6401', 100000, 'DEBITADO', { debitado: dia(-3) })                       // debitado: la conciliación lo vincula sola (cuenta una vez antes y después)
await cheque('6402', 250000, 'EMITIDO', { fechaPago: dia(-3) }); await mov('DEB 6402', -250000, dia(-2))                                                // pareado: emitido sin vínculo
await cheque('6403', 70000, 'EMITIDO', { fechaPago: dia(-3) }); await cheque('6404', 70000, 'EMITIDO', { fechaPago: dia(-3) }); await mov('DEB 6403', -70000, dia(-2))          // ambiguo: dos cheques, un movimiento
const c5 = await cheque('6405', 90000, 'DEBITADO', { debitado: dia(-4) }); const m5 = await mov('DEB 6405', -90000, dia(-4), { cheque: c5 })
await db.query(`update cheques set movimiento_id = $1 where id = $2`, [m5, c5])                                                  // bien vinculado: ya contaba una vez
await cheque('6406', 45000, 'EMITIDO', { fechaPago: dia(-3) }); await mov('DEB 6406', -45000, dia(-2), { numero: '6406' })                              // el movimiento trae número de cheque: no se empareja
await cheque('6407', 33000, 'DEBITADO', { debitado: dia(-3) }); await mov('DEB 6407', -33000, dia(-15))                         // fechas lejanas: no se empareja
// Pagos entre cuentas propias (0062): uno que espera su Xubio (línea PROYECTADO) y uno ya contabilizado (línea REAL)
const pagoEC = (desc, estado, xubio) => db.query(
  `insert into pagos (empresa_id, fecha, importe, medio, cuenta_origen, cuenta_origen_id, descripcion, cuenta_contable, forma_carga_xubio, estado, cargado_por, proveedor_destino, entre_cuentas, xubio_id, contabilizado_por, gestion)
   values ('india', $1, 7777, 'TRANSFERENCIA', 'BANCO PRUEBA64', $2, $3, 'BANCO DESTINO', 'ASIENTO_MANUAL', $4::estado_pago, 'prueba', 'India', true, $5, $6, 'SISTEMA')`,
  [dia(-1), cuenta, desc, estado, xubio, xubio ? 'prueba' : null])
await pagoEC('EC64 espera', 'CARGADO', null)
await pagoEC('EC64 contabilizado', 'CONTABILIZADO', 'OP-EC64')
const lineasEC = async () => (await filas(`select naturaleza n, origen_tipo t from flujo_lineas_entre($1, $2, null, false) where concepto like '%EC64%' order by 1, 2`, [dia(-60), dia(90)])).map((x) => x.t + ':' + x.n)
const antesEC = await lineasEC()
const contar = async () => {
  const r = await filas(`select concepto, origen_tipo t, naturaleza n from flujo_lineas_entre($1, $2, null, false)
                         where concepto like 'Cheque 64%' or concepto like 'DEB 64%' order by concepto, origen_tipo`, [dia(-60), dia(90)])
  const por = {}
  for (const x of r) { const k = x.concepto.replace(/^(Cheque|DEB) /, ''); (por[k] ??= []).push(x.t + ':' + x.n) }
  return por
}
const hashResto = async () => (await val(
  `select md5(coalesce(string_agg(t, '|' order by t), '')) h, count(*)::int n from (
     select concat_ws(';', origen_tipo, origen_id, ocurrencia, naturaleza, fila_id, fecha, fecha_calculada, importe, contraparte, concepto, vencido, ajustada) t
     from flujo_lineas_entre(null, null, null, false) where not (concepto like 'Cheque 64%' or concepto like 'DEB 64%' or concepto like '%EC64%')) x`))
const antesPor = await contar()
const antesHash = await hashResto()
const cant = (por, k) => (por[k] ?? []).length
check('[3] antes de 0064 el emitido sin vincular se contaba dos veces (cheque + movimiento) y el debitado ya lo vinculaba la conciliación', cant(antesPor, '6402') === 2 && cant(antesPor, '6401') === 1, JSON.stringify(antesPor))

// ---- Antes de 0064: Tesorería no puede (para comparar con lo de después)
await como('teso@prueba.com')
const eAntes = await error(`select crear_proyeccion($1)`, [proyArgs])
check('[1] antes de 0064 Tesorería no puede crear una proyección (error de rol)', eAntes !== null && ROL.test(eAntes), eAntes ?? 'no falló')
await servidor()

// ---------------------------------------------------------------- Aplicar 0064 (y otra vez)
try { await db.exec(sqlDe(f64)); check('0064 aplica', true) } catch (e) { check('0064 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f64)); check('0064 se puede correr dos veces', true) } catch (e) { check('0064 se puede correr dos veces', false, e.message) }
await servidor()
for (const f of migraciones.filter((x) => x > f64)) { try { await db.exec(sqlDe(f)) } catch (e) { check(`migración posterior ${f}`, false, e.message) } }

// ================================================================ [1] Tesorería en el Flujo
await como('teso@prueba.com')
const idProy = (await val(`select crear_proyeccion($1) id`, [proyArgs])).id
check('[1] Tesorería crea una proyección', !!idProy)
check('[1] Tesorería mueve la fecha de una ocurrencia (ajustar_linea_flujo)',
  (await error(`select ajustar_linea_flujo('PROYECCION', $1, $2, $3, null, false, 'prueba')`, [idProy, dF, dia(kF + 7)])) === null
  && (await val(`select count(*)::int n from flujo_ajustes where origen_id = $1 and reemplazado_en is null`, [idProy])).n === 1)
check('[1] Tesorería restaura esa línea (restaurar_linea_flujo)', (await error(`select restaurar_linea_flujo('PROYECCION', $1, $2)`, [idProy, dF])) === null)
check('[1] Tesorería edita una proyección (cambiar_proyeccion) y la da de baja (cancelar_proyeccion)',
  (await error(`select cambiar_proyeccion($1, $2, 'SOLO_ESTA', 'EDITAR', 1500, null, 'prueba')`, [idProy, dF])) === null
  && (await error(`select cancelar_proyeccion($1, 'prueba')`, [idProy])) === null)
const idProy2 = (await val(`select crear_proyeccion($1) id`, [proyArgs])).id
check('[1] Tesorería pausa y activa una proyección (0057)', (await error(`select cambiar_estado_proyeccion($1, 'PAUSADA')`, [idProy2])) === null && (await error(`select cambiar_estado_proyeccion($1, 'ACTIVA')`, [idProy2])) === null)
for (const [n, sql, p] of [
  ['cargar_gastos_mes', `select cargar_gastos_mes($1, 2026, 11, 'x', '[]'::jsonb)`, [uIndia]],
  ['marcar_fila_flujo', `select marcar_fila_flujo($1, true, false)`, [fAlq]],
  ['sacar_foto_flujo_unidad', `select sacar_foto_flujo_unidad($1)`, [uIndia]],
  ['sacar_fotos_flujo', `select sacar_fotos_flujo()`, []],
]) { const e = await error(sql, p); check(`[1] Tesorería: ${n} no falla por el rol`, e === null || !ROL.test(e), e ?? '') }
await servidor()
check('[1] quedó la auditoría de lo que hizo Tesorería', (await val(`select count(*)::int n from auditoria where usuario = 'Teso'`)).n >= 3)
// respeta sus empresas
await como('tesober@prueba.com')
const eEmp = await error(`select crear_proyeccion($1)`, [proyArgs])
check('[1] Tesorería de otra empresa no crea una proyección de India (exigir_empresa)', eEmp !== null && ACCESO.test(eEmp), eEmp ?? 'no falló')
// los demás
for (const quien of ['dir@prueba.com', 'aprob@prueba.com']) {
  await como(quien)
  const e1 = await error(`select crear_proyeccion($1)`, [proyArgs]), e2 = await error(`select ajustar_linea_flujo('PROYECCION', $1, $2, $3, null, false, 'x')`, [idProy2, dF, dia(kF + 1)])
  check(`[1] ${quien.split('@')[0]} sigue sin poder tocar el Flujo`, ROL.test(e1 ?? '') && ROL.test(e2 ?? ''), `${e1} / ${e2}`)
}
await como('teso@prueba.com')
const eSaldo = await error(`select registrar_saldo($1, $2, 1)`, [cuenta, hoy])
check('[1] el saldo manual sigue sin ser de Tesorería', eSaldo !== null && ROL.test(eSaldo), eSaldo ?? 'no falló')
await como('adm@prueba.com')
check('[1] Administración sigue pudiendo', (await error(`select ajustar_linea_flujo('PROYECCION', $1, $2, $3, null, false, 'adm')`, [idProy2, dF, dia(kF + 1)])) === null)
await servidor()

// ================================================================ [2] Estados de cheque
await como('teso@prueba.com')
const pg1 = (await val(`select registrar_pago($1) id`, [{ empresa_id: 'india', fecha: hoy, importe: 1000, medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO PRUEBA64', forma_carga_xubio: 'SALIDA_FONDOS' }])).id
const argsCheque = (numero) => ({ empresa_id: 'india', cuenta_origen_id: cuenta, tipo: 'ECHEQ', numero, beneficiario: 'Beneficiario 64', importe: 1000, fecha_emision: hoy, fecha_pago: dF, origen: 'PAGO', pagos: [{ pago_id: pg1, importe: 1000 }] })
const emitir = (numero) => val(`select emitir_cheque($1) id`, [argsCheque(numero)])
const ch1 = (await emitir('6490')).id
const eDoble = await error(`select emitir_cheque($1)`, [argsCheque('6491')])
check('[2] un pago cubierto por un cheque abierto no admite otro (como antes)', eDoble !== null && /ya está cubierto/.test(eDoble), eDoble ?? 'no falló')
await servidor()
const lineaCheque = async (id) => (await val(`select count(*)::int n from flujo_lineas_entre($1, $2, null, false) where origen_tipo = 'CHEQUE' and origen_id = $3`, [dia(-60), dia(120), id])).n
check('[2] el cheque emitido está en el Flujo (PROYECTADO)', (await lineaCheque(ch1)) === 1)
for (const est of ['DEVOLUCION', 'VENCIDO', 'ROLL']) {
  await como('teso@prueba.com')
  const e = await error(`select cambiar_estado_cheque($1, $2, $3)`, [ch1, est, 'motivo ' + est])
  await servidor()
  const d = await val(`select estado, observaciones from cheques where id = $1`, [ch1])
  check(`[2] Tesorería pasa el cheque a ${est}: queda ese estado, con el motivo y fuera del Flujo`, e === null && d.estado === est && d.observaciones.includes('motivo ' + est) && (await lineaCheque(ch1)) === 0, `${e} ${JSON.stringify(d)}`)
  await como('teso@prueba.com')
  const eVolver = await error(`select cambiar_estado_cheque($1, 'EMITIDO', 'vuelve')`, [ch1])
  await servidor()
  check(`[2] y lo vuelve a abrir desde ${est}: vuelve al Flujo`, eVolver === null && (await val(`select estado from cheques where id = $1`, [ch1])).estado === 'EMITIDO' && (await lineaCheque(ch1)) === 1, eVolver ?? '')
}
await como('teso@prueba.com')
await error(`select cambiar_estado_cheque($1, 'ROLL', 'cambio de cheque')`, [ch1])
const eDeb = await error(`select marcar_cheque_debitado($1, '6490', $2, null)`, [ch1, hoy])
check('[2] un cheque en Roll no se marca debitado', eDeb !== null && /está ROLL/.test(eDeb), eDeb ?? 'no falló')
const ch2 = (await emitir('6492')).id
check('[2] con el cheque en Roll se puede emitir el que lo reemplaza para el mismo pago', !!ch2)
const eAbrir = await error(`select cambiar_estado_cheque($1, 'EMITIDO', 'x')`, [ch2])
check('[2] un cheque ya abierto no se "vuelve a abrir"', eAbrir !== null && /solo se vuelve a abrir/.test(eAbrir), eAbrir ?? 'no falló')
check('[2] estado inválido (ANULADO / DEBITADO por esta vía)', (await error(`select cambiar_estado_cheque($1, 'ANULADO', 'x')`, [ch2])) !== null && (await error(`select cambiar_estado_cheque($1, 'DEBITADO', 'x')`, [ch2])) !== null)
await error(`select marcar_cheque_debitado($1, '6492', $2, null)`, [ch2, hoy])
const eDebitado = await error(`select cambiar_estado_cheque($1, 'VENCIDO', 'x')`, [ch2])
check('[2] un cheque debitado no pasa a Vencido', eDebitado !== null && /está DEBITADO/.test(eDebitado), eDebitado ?? 'no falló')
await como('dir@prueba.com')
const eDir = await error(`select cambiar_estado_cheque($1, 'VENCIDO', 'x')`, [ch1])
check('[2] Dirección no cambia estados de cheque', eDir !== null && ROL.test(eDir), eDir ?? 'no falló')
await como('tesober@prueba.com')
const eEmpCh = await error(`select cambiar_estado_cheque($1, 'VENCIDO', 'x')`, [ch1])
check('[2] Tesorería de otra empresa no cambia el estado del cheque de India', eEmpCh !== null && ACCESO.test(eEmpCh), eEmpCh ?? 'no falló')
await servidor()
check('[2] queda la auditoría CHEQUE_ESTADO', (await val(`select count(*)::int n from auditoria where accion = 'CHEQUE_ESTADO'`)).n >= 6)
check('[2] la tabla acepta los 8 estados y rechaza uno inventado',
  (await error(`update cheques set estado = 'VENCIDO' where id = $1`, [ch1])) === null && (await error(`update cheques set estado = 'INVENTADO' where id = $1`, [ch1])) !== null)
const defSaldo = (await val(`select pg_get_functiondef('flujo_saldo_actual_entre(date,date)'::regprocedure) d`)).d
check('[2] el saldo actual (0042) tampoco debita los cheques en Devolución, Vencido o Roll', /DEVOLUCION/.test(defSaldo) && /VENCIDO/.test(defSaldo) && /ROLL/.test(defSaldo))

// ================================================================ [3] Flujo: una sola vez
const despuesPor = await contar()
const despuesHash = await hashResto()
check('[3] el debitado (vinculado solo por la conciliación) sigue contando una vez', JSON.stringify(despuesPor['6401']) === JSON.stringify(antesPor['6401']), JSON.stringify(despuesPor['6401']))
check('[3] emitido sin vincular + su débito del banco: una sola línea (la del banco)', cant(despuesPor, '6402') === 1 && despuesPor['6402'][0].startsWith('MOVIMIENTO'), JSON.stringify(despuesPor['6402']))
check('[3] dos cheques iguales y un solo débito: no se empareja (siguen las 3 líneas)', cant(despuesPor, '6403') === cant(antesPor, '6403') && cant(despuesPor, '6404') === cant(antesPor, '6404'), JSON.stringify([despuesPor['6403'], despuesPor['6404']]))
check('[3] el cheque bien vinculado sigue contando una vez', cant(despuesPor, '6405') === 1 && cant(antesPor, '6405') === 1)
check('[3] un débito con número de cheque no se empareja a ciegas', JSON.stringify(despuesPor['6406']) === JSON.stringify(antesPor['6406']))
check('[3] debitado y movimiento con fechas lejanas: no se empareja (ni lo vincula la conciliación)', JSON.stringify(despuesPor['6407']) === JSON.stringify(antesPor['6407']))
// El Flujo "de antes" no tenía los cheques 6490 a 6492 ni las proyecciones de [1]: se comparan sin ellos.
const hashResto2 = (await val(
  `select md5(coalesce(string_agg(t, '|' order by t), '')) h, count(*)::int n from (
     select concat_ws(';', origen_tipo, origen_id, ocurrencia, naturaleza, fila_id, fecha, fecha_calculada, importe, contraparte, concepto, vencido, ajustada) t
     from flujo_lineas_entre(null, null, null, false)
     where not (concepto like 'Cheque 64%' or concepto like 'DEB 64%' or concepto like 'Alquiler 64%' or concepto like '%EC64%' or fila_id = $1)) x`, [fAlq]))
check('[3] el resto del Flujo da exactamente igual antes y después de 0064', antesHash.h === hashResto2.h && antesHash.n === hashResto2.n && despuesHash.n >= antesHash.n, JSON.stringify([antesHash, hashResto2]))
check('[3] con solo lo real (p_solo_real) sigue andando', (await val(`select count(*)::int n from flujo_lineas_entre($1, $2, null, true)`, [dia(-60), dia(90)])).n >= 1)

check('[3b] antes de 0064 los pagos entre cuentas propias aparecían en el Flujo', antesEC.length >= 1, JSON.stringify(antesEC))
check('[3b] después de 0064 un pago entre cuentas propias (esperando Xubio o contabilizado) no cambia el Flujo: no tiene líneas de pago', (await lineasEC()).every((x) => x.startsWith('MOVIMIENTO')), JSON.stringify(await lineasEC()))

// ================================================================ [4] marcar_ralpharma
const pRal = (await val(`insert into pagos (empresa_id, fecha, importe, medio, cargado_por, estado, gestion) values ('india', $1, 500, 'TRANSFERENCIA', 'prueba', 'PENDIENTE_RALPHARMA', 'SISTEMA') returning id`, [hoy])).id
await como('admber@prueba.com')
const eRal = await error(`select marcar_ralpharma($1)`, [pRal])
check('[4] Administración de otra empresa no marca un pago de India (exigir_empresa)', eRal !== null && ACCESO.test(eRal), eRal ?? 'no falló')
await como('teso@prueba.com')
const eRalTeso = await error(`select marcar_ralpharma($1)`, [pRal])
check('[4] Tesorería sigue sin poder (rol)', eRalTeso !== null && ROL.test(eRalTeso), eRalTeso ?? '')
await como('adm@prueba.com')
check('[4] Administración con la empresa lo marca', (await error(`select marcar_ralpharma($1)`, [pRal])) === null && (await val(`select xubio_id from pagos where id = $1`, [pRal])).xubio_id === 'RALPHARMA')
const eNada = await error(`select marcar_ralpharma($1)`, [U])
check('[4] un pago que no existe da el mismo mensaje de siempre', eNada !== null && /no está pendiente de Ralpharma/.test(eNada), eNada ?? '')
await servidor()

// ================================================================ [5] robot_subidos
const org = (await val(`select organizacion_id o from empresas where id = 'india'`)).o
await db.query(`update empresas set robot_echeqs = true, erp = 'XUBIO' where id = 'india'`)
await db.query(`update empresas set robot_echeqs = false where id = 'beratung'`)
const pagoRobot = async (o = {}) => (await val(
  `insert into pagos (empresa_id, fecha, importe, medio, cargado_por, estado, gestion, estado_xubio_pago, robot_echeq_en, numero_cheque, proveedor_destino, xubio_detalle)
   values ($1, $2, $3, 'ECHEQ', 'prueba', 'CARGADO', 'SISTEMA', 'SUBIDO', $4::timestamptz, $5, 'Destino Ficticio', $6) returning id`,
  [o.empresa ?? 'india', hoy, o.importe ?? 1000, o.en ?? new Date().toISOString(), o.cheque ?? '7001', o.detalle ?? 'Xubio: Orden de pago registrada'])).id
const chRobot = async (numero, op, pagos, estadoOp = 'SUBIDO') => {
  const c = await cheque(numero, pagos.reduce((a, p) => a + p[1], 0), 'EMITIDO')
  await db.query(`update cheques set robot_numero_op = $1, robot_op_estado = $2, robot_op_modo = 'real' where id = $3`, [op, estadoOp, c])
  for (const [pg, imp] of pagos) await db.query(`insert into cheques_pagos (cheque_id, pago_id, importe) values ($1, $2, $3)`, [c, pg, imp])
  return c
}
const rA1 = await pagoRobot({ importe: 600, cheque: '7001' }), rA2 = await pagoRobot({ importe: 400, cheque: '7001' })
await chRobot('7001', 'X-0001-00007001', [[rA1, 600], [rA2, 400]])
const rB = await pagoRobot({ importe: 250, cheque: '7002', detalle: 'Xubio: Orden de pago registrada · FALTA APLICAR' })
await chRobot('7002', 'X-0001-00007002', [[rB, 250]], 'SUBIDO_SIN_APLICAR')
const rVieja = await pagoRobot({ importe: 111, cheque: '7003', en: new Date(Date.now() - 40 * 86400000).toISOString() })
await chRobot('7003', 'X-0001-00007003', [[rVieja, 111]])
const rAnul = await pagoRobot({ importe: 222, cheque: '7004' }); await chRobot('7004', 'X-0001-00007004', [[rAnul, 222]])
await db.query(`update pagos set estado = 'ANULADO' where id = $1`, [rAnul])
const rBer = await pagoRobot({ empresa: 'beratung', importe: 333, cheque: '7005' })
await db.query(`update pagos set numero_op = 'X-0001-00007005' where id = $1`, [rBer])
await pagoRobot({ importe: 444, cheque: '7006' })                     // sin N° de OP: no hay qué buscar en Xubio
const r = (await val(`select robot_subidos($1, 30) r`, [org])).r
const g1 = r.find((x) => x.numeroOP === 'X-0001-00007001'), g2 = r.find((x) => x.numeroOP === 'X-0001-00007002')
check('[5] agrupa por OP: un cheque que paga dos pagos es un solo grupo con el importe sumado', !!g1 && g1.importe === 1000 && g1.filas.length === 2 && g1.cheque === '7001', JSON.stringify(g1))
check('[5] trae empresa, proveedor y fecha del robot', g1?.proveedor === 'Destino Ficticio' && /^\d{4}-\d{2}-\d{2}$/.test(g1?.fechaRobot ?? '') && typeof g1?.empresa === 'string' && g1.empresa !== '', JSON.stringify(g1))
check('[5] marca faltaAplicar cuando la OP quedó sin aplicar', g2?.faltaAplicar === true && g1?.faltaAplicar === false, JSON.stringify([g1?.faltaAplicar, g2?.faltaAplicar]))
check('[5] deja afuera la vieja (más de 30 días), la anulada, la de una empresa sin robot y la que no tiene N° de OP', r.length === 2, JSON.stringify(r.map((x) => x.numeroOP)))
check('[5] con 90 días entra la vieja', (await val(`select jsonb_array_length(robot_subidos($1, 90)) n`, [org])).n === 3)
check('[5] sin datos devuelve una lista vacía (no null)', (await val(`select robot_subidos('00000000-0000-0000-0000-0000000000ff', 30) r`)).r.length === 0)
await como('teso@prueba.com')
const eRobot = await error(`select robot_subidos($1, 30)`, [org])
check('[5] solo el servidor la ejecuta: una persona logueada no', eRobot !== null && /permission denied|permiso/i.test(eRobot), eRobot ?? 'no falló')
await servidor()

// ================================================================ Permisos
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p
for (const fn of ['cambiar_estado_cheque(uuid,text,text)', 'marcar_ralpharma(uuid)', 'emitir_cheque(jsonb)', 'flujo_lineas_entre(date,date,uuid,boolean)', 'flujo_saldo_actual_entre(date,date)',
  'ajustar_linea_flujo(text,uuid,text,date,numeric,boolean,text)', 'crear_proyeccion(jsonb)', 'cambiar_estado_proyeccion(uuid,text)', 'sacar_fotos_flujo(uuid,boolean)']) {
  check(`permisos de ${fn}: authenticated y service_role sí, anon no`, (await priv('authenticated', fn)) && (await priv('service_role', fn)) && !(await priv('anon', fn)))
}
check('permisos de robot_subidos: solo service_role', (await priv('service_role', 'robot_subidos(uuid,integer)')) && !(await priv('authenticated', 'robot_subidos(uuid,integer)')) && !(await priv('anon', 'robot_subidos(uuid,integer)')))
check('0064 no usa current_date', !/current_date/i.test(readFileSync(join(dir, f64), 'utf8')))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

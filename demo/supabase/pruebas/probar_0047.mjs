// Pruebas de 0047: el Flujo con pagos asociados a una proyección (no descuentan dos veces) y pagos cargados en la app (siguen contando).
//   [A] Pago asociado a una proyección: cuando pasa a REAL, la proyección queda con el resto (el ajuste de 0041) y el pago no la consume
//       otra vez. Sin asociar sigue consumiendo como en 0046. Asociado que todavía espera: el Flujo sigue con la proyección completa.
//   [B] Pago cargado sin Xubio: línea PROYECTADO de origen PAGO ("Pago cargado, falta Xubio"); al pasar a REAL queda solo la REAL; anulado,
//       vuelve la factura; con fecha pasada va a hoy vencido; caja y pagos con débito del banco no se duplican.
//   [C] Pagos HOJA: el Flujo no cambia (misma cantidad y mismo md5 antes y después de 0047).
// Combina funciones de 0041 (registrar_pago, anular_pago, descuento de proyección) y 0046 (consumo). Datos ficticios; fechas de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0047.mjs supabase/migrations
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
const comoAnon = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`); await db.exec(`set role anon`) }
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const comoTeso = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: 'teso@prueba.com' })]); await db.exec(`set role authenticated`) }
// Llama a una función de la app como Tesorería y vuelve al servidor (el resto de las consultas corre sin RLS).
const T = async (sql, p = []) => { await comoTeso(); try { return (await db.query(sql, p)).rows[0] } finally { await servidor() } }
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
// Todas las migraciones menos la 0047 (y las que vengan después): con ellas se arma lo "de antes" (0046) para comparar.
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '0047').sort()) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
check('migraciones anteriores a 0047 aplican', true)

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const esHabil = async (d) => (await val(`select es_dia_habil($1::date) h`, [d])).h
const habilHoy = (await val(`select dia_habil_desde(hoy_ar())::text d`)).d
let kF = 7; while (!(await esHabil(dia(kF)))) kF++          // un día hábil futuro (a menos de 30 días: se puede asociar)
let kV = -10; while (!(await esHabil(dia(kV)))) kV--        // y uno pasado dentro de los 45 días
const dF = dia(kF), dV = dia(kV)
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values ('teso@prueba.com', 'Teso', 'TESORERIA', true);
`)
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const cuentaBanco = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ('india', 'BANCO PRUEBA', 'BANCO47', 'CC', $1, false) returning id`, [uIndia])).id
const prov = async (cuit, nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuit, nombre])).id
const pGomez = await prov('30700000471', 'Estudio Gomez SRL'), pZapa = await prov('30700000472', 'Zapateria Norte SA'), pOtro = await prov('30700000473', 'Mueblería Sur SA')
let nf = 0
const fila = async (etiqueta, cuenta) => (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'india', $2, 'CUENTA', 'GASTOS_OPERATIVOS', $3, $4) returning id`,
  [uIndia, 900 + nf++, etiqueta, cuenta])).id
let nro = 4700
const factura = async (proveedor, total, vence, cuenta, estado = 'PARA_PAGAR') => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ('india', $1, 'Factura A', 'A', 1, $2, $3, $4, $5, $5, $7, 0, $6) returning id`, [proveedor, nro++, dia(-60), vence, total, cuenta, estado])).id
const proy = async (filaId, concepto, importe, fecha, proveedor, origen = 'GASTO_FIJO') => (await val(
  `insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, origen, creado_por)
   values ('india', $1, $2, $3, $4, $5, $6, 'UNICA', $7, 'prueba') returning id`, [uIndia, filaId, concepto, proveedor, importe, fecha, origen])).id
// Pago cargado como lo hace la app (registrar_pago, de 0041).
const registrar = async (extra) => (await T(`select registrar_pago($1) id`, [{
  empresa_id: 'india', fecha: dF, importe: 1000, medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO PRUEBA', forma_carga_xubio: 'SALIDA_FONDOS', ...extra }])).id
const aXubio = (id) => db.query(`update pagos set estado_xubio_pago = 'SUBIDO' where id = $1`, [id])   // pasa a contar como REAL (dispara el descuento que esperaba)
const lin = (filaId, extra = '') => filas(
  `select origen_tipo, naturaleza, ocurrencia, importe::float i, fecha::text f, fecha_calculada::text fc, vencido, concepto from flujo_lineas_entre(null, null, null, false)
   where fila_id = $1 ${extra} order by origen_tipo, naturaleza, ocurrencia`, [filaId])
const suma = async (filaId) => (await lin(filaId)).reduce((a, l) => a + l.i, 0)
const de = (ls, tipo, nat) => ls.filter((l) => l.origen_tipo === tipo && l.naturaleza === nat)
const sumaDe = (ls, tipo, nat) => de(ls, tipo, nat).reduce((a, l) => a + l.i, 0)

// ---- [A] pagos asociados a una proyección
const fA1 = await fila('Prueba A1 asociado que pasa a REAL', 'CTA 47 A1'), fA2 = await fila('Prueba A2 sin asociar', 'CTA 47 A2'), fA3 = await fila('Prueba A3 asociado que espera', 'CTA 47 A3')
const pA1 = await proy(fA1, 'A1 proyección', -1000000, dF, pGomez)
const pA2 = await proy(fA2, 'A2 proyección', -1000000, dF, pGomez)
const pA3 = await proy(fA3, 'A3 proyección', -1000000, dF, pGomez)
const pagoA1 = await registrar({ importe: 400000, proveedor_id: pGomez, cuenta_contable: 'CTA 47 A1', proyeccion_id: pA1, proyeccion_ocurrencia: dF })
await aXubio(pagoA1)
const pagoA2 = await registrar({ importe: 400000, proveedor_id: pGomez, cuenta_contable: 'CTA 47 A2' })     // el mismo proveedor, fila y mes, pero sin asociar
await aXubio(pagoA2)
const pagoA3 = await registrar({ importe: 400000, proveedor_id: pGomez, cuenta_contable: 'CTA 47 A3', proyeccion_id: pA3, proyeccion_ocurrencia: dF })   // espera su Xubio

// ---- [B] pagos cargados sin Xubio
const fB1 = await fila('Prueba B1 factura y pago cargado', 'CTA 47 B1'), fB2 = await fila('Prueba B2 pago con fecha pasada', 'CTA 47 B2')
const fB3 = await fila('Prueba B3 anulado antes de Xubio', 'CTA 47 B3'), fB4 = await fila('Prueba B4 caja', 'CTA 47 B4'), fB5 = await fila('Prueba B5 débito del banco', 'CTA 47 B5')
const facB1 = await factura(pZapa, 5000000, dF, 'CTA 47 B1')
const pagoB1 = await registrar({ importe: 5000000, proveedor_id: pZapa, cuenta_contable: 'CTA 47 B1', factura_ids: [facB1] })
const pagoB2 = await registrar({ importe: 700000, fecha: dV, proveedor_id: pGomez, cuenta_contable: 'CTA 47 B2' })
const facB3 = await factura(pOtro, 800000, dF, 'CTA 47 B3')
const pagoB3 = await registrar({ importe: 800000, proveedor_id: pOtro, cuenta_contable: 'CTA 47 B3', factura_ids: [facB3] })
const pagoB4 = await registrar({ importe: 300000, medio: 'CAJA', proveedor_id: pGomez, cuenta_contable: 'CTA 47 B4' })
const pagoB5 = await registrar({ importe: 250000, proveedor_id: pGomez, cuenta_contable: 'CTA 47 B5' })
await db.query(
  `insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado, pago_id)
   values ('india', $1, $2, 'DEBITO PAGO 250000', -250000, 'H47-1', 'SIN_CLASIFICAR', 'PENDIENTE', $3)`, [cuentaBanco, dF, pagoB5])
check('[B] el pago de la prueba se cargó sin Xubio y con la factura saldada', (await val(`select estado_xubio_pago, gestion, (select pagado::float from facturas where id = $1) pag from pagos where id = $2`, [facB1, pagoB1]))?.pag === 5000000)

// ---- [C] pagos de la hoja (HOJA), facturas, proyecciones y cheques: no pueden cambiar
const fC1 = await fila('Prueba C1 hoja con proyección', 'CTA 47 C1'), fC2 = await fila('Prueba C2 hoja pendiente', 'CTA 47 C2'), fC3 = await fila('Prueba C3 factura', 'CTA 47 C3')
const pC1 = await proy(fC1, 'C1 proyección', -900000, dF, pGomez)
await proy(fC3, 'C3 proyección', -100000, dF, null)
await factura(pOtro, 300000, dia(12), 'CTA 47 C3')
const pagoHoja = (importe, estadoXubio, cuenta, fecha = dF) => db.query(
  `insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, cuenta_origen_id, estado_xubio_pago, estado, gestion, cuenta_contable)
   values ('india', $1, $2, $3, 'TRANSFERENCIA', 'prueba', $4, $5, 'CARGADO', 'HOJA', $6)`, [pGomez, fecha, importe, cuentaBanco, estadoXubio, cuenta])
await pagoHoja(500000, 'SUBIDO', 'CTA 47 C1')                 // cuenta como REAL y consume la proyección C1
await pagoHoja(120000, null, 'CTA 47 C2')                     // sin estado: es de la hoja, el Flujo no lo muestra (como hoy)
await pagoHoja(130000, 'PENDIENTE', 'CTA 47 C2', dV)          // idem, con fecha pasada
await db.query(
  `insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, creado_por)
   values ('india', $1, 'ECHEQ', '4701', 'Beneficiario', 60000, $2, $3, 'EMITIDO', 'prueba')`, [cuentaBanco, dia(-5), dF])
await db.query(
  `insert into cheques (empresa_id, cuenta_origen_id, tipo, numero, beneficiario, importe, fecha_emision, fecha_pago, estado, debitado_en, creado_por)
   values ('india', $1, 'ECHEQ', '4702', 'Beneficiario', 70000, $2, $3, 'DEBITADO', $4, 'prueba')`, [cuentaBanco, dia(-20), dia(-3), dia(-3)])

// Filas de las pruebas A y B (lo que 0047 puede cambiar a propósito); el resto es lo que tiene que quedar igual.
const filasAB = [fA1, fA2, fA3, fB1, fB2, fB3, fB4, fB5]
const hashResto = async () => (await val(
  `select md5(coalesce(string_agg(t, '|' order by t), '')) h, count(*)::int n from (
     select concat_ws(';', origen_tipo, origen_id, ocurrencia, naturaleza, fila_id, fecha, fecha_calculada, importe, contraparte, concepto, vencido, ajustada) t
     from flujo_lineas_entre(null, null, null, false) where fila_id <> all($1::uuid[])) x`, [filasAB]))
const hashSolo = async () => (await val(
  `select md5(coalesce(string_agg(t::text, E'\n' order by t::text), '')) h, count(*)::int n from flujo_lineas_entre(hoy_ar() - 45, hoy_ar() + 200, null, false) t where fila_id <> all($1::uuid[])`, [filasAB]))

// ---------------------------------------------------------------- Antes (0046)
const hAntes = await hashResto(), hAntes2 = await hashSolo()
const antes = { A1: await lin(fA1), A3: await lin(fA3), B1: await lin(fB1), B1s: await suma(fB1), B2: await lin(fB2) }
check('[antes] hay líneas de otras fuentes para comparar', hAntes.n > 4, String(hAntes.n))
check('[antes] el error A: el pago asociado en REAL descuenta dos veces (PROYECCION -200.000)', sumaDe(antes.A1, 'PROYECCION', 'PROYECTADO') === -200000, JSON.stringify(antes.A1))
check('[antes] el error B: el pago cargado deja la fila en 0', antes.B1s === 0 && antes.B2.length === 0, JSON.stringify(antes.B1))

// ---------------------------------------------------------------- 0047
try { await db.exec(sqlDe('0047_flujo_pagos_contra_proyeccion_y_cargados.sql')); check('0047 aplica', true) } catch (e) { check('0047 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe('0047_flujo_pagos_contra_proyeccion_y_cargados.sql')); check('0047 se puede correr dos veces', true) } catch (e) { check('0047 se puede correr dos veces', false, e.message) }

// [C] el Flujo de lo que no es A ni B (incluye todos los pagos HOJA) queda idéntico
const hDesp = await hashResto(), hDesp2 = await hashSolo()
check('[C] pagos HOJA, facturas, proyecciones, cheques: misma cantidad de líneas antes y después', hAntes.n === hDesp.n && hAntes2.n === hDesp2.n, JSON.stringify([hAntes, hDesp]))
check('[C] … y mismo md5 (grilla completa y ventana estándar)', hAntes.h === hDesp.h && hAntes2.h === hDesp2.h, JSON.stringify([hAntes, hDesp]))
const lC1 = await lin(fC1), lC2 = await lin(fC2)
check('[C] el pago HOJA SUBIDO cuenta como REAL y consume su proyección (queda -400.000)', sumaDe(lC1, 'PAGO', 'REAL') === -500000 && sumaDe(lC1, 'PROYECCION', 'PROYECTADO') === -400000, JSON.stringify(lC1))
check('[C] los pagos HOJA pendientes no aparecen ni como REAL ni como proyectados', lC2.length === 0, JSON.stringify(lC2))

// [A]
const lA1 = await lin(fA1)
check('[A] asociado que pasa a REAL: PROYECCION -600.000 (no -200.000)', sumaDe(lA1, 'PROYECCION', 'PROYECTADO') === -600000, JSON.stringify(lA1))
check('[A] … y el pago sigue apareciendo como REAL (-400.000); la fila suma -1.000.000', sumaDe(lA1, 'PAGO', 'REAL') === -400000 && de(lA1, 'PAGO', 'PROYECTADO').length === 0 && (await suma(fA1)) === -1000000, JSON.stringify(lA1))
check('[A] el pago quedó con el descuento aplicado', (await val(`select proyeccion_aplicada a from pagos where id = $1`, [pagoA1])).a === true)
const lA2 = await lin(fA2)
check('[A] sin asociar (mismo proveedor, fila y mes): sigue consumiendo como en 0046 (PROYECCION -600.000)', sumaDe(lA2, 'PROYECCION', 'PROYECTADO') === -600000 && sumaDe(lA2, 'PAGO', 'REAL') === -400000, JSON.stringify(lA2))
const lA3 = await lin(fA3)
check('[A] asociado que todavía espera su Xubio: el Flujo sigue mostrando la proyección completa (-1.000.000) y el pago no se suma (como definió 0041)',
  de(lA3, 'PAGO', 'PROYECTADO').length === 0 && de(lA3, 'PAGO', 'REAL').length === 0 && sumaDe(lA3, 'PROYECCION', 'PROYECTADO') === -1000000 && (await suma(fA3)) === -1000000, JSON.stringify(lA3))
await aXubio(pagoA3)
const lA3b = await lin(fA3)
check('[A] … al pasar a REAL se aplica el descuento: PAGO REAL -400.000, PROYECCION -600.000, sin la proyectada; sigue en -1.000.000',
  sumaDe(lA3b, 'PAGO', 'REAL') === -400000 && de(lA3b, 'PAGO', 'PROYECTADO').length === 0 && sumaDe(lA3b, 'PROYECCION', 'PROYECTADO') === -600000, JSON.stringify(lA3b))
// Anular el pago asociado ya aplicado: la proyección vuelve entera y nada se cuenta dos veces.
await T(`select anular_pago($1, 'prueba')`, [pagoA3])
const lA3c = await lin(fA3)
check('[A] anulado el pago asociado: la proyección vuelve a -1.000.000 y no queda línea del pago', sumaDe(lA3c, 'PROYECCION', 'PROYECTADO') === -1000000 && lA3c.filter((l) => l.origen_tipo === 'PAGO').length === 0, JSON.stringify(lA3c))

// [B]
const lB1 = await lin(fB1)
check('[B] factura 5.000.000 + pago cargado: la fila sigue en -5.000.000, ahora como PROYECTADO del pago',
  (await suma(fB1)) === -5000000 && sumaDe(lB1, 'PAGO', 'PROYECTADO') === -5000000 && de(lB1, 'FACTURA', 'PROYECTADO').length === 0 && de(lB1, 'PAGO', 'REAL').length === 0, JSON.stringify(lB1))
check('[B] el concepto lo deja claro y no está vencido (fecha futura)', /Pago cargado, falta Xubio/.test(de(lB1, 'PAGO', 'PROYECTADO')[0]?.concepto ?? '') && de(lB1, 'PAGO', 'PROYECTADO')[0].vencido === false && de(lB1, 'PAGO', 'PROYECTADO')[0].f === (await val(`select dia_habil_desde($1::date)::text d`, [dF])).d, JSON.stringify(lB1))
check('[B] la línea proyectada del pago no es editable (un pago no se mueve desde el Flujo)',
  (await val(`select bool_and(editable) e from flujo_lineas_entre(null, null, null, false) where origen_tipo = 'PAGO' and origen_id = $1`, [pagoB1])).e === false)
const soloReal = await val(`select count(*)::int n from flujo_lineas_entre(null, null, null, true) where origen_id = $1`, [pagoB1])
check('[B] con p_solo_real no se muestra la proyectada', soloReal.n === 0)
await aXubio(pagoB1)
const lB1b = await lin(fB1)
check('[B] al pasar a SUBIDO: queda la REAL -5.000.000 y desaparece la proyectada (sin doble conteo)',
  sumaDe(lB1b, 'PAGO', 'REAL') === -5000000 && de(lB1b, 'PAGO', 'PROYECTADO').length === 0 && lB1b.length === 1 && (await suma(fB1)) === -5000000, JSON.stringify(lB1b))
// Anulado antes de Xubio: vuelve la factura (anular_pago) y la proyectada desaparece.
const lB3 = await lin(fB3)
check('[B] otro pago cargado con factura: la proyectada ocupa el lugar de la factura (-800.000)', (await suma(fB3)) === -800000 && sumaDe(lB3, 'PAGO', 'PROYECTADO') === -800000, JSON.stringify(lB3))
await T(`select anular_pago($1, 'prueba')`, [pagoB3])
const lB3b = await lin(fB3)
check('[B] anulado: la factura vuelve (-800.000 PROYECTADO) y no queda línea del pago (nada se cuenta dos veces)',
  de(lB3b, 'FACTURA', 'PROYECTADO').length === 1 && (await suma(fB3)) === -800000 && lB3b.filter((l) => l.origen_tipo === 'PAGO').length === 0, JSON.stringify(lB3b))
// Fecha pasada
const lB2 = await lin(fB2)
const pB2 = de(lB2, 'PAGO', 'PROYECTADO')[0]
check('[B] fecha de pago pasada: aparece en el día hábil de hoy con vencido = true y fecha_calculada original',
  lB2.length === 1 && pB2.f === habilHoy && pB2.fc === dV && pB2.vencido === true && pB2.i === -700000, JSON.stringify(lB2))
// Caja y débito del banco
check('[B] un pago de caja no se muestra como proyectado (impacta por la reposición del fondo)', (await lin(fB4)).length === 0, JSON.stringify(await lin(fB4)))
const lB5 = await lin(fB5)
check('[B] pago con débito del banco: no hay línea proyectada del pago (el débito cuenta una sola vez)', lB5.filter((l) => l.origen_tipo === 'PAGO').length === 0, JSON.stringify(lB5))
check('[B] … el débito del banco cuenta como MOVIMIENTO REAL -250.000 (en alguna fila)',
  (await val(`select count(*)::int n from flujo_lineas_entre(null, null, null, false) where origen_tipo = 'MOVIMIENTO' and naturaleza = 'REAL' and importe = -250000`)).n === 1)

// El consumo de una proyección por la línea proyectada vencida va en el mes de su fecha, como el pago real (un pago cargado de hace 10 días).
const fD = await fila('Prueba D consumo de la proyectada vencida', 'CTA 47 D')
const pD = await proy(fD, 'D proyección del mes del pago', -1000000, dV, pGomez)
const pagoD = await registrar({ importe: 400000, fecha: dV, proveedor_id: pGomez, cuenta_contable: 'CTA 47 D' })
const lD = await lin(fD)
const lDproy = de(lD, 'PROYECCION', 'PROYECTADO')
check('[B] la proyectada vencida consume la proyección de su mes igual que lo haría el pago real (queda -600.000)', sumaDe(lD, 'PROYECCION', 'PROYECTADO') === -600000 && sumaDe(lD, 'PAGO', 'PROYECTADO') === -400000, JSON.stringify(lD))
await aXubio(pagoD)
const lD2 = await lin(fD)
check('[B] … y al pasar a REAL queda igual (la proyección -600.000 y el pago REAL -400.000)', sumaDe(lD2, 'PROYECCION', 'PROYECTADO') === -600000 && sumaDe(lD2, 'PAGO', 'REAL') === -400000 && lDproy.length === 1, JSON.stringify(lD2))

// Rendimiento: el plan no se rompe (misma consulta, con la grilla completa) — solo se mide, no es un chequeo duro.
const t0 = Date.now(); await db.query(`select count(*) from flujo_lineas_entre(null, null, null, false)`); const ms = Date.now() - t0
check('[rendimiento] flujo_lineas_entre sobre los datos de prueba responde en menos de 5 s', ms < 5000, `${ms} ms`)

// Permisos (0021): authenticated sí ejecuta; anon no.
await db.exec(`reset role`); await db.exec(`set role authenticated`)
check('authenticated ejecuta flujo_lineas_entre', (await error(`select * from flujo_lineas_entre(null, null, null, false)`)) === null)
await comoAnon()
check('anon no ejecuta flujo_lineas_entre', /permission denied/i.test(await error(`select * from flujo_lineas_entre(null, null, null, false)`) ?? ''))
await servidor()

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

// Pruebas de 0046: las proyecciones del Flujo igual que el motor del Apps Script (ConectorFlujoV2: proyeccionesAlMotor_).
//   [1] Consumo: lo que el Flujo ya trae en la misma unidad, fila y mes (misma regla de proveedor por prefijo de 8) se descuenta.
//   [2] Vencidas: de hoy-45 hasta ayer van al día hábil de HOY, con fecha_calculada original y vencido; si el mes las cubre, no aparecen.
//   [3] Fila MANUAL sigue como 0038; las demás líneas del Flujo (que no son proyecciones) quedan idénticas (hash).
// Datos ficticios. Las fechas salen siempre de hoy_ar(), nunca de current_date.
// Uso (desde demo/): node supabase/pruebas/probar_0046.mjs supabase/migrations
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
// Todas las migraciones menos la 0046 (y las que vengan después): con ellas se arma lo "de antes" para comparar.
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '0046').sort()) {
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
check('migraciones anteriores a 0046 aplican', true)

// ---------------------------------------------------------------- Datos ficticios
await servidor()
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const esHabil = async (d) => (await val(`select es_dia_habil($1::date) h`, [d])).h
const habil = async (d) => (await val(`select dia_habil_desde($1::date)::text d`, [d])).d
const habilHoy = await habil(hoy)
// Un día hábil futuro (kF) y uno pasado dentro de los 45 días (kV): así el día ajustado y el original son el mismo.
let kF = 7; while (!(await esHabil(dia(kF)))) kF++
let kV = -10; while (!(await esHabil(dia(kV)))) kV--
const dF = dia(kF), dV = dia(kV), dOtroMes = dia(kF + 40)
const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
const prov = async (cuit, nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuit, nombre])).id
const pGomez = await prov('30700000046', 'Estudio Gomez SRL')
const pZapa = await prov('30700000047', 'Zapateria Norte SA')
let nf = 0
const fila = async (etiqueta, cuenta, seccion = 'GASTOS_OPERATIVOS') => (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'india', $2, 'CUENTA', $3, $4, $5) returning id`,
  [uIndia, 900 + nf++, seccion, etiqueta, cuenta])).id
let nro = 4600
const factura = async (proveedor, total, vence, cuenta) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ('india', $1, 'Factura A', 'A', 1, $2, $3, $4, $5, $5, 'PARA_PAGAR', 0, $6) returning id`,
  [proveedor, nro++, dia(-60), vence, total, cuenta])).id
const proy = async (filaId, concepto, importe, fecha, proveedor = null, origen = 'GASTO_FIJO') => (await val(
  `insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, origen, creado_por)
   values ('india', $1, $2, $3, $4, $5, $6, 'UNICA', $7, 'prueba') returning id`, [uIndia, filaId, concepto, proveedor, importe, fecha, origen])).id
const lineas = (id) => filas(
  `select fecha::text f, fecha_calculada::text fc, importe::float i, vencido, concepto, ajustada from flujo_lineas_entre($1, $2, $3, false)
   where origen_tipo = 'PROYECCION' and origen_id = $4 order by fecha, ocurrencia`, [dia(-60), dia(220), uIndia, id])
const hashOtras = async () => (await val(
  `select md5(coalesce(string_agg(t, '|' order by t), '')) h, count(*)::int n from (
     select concat_ws(';', origen_tipo, origen_id, ocurrencia, naturaleza, fila_id, fecha, fecha_calculada, importe, contraparte, concepto, vencido) t
     from flujo_lineas_entre(null, null, null, false) where origen_tipo <> 'PROYECCION') x`))

const fA = await fila('Prueba A sin nada', 'CTA 46 A'), fB = await fila('Prueba B total', 'CTA 46 B'), fC = await fila('Prueba C parcial', 'CTA 46 C')
const fD = await fila('Prueba D otro proveedor', 'CTA 46 D'), fE = await fila('Prueba E sin proveedor', 'CTA 46 E'), fF = await fila('Prueba F otro mes', 'CTA 46 F')
const fF2 = await fila('Prueba F2 otra fila', 'CTA 46 F2'), fF3 = await fila('Prueba F3 la fila de la factura', 'CTA 46 F3')
const fG = await fila('Prueba G dos proyecciones', 'CTA 46 G'), fH = await fila('Prueba H vencida sola', 'CTA 46 H'), fI = await fila('Prueba I vencida cubierta', 'CTA 46 I')
const fJ = await fila('Prueba J resto menor a 1', 'CTA 46 J'), fK = await fila('Prueba K manual', 'CTA 46 K')

const pA = await proy(fA, 'A sin nada', -1000, dF, pGomez)
const pB = await proy(fB, 'B total', -1000, dF, pGomez); await factura(pGomez, 1000, dF, 'CTA 46 B')
const pC = await proy(fC, 'C parcial', -1000, dF, pGomez); await factura(pGomez, 400, dF, 'CTA 46 C')
const pD = await proy(fD, 'D otro proveedor', -1000, dF, pGomez); await factura(pZapa, 1000, dF, 'CTA 46 D')
const pE = await proy(fE, 'E sin proveedor', -1000, dF, null); await factura(pZapa, 1000, dF, 'CTA 46 E')
const pF = await proy(fF, 'F otro mes', -1000, dF, pGomez); await factura(pGomez, 1000, dOtroMes, 'CTA 46 F')
const pF2 = await proy(fF2, 'F2 otra fila', -1000, dF, pGomez); await factura(pGomez, 1000, dF, 'CTA 46 F3')
const pG1 = await proy(fG, 'G uno', -1000, dF, null); const pG2 = await proy(fG, 'G dos', -1000, dF, null); await factura(pZapa, 1500, dF, 'CTA 46 G')
const pJ = await proy(fJ, 'J resto', -1000, dF, pGomez); await factura(pGomez, 999.5, dF, 'CTA 46 J')
const pH = await proy(fH, 'H vencida sola', -800, dV, pGomez)
const pI = await proy(fI, 'I vencida cubierta', -800, dV, pGomez)
// La vencida cubierta: un pago REAL del mismo proveedor, fila y mes (mismo día que la ocurrencia).
const cta = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ('india', 'BANCO 46 CC', 'BANCO46', 'CC', $1, false) returning id`, [uIndia])).id
const pago = (await val(
  `insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, cuenta_origen_id, estado_xubio_pago, estado, gestion, contabilizado_por, cuenta_contable)
   values ('india', $1, $2, 800, 'TRANSFERENCIA', 'prueba', $3, 'SUBIDO', 'CARGADO', 'SISTEMA', 'prueba', 'CTA 46 I') returning id`, [pGomez, dV, cta])).id
await db.query(
  `insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado, pago_id)
   values ('india', $1, $2, 'DEBITO PAGO 800', -800, 'H46-1', 'SIN_CLASIFICAR', 'PENDIENTE', $3)`, [cta, dV, pago])
// Fila MANUAL: una carga a mano y una proyección de gasto fijo el mismo día.
await db.query(`update flujo_filas set manual = true where id = $1`, [fK])
const pKm = await proy(fK, 'K a mano', -300, dF, null, 'MANUAL'), pKg = await proy(fK, 'K plan de gastos fijos', -500, dF, null, 'GASTO_FIJO')

// ---- Casos de la revisión: ajustes, ingreso, prefijos, contraparte vacía, mezcla REAL / PROYECTADO, vencida del mes anterior
const ajuste = (id, oc, extra) => db.query(
  `insert into flujo_ajustes (empresa_id, origen_tipo, origen_id, ocurrencia, fecha_nueva, importe_nuevo, eliminada, motivo, creado_por) values ('india', 'PROYECCION', $1, $2, $3, $4, $5, 'prueba', 'prueba')`,
  [id, oc, extra.fecha ?? null, extra.importe ?? null, extra.eliminada ?? false])
const mkPago = async (proveedor, importe, fecha, cuenta, tag) => {
  const p = (await val(
    `insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, cuenta_origen_id, estado_xubio_pago, estado, gestion, contabilizado_por, cuenta_contable)
     values ('india', $1, $2, $3, 'TRANSFERENCIA', 'prueba', $4, 'SUBIDO', 'CARGADO', 'SISTEMA', 'prueba', $5) returning id`, [proveedor, fecha, importe, cuenta, tag])).id
  await db.query(
    `insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado, pago_id)
     values ('india', $1, $2, $3, $4, $5, 'SIN_CLASIFICAR', 'PENDIENTE', $6)`, [cuenta, fecha, 'DEBITO ' + tag, -importe, 'H46-' + tag, p])
  return p
}
const fM = await fila('Prueba M baja', 'CTA 46 M'), fN = await fila('Prueba N ajuste de mes', 'CTA 46 N'), fO = await fila('Prueba O ajuste de importe', 'CTA 46 O')
const fP = await fila('Prueba P ajuste sin consumo', 'CTA 46 P'), fQ = await fila('Prueba Q ingreso', 'CTA 46 Q'), fR = await fila('Prueba R prefijo inverso', 'CTA 46 R')
const fR2 = await fila('Prueba R2 proveedor corto', 'CTA 46 R2'), fV = await fila('Prueba V contraparte vacía', 'CTA 46 V'), fS = await fila('Prueba S mezcla', 'CTA 46 S')
const fT = await fila('Prueba T vencida mes anterior', 'CTA 46 T')
// Baja: la primera está dada de baja y no consume; la segunda la cubre la factura.
const pM1 = await proy(fM, 'M1 dada de baja', -1000, dF, null); const pM2 = await proy(fM, 'M2', -1000, dF, null); await factura(pZapa, 1000, dF, 'CTA 46 M')
await ajuste(pM1, dF, { eliminada: true })
// Ajuste que la mueve a otro mes: consume en el mes nuevo (donde está la factura).
const pN = await proy(fN, 'N movida de mes', -1000, dF, null); await factura(pZapa, 1000, dOtroMes, 'CTA 46 N')
await ajuste(pN, dF, { fecha: dOtroMes })
// Ajuste de importe: 600 en vez de 1.000; la factura de 400 deja 200.
const pO = await proy(fO, 'O importe ajustado', -1000, dF, null); await factura(pZapa, 400, dF, 'CTA 46 O')
await ajuste(pO, dF, { importe: 600 })
const pP = await proy(fP, 'P importe ajustado sin nada', -1000, dF, null)
await ajuste(pP, dF, { importe: 700 })
// Ingreso (importe positivo) en una fila con un egreso: se consume por valor absoluto (paridad con el motor).
const pQ = await proy(fQ, 'Q ingreso', 1000, dF, null); await factura(pZapa, 1000, dF, 'CTA 46 Q')
// Prefijo en el segundo sentido: el nombre de la línea (7) es más corto que el prefijo de 8 de la proyección.
const pDistr = await prov('30700000048', 'Distribuidora Norte Argentina SA'), pDistrCorto = await prov('30700000049', 'Distrib')
const pR = await proy(fR, 'R prefijo inverso', -1000, dF, pDistr); await factura(pDistrCorto, 1000, dF, 'CTA 46 R')
// Proveedor de la proyección de menos de 8 caracteres.
const pGomezCorto = await prov('30700000050', 'Gomez'), pGomezEHijos = await prov('30700000051', 'Gomez e Hijos SA')
const pR2 = await proy(fR2, 'R2 proveedor corto', -1000, dF, pGomezCorto); await factura(pGomezEHijos, 1000, dF, 'CTA 46 R2')
// Línea con contraparte vacía: consume igual (paridad con el motor).
const pVacio = await prov('30700000052', ' ')
const pV = await proy(fV, 'V contraparte vacía', -1000, dF, pGomez); await factura(pVacio, 1000, dF, 'CTA 46 V')
// REAL y PROYECTADO mezclados en el mismo pozo: vencida movida (ajuste) al mes del día hábil de hoy; una factura vencida (proyectada, va a hoy)
// y un pago real fechado en el día hábil de hoy la cubren juntos (300 + 400).
const pS = await proy(fS, 'S mezcla', -1000, dV, pGomez); await ajuste(pS, dV, { fecha: habilHoy })
await factura(pGomez, 300, dV, 'CTA 46 S'); await mkPago(pGomez, 400, habilHoy, cta, 'CTA 46 S')
// Vencida del mes anterior cubierta por un pago real de ese mes (último día hábil del mes anterior).
let dPrev = (await val(`select (date_trunc('month', hoy_ar()) - interval '1 day')::date::text d`)).d
while (!(await esHabil(dPrev))) dPrev = new Date(Date.parse(dPrev) - 86400000).toISOString().slice(0, 10)
const pT = await proy(fT, 'T mes anterior', -800, dPrev, pGomez); await mkPago(pGomez, 800, dPrev, cta, 'CTA 46 T')
const pT2 = await proy(fT, 'T2 mes anterior sin cubrir', -50, dPrev, pZapa)

// ---------------------------------------------------------------- Antes (0045)
const hAntes = await hashOtras()
const antes = { A: await lineas(pA), B: await lineas(pB), H: await lineas(pH) }
check('[antes] sin 0046 la proyección vencida no aparece y la consumida sigue entera', antes.H.length === 0 && antes.B.length === 1 && antes.B[0].i === -1000, JSON.stringify(antes))
check('[antes] hay líneas de otras fuentes para comparar', hAntes.n > 5, String(hAntes.n))

// ---------------------------------------------------------------- 0046
try { await db.exec(sqlDe('0046_proyecciones_consumo_y_vencidas.sql')); check('0046 aplica', true) } catch (e) { check('0046 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe('0046_proyecciones_consumo_y_vencidas.sql')); check('0046 se puede correr dos veces', true) } catch (e) { check('0046 se puede correr dos veces', false, e.message) }

const L = {}
for (const [k, id] of Object.entries({ A: pA, B: pB, C: pC, D: pD, E: pE, F: pF, F2: pF2, G1: pG1, G2: pG2, J: pJ, H: pH, I: pI, Km: pKm, Kg: pKg })) L[k] = await lineas(id)
const diaHabil = await habil(dF)
check('[1] futura sin nada en la fila y el mes: igual que antes', L.A.length === 1 && L.A[0].i === -1000 && L.A[0].f === diaHabil && L.A[0].fc === antes.A[0].fc && !L.A[0].vencido && !/saldo/.test(L.A[0].concepto), JSON.stringify(L.A))
check('[1] consumida total por una factura del mismo proveedor, fila y mes: desaparece', L.B.length === 0, JSON.stringify(L.B))
check('[1] consumida parcial: queda el resto (-600) con la nota del saldo', L.C.length === 1 && L.C[0].i === -600 && /\(saldo: el mes ya trae 400\)/.test(L.C[0].concepto), JSON.stringify(L.C))
check('[1] proveedor distinto: no consume', L.D.length === 1 && L.D[0].i === -1000, JSON.stringify(L.D))
check('[1] proyección sin proveedor: la consume cualquiera de la fila', L.E.length === 0, JSON.stringify(L.E))
check('[1] otro mes: no consume', L.F.length === 1 && L.F[0].i === -1000, JSON.stringify(L.F))
check('[1] otra fila: no consume', L.F2.length === 1 && L.F2[0].i === -1000, JSON.stringify(L.F2))
const g1 = L.G1.length, g2 = L.G2.length
check('[1] una línea no cubre dos proyecciones: 1.500 cubren una entera (1.000) y la mitad de la otra (queda -500)',
  g1 + g2 === 1 && (g1 ? L.G1[0].i : L.G2[0].i) === -500, JSON.stringify([L.G1, L.G2]))
check('[1] resto menor a 1 (queda 0,50): no se proyecta', L.J.length === 0, JSON.stringify(L.J))

check('[2] vencida no cubierta: va al día hábil de hoy, con fecha_calculada original y vencido', L.H.length === 1 && L.H[0].f === habilHoy && L.H[0].fc === dV && L.H[0].vencido === true && L.H[0].i === -800, JSON.stringify(L.H))
check('[2] vencida cubierta por un pago real del mes: no aparece', L.I.length === 0, JSON.stringify(L.I))
check('[2] las futuras no quedan marcadas como vencidas', [L.A, L.C, L.D, L.F].every((x) => x.every((l) => l.vencido === false)))

check('[3] fila MANUAL: lo cargado a mano sigue reemplazando a la proyección del plan ese día (0038)', L.Km.length === 1 && L.Km[0].i === -300 && L.Kg.length === 0, JSON.stringify([L.Km, L.Kg]))

const hDespues = await hashOtras()
check('[3] las demás líneas del Flujo (no proyecciones) quedan idénticas antes y después (hash)', hAntes.h === hDespues.h && hAntes.n === hDespues.n, JSON.stringify([hAntes, hDespues]))

const NN = {}
for (const [k, id] of Object.entries({ M1: pM1, M2: pM2, N: pN, O: pO, P: pP, Q: pQ, R: pR, R2: pR2, V: pV, S: pS, T: pT, T2: pT2 })) NN[k] = await lineas(id)
check('[bug 2] una ocurrencia dada de baja no consume: no aparece y la otra la cubre la factura', NN.M1.length === 0 && NN.M2.length === 0, JSON.stringify([NN.M1, NN.M2]))
check('[riesgo 3] el ajuste que mueve la ocurrencia a otro mes consume en el mes nuevo', NN.N.length === 0, JSON.stringify(NN.N))
check('[riesgo 3] el ajuste de importe (600) consume con el importe ajustado: queda 200', NN.O.length === 1 && NN.O[0].i === -200 && /saldo: el mes ya trae 400/.test(NN.O[0].concepto) && NN.O[0].ajustada, JSON.stringify(NN.O))
check('[riesgo 3] el ajuste de importe sin nada que consuma queda en el importe ajustado (700)', NN.P.length === 1 && NN.P[0].i === -700, JSON.stringify(NN.P))
check('ingreso consumido por valor absoluto (paridad con el motor)', NN.Q.length === 0, JSON.stringify(NN.Q))
check('prefijo en el segundo sentido (la línea tiene un nombre más corto que el prefijo de la proyección)', NN.R.length === 0, JSON.stringify(NN.R))
check('proveedor de la proyección de menos de 8 caracteres', NN.R2.length === 0, JSON.stringify(NN.R2))
check('línea con contraparte vacía: consume (paridad con el motor)', NN.V.length === 0, JSON.stringify(NN.V))
check('REAL y PROYECTADO en el mismo pozo: 300 de la factura + 400 del pago dejan -300', NN.S.length === 1 && NN.S[0].i === -300 && /saldo: el mes ya trae 700/.test(NN.S[0].concepto), JSON.stringify(NN.S))
check('vencida del mes anterior cubierta por un pago real de ese mes: no aparece; la que no está cubierta va a hoy', NN.T.length === 0 && NN.T2.length === 1 && NN.T2[0].vencido && NN.T2[0].f === habilHoy && NN.T2[0].fc === dPrev, JSON.stringify([NN.T, NN.T2]))

// El consumo no depende de la ventana ni de la unidad: mismas líneas de proyección con cualquier p_desde / p_hasta / p_unidad.
const variante = async (d, h, u) => (await filas(
  `select origen_id || '|' || ocurrencia || '|' || fecha || '|' || importe as t from flujo_lineas_entre($1, $2, $3, false)
   where origen_tipo = 'PROYECCION' and unidad_id = $4 and fecha >= $5 and fecha <= $6 order by 1`, [d, h, u, uIndia, hoy, dia(220)])).map((x) => x.t).join('\n')
const vNull = await variante(null, null, null), vHoy = await variante(hoy, null, null), vUni = await variante(null, null, uIndia)
const vVent = await variante(dia(-60), dia(220), uIndia), vHoyUni = await variante(hoy, dia(220), uIndia), vEstrecha = await variante(dF, dF, uIndia)
check('[bug 1] hay líneas de proyección para comparar', vNull.split('\n').length > 10, String(vNull.split('\n').length))
check('[bug 1] p_desde = hoy da las mismas líneas de proyección que p_desde = null', vNull === vHoy)
check('[bug 1] con p_unidad da las mismas líneas', vNull === vUni && vNull === vVent && vNull === vHoyUni)
const delDia = vNull.split('\n').filter((t) => t.split('|')[2] === diaHabil).join('\n')
check('[bug 1] una ventana de un solo día (dF) da lo mismo para ese día', vEstrecha === delDia && delDia !== '', vEstrecha)

check('proyeccion_restos: asignación codiciosa (1.000 + 1.000 contra 1.500)',
  JSON.stringify((await filas(`select n, resto::float r from proyeccion_restos('[{"n":1,"imp":1000,"prov":""},{"n":2,"imp":1000,"prov":""}]', '[{"imp":1500,"prov":"X"}]')`)).map((x) => [x.n, x.r])) === '[[1,0],[2,500]]')

// Permisos (0021): authenticated sí ejecuta; anon no.
await db.exec(`reset role`); await db.exec(`set role authenticated`)
check('authenticated ejecuta flujo_lineas_entre', (await error(`select * from flujo_lineas_entre(null, null, null, false)`)) === null)
check('authenticated ejecuta proyeccion_restos', (await error(`select * from proyeccion_restos('[]'::jsonb, '[]'::jsonb)`)) === null)
await comoAnon()
check('anon no ejecuta flujo_lineas_entre', /permission denied/i.test(await error(`select * from flujo_lineas_entre(null, null, null, false)`) ?? ''))
check('anon no ejecuta proyeccion_restos', /permission denied/i.test(await error(`select * from proyeccion_restos('[]'::jsonb, '[]'::jsonb)`) ?? ''))
await servidor()

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

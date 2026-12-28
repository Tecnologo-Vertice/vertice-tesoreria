// Pruebas de 0065: cambio de mes en el Flujo. La proyección se cubre con la factura de su mes ORIGINAL aunque la factura vencida
// se muestre en el día hábil de hoy (regla del controller, 15/12/2026).
//   [1] Caso clave: proveedor con proyección del mes pasado sin pagar + factura del mes pasado vencida → antes se contaban las dos
//       (en hoy), ahora una sola (la factura); factura menor que la proyección → la proyección queda por el resto.
//   [2] Lo que NO cambia: factura y proyección del mismo mes (futuras y vencidas del mes de hoy), factura vencida sin proyección,
//       proyección vencida sin factura, proyección vencida cubierta por un pago real, otro proveedor, otra fila.
//   [3] Cambio buscado: factura vencida del mes pasado ya no cubre una proyección del mes de hoy.
//   [4] Todo el Flujo menos las tres filas de [1] y [3] da exactamente igual antes y después de 0065 (hash de todas las líneas);
//       las líneas de la factura (fecha, vencido, fecha_calculada) no cambian nunca.
//   + 0065 se corre dos veces, permisos, sin current_date. Datos ficticios; las fechas salen de hoy_ar() y de días hábiles.
// Uso (desde demo/): node supabase/pruebas/probar_0065.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'supabase/migrations'
const db = new PGlite()
let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const val = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const filas = async (sql, p = []) => (await db.query(sql, p)).rows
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
const f65 = migraciones.find((x) => x.startsWith('0065'))
check('existe la migración 0065', !!f65)
for (const f of migraciones) {
  if (f >= f65) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)

// ---------------------------------------------------------------- Fechas (todas desde hoy_ar(), días hábiles)
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const esHabil = async (d) => (await val(`select es_dia_habil($1::date) h`, [d])).h
const habil = async (d) => (await val(`select dia_habil_desde($1::date)::text d`, [d])).d
const habilHoy = await habil(hoy)
const dPrev = (await val(`select (date_trunc('month', hoy_ar())::date - 3)::text d`)).d     // mes pasado, vencida (entre 4 y ~34 días atrás)
let kF = 7; while (!(await esHabil(dia(kF)))) kF++
const dF = dia(kF)                                                                              // futura (puede caer en el mes que viene: da igual)
const mes = (d) => d.slice(0, 7)
// Vencida del MISMO mes que hoy: solo si hoy no es el día 1 (con reloj en el día 1 no existe) y el día hábil de hoy sigue en ese mes.
const dMesHoy = dia(-1)
const hayVencidaMismoMes = mes(dMesHoy) === mes(hoy) && mes(habilHoy) === mes(hoy)
console.log(`   (hoy ${hoy}, día hábil ${habilHoy}, mes pasado ${dPrev}, vencida del mismo mes: ${hayVencidaMismoMes ? dMesHoy : 'no aplica hoy'})`)

const uIndia = (await val(`select id from unidades where empresa_id = 'india' and por_defecto`)).id
let nf = 0
const fila = async (etiqueta, cuenta) => (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'india', $2, 'CUENTA', 'GASTOS_OPERATIVOS', $3, $4) returning id`,
  [uIndia, 900 + nf++, etiqueta, cuenta])).id
let np = 0
// (el consumo compara los primeros 8 caracteres del nombre: cada proveedor de la prueba empieza distinto)
const prov = async (nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, ['3070006' + String(np++).padStart(4, '0'), nombre])).id
let nro = 6000
const factura = async (proveedor, total, vence, cuenta) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ('india', $1, 'Factura A', 'A', 1, $2, $3, $4, $5, $5, 'PARA_PAGAR', 0, $6) returning id`, [proveedor, nro++, dia(-60), vence, total, cuenta])).id
const proy = async (filaId, concepto, importe, fecha, proveedor) => (await val(
  `insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, origen, creado_por)
   values ('india', $1, $2, $3, $4, $5, $6, 'UNICA', 'GASTO_FIJO', 'prueba') returning id`, [uIndia, filaId, concepto, proveedor, importe, fecha])).id
// Líneas de una fila, ordenadas, como texto comparable (sin ids: los ids son distintos por corrida)
const lineas = async (filaId) => (await filas(
  `select origen_tipo t, fecha::text f, fecha_calculada::text fc, importe::float i, vencido v, concepto c from flujo_lineas_entre($1, $2, $3, false)
   where fila_id = $4 order by origen_tipo, fecha, importe`, [dia(-60), dia(220), uIndia, filaId]))
const hashSin = async (excluir) => (await val(
  `select md5(coalesce(string_agg(t, '|' order by t), '')) h, count(*)::int n from (
     select concat_ws(';', origen_tipo, origen_id, ocurrencia, naturaleza, fila_id, fecha, fecha_calculada, importe, contraparte, concepto, vencido) t
     from flujo_lineas_entre(null, null, null, false) where not (fila_id = any($1::uuid[]))) x`, [excluir]))
const hashTodo = async () => (await val(
  `select md5(coalesce(string_agg(t, '|' order by t), '')) h, count(*)::int n from (
     select concat_ws(';', origen_tipo, origen_id, ocurrencia, naturaleza, fila_id, fecha, fecha_calculada, importe, contraparte, concepto, vencido) t
     from flujo_lineas_entre(null, null, null, false)) x`))
const vistas = (L) => JSON.stringify(L)

const pClave = await prov('Alfaro Clave SRL'), pParcial = await prov('Bermudez Parcial SRL'), pMismo = await prov('Cardozo Mismo Mes SRL')
const pSolo = await prov('Duarte Factura Sola SRL'), pProy = await prov('Escobar Proyeccion Sola SRL'), pPago = await prov('Fontana Con Pago SRL')
const pOtro = await prov('Gimenez Otro SRL'), pViejo = await prov('Herrera Cambio Buscado SRL')
const F = {}
for (const [k, cta] of Object.entries({ clave: 'CTA 60 A', parcial: 'CTA 60 B', futuras: 'CTA 60 C', vencMes: 'CTA 60 D', factSola: 'CTA 60 E', proySola: 'CTA 60 F', pago: 'CTA 60 G', otroProv: 'CTA 60 H', otraFila: 'CTA 60 I', buscado: 'CTA 60 J' })) F[k] = await fila('Prueba 60 ' + k, cta)
const fOtra = await fila('Prueba 60 otra fila de la factura', 'CTA 60 I2')

// [1] caso clave y parcial
await proy(F.clave, 'Clave proyección', -1000, dPrev, pClave); await factura(pClave, 1000, dPrev, 'CTA 60 A')
await proy(F.parcial, 'Parcial proyección', -1000, dPrev, pParcial); await factura(pParcial, 400, dPrev, 'CTA 60 B')
// [2] lo que no cambia
await proy(F.futuras, 'Futuras proyección', -1000, dF, pMismo); await factura(pMismo, 1000, dF, 'CTA 60 C')
if (hayVencidaMismoMes) { await proy(F.vencMes, 'Vencida mismo mes proyección', -700, dMesHoy, pMismo); await factura(pMismo, 700, dMesHoy, 'CTA 60 D') }
await factura(pSolo, 500, dPrev, 'CTA 60 E')
await proy(F.proySola, 'Proyección vencida sola', -800, dPrev, pProy)
await proy(F.pago, 'Proyección vencida con pago', -800, dPrev, pPago)
const cta = (await val(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ('india', 'BANCO 60 CC', 'BANCO60', 'CC', $1, false) returning id`, [uIndia])).id
const pagoId = (await val(
  `insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, cuenta_origen_id, estado_xubio_pago, estado, gestion, contabilizado_por, cuenta_contable)
   values ('india', $1, $2, 800, 'TRANSFERENCIA', 'prueba', $3, 'SUBIDO', 'CARGADO', 'SISTEMA', 'prueba', 'CTA 60 G') returning id`, [pPago, dPrev, cta])).id
await db.query(`insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado, pago_id) values ('india', $1, $2, 'DEBITO PAGO 800', -800, 'H60-1', 'SIN_CLASIFICAR', 'PENDIENTE', $3)`, [cta, dPrev, pagoId])
await proy(F.otroProv, 'Otro proveedor proyección', -1000, dPrev, pClave); await factura(pOtro, 1000, dPrev, 'CTA 60 H')
await proy(F.otraFila, 'Otra fila proyección', -1000, dPrev, pClave); await factura(pClave, 1000, dPrev, 'CTA 60 I2')
// [3] cambio buscado: factura vencida del mes pasado y proyección de hoy (mes de hoy) del mismo proveedor y fila
await proy(F.buscado, 'Buscado proyección de hoy', -1000, habilHoy, pViejo); await factura(pViejo, 1000, dPrev, 'CTA 60 J')

const grupos = ['clave', 'parcial', 'futuras', 'vencMes', 'factSola', 'proySola', 'pago', 'otroProv', 'otraFila', 'buscado']
const antes = {}; for (const g of grupos) antes[g] = await lineas(F[g])
const antesOtra = await lineas(fOtra)
const cambian = [F.clave, F.parcial, F.buscado]
const hashAntes = await hashSin(cambian), todoAntes = await hashTodo()
const tipos = (L) => L.map((l) => l.t).sort().join(',')

// ---- [1] Antes de 0065
check('[antes] caso clave: se contaban las dos (factura y proyección), -2.000 en total', tipos(antes.clave) === 'FACTURA,PROYECCION' && antes.clave.reduce((s, l) => s + l.i, 0) === -2000 && antes.clave.every((l) => l.f === habilHoy && l.v), vistas(antes.clave))

// ---- Aplicar 0065 (y otra vez)
try { await db.exec(sqlDe(f65)); check('[6] 0065 aplica', true) } catch (e) { check('[6] 0065 aplica', false, e.message); process.exit(1) }
const hash1 = await hashTodo()
try { await db.exec(sqlDe(f65)); check('[6] 0065 se puede correr dos veces', true) } catch (e) { check('[6] 0065 se puede correr dos veces', false, e.message) }
check('[6] el Flujo es el mismo corriendo 0065 dos veces', (await hashTodo()).h === hash1.h)
const desp = {}; for (const g of grupos) desp[g] = await lineas(F[g])
const despOtra = await lineas(fOtra)

// ---- [1] Después
check('[1] caso clave: se cuenta una sola (la factura, -1.000, en hoy y vencida); la proyección ya está cubierta', tipos(desp.clave) === 'FACTURA' && desp.clave[0].i === -1000 && desp.clave[0].f === habilHoy && desp.clave[0].v && desp.clave[0].fc === dPrev, vistas(desp.clave))
const fac1 = desp.clave.find((l) => l.t === 'FACTURA'), fac0 = antes.clave.find((l) => l.t === 'FACTURA')
check('[1] la línea de la factura no cambia (fecha, fecha_calculada, vencido, importe)', vistas(fac1) === vistas(fac0), vistas([fac0, fac1]))
check('[1] factura parcial (400 contra 1.000): la proyección queda por el resto, 600, con el aviso de saldo', tipos(desp.parcial) === 'FACTURA,PROYECCION' && desp.parcial.find((l) => l.t === 'PROYECCION').i === -600 && /saldo: el mes ya trae 400/.test(desp.parcial.find((l) => l.t === 'PROYECCION').c) && desp.parcial.find((l) => l.t === 'FACTURA').i === -400, vistas(desp.parcial))
check('[1] la proyección cubierta no deja nada raro: el total de la fila clave es exactamente la factura', desp.clave.reduce((s, l) => s + l.i, 0) === -1000)

// ---- [2] Lo que no cambia
for (const g of ['futuras', 'vencMes', 'factSola', 'proySola', 'pago', 'otroProv', 'otraFila']) {
  if (g === 'vencMes' && !hayVencidaMismoMes) { check('[2] vencida del mismo mes: no aplica con la fecha de hoy (se prueba con el reloj en otro día)', true); continue }
  check(`[2] ${g}: igual que antes`, vistas(desp[g]) === vistas(antes[g]), vistas([antes[g], desp[g]]))
}
check('[2] otraFila: la factura en otra fila no cubre la proyección (igual que antes)', vistas(despOtra) === vistas(antesOtra) && tipos(desp.otraFila) === 'PROYECCION' && tipos(despOtra) === 'FACTURA', vistas([desp.otraFila, despOtra]))
check('[2] factura vencida sola: va a hoy, vencida, como antes', tipos(desp.factSola) === 'FACTURA' && desp.factSola[0].f === habilHoy && desp.factSola[0].v && desp.factSola[0].i === -500)
check('[2] proyección vencida sola: va a hoy, vencida, como antes', tipos(desp.proySola) === 'PROYECCION' && desp.proySola[0].f === habilHoy && desp.proySola[0].v && desp.proySola[0].i === -800)
check('[2] proyección vencida con pago real del mes: no aparece (como antes)', desp.pago.every((l) => l.t !== 'PROYECCION'), vistas(desp.pago))
check('[2] facturas y proyecciones del mismo mes: la proyección sigue cubierta en el mes', tipos(desp.futuras) === 'FACTURA', vistas(desp.futuras))

// ---- [3] Cambio buscado
check('[antes] la factura vencida del mes pasado cubría una proyección del mes de hoy (solo se veía la factura)', tipos(antes.buscado) === 'FACTURA', vistas(antes.buscado))
check('[3] ahora esa factura NO cubre la proyección del mes de hoy: se ven las dos (la proyección de hoy es de otro mes que la factura)', tipos(desp.buscado) === 'FACTURA,PROYECCION' && desp.buscado.find((l) => l.t === 'PROYECCION').i === -1000, vistas(desp.buscado))

// ---- [4] Todo el Flujo, menos las 3 filas de [1] y [3] (las únicas que deben cambiar), da exactamente igual antes y después
const hashDesp = await hashSin(cambian), todoDesp = await hashTodo()
check('[4] el Flujo completo sin esas 3 filas da exactamente igual (hash de todas las líneas)', hashDesp.h === hashAntes.h && hashDesp.n === hashAntes.n && hashAntes.n > 0, `${hashAntes.n} -> ${hashDesp.n}`)
check('[4] en total solo cambian esas 3 filas: una proyección menos (clave) y una más (buscado), la cantidad de líneas queda igual', todoAntes.n === todoDesp.n && todoAntes.h !== todoDesp.h, `${todoAntes.n} -> ${todoDesp.n}`)

// ---- Permisos y estilo
const FN = 'flujo_lineas_entre(date, date, uuid, boolean)'
check('[permisos] flujo_lineas_entre: authenticated y service_role sí, anon no', (await priv('authenticated', FN)) && (await priv('service_role', FN)) && !(await priv('anon', FN)))
check('[estilo] 0065 no usa current_date y tiene LF', !/current_date/i.test(sqlDe(f65).replace(/--.*$/gm, '')) && !readFileSync(join(dir, f65), 'utf8').includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

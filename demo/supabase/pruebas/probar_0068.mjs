// Pruebas de 0068: historial del Flujo traído de la planilla.
//   [1] Sin historial el Flujo da exactamente igual que antes de la migración (hash de todas las líneas).
//   [2] Con historial hasta el día D: en esa unidad desaparece lo calculado con fecha <= D y aparecen las celdas; después de D y en
//       las demás unidades no cambia nada. Vale para flujo_lineas_entre, flujo_rango, la vista flujo_lineas y resumen_flujo_dias.
//   [3] Recargar reemplaza todo; borrar vuelve al estado anterior; validaciones; p_solo_real.
//   [4] Permisos: solo ADMIN con acceso a la empresa carga y borra; anon no ejecuta; la tabla es de solo lectura y por empresa.
//   [5] Cruce con la 0065: aplicada DESPUÉS de la 0068 queda envuelta; aplicada antes da lo mismo; repetir 0068 no la pisa.
//   Se arranca como está la base real (0064 sin la 0065). Datos ficticios; las fechas salen de hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0068.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'supabase/migrations'
let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const migraciones = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()
const f65 = migraciones.find((x) => x.startsWith('0065'))
const f68 = migraciones.find((x) => x.startsWith('0068'))
check('existen las migraciones 0065 y 0068', !!f65 && !!f68)

/** Una base con todas las migraciones anteriores a la 0068, menos las que se pidan saltear. */
async function armarBase(saltear = []) {
  const db = new PGlite()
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
  for (const f of migraciones) {
    if (f >= f68) break
    if (saltear.includes(f)) continue
    if (f.startsWith('0021')) await db.exec(`
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
      alter default privileges in schema public grant execute on functions to anon, authenticated;`)
    try { await db.exec(sqlDe(f)) }
    catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
  }
  await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)
  return db
}

const db = await armarBase([f65])   // como la base real: 0064 aplicada, 0065 no
const val = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const filas = async (sql, p = []) => (await db.query(sql, p)).rows
const error = async (sql, p = []) => { try { await db.query(sql, p); return null } catch (e) { return e.message } }
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const como = async (email) => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })]); await db.exec(`set role authenticated`) }

// ---------------------------------------------------------------- Datos ficticios
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const D = dia(-5), dViejo = dia(-9), dBorde = D, dPost = dia(-2), dFut = dia(20)

await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('admin@prueba.com', 'Admin', 'ADMIN', true), ('control@prueba.com', 'Controller', 'CONTROLLER', true),
    ('adminber@prueba.com', 'Admin Beratung', 'ADMIN', false), ('controlber@prueba.com', 'Controller Beratung', 'CONTROLLER', false);
  insert into usuarios_empresas (email, empresa_id) values ('adminber@prueba.com', 'beratung'), ('controlber@prueba.com', 'beratung');
`)
const unidad = async (empresa) => (await val(`select id from unidades where empresa_id = $1 and por_defecto`, [empresa])).id
const uIndia = await unidad('india'), uBer = await unidad('beratung')
let orden = 900
const fila = async (u, empresa, etiqueta, seccion, tipo = 'CUENTA') => (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, $2, $3, $4, $5, $6, $6) returning id`,
  [u, empresa, orden++, tipo, seccion, etiqueta])).id
const fGasto = await fila(uIndia, 'india', 'Gasto 68', 'GASTOS_OPERATIVOS')
const fIngreso = await fila(uIndia, 'india', 'Ingreso 68', 'INGRESOS_OPERATIVOS')
const fBer = await fila(uBer, 'beratung', 'Gasto Ber 68', 'GASTOS_OPERATIVOS')
const fTitulo = (await val(`select id from flujo_filas where unidad_id = $1 and tipo = 'SECCION' limit 1`, [uIndia])).id

const cuenta = async (u, empresa, nombre) => (await val(
  `insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ($1, $2, $2, 'CC', $3, false) returning id`, [empresa, nombre, u])).id
const cIndia = await cuenta(uIndia, 'india', 'BANCO68A'), cBer = await cuenta(uBer, 'beratung', 'BANCO68B')
let hn = 0
const mov = (empresa, c, fecha, importe) => db.query(
  `insert into movimientos_bancarios (empresa_id, cuenta_origen_id, fecha, descripcion, importe, huella, categoria, estado) values ($1, $2, $3, $4, $5, $6, 'SIN_CLASIFICAR', 'PENDIENTE')`,
  [empresa, c, fecha, 'DEB 68-' + hn, importe, 'H68-' + hn++])
for (const [f, i] of [[dViejo, -101], [dBorde, -102], [dPost, -103]]) await mov('india', cIndia, f, i)
for (const [f, i] of [[dViejo, -201], [dPost, -203]]) await mov('beratung', cBer, f, i)
const proy = (u, empresa, f, importe, fecha) => db.query(
  `insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, importe, fecha_inicio, recurrencia, origen, creado_por) values ($1, $2, $3, 'Proy 68', $4, $5, 'UNICA', 'GASTO_FIJO', 'prueba')`,
  [empresa, u, f, importe, fecha])
await proy(uIndia, 'india', fGasto, -1000, dFut)
await proy(uIndia, 'india', fGasto, -500, dViejo)   // vencida: se muestra en el día hábil de hoy
await proy(uBer, 'beratung', fBer, -2000, dFut)

const TEXTO = `concat_ws(';', empresa_id, unidad_id, fila_id, fila, seccion, mueve_caja, origen_tipo, origen_id, ocurrencia, naturaleza, fecha, fecha_calculada,
  importe, contraparte, concepto, vencido, ajustada, editable, cuenta_origen_id, afecta_bancos)`
const hash = async (donde = 'true', p = [], solo = false) => (await val(
  `select md5(coalesce(string_agg(t, '|' order by t), '')) h, count(*)::int n from (select ${TEXTO} t from flujo_lineas_entre(null, null, null, ${solo}) where ${donde}) x`, p))
const igual = (a, b) => a.h === b.h && a.n === b.n
const de = async (u, extra = '') => filas(`select origen_tipo t, naturaleza n, fecha::text f, importe::float i, fila_id, fila, concepto, contraparte, editable, vencido, ajustada, mueve_caja, afecta_bancos, seccion
  from flujo_lineas_entre(null, null, $1, false) ${extra} order by fecha, importe`, [u])

// ================================================================ [1] Sin historial, igual que antes
let antes0 = await hash(), antesReal0 = await hash('true', [], true)
check('[1] hay datos calculados (reales viejos y nuevos, proyectados)', antes0.n >= 8, String(antes0.n))
try { await db.exec(sqlDe(f68)); check('0068 aplica sobre la 0064', true) } catch (e) { check('0068 aplica sobre la 0064', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f68)); check('0068 se puede correr dos veces', true) } catch (e) { check('0068 se puede correr dos veces', false, e.message); process.exit(1) }
check('[1] sin historial todas las líneas son idénticas a las de antes', igual(antes0, await hash()) && igual(antesReal0, await hash('true', [], true)))
check('[1] la vista flujo_lineas sigue dando lo mismo', (await val(`select count(*)::int n from flujo_lineas`)).n === antes0.n)

const fuera = async () => JSON.stringify(await filas(`select factura_id, motivo, unidad_id, fecha::text f, importe::float i from facturas_fuera_del_flujo order by 1, 2`))
const prov = (await val(`insert into proveedores (cuit, nombre) values ('30700068001', 'Proveedor 68') returning id`)).id
await db.query(`insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado)
  values ('india', $1, 'Factura A', 'A', 1, 6801, $2, $3, 700, 700, 'PARA_PAGAR', 0)`, [prov, dViejo, dFut])
const antes = await hash(), antesReal = await hash('true', [], true)
const fueraAntes = await fuera()

// ================================================================ [2] Con historial
const indiaAntes = await de(uIndia)
const restoIndia = await hash('unidad_id = $1 and fecha > $2', [uIndia, D])
const otras = await hash('unidad_id <> $1', [uIndia])
const celdas = [
  { fila_id: fGasto, fecha: dViejo, importe: -7000 },
  { fila_id: fGasto, fecha: dBorde, importe: -7100.5 },
  { fila_id: fIngreso, fecha: dViejo, importe: 9000 },
  { fila_id: fIngreso, fecha: dBorde, importe: 0 },   // en cero: no se guarda
]
const cargar = (u, hasta, c) => val(`select cargar_flujo_historico($1, $2, $3::jsonb) r`, [u, hasta, JSON.stringify(c)])
await como('admin@prueba.com')
const r1 = (await cargar(uIndia, D, celdas)).r
check('[2] ADMIN carga y devuelve cuántas celdas quedaron (la de cero no)', r1.celdas === 3 && r1.hasta === D, JSON.stringify(r1))
await servidor()
const india = await de(uIndia)
const hist = india.filter((l) => l.t === 'HISTORICO')
check('[2] hasta D no queda nada calculado en la unidad', india.filter((l) => l.f <= D).every((l) => l.t === 'HISTORICO') && indiaAntes.some((l) => l.f <= D), JSON.stringify(india))
check('[2] aparecen las 3 celdas con su fecha, fila e importe', hist.length === 3 && hist.map((l) => `${l.f}:${l.i}`).join() === [`${dViejo}:-7000`, `${dViejo}:9000`, `${dBorde}:-7100.5`].join(), JSON.stringify(hist))
check('[2] las líneas históricas son REAL, no editables, sin vencido ni ajuste, con el concepto y la sección de la fila', hist.every((l) => l.n === 'REAL' && !l.editable && !l.vencido && !l.ajustada && l.concepto === 'Historial de la planilla' && l.contraparte === l.fila && l.afecta_bancos === l.mueve_caja) && hist.some((l) => l.seccion === 'INGRESOS_OPERATIVOS'))
check('[2] después de D sigue lo calculado, idéntico', igual(restoIndia, await hash('unidad_id = $1 and fecha > $2', [uIndia, D])))
check('[2] las otras unidades no cambian', igual(otras, await hash('unidad_id <> $1', [uIndia])))
check('[2] el rango pedido recorta el historial', (await val(`select count(*)::int n from flujo_lineas_entre($1, $1, $2, false)`, [dViejo, uIndia])).n === 2)
check('[2] p_unidad de otra unidad no trae historial', (await val(`select count(*)::int n from flujo_lineas_entre(null, null, $1, false) where origen_tipo = 'HISTORICO'`, [uBer])).n === 0)
check('[2] la vista flujo_lineas muestra el historial', (await val(`select count(*)::int n from flujo_lineas where origen_tipo = 'HISTORICO'`)).n === 3)
const rango = (await val(`select flujo_rango($1, $2, $3) j`, [uIndia, dia(-60), dia(60)])).j
check('[2] flujo_rango (lo que pide la pantalla) trae el historial', rango.filter((l) => l.origen_tipo === 'HISTORICO').length === 3)
const res = await val(`select gastos_operativos::float g, ingresos_operativos::float i from resumen_flujo_dias($1, $2, $2) where dia = $2`, [uIndia, dViejo])
check('[2] resumen_flujo_dias suma el historial por sección', res.g === -7000 && res.i === 9000, JSON.stringify(res))
check('[2] las facturas fuera del Flujo (mail diario) no cambian por el historial', (await fuera()) === fueraAntes, await fuera())
check('[2] flujo_control sigue calculando', (await error(`select * from flujo_control_entre(null, null)`)) === null)
check('[2] una línea histórica no se puede ajustar', (await error(`select ajustar_linea_flujo('HISTORICO', (select id from flujo_historico limit 1), 'HISTORICO', null, null, true, 'prueba')`)) !== null)

// p_solo_real
const soloReal = await filas(`select origen_tipo t, naturaleza n from flujo_lineas_entre(null, null, $1, true)`, [uIndia])
check('[3] p_solo_real: entran las históricas y ninguna proyectada', soloReal.filter((l) => l.t === 'HISTORICO').length === 3 && soloReal.every((l) => l.n === 'REAL'))

// ================================================================ [3] Recargar, validar, borrar
await como('admin@prueba.com')
await cargar(uIndia, D, celdas)
check('[3] cargar lo mismo otra vez no duplica', (await val(`select count(*)::int n from flujo_historico where unidad_id = $1`, [uIndia])).n === 3)
await cargar(uIndia, dia(-1), [{ fila_id: fGasto, fecha: dPost, importe: -42 }])
await servidor()
const india2 = await de(uIndia)
check('[3] recargar reemplaza todo y corre la fecha hasta', india2.filter((l) => l.f <= dia(-1)).map((l) => `${l.t}:${l.f}:${l.i}`).join() === `HISTORICO:${dPost}:-42`
  && (await val(`select flujo_historico_hasta::text h from unidades where id = $1`, [uIndia])).h === dia(-1), JSON.stringify(india2))
await como('admin@prueba.com')
const rechaza = async (nombre, hasta, c, patron, u = uIndia) => {
  const e = await error(`select cargar_flujo_historico($1, $2, $3::jsonb)`, [u, hasta, JSON.stringify(c)])
  check('[3] rechaza ' + nombre, e !== null && patron.test(e), e ?? 'no falló')
}
const una = { fila_id: fGasto, fecha: dViejo, importe: -1 }
await rechaza('una fila de otra unidad', D, [una, { ...una, fila_id: fBer }], /no son de esta unidad/)
await rechaza('un título de sección', D, [{ ...una, fila_id: fTitulo }], /título/)
await rechaza('una celda posterior a la fecha hasta', D, [{ ...una, fecha: dPost }], /posteriores/)
await rechaza('celdas repetidas', D, [una, una], /repetidas/)
await rechaza('una celda sin importe', D, [{ fila_id: fGasto, fecha: dViejo }], /sin fila, fecha o importe/)
await rechaza('la lista vacía', D, [], /No hay celdas/)
await rechaza('una fecha hasta en el futuro', dia(3), [una], /como mucho hasta ayer/)
await rechaza('una fecha hasta de hoy (taparía lo vencido y lo del día)', dia(0), [una], /como mucho hasta ayer/)
check('[3] un rechazo no toca lo cargado', (await val(`select count(*)::int n from flujo_historico where unidad_id = $1`, [uIndia])).n === 1)
check('[3] borrar devuelve cuántas celdas sacó', (await val(`select borrar_flujo_historico($1) n`, [uIndia])).n === 1)
await servidor()
check('[3] después de borrar el Flujo es idéntico al de antes', igual(antes, await hash()) && (await val(`select flujo_historico_hasta h from unidades where id = $1`, [uIndia])).h === null)
check('[3] quedó en la auditoría la carga y el borrado', (await val(`select count(*) filter (where accion = 'FLUJO_HISTORICO_CARGADO')::int c, count(*) filter (where accion = 'FLUJO_HISTORICO_BORRADO')::int b from auditoria`)).c === 3)

// ================================================================ [4] Permisos
await como('admin@prueba.com'); await cargar(uIndia, D, celdas)
await como('control@prueba.com')
const eRol = await error(`select cargar_flujo_historico($1, $2, $3::jsonb)`, [uIndia, D, JSON.stringify([una])])
check('[4] quien no es ADMIN no carga', eRol !== null && /Tu rol/.test(eRol), eRol ?? 'no falló')
check('[4] quien no es ADMIN no borra', /Tu rol/.test((await error(`select borrar_flujo_historico($1)`, [uIndia])) ?? ''))
check('[4] pero sí ve el historial en el Flujo', (await val(`select count(*)::int n from flujo_lineas_entre(null, null, $1, false) where origen_tipo = 'HISTORICO'`, [uIndia])).n === 3)
check('[4] nadie escribe la tabla a mano', (await error(`delete from flujo_historico`)) !== null && (await error(`update flujo_historico set importe = 1`)) !== null)
check('[4] las migraciones son las únicas que envuelven', (await error(`select envolver_flujo_historico()`)) !== null)
await como('controlber@prueba.com')
check('[4] quien no ve la empresa no ve su historial', (await val(`select count(*)::int n from flujo_historico`)).n === 0 && (await val(`select count(*)::int n from flujo_lineas where origen_tipo = 'HISTORICO'`)).n === 0)
await como('adminber@prueba.com')
check('[4] ADMIN sin esa empresa no carga ni borra', /No tenés acceso/.test((await error(`select cargar_flujo_historico($1, $2, $3::jsonb)`, [uIndia, D, JSON.stringify([una])])) ?? '')
  && /No tenés acceso/.test((await error(`select borrar_flujo_historico($1)`, [uIndia])) ?? ''))
await servidor()
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p
const FN = 'flujo_lineas_entre(date, date, uuid, boolean)', CALC = 'flujo_lineas_calculadas(date, date, uuid, boolean)'
const permisos = async () => {
  for (const fn of [FN, CALC, 'cargar_flujo_historico(uuid, date, jsonb)', 'borrar_flujo_historico(uuid)']) {
    check(`[4] ${fn}: authenticated y service_role sí, anon no`, (await priv('authenticated', fn)) && (await priv('service_role', fn)) && !(await priv('anon', fn)))
  }
  check('[4] envolver: ni anon ni authenticated', !(await priv('anon', 'envolver_flujo_historico()')) && !(await priv('authenticated', 'envolver_flujo_historico()')))
}
await permisos()
check('[4] las dos funciones del Flujo siguen sin SECURITY DEFINER', (await val(`select count(*)::int n from pg_proc where proname in ('flujo_lineas_entre', 'flujo_lineas_calculadas') and not prosecdef`)).n === 2)

// ================================================================ [5] Cruce con la 0065
const def = async (base, nombre) => (await base.query(`select md5(prosrc) h from pg_proc where proname = $1`, [nombre])).rows[0]?.h
const calc64 = await def(db, 'flujo_lineas_calculadas'), envoltura = await def(db, 'flujo_lineas_entre')
const conHistorial = await hash()
try { await db.exec(sqlDe(f65)); check('[5] la 0065 aplica después de la 0068', true) } catch (e) { check('[5] la 0065 aplica después de la 0068', false, e.message) }
const calc65 = await def(db, 'flujo_lineas_calculadas')
check('[5] queda envuelta: la envoltura es la misma y el cálculo pasó a ser el de la 0065', (await def(db, 'flujo_lineas_entre')) === envoltura && calc65 !== calc64)
check('[5] el historial se sigue viendo, también en la vista', (await val(`select count(*)::int n from flujo_lineas_entre(null, null, $1, false) where origen_tipo = 'HISTORICO'`, [uIndia])).n === 3
  && (await val(`select count(*)::int n from flujo_lineas where origen_tipo = 'HISTORICO'`)).n === 3)
check('[5] con estos datos el Flujo da lo mismo que antes de la 0065', igual(conHistorial, await hash()))
check('[5] facturas_fuera_del_flujo sigue andando', (await error(`select * from facturas_fuera_del_flujo`)) === null)
try { await db.exec(sqlDe(f68)); await db.exec(sqlDe(f65)); await db.exec(sqlDe(f68)); check('[5] repetir 0068 y 0065 en cualquier orden no falla', true) } catch (e) { check('[5] repetir 0068 y 0065 en cualquier orden no falla', false, e.message) }
check('[5] repetirlas no vuelve a un cálculo viejo ni envuelve dos veces', (await def(db, 'flujo_lineas_calculadas')) === calc65 && (await def(db, 'flujo_lineas_entre')) === envoltura && igual(conHistorial, await hash()))
await permisos()

const db2 = await armarBase()   // orden de una instalación nueva: 0065 antes de la 0068
await db2.exec(sqlDe(f68))
check('[5] instalación en orden (0065 y después 0068): mismo cálculo y misma envoltura', (await def(db2, 'flujo_lineas_calculadas')) === calc65 && (await def(db2, 'flujo_lineas_entre')) === envoltura)

check('[estilo] 0068 no usa current_date y tiene LF', !/current_date/i.test(sqlDe(f68).replace(/--.*$/gm, '')) && !readFileSync(join(dir, f68), 'utf8').includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

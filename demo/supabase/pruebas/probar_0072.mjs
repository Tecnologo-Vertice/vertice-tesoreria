// Pruebas de 0072: responsables de unidad y aprobación del día.
//   [0] La migración entera se aplica en UNA transacción y se puede correr dos veces; no cambia ni una línea del Flujo.
//   [1] Rol y alcance por unidad (unidades_visibles, usuarios_unidades).
//   [2] Aprobar el día toma solo los egresos proyectados de hoy de esa unidad.
//   [3] Segunda vez sin novedades da error; lo nuevo es un complemento y se aprueba solo; nunca dos veces la misma línea.
//   [4] Cruce con pagos: pagar una factura aprobada no vuelve a pedir aprobación.
//   [5] Permisos: otra unidad, Tesorería, Administración, anon, RLS, funciones de otros roles. Día no hábil.
//   Datos ficticios; las fechas salen de hoy_ar() (si hoy no es hábil, se corre al hábil siguiente).
// Uso (desde demo/): node supabase/pruebas/probar_0072.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'supabase/migrations'
let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const migraciones = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()
const f72 = migraciones.find((x) => x.startsWith('0072'))
check('existe la migración 0072', !!f72)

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
  if (f >= f72) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)

const val = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const filas = async (sql, p = []) => (await db.query(sql, p)).rows
const error = async (sql, p = []) => { try { await db.query(sql, p); return null } catch (e) { return e.message } }
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const como = async (email) => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })]); await db.exec(`set role authenticated`) }

// "Hoy" es un día hábil: si la prueba corre un fin de semana o feriado, la base de prueba se para en el hábil siguiente.
const hoy = (await val(`select dia_habil_desde(hoy_ar())::text d`)).d
const fijarHoy = (d) => db.exec(`create or replace function hoy_ar() returns date language sql stable as $f$ select date '${d}' $f$;`)
await fijarHoy(hoy)
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)

// ---------------------------------------------------------------- Datos ficticios
const cuitOk = (diez) => { const s = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((a, k, i) => a + k * Number(diez[i]), 0); const d = 11 - (s % 11); return diez + (d === 11 ? 0 : d === 10 ? 9 : d) }
await db.exec(`
  insert into usuarios (email, nombre, rol, todas_empresas) values
    ('teso@prueba.com', 'Teso', 'TESORERIA', true), ('admi@prueba.com', 'Admi', 'ADMINISTRACION', true),
    ('jefe@prueba.com', 'Jefe', 'ADMIN', true),
    ('dax@prueba.com', 'Resp Dax', 'DIRECCION', false), ('rob@prueba.com', 'Resp Robles', 'DIRECCION', false);
  insert into usuarios_empresas (email, empresa_id) values ('dax@prueba.com', 'beratung'), ('rob@prueba.com', 'hrobles'), ('rob@prueba.com', 'robles');
`)
const unidades = await filas(`select id, empresa_id, nombre, por_defecto from unidades order by empresa_id, orden`)
const uDax = unidades.find((u) => u.empresa_id === 'beratung' && !u.por_defecto).id
const uBer = unidades.find((u) => u.empresa_id === 'beratung' && u.por_defecto).id
const uRob = unidades.find((u) => u.empresa_id === 'robles').id
const uHro = unidades.find((u) => u.empresa_id === 'hrobles').id
let orden = 900
const fila = async (u, empresa, etiqueta, seccion) => (await val(
  `insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, $2, $3, 'CUENTA', $4, $5, $5) returning id`,
  [u, empresa, orden++, seccion, etiqueta])).id
const fDax = await fila(uDax, 'beratung', 'Gasto Dax 72', 'GASTOS_OPERATIVOS')
const fDaxFc = await fila(uDax, 'beratung', 'Insumos Dax 72', 'GASTOS_OPERATIVOS')
const fDaxIn = await fila(uDax, 'beratung', 'Ingreso Dax 72', 'INGRESOS_OPERATIVOS')
const fBer = await fila(uBer, 'beratung', 'Gasto Ber 72', 'GASTOS_OPERATIVOS')
const fRob = await fila(uRob, 'robles', 'Gasto Rob 72', 'GASTOS_OPERATIVOS')
const proy = async (u, empresa, f, concepto, importe, fecha) => (await val(
  `insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, importe, fecha_inicio, recurrencia, origen, creado_por) values ($1, $2, $3, $4, $5, $6, 'UNICA', 'GASTO_FIJO', 'prueba') returning id`,
  [empresa, u, f, concepto, importe, fecha])).id
await proy(uDax, 'beratung', fDax, 'Alquiler ficticio', -1000, hoy)
await proy(uDax, 'beratung', fDax, 'Vencida ficticia', -500, dia(-7))       // pasa a hoy
await proy(uDax, 'beratung', fDax, 'Futura ficticia', -7000, dia(10))
await proy(uDax, 'beratung', fDaxIn, 'Cobranza ficticia', 9000, hoy)        // ingreso: no se aprueba
await proy(uBer, 'beratung', fBer, 'Gasto de la otra unidad', -2000, hoy)
await proy(uRob, 'robles', fRob, 'Gasto Robles', -3000, hoy)
const prov = (await val(`insert into proveedores (cuit, nombre) values ($1, 'Proveedor Ficticio 72') returning id`, [cuitOk('3070000072')])).id
await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces) values ($1, 'beratung', 'Insumos Dax 72', 'TRANSFERENCIA', 3)`, [prov])
const fac = (await val(`insert into facturas (empresa_id, unidad_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
  values ('beratung', $1, $2, 'Factura A', 'A', 1, 7201, $3, $4, 800, 800, 'PARA_PAGAR', 0, 'Insumos Dax 72') returning id`, [uDax, prov, dia(-3), hoy])).id
await db.query(`insert into cuentas_origen (empresa_id, nombre, tipo_cuenta, unidad_id) values ('beratung', 'Banco Dax Ficticio', 2, $1)`, [uDax])

const TEXTO = `concat_ws(';', empresa_id, unidad_id, fila_id, origen_tipo, origen_id, ocurrencia, naturaleza, fecha, importe, concepto)`
const huella = async () => (await val(`select md5(coalesce(string_agg(t, '|' order by t), '')) h from (select ${TEXTO} t from flujo_lineas_entre(null, null, null, false)) x`)).h

// ================================================================ [0] Aplicar
// Datos de otras organizaciones internas del grupo (lo que hoy se lee por organización) y archivos.
const org = (await val(`select organizacion_id o from empresas where id = 'beratung'`)).o
const provAjeno = (await val(`insert into proveedores (cuit, nombre) values ($1, 'Proveedor de otra empresa') returning id`, [cuitOk('3070000099')])).id
await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces) values ($1, 'india', 'Gasto Ficticio', 'TRANSFERENCIA', 1)`, [provAjeno])
const sembrar = async (tabla) => {
  // Una fila mínima en cada tabla, para que la comparación de conteos no sea entre ceros.
  const cols = await filas(`select column_name c, data_type t, udt_name u from information_schema.columns where table_schema = 'public' and table_name = $1
    and is_nullable = 'NO' and column_default is null order by ordinal_position`, [tabla])
  const valor = (k) => k.c === 'organizacion_id' ? `'${org}'` : k.c === 'empresa_id' ? `'beratung'` : k.c === 'unidad_id' ? `'${uDax}'` : k.c === 'fila_id' ? `'${fDax}'`
    : k.t === 'uuid' ? 'gen_random_uuid()' : k.t === 'boolean' ? 'true' : /int|numeric/.test(k.t) ? '1' : /date|time/.test(k.t) ? 'now()' : /json/.test(k.t) ? `'[]'` : k.t === 'USER-DEFINED' ? `(enum_range(null::${k.u}))[1]` : k.t === 'ARRAY' ? `'{}'` : `'x'`
  return error(`insert into ${tabla} (${cols.map((k) => k.c).join(', ')}) values (${cols.map(valor).join(', ')})`)
}
const POR_ORG = ['control_envios', 'espejo_estado', 'percepciones_iibb', 'productos_xubio', 'reglas_cuenta', 'reglas_extracto', 'flujo_reglas', 'acreedores', 'cuentas_contables', 'control_cuit_config', 'producto_comprobante_banco']
const sinSembrar = []
await error(`insert into flujo_reglas (organizacion_id, empresa_id, si_texto, unidad_id, fila_id) values ($1, 'beratung', 'nada-72', $2, $3)`, [org, uDax, fDax])
await error(`insert into producto_comprobante_banco (organizacion_id, alicuota, codigo_producto) values ($1, '21', 'P72')`, [org])
for (const t of POR_ORG) if (!(await val(`select count(*)::int n from ${t}`)).n && (await sembrar(t)) !== null) sinSembrar.push(t)
check('[0] hay datos en las tablas que se leen por organización', sinSembrar.length === 0, sinSembrar.join())
await db.query(`insert into storage.objects (bucket_id, name) values ('comprobantes', $1), ('facturas', $1)`, [`${org}/beratung/x.pdf`])
await db.query(`update facturas set pdf_path = $1 where id = $2`, [`${org}/beratung/x.pdf`, fac])

const legibles = (await filas(`select c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'v')
  and has_table_privilege('authenticated', c.oid, 'select') order by 1`)).map((x) => x.t)
/** Cuántas filas ve cada tabla, vista y los archivos, y qué dan la grilla y el control. */
const foto = async (email) => {
  await como(email)
  const r = {}
  for (const t of [...legibles, 'storage.objects']) r[t] = (await val(`select count(*)::int n from ${t}`).catch((x) => ({ n: x.message }))).n
  r.rango = (await val(`select md5(string_agg(concat_ws(';', x->>'unidad_id', x->>'origen_tipo', x->>'origen_id', x->>'fecha', x->>'importe', x->>'fila_id'), '|')) h from jsonb_array_elements(flujo_rango(null, $1, $2)) x`, [dia(-30), dia(60)])).h
  r.control = (await val(`select md5(flujo_control_rango($1)::text) h`, [dia(-30)])).h
  r.cuit = (await val(`select control_cuit('beratung', $1) j`, [prov])).j.ok
  await servidor()
  return r
}
const fotoTeso = await foto('teso@prueba.com'), fotoAdmi = await foto('admi@prueba.com')

const antes = await huella()
const aplicar = async () => { try { await db.exec(`begin;\n${sqlDe(f72)}\ncommit;`); return null } catch (e) { await db.exec('rollback').catch(() => {}); return e.message } }
let e = await aplicar()
check('[0] 0072 se aplica entera en una sola transacción', e === null, e)
if (e) process.exit(1)
e = await aplicar()
check('[0] 0072 se puede correr dos veces', e === null, e)
check('[0] no cambia ninguna línea del Flujo', antes === (await huella()))

const nuevas72 = ['usuarios_unidades', 'flujo_aprobaciones', 'flujo_aprobaciones_lineas']
for (const [email, rol, antesFoto] of [['teso@prueba.com', 'TESORERIA', fotoTeso], ['admi@prueba.com', 'ADMINISTRACION', fotoAdmi]]) {
  const despues = await foto(email)
  const distintas = Object.keys(antesFoto).filter((k) => antesFoto[k] !== despues[k] && !nuevas72.includes(k))
  check(`[0] ${rol} ve exactamente lo mismo que antes (${Object.keys(antesFoto).length} conteos, grilla, control y CUIT)`, distintas.length === 0, distintas.map((k) => `${k}: ${antesFoto[k]} → ${despues[k]}`).join(' · '))
}
await db.exec(`update usuarios set rol = 'RESPONSABLE_UNIDAD' where email in ('dax@prueba.com', 'rob@prueba.com')`)

// ================================================================ [1] Alcance
const visibles = async (email) => { await como(email); const r = (await filas(`select unidades_visibles() u`)).map((x) => x.u).sort(); await servidor(); return r }
check('[1] el rol sin filas en usuarios_unidades no ve ninguna unidad', (await visibles('dax@prueba.com')).length === 0)
await como('dax@prueba.com')
check('[1] …ni aprueba ni lee egresos ni grilla', /No tenés acceso a esa unidad/.test((await error(`select aprobar_dia_flujo($1)`, [uDax])) ?? '')
  && /No tenés acceso/.test((await error(`select flujo_egresos_hoy($1)`, [uDax])) ?? '') && (await val(`select jsonb_array_length(flujo_rango(null, $1, $2)) n`, [dia(-30), dia(60)])).n === 0
  && (await val(`select jsonb_array_length(flujo_control_rango($1)) n`, [dia(-30)])).n === 0)
await servidor()
check('[1] los demás roles sin filas siguen viendo las de sus empresas', (await visibles('teso@prueba.com')).length === unidades.length)
await db.query(`insert into usuarios_unidades (email, unidad_id) values ('dax@prueba.com', $1), ('rob@prueba.com', $2), ('rob@prueba.com', $3)`, [uDax, uRob, uHro])
check('[1] con filas ve solo sus unidades', (await visibles('dax@prueba.com')).join() === uDax)
check('[1] la de dos empresas ve las dos', (await visibles('rob@prueba.com')).join() === [uRob, uHro].sort().join())
check('[1] una unidad de una empresa que no ve no se suma', await (async () => {
  await db.query(`insert into usuarios_unidades (email, unidad_id) values ('dax@prueba.com', $1)`, [uRob])
  const r = (await visibles('dax@prueba.com')).join() === uDax
  await db.query(`delete from usuarios_unidades where email = 'dax@prueba.com' and unidad_id = $1`, [uRob])
  return r
})())

// ================================================================ [2] Aprobar el día
const egresos = async (u) => (await val(`select flujo_egresos_hoy($1) j`, [u])).j
const aprobar = async (u, lineas = null) => (await val(`select aprobar_dia_flujo($1, $2::jsonb) j`, [u, lineas && JSON.stringify(lineas)])).j
const ref = (l) => ({ origen_tipo: l.origen_tipo, origen_id: l.origen_id, ocurrencia: l.ocurrencia })
await como('dax@prueba.com')
const e0 = await egresos(uDax)
check('[2] los egresos de hoy son la proyección de hoy, la vencida y la factura', e0.map((x) => x.importe).sort((a, b) => a - b).join() === '500,800,1000' && e0.every((x) => x.aprobacion_id === null), JSON.stringify(e0))
const a1 = await aprobar(uDax)
check('[2] la primera aprobación es del DIA, con su total y detalle', a1.tipo === 'DIA' && Number(a1.total) === 2300 && a1.cantidad === 3 && a1.lineas.length === 3 && a1.dia === hoy && a1.mail_estado === 'PENDIENTE' && a1.aprobado_por === 'Resp Dax', JSON.stringify(a1))
check('[2] el detalle tiene contraparte, concepto e importe', a1.lineas.some((l) => l.contraparte === 'Proveedor Ficticio 72' && Number(l.importe) === 800 && l.concepto))
check('[2] quedan marcados como aprobados', (await egresos(uDax)).every((x) => x.aprobacion_id === a1.id && !x.cubierta))
await servidor()
check('[2] queda en la auditoría', (await val(`select count(*)::int n from auditoria where accion = 'FLUJO_DIA_APROBADO' and entidad_id = $1`, [a1.id])).n === 1)

// ================================================================ [3] Complementos
await como('dax@prueba.com')
check('[3] sin novedades: "No hay nada para aprobar hoy"', /No hay nada para aprobar hoy/.test((await error(`select aprobar_dia_flujo($1)`, [uDax])) ?? ''))
await servidor()
const pNueva = await proy(uDax, 'beratung', fDax, 'Entró después', -250, hoy)
await proy(uDax, 'beratung', fDax, 'Entró después 2', -350, hoy)
await como('dax@prueba.com')
const nuevas = (await egresos(uDax)).filter((x) => !x.aprobacion_id)
check('[3] lo que entra después aparece pendiente', nuevas.map((x) => x.importe).sort().join() === '250,350', JSON.stringify(nuevas))
const una = nuevas.find((x) => x.origen_id === pNueva)
check('[3] rechaza una línea ya aprobada', /ya no está pendiente/.test((await error(`select aprobar_dia_flujo($1, $2::jsonb)`, [uDax, JSON.stringify([ref(a1.lineas[0])])])) ?? ''))
check('[3] rechaza una lista vacía', /No elegiste/.test((await error(`select aprobar_dia_flujo($1, '[]'::jsonb)`, [uDax])) ?? ''))
const a2 = await aprobar(uDax, [ref(una)])
check('[3] se aprueba sola, como complemento', a2.tipo === 'COMPLEMENTO' && a2.cantidad === 1 && Number(a2.total) === 250, JSON.stringify(a2))
check('[3] la otra sigue pendiente', (await egresos(uDax)).filter((x) => !x.aprobacion_id).map((x) => x.importe).join() === '350')
check('[3] la misma línea no se aprueba dos veces', /ya no está pendiente/.test((await error(`select aprobar_dia_flujo($1, $2::jsonb)`, [uDax, JSON.stringify([ref(una)])])) ?? ''))
const a3 = await aprobar(uDax)
check('[3] "todas" después de la primera es complemento y toma solo lo pendiente', a3.tipo === 'COMPLEMENTO' && a3.cantidad === 1 && Number(a3.total) === 350)
await servidor()
check('[3] la base tampoco deja repetir la línea', (await error(`insert into flujo_aprobaciones_lineas (aprobacion_id, unidad_id, dia, origen_tipo, origen_id, ocurrencia, importe)
  select aprobacion_id, unidad_id, dia, origen_tipo, origen_id, ocurrencia, importe from flujo_aprobaciones_lineas where aprobacion_id = $1 limit 1`, [a3.id])) !== null)

// ---- Sube o baja después de aprobado
await db.query(`update proyecciones set importe = -400 where id = $1`, [pNueva])
await como('dax@prueba.com')
const subio = (await egresos(uDax)).find((x) => x.origen_id === pNueva)
check('[3] si sube, la diferencia queda pendiente', subio.importe === 400 && subio.importe_aprobado === 250 && subio.pendiente === 150, JSON.stringify(subio))
const a4 = await aprobar(uDax, [ref(subio)])
check('[3] se aprueba la diferencia como complemento, con el importe anterior', a4.tipo === 'COMPLEMENTO' && Number(a4.total) === 150 && Number(a4.lineas[0].importe) === 150 && Number(a4.lineas[0].importe_previo) === 250, JSON.stringify(a4))
const ya = (await egresos(uDax)).find((x) => x.origen_id === pNueva)
check('[3] lo aprobado es la suma', ya.importe_aprobado === 400 && ya.pendiente === 0)
await servidor()
await db.query(`update proyecciones set importe = -400.80 where id = $1`, [pNueva])
await como('dax@prueba.com')
check('[3] hasta $ 1 de diferencia no vuelve a pedir', (await egresos(uDax)).find((x) => x.origen_id === pNueva).pendiente === 0)
await servidor()
await db.query(`update proyecciones set importe = -100 where id = $1`, [pNueva])
await como('dax@prueba.com')
check('[3] si baja, queda aprobado', (await egresos(uDax)).find((x) => x.origen_id === pNueva).pendiente === 0 && /No hay nada/.test((await error(`select aprobar_dia_flujo($1)`, [uDax])) ?? ''))
await servidor()
await db.query(`update proyecciones set importe = -250 where id = $1`, [pNueva])

// ================================================================ [4] Pagar lo aprobado
await como('teso@prueba.com')
e = await error(`select registrar_pago($1::jsonb)`, [JSON.stringify({ empresa_id: 'beratung', proveedor_id: prov, factura_ids: [fac], fecha: hoy, importe: 800, medio: 'TRANSFERENCIA', cuenta_origen: 'Banco Dax Ficticio', descripcion: 'Pago ficticio', forma_carga_xubio: 'ORDEN_PAGO' })])
check('[4] Tesorería paga la factura aprobada', e === null, e)
await como('dax@prueba.com')
const trasPago = await egresos(uDax)
const lineaPago = trasPago.find((x) => x.origen_tipo === 'PAGO')
check('[4] el pago cargado aparece en el Flujo y ya está cubierto por la aprobación de la factura', !!lineaPago && lineaPago.cubierta === true && lineaPago.pendiente === 0 && lineaPago.aprobacion_id === a1.id, JSON.stringify(trasPago))
check('[4] no hay nada para aprobar de nuevo', /No hay nada para aprobar hoy/.test((await error(`select aprobar_dia_flujo($1)`, [uDax])) ?? ''))
await servidor()
await db.query(`update pagos set importe = 900 where id = $1`, [lineaPago?.origen_id])
await como('dax@prueba.com')
const masPago = (await egresos(uDax)).find((x) => x.origen_tipo === 'PAGO')
check('[4] si el pago supera lo aprobado, queda pendiente solo la diferencia', masPago.pendiente === 100, JSON.stringify(masPago))
const a5 = await aprobar(uDax, [ref(masPago)])
check('[4] …y se aprueba como complemento', Number(a5.total) === 100 && (await egresos(uDax)).find((x) => x.origen_tipo === 'PAGO').pendiente === 0)
await servidor()

// ================================================================ [5] Permisos
await como('dax@prueba.com')
check('[5] no aprueba la otra unidad de la misma empresa', /No tenés acceso a esa unidad/.test((await error(`select aprobar_dia_flujo($1)`, [uBer])) ?? ''))
check('[5] ni la lee', /No tenés acceso a esa unidad/.test((await error(`select flujo_egresos_hoy($1)`, [uBer])) ?? ''))
check('[5] ni una de una empresa que no ve', /No tenés acceso/.test((await error(`select aprobar_dia_flujo($1)`, [uRob])) ?? ''))
check('[5] no puede llamar a la función interna', (await error(`select * from flujo_egresos_de_hoy_interna($1)`, [uDax])) !== null)
for (const [sql, p, nombre] of [
  [`select aprobar_factura($1, 'x', 'TRANSFERENCIA', null, null)`, [fac], 'aprobar una factura'],
  [`select registrar_pago($1::jsonb)`, [JSON.stringify({ empresa_id: 'beratung', fecha: hoy, importe: 1, medio: 'CAJA' })], 'registrar un pago'],
  [`select ajustar_linea_flujo('PROYECCION', $1, $2, null, 1, false, 'x')`, [pNueva, hoy], 'ajustar una línea del Flujo'],
  [`select anular_pago($1, 'x')`, [lineaPago?.origen_id], 'anular un pago'],
]) check(`[5] el rol nuevo no puede ${nombre}`, /Tu rol \(RESPONSABLE_UNIDAD\)/.test((await error(sql, p)) ?? ''), (await error(sql, p)) ?? 'no falló')
check('[5] ve su historial (5 aprobaciones) y sus líneas', (await val(`select count(*)::int n from flujo_aprobaciones`)).n === 5 && (await val(`select count(*)::int n from flujo_aprobaciones_lineas`)).n === 7)
check('[5] solo ve sus propias filas de usuarios_unidades', (await val(`select count(*)::int n from usuarios_unidades`)).n === 1)
for (const t of ['flujo_aprobaciones', 'flujo_aprobaciones_lineas', 'usuarios_unidades'])
  check(`[5] no escribe ${t} a mano`, (await error(`delete from ${t}`)) !== null)
check('[5] no se agrega unidades solo', (await error(`insert into usuarios_unidades (email, unidad_id) values ('dax@prueba.com', $1)`, [uBer])) !== null)
await como('rob@prueba.com')
check('[5] quien es de otra empresa no ve el historial ajeno', (await val(`select count(*)::int n from flujo_aprobaciones`)).n === 0 && (await val(`select count(*)::int n from flujo_aprobaciones_lineas`)).n === 0)
const aRob = await aprobar(uRob)
check('[5] y aprueba lo de su unidad', aRob.cantidad === 1 && Number(aRob.total) === 3000)
for (const [email, rol] of [['teso@prueba.com', 'TESORERIA'], ['admi@prueba.com', 'ADMINISTRACION']]) {
  await como(email)
  check(`[5] ${rol} no aprueba`, /Tu rol/.test((await error(`select aprobar_dia_flujo($1)`, [uDax])) ?? ''))
  check(`[5] ${rol} sí ve las marcas y el historial`, (await egresos(uDax)).length > 0 && (await val(`select count(*)::int n from flujo_aprobaciones`)).n === 6)
}
await como('jefe@prueba.com')
check('[5] ADMIN ve las asignaciones de unidades', (await val(`select count(*)::int n from usuarios_unidades`)).n === 3)
await servidor()
await db.exec(`set role anon`)
check('[5] anon no ejecuta ni lee', (await error(`select aprobar_dia_flujo($1)`, [uDax])) !== null && (await error(`select flujo_egresos_hoy($1)`, [uDax])) !== null
  && (await error(`select unidades_visibles()`)) !== null && (await error(`select * from flujo_aprobaciones`)) !== null)
await servidor()

// ---- Lectura y archivos del rol nuevo
await servidor()
const reglaMov = await error(`insert into flujo_reglas (organizacion_id, empresa_id, prioridad, si_texto, unidad_id, fila_id) values ($1, 'beratung', 1, 'SEMUEVE72', $2, $3)`, [org, uDax, fDax])
check('[5] regla de prueba que mueve una línea a Dax', reglaMov === null, reglaMov)
await proy(uBer, 'beratung', fBer, 'SEMUEVE72', -77, hoy)
await db.query(`insert into cuentas_origen (empresa_id, nombre, tipo_cuenta, unidad_id) values ('beratung', 'Banco Ber Ficticio', 2, $1)`, [uBer])
const rango = async () => (await filas(`select x->>'unidad_id' u, x->>'origen_tipo' t, x->>'origen_id' o, x->>'importe' i, x->>'fila_id' f, x->>'contraparte' c from jsonb_array_elements(flujo_rango(null, $1, $2)) x`, [dia(-30), dia(60)]))
const clave = (l) => l.map((x) => [x.u, x.t, x.o, x.i, x.f].join(';')).sort().join('|')
await como('jefe@prueba.com'); const todo = await rango()
await como('dax@prueba.com'); const mio = await rango()
check('[5] la grilla del rol es exactamente la de su unidad vista por quien ve todo', mio.length > 0 && clave(mio) === clave(todo.filter((x) => x.u === uDax)), `${mio.length} / ${todo.filter((x) => x.u === uDax).length}`)
check('[5] …con los nombres de proveedor', mio.some((x) => x.c === 'Proveedor Ficticio 72'))
check('[5] el control de la grilla trae solo su unidad', (await val(`select flujo_control_rango($1) j`, [dia(-30)])).j.every((c) => c.unidad_id === uDax))
check('[5] pedir otra unidad no trae nada', (await val(`select jsonb_array_length(flujo_rango($1, $2, $3)) n`, [uBer, dia(-30), dia(60)])).n === 0)
for (const t of POR_ORG) check(`[5] no lee ${t}`, (await val(`select count(*)::int n from ${t}`)).n === 0)
const provs = (await filas(`select nombre from proveedores order by 1`)).map((x) => x.nombre)
check('[5] de proveedores, solo los de sus empresas', provs.join() === 'Proveedor Ficticio 72', provs.join())
check('[5] de organizaciones, solo la suya', (await val(`select count(*)::int n from organizaciones`)).n === 1)
const ajenas = []
for (const t of legibles) {
  await servidor()
  const tiene = (await val(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'empresa_id'`, [t])).n
  await como('dax@prueba.com')
  if (tiene && (await val(`select count(*)::int n from ${t} where empresa_id <> 'beratung'`)).n) ajenas.push(t)
}
check('[5] ninguna tabla o vista le muestra filas de una empresa que no es suya', ajenas.length === 0, ajenas.join())
check('[5] no abre ningún archivo', (await val(`select count(*)::int n from storage.objects`)).n === 0)
check('[5] ni sube', (await error(`insert into storage.objects (bucket_id, name) values ('comprobantes', $1)`, [`${org}/beratung/y.pdf`])) !== null)
check('[5] control_cuit y la convivencia lo rechazan', /Tu rol/.test((await error(`select control_cuit('beratung', $1)`, [prov])) ?? '') && /Tu rol/.test((await error(`select estado_convivencia_hoja()`)) ?? ''))
await como('teso@prueba.com')
check('[5] Tesorería sigue subiendo comprobantes', (await error(`insert into storage.objects (bucket_id, name) values ('comprobantes', $1)`, [`${org}/beratung/z.pdf`])) === null)
check('[5] y no puede usar las funciones de la grilla del responsable', /Tu rol/.test((await error(`select flujo_rango_responsable(null, $1, $2)`, [dia(-30), dia(60)])) ?? ''))
await servidor()

// Funciones que una persona puede llamar, escriben con permisos del dueño y no pasan por exigir_rol: se listan para mirarlas.
const sinRol = await filas(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and p.provolatile = 'v' and p.prorettype <> 'trigger'::regtype
    and has_function_privilege('authenticated', p.oid, 'execute') and p.prosrc not ilike '%exigir_rol%' order by 1`)
console.log('    (info) funciones para authenticated que escriben sin exigir_rol:', sinRol.map((x) => x.proname).join(', ') || 'ninguna')

// Día no hábil
const sabado = (() => { let d = hoy; while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 6) d = new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10); return d })()
await fijarHoy(sabado)
await como('dax@prueba.com')
check('[5] un sábado no hay nada que aprobar', /no es día hábil/.test((await error(`select aprobar_dia_flujo($1)`, [uDax])) ?? '') && (await egresos(uDax)).length === 0)
await servidor()

// [6] El alta de una persona, tal como la corre un administrador (con marcadores).
await fijarHoy(hoy)
const ALTA = `
begin;
insert into usuarios (email, nombre, rol, todas_empresas) values (lower('<MAIL>'), '<NOMBRE>', 'RESPONSABLE_UNIDAD', false)
  on conflict (email) do update set nombre = excluded.nombre, rol = excluded.rol, todas_empresas = false, activo = true;
delete from usuarios_empresas where email = lower('<MAIL>');
insert into usuarios_empresas (email, empresa_id) select lower('<MAIL>'), e from unnest(array['hrobles', 'robles']) e;
delete from usuarios_unidades where email = lower('<MAIL>');
insert into usuarios_unidades (email, unidad_id) select lower('<MAIL>'), id from unidades where codigo in ('hrobles', 'robles');
commit;`
try { await db.exec(ALTA.replaceAll('<MAIL>', 'nueva@prueba.com').replace('<NOMBRE>', 'Nueva')); check('[6] el SQL de alta corre', true) } catch (x) { check('[6] el SQL de alta corre', false, x.message) }
check('[6] queda con sus dos unidades', (await visibles('nueva@prueba.com')).join() === [uRob, uHro].sort().join())
check('[6] y el código de Dax es dax-salud', (await val('select id from unidades where codigo = $1', ['dax-salud']))?.id === uDax)

check('[estilo] 0072 no usa current_date, no redefine el Flujo y tiene LF', (() => { const s = sqlDe(f72).replace(/--.*$/gm, ''); return !/current_date/i.test(s) && !/function flujo_lineas_(entre|calculadas)\(/i.test(s) && !readFileSync(join(dir, f72), 'utf8').includes('\r') })())

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

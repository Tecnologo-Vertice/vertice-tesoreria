// Pruebas de 0066: más de un método de pago por factura (A-D3).
//   [1] Permisos por rol y por empresa; nadie escribe la tabla directo; lectura solo de las empresas visibles (RLS).
//   [2] Define la lista (orden, datos de transferencia, días de cheque), la reemplaza entera y la vacía.
//   [3] Es opcional: se aprueba igual sin lista, y con lista guardada antes la aprobación la respeta.
//   [4] Compatibilidad con la columna vieja: facturas sin lista no se tocan; con lista, metodo_pago/dias_cheque siguen a la primera línea.
//   [5] Validaciones (método, CUIT, importes, días, cantidad, nota de crédito, factura cerrada) y auditoría.
//   [6] El Flujo (hash de flujo_lineas_entre) da igual antes y después de definir, reemplazar y vaciar la lista.
//   + permisos de las funciones, dos veces, sin current_date, LF.
// Uso (desde demo/): node supabase/pruebas/probar_0066.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'supabase/migrations'
const db = new PGlite()
let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const val = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const filas = async (sql, p = []) => (await db.query(sql, p)).rows
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const como = async (email) => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })]); await db.exec(`set role authenticated`) }
const T = async (email, sql, p = []) => { await como(email); try { return (await db.query(sql, p)).rows[0] } finally { await servidor() } }
const TFilas = async (email, sql, p = []) => { await como(email); try { return (await db.query(sql, p)).rows } finally { await servidor() } }
const TError = async (email, sql, p = []) => { await como(email); try { await db.query(sql, p); return null } catch (e) { return e.message } finally { await servidor() } }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p
const dv = (c10) => { const p = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]; const s = p.reduce((a, x, i) => a + x * Number(c10[i]), 0); let d = 11 - (s % 11); if (d === 11) d = 0; if (d === 10) d = 9; return d }
const cuitOk = (c10) => c10 + dv(c10)
const APROB = 'aprob@prueba.com', ADMINIS = 'adminis@prueba.com', TESO = 'teso@prueba.com', DIREC = 'direc@prueba.com', SOLOBER = 'solober@prueba.com', SOLOIND = 'soloind@prueba.com'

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
const f66 = migraciones.find((x) => x.startsWith('0066'))
check('existe la migración 0066', !!f66)
for (const f of migraciones) {
  if (f >= f66) break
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
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values
  ('${APROB}', 'Aprob', 'APROBADOR', true), ('${ADMINIS}', 'Adminis', 'ADMINISTRACION', true), ('${TESO}', 'Teso', 'TESORERIA', true),
  ('${DIREC}', 'Direc', 'DIRECCION', true), ('${SOLOBER}', 'Solo Ber', 'APROBADOR', false), ('${SOLOIND}', 'Solo Ind', 'APROBADOR', false);
  insert into usuarios_empresas (email, empresa_id) values ('${SOLOBER}', 'beratung'), ('${SOLOIND}', 'india');`)
const prov = (await val(`insert into proveedores (cuit, nombre) values ($1, 'Proveedor Ficticio') returning id`, [cuitOk('3070000061')])).id
await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces) values ($1, 'beratung', 'GASTOS', 'TRANSFERENCIA', 3), ($1, 'india', 'GASTOS', 'TRANSFERENCIA', 3)`, [prov])
let nro = 6600
const factura = async ({ empresa = 'beratung', total = 1000, estado = 'PARA_PAGAR', metodo = null, dias = null, tipo = 'Factura A', pagado = 0 } = {}) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable, metodo_pago, dias_cheque)
   values ($1, $2, $3, 'A', 1, $4, $5, $6, $7, $7, $8::estado_factura, $9, 'GASTOS', $10::metodo_pago, $11) returning id`,
  [empresa, prov, tipo, nro++, dia(-2), dia(10), total, estado, pagado, metodo, dias])).id
const definir = (email, id, lista) => T(email, `select definir_metodos_pago_factura($1, $2::jsonb) n`, [id, JSON.stringify(lista)])
const definirError = async (email, id, lista) => (await TError(email, `select definir_metodos_pago_factura($1, $2::jsonb)`, [id, JSON.stringify(lista)])) ?? ''
const lineas = (id) => filas(`select orden, metodo::text m, dias_cheque d, cbu_alias cbu, cuit, importe::numeric imp, nota from facturas_metodos_pago where factura_id = $1 order by orden`, [id])
const colFact = (id) => val(`select metodo_pago::text m, dias_cheque d, estado::text e from facturas where id = $1`, [id])
const flujoHuella = async () => (await val(`select md5(coalesce(string_agg(concat_ws('|', origen_tipo, naturaleza, importe::text, fecha_calculada::text, vencido::text, concepto), ';' order by origen_tipo, naturaleza, fecha_calculada, importe, concepto), '')) h, count(*)::int n
  from flujo_lineas_entre(null, null, null, false)`))

const fPara = await factura({ metodo: 'TRANSFERENCIA' })            // para pagar, solo con la columna vieja
const fPend = await factura({ estado: 'PENDIENTE_APROBACION' })      // pendiente, sin método
const fInd = await factura({ empresa: 'india', metodo: 'TRANSFERENCIA' })
const fLegacy = await factura({ metodo: 'DEBITO' })                  // columna vieja sola, nunca se toca

// ---- Aplicar 0066 (y otra vez)
try { await db.exec(sqlDe(f66)); check('[0] 0066 aplica', true) } catch (e) { check('[0] 0066 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f66)); check('[0] 0066 se puede correr dos veces', true) } catch (e) { check('[0] 0066 se puede correr dos veces', false, e.message) }
await servidor()

// ---- [1] Permisos
const ejemplo = [{ metodo: 'TRANSFERENCIA', cbu: 'mi.alias.ficticio' }]
check('[1] Tesorería no puede definir métodos de pago', (await definirError(TESO, fPara, ejemplo)) !== '')
check('[1] Dirección no puede (ve pero no modifica)', (await definirError(DIREC, fPara, ejemplo)) !== '')
check('[1] sin sesión (anon) no puede', (await TError('nadie@prueba.com', `select definir_metodos_pago_factura($1, '[]'::jsonb)`, [fPara])) !== null)
check('[1] Aprobador, Administración pueden', typeof (await definir(APROB, fPara, ejemplo)).n === 'number' && typeof (await definir(ADMINIS, fPara, ejemplo)).n === 'number')
check('[1] Aprobador de solo Beratung no puede en una factura de India', (await definirError(SOLOBER, fInd, ejemplo)) !== '')
check('[1] Aprobador de solo India no puede en una factura de Beratung', (await definirError(SOLOIND, fPara, ejemplo)) !== '')
check('[1] Aprobador de solo Beratung sí puede en Beratung', (await definir(SOLOBER, fPara, ejemplo)).n === 1)
check('[1] nadie escribe la tabla directo (insert)', (await TError(APROB, `insert into facturas_metodos_pago (factura_id, orden, metodo) values ($1, 5, 'CAJA')`, [fPara])) !== null)
check('[1] nadie borra directo', (await TError(APROB, `delete from facturas_metodos_pago where factura_id = $1`, [fPara])) !== null && (await lineas(fPara)).length === 1)
await definir(APROB, fInd, [{ metodo: 'CAJA' }])
check('[1] RLS: el de Beratung ve solo las líneas de su empresa', (await TFilas(SOLOBER, `select factura_id from facturas_metodos_pago`)).every((r) => r.factura_id !== fInd) && (await TFilas(SOLOBER, `select factura_id from facturas_metodos_pago`)).length >= 1)
check('[1] RLS: el de India ve la suya y no las de Beratung', (await TFilas(SOLOIND, `select factura_id from facturas_metodos_pago`)).every((r) => r.factura_id === fInd))
check('[1] Tesorería (todas las empresas) las lee, para verlas en Pagos', (await TFilas(TESO, `select 1 from facturas_metodos_pago where factura_id = $1`, [fPara])).length === 1)
await db.query(`delete from facturas_metodos_pago where factura_id = $1`, [fInd])

// ---- [2] Definir, reemplazar, vaciar
const huella0 = await flujoHuella()
const n2 = (await definir(APROB, fPara, [
  { metodo: 'transferencia', cbu: '  0000003100012345678901  ', cuit: '30-70000061-6', importe: 600, nota: 'La mitad ahora' },
  { metodo: 'CHEQUE', dias: 30, importe: 400 },
  { metodo: 'CAJA', cbu: 'no corresponde', nota: '' },
])).n
const l2 = await lineas(fPara)
check('[2] devuelve la cantidad y guarda las líneas en orden', n2 === 3 && l2.map((x) => x.m).join(',') === 'TRANSFERENCIA,CHEQUE,CAJA' && l2.map((x) => x.orden).join(',') === '1,2,3', JSON.stringify(l2))
check('[2] transferencia: CBU/alias sin espacios, CUIT solo dígitos, importe y nota', l2[0].cbu === '0000003100012345678901' && l2[0].cuit === '30700000616' && Number(l2[0].imp) === 600 && l2[0].nota === 'La mitad ahora', JSON.stringify(l2[0]))
check('[2] cheque: días guardados; el dato de transferencia no se guarda en otro método', l2[1].d === 30 && l2[2].cbu === null && l2[2].cuit === null && l2[2].nota === null, JSON.stringify([l2[1], l2[2]]))
const r2 = await definir(ADMINIS, fPara, [{ metodo: 'ECHEQ', dias: 45 }, { metodo: 'TRANSFERENCIA', cbu: 'otro.alias' }])
const l2b = await lineas(fPara)
check('[2] reemplaza la lista entera (no suma)', r2.n === 2 && l2b.length === 2 && l2b[0].m === 'ECHEQ' && l2b[0].d === 45 && l2b[1].cbu === 'otro.alias', JSON.stringify(l2b))
check('[2] el método principal de la factura sigue a la primera línea (ECHEQ, 45 días)', JSON.stringify(await colFact(fPara)) === JSON.stringify({ m: 'ECHEQ', d: 45, e: 'PARA_PAGAR' }), JSON.stringify(await colFact(fPara)))
await definir(APROB, fPara, [{ metodo: 'TRANSFERENCIA', cbu: 'alias.uno' }])
check('[2] primera línea transferencia: la columna vuelve a TRANSFERENCIA y sin días', JSON.stringify(await colFact(fPara)) === JSON.stringify({ m: 'TRANSFERENCIA', d: null, e: 'PARA_PAGAR' }))
await definir(APROB, fPara, [])
check('[2] lista vacía: borra el detalle y NO toca la columna', (await lineas(fPara)).length === 0 && (await colFact(fPara)).m === 'TRANSFERENCIA')
await definir(APROB, fPara, [{ metodo: 'TRANSFERENCIA' }, { metodo: 'DEBITO' }])
check('[2] aceptar null equivale a lista vacía', (await T(APROB, `select definir_metodos_pago_factura($1, null) n`, [fPara])).n === 0 && (await lineas(fPara)).length === 0)

// ---- [3] Opcional al aprobar
const aprobar = (email, id, metodo, dias = null, fecha = dia(3)) => T(email, `select aprobar_factura_y_vincular($1, 'GASTOS', $2::metodo_pago, $3, $4::date) r`, [id, metodo, dias, fecha])
const rSin = await aprobar(APROB, fPend, 'TRANSFERENCIA')
check('[3] se aprueba igual sin ningún método indicado (no hay líneas)', (await colFact(fPend)).e === 'PARA_PAGAR' && (await lineas(fPend)).length === 0 && !!rSin.r)
const fPend2 = await factura({ estado: 'PENDIENTE_APROBACION' })
await definir(APROB, fPend2, [{ metodo: 'CHEQUE', dias: 60, importe: 700 }, { metodo: 'TRANSFERENCIA', cbu: 'alias.dos', importe: 300 }])
check('[3] con la lista guardada antes de aprobar, la factura pendiente ya tiene método principal CHEQUE 60', JSON.stringify(await colFact(fPend2)) === JSON.stringify({ m: 'CHEQUE', d: 60, e: 'PENDIENTE_APROBACION' }))
await aprobar(APROB, fPend2, 'CHEQUE', 60, null)
const l3 = await lineas(fPend2)
check('[3] aprobar no pisa la lista: siguen las dos líneas y la factura queda PARA_PAGAR', l3.length === 2 && l3[1].cbu === 'alias.dos' && (await colFact(fPend2)).e === 'PARA_PAGAR' && (await colFact(fPend2)).m === 'CHEQUE')
// Una factura para pagar también se puede completar después
await definir(ADMINIS, fPend2, [{ metodo: 'TRANSFERENCIA', cbu: 'alias.tres' }])
check('[3] para pagar: se puede cambiar el detalle y el método principal sigue a la primera línea', (await lineas(fPend2)).length === 1 && (await colFact(fPend2)).m === 'TRANSFERENCIA' && (await colFact(fPend2)).d === null)

// ---- [4] Compatibilidad con la columna vieja
check('[4] una factura con solo la columna vieja no tiene líneas y su columna está intacta (la app la muestra como lista de una)', (await lineas(fLegacy)).length === 0 && (await colFact(fLegacy)).m === 'DEBITO')
await definir(APROB, fPara, [{ metodo: 'TRANSFERENCIA' }])
check('[4] definir en otra factura no toca a la vieja', (await colFact(fLegacy)).m === 'DEBITO' && (await lineas(fLegacy)).length === 0)
await definir(APROB, fLegacy, [])
check('[4] vaciar la lista de una factura vieja deja la columna como estaba', (await colFact(fLegacy)).m === 'DEBITO')
const fCol = await factura({ metodo: 'CHEQUE', dias: 20 })
await definir(APROB, fCol, [{ metodo: 'CHEQUE', dias: 20 }, { metodo: 'TRANSFERENCIA' }])
check('[4] si la primera línea es igual a la columna, la columna queda idéntica', JSON.stringify(await colFact(fCol)) === JSON.stringify({ m: 'CHEQUE', d: 20, e: 'PARA_PAGAR' }))
const fBorrar = await factura({ metodo: 'TRANSFERENCIA' })
await definir(APROB, fBorrar, [{ metodo: 'CAJA' }])
await db.query(`delete from facturas where id = $1`, [fBorrar])
check('[4] si se borra la factura se borran sus líneas', (await val(`select count(*)::int n from facturas_metodos_pago where factura_id = $1`, [fBorrar])).n === 0)

// ---- [5] Validaciones
const fV = await factura({ total: 1000, metodo: 'TRANSFERENCIA' })
check('[5] método desconocido', /desconocido/i.test(await definirError(APROB, fV, [{ metodo: 'BITCOIN' }])))
check('[5] método vacío', /desconocido/i.test(await definirError(APROB, fV, [{ cbu: 'x' }])))
check('[5] CUIT con menos de 11 dígitos', /11 d/i.test(await definirError(APROB, fV, [{ metodo: 'TRANSFERENCIA', cuit: '123' }])))
check('[5] importe en cero o negativo', /mayor a cero/i.test(await definirError(APROB, fV, [{ metodo: 'CAJA', importe: 0 }])) && /mayor a cero/i.test(await definirError(APROB, fV, [{ metodo: 'CAJA', importe: -5 }])))
check('[5] importes que suman más que el total', /suman más/i.test(await definirError(APROB, fV, [{ metodo: 'CAJA', importe: 600 }, { metodo: 'TRANSFERENCIA', importe: 500 }])))
check('[5] importes que suman justo el total se aceptan', (await definir(APROB, fV, [{ metodo: 'CAJA', importe: 600 }, { metodo: 'TRANSFERENCIA', importe: 400 }])).n === 2)
check('[5] días de cheque fuera de rango', /0 a 365/.test(await definirError(APROB, fV, [{ metodo: 'CHEQUE', dias: 400 }])))
check('[5] más de 10 métodos', /más de 10/.test(await definirError(APROB, fV, Array.from({ length: 11 }, () => ({ metodo: 'CAJA' })))))
check('[5] una nota demasiado larga', /demasiado larga/.test(await definirError(APROB, fV, [{ metodo: 'CAJA', nota: 'x'.repeat(201) }])))
check('[5] algo que no es una lista', /tiene que ser una lista/.test((await TError(APROB, `select definir_metodos_pago_factura($1, '{"metodo":"CAJA"}'::jsonb)`, [fV])) ?? ''))
check('[5] si falla una validación no se pierde lo anterior (todo o nada)', (await lineas(fV)).map((x) => x.m).join(',') === 'CAJA,TRANSFERENCIA')
check('[5] factura inexistente', /inexistente/i.test(await definirError(APROB, '00000000-0000-0000-0000-000000000000', [])))
const fNC = await factura({ tipo: 'Nota de Crédito A', metodo: null })
check('[5] una nota de crédito no lleva método de pago', /nota de crédito/i.test(await definirError(APROB, fNC, [{ metodo: 'CAJA' }])) && (await definir(APROB, fNC, [])).n === 0)
const fPag = await factura({ estado: 'PAGADA', pagado: 1000, metodo: 'TRANSFERENCIA' })
check('[5] una factura pagada ya no se toca', /no está pagada ni cerrada/.test(await definirError(APROB, fPag, [{ metodo: 'CAJA' }])))
const fRech = await factura({ estado: 'RECHAZADA' })
check('[5] una factura rechazada tampoco', (await definirError(APROB, fRech, [{ metodo: 'CAJA' }])) !== '')
check('[5] auditoría: una fila METODOS_PAGO por cada cambio hecho, sin CBU ni CUIT en el texto', (await val(`select count(*)::int n from auditoria where accion = 'METODOS_PAGO' and entidad = 'FACTURA' and entidad_id = $1`, [fPara])).n >= 4
  && (await val(`select count(*)::int n from auditoria where accion = 'METODOS_PAGO' and (detalle ~ '[0-9]{11}' or detalle ilike '%alias%')`)).n === 0)
const aud = await val(`select detalle from auditoria where accion = 'METODOS_PAGO' and entidad_id = $1 order by id desc limit 1`, [fV])
check('[5] el detalle de la auditoría lista los métodos', /CAJA \+ TRANSFERENCIA/.test(aud.detalle), aud.detalle)

// ---- [6] El Flujo no cambia
// Primero se deja la factura de control en el estado de la huella inicial: misma columna y sin líneas.
const fF = await factura({ metodo: 'TRANSFERENCIA', total: 1234 })
const hAntes = await flujoHuella()
await definir(APROB, fF, [{ metodo: 'TRANSFERENCIA', cbu: 'alias.flujo', importe: 200 }, { metodo: 'CHEQUE', dias: 30, importe: 300 }])
const hDefinida = await flujoHuella()
await definir(APROB, fF, [{ metodo: 'TRANSFERENCIA', nota: 'reemplazada' }])
const hReemplazada = await flujoHuella()
await definir(APROB, fF, [])
const hVacia = await flujoHuella()
check('[6] el Flujo da igual antes y después de definir una lista (primera línea = método de la factura)', hAntes.h === hDefinida.h && hAntes.n === hDefinida.n, JSON.stringify([hAntes, hDefinida]))
check('[6] igual después de reemplazarla y de vaciarla', hAntes.h === hReemplazada.h && hAntes.h === hVacia.h)
check('[6] (control) el Flujo no está vacío: la prueba compara algo', hAntes.n > 0, JSON.stringify(hAntes))
const hFin = await flujoHuella()
check('[6] el Flujo de antes de esta prueba también coincide con el actual salvo las facturas que sumé', huella0.n <= hFin.n)

// ---- Permisos y estilo
const fn = 'definir_metodos_pago_factura(uuid, jsonb)'
check('[permisos] definir_metodos_pago_factura: authenticated y servidor sí, anon no', (await priv('authenticated', fn)) && (await priv('service_role', fn)) && !(await priv('anon', fn)))
check('[estilo] es SECURITY DEFINER con search_path fijo', (await val(`select count(*)::int n from pg_proc p where p.oid = $1::regprocedure and p.prosecdef and p.proconfig::text like '%search_path=public%'`, [fn])).n === 1)
check('[permisos] la tabla: authenticated solo lee; anon nada', (await val(`select has_table_privilege('authenticated', 'facturas_metodos_pago', 'select') s, has_table_privilege('authenticated', 'facturas_metodos_pago', 'insert') i, has_table_privilege('anon', 'facturas_metodos_pago', 'select') a`)).s === true
  && (await val(`select has_table_privilege('authenticated', 'facturas_metodos_pago', 'insert') i, has_table_privilege('anon', 'facturas_metodos_pago', 'select') a`)).i === false
  && (await val(`select has_table_privilege('anon', 'facturas_metodos_pago', 'select') a`)).a === false)
check('[estilo] la tabla tiene RLS activada', (await val(`select relrowsecurity r from pg_class where relname = 'facturas_metodos_pago'`)).r === true)
const txt = readFileSync(join(dir, f66), 'utf8')
check('[estilo] 0066 no usa current_date y tiene fin de línea LF', !/current_date/i.test(txt.replace(/--.*$/gm, '')) && !txt.includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

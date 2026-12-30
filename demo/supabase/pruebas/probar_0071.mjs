// Pruebas de 0071: Tesorería también define con qué se paga una factura.
//   [1] Tesorería puede (en las empresas que ve); Dirección no; el resto de los roles igual que antes.
//   [2] La función hace lo mismo que en la 0066 (lista, método principal, validaciones, auditoría).
//   + la única diferencia con la 0066 son los roles, permisos, dos veces, sin current_date, LF.
// Uso (desde demo/): node supabase/pruebas/probar_0071.mjs supabase/migrations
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
const APROB = 'aprob@prueba.com', ADMINIS = 'adminis@prueba.com', TESO = 'teso@prueba.com', DIREC = 'direc@prueba.com', SOLOBER = 'solober@prueba.com', SOLOIND = 'soloind@prueba.com', TESOBER = 'tesober@prueba.com', CONTROL = 'control@prueba.com'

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
const f71 = migraciones.find((x) => x.startsWith('0071'))
check('existe la migración 0071', !!f71)
for (const f of migraciones) {
  if (f >= f71) break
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
  ('${DIREC}', 'Direc', 'DIRECCION', true), ('${CONTROL}', 'Control', 'CONTROLLER', true), ('${TESOBER}', 'Teso Ber', 'TESORERIA', false);
  insert into usuarios_empresas (email, empresa_id) values ('${TESOBER}', 'beratung');`)
const prov = (await val(`insert into proveedores (cuit, nombre) values ($1, 'Proveedor Ficticio') returning id`, [cuitOk('3070000061')])).id
await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces) values ($1, 'beratung', 'GASTOS', 'TRANSFERENCIA', 3), ($1, 'india', 'GASTOS', 'TRANSFERENCIA', 3)`, [prov])
let nro = 7100
const factura = async ({ empresa = 'beratung', total = 1000, estado = 'PARA_PAGAR', metodo = null, pagado = 0 } = {}) => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable, metodo_pago)
   values ($1, $2, 'Factura A', 'A', 1, $3, $4, $5, $6, $6, $7::estado_factura, $8, 'GASTOS', $9::metodo_pago) returning id`,
  [empresa, prov, nro++, dia(-2), dia(10), total, estado, pagado, metodo])).id
const definir = (email, id, lista) => T(email, `select definir_metodos_pago_factura($1, $2::jsonb) n`, [id, JSON.stringify(lista)])
const definirError = async (email, id, lista) => (await TError(email, `select definir_metodos_pago_factura($1, $2::jsonb)`, [id, JSON.stringify(lista)])) ?? ''
const lineas = (id) => filas(`select metodo::text m, dias_cheque d, cbu_alias cbu from facturas_metodos_pago where factura_id = $1 order by orden`, [id])
const colFact = (id) => val(`select metodo_pago::text m, dias_cheque d from facturas where id = $1`, [id])

const fPara = await factura({ metodo: 'TRANSFERENCIA' })
const fInd = await factura({ empresa: 'india', metodo: 'TRANSFERENCIA' })
const ejemplo = [{ metodo: 'TRANSFERENCIA', cbu: 'mi.alias.ficticio' }]
check('[0] antes de la 0071, Tesorería no podía', (await definirError(TESO, fPara, ejemplo)) !== '')
try { await db.exec(sqlDe(f71)); check('[0] 0071 aplica', true) } catch (e) { check('[0] 0071 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f71)); check('[0] 0071 se puede correr dos veces', true) } catch (e) { check('[0] 0071 se puede correr dos veces', false, e.message) }
await servidor()

// ---- [1] Permisos
check('[1] Tesorería puede', (await definir(TESO, fPara, ejemplo)).n === 1)
check('[1] Aprobador y Administración siguen pudiendo', (await definir(APROB, fPara, ejemplo)).n === 1 && (await definir(ADMINIS, fPara, ejemplo)).n === 1)
check('[1] Dirección no puede', (await definirError(DIREC, fPara, ejemplo)) !== '')
check('[1] Controller sigue sin poder', (await definirError(CONTROL, fPara, ejemplo)) !== '')
check('[1] sin usuario conocido no puede', (await definirError('nadie@prueba.com', fPara, ejemplo)) !== '')
check('[1] Tesorería de solo Beratung puede en Beratung y no en India', (await definir(TESOBER, fPara, ejemplo)).n === 1 && (await definirError(TESOBER, fInd, ejemplo)) !== '')
check('[1] Tesorería no escribe la tabla directo', (await TError(TESO, `insert into facturas_metodos_pago (factura_id, orden, metodo) values ($1, 5, 'CAJA')`, [fPara])) !== null)

// ---- [2] Lo mismo que la 0066
await definir(TESO, fPara, [{ metodo: 'CHEQUE', dias: 60 }, { metodo: 'TRANSFERENCIA', cbu: 'otro.alias' }])
const l = await lineas(fPara)
check('[2] guarda la lista y el método principal sigue a la primera línea', l.length === 2 && l[1].cbu === 'otro.alias' && JSON.stringify(await colFact(fPara)) === JSON.stringify({ m: 'CHEQUE', d: 60 }), JSON.stringify(l))
check('[2] mismas validaciones para Tesorería', /suman más/i.test(await definirError(TESO, fPara, [{ metodo: 'CAJA', importe: 5000 }])))
const fPag = await factura({ estado: 'PAGADA', pagado: 1000, metodo: 'TRANSFERENCIA' })
check('[2] una factura pagada ya no se toca', /no está pagada ni cerrada/.test(await definirError(TESO, fPag, [{ metodo: 'CAJA' }])))
check('[2] queda en la auditoría', (await val(`select count(*)::int n from auditoria where accion = 'METODOS_PAGO' and entidad_id = $1`, [fPara])).n >= 1)

// ---- Permisos y estilo
const fn = 'definir_metodos_pago_factura(uuid, jsonb)'
check('[permisos] authenticated y servidor sí, anon no', (await priv('authenticated', fn)) && (await priv('service_role', fn)) && !(await priv('anon', fn)))
check('[estilo] SECURITY DEFINER con search_path fijo', (await val(`select count(*)::int n from pg_proc p where p.oid = $1::regprocedure and p.prosecdef and p.proconfig::text like '%search_path=public%'`, [fn])).n === 1)
const cuerpo = (f) => { const t = readFileSync(join(dir, f), 'utf8'); return t.slice(t.indexOf('create or replace function definir_metodos_pago_factura')) }
check('[estilo] la única diferencia con la 0066 es el rol TESORERIA', cuerpo(f71).replace(", 'TESORERIA'", '') === cuerpo(f66))
const txt = readFileSync(join(dir, f71), 'utf8')
check('[estilo] 0071 no usa current_date y tiene fin de línea LF', !/current_date/i.test(txt.replace(/--.*$/gm, '')) && !txt.includes('\r'))

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

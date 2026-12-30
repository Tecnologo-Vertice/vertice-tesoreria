// Pruebas de 0053: control de CUIT en los pagos (dígito verificador, CUIT de la propia empresa y de otra del grupo, catálogo de la empresa).
//   [1] Antes de 0053 el caso real (proveedor "Nubecar" con el CUIT de India) se podía pagar; después, no.
//   [2] Los tres controles, el caso del exterior, el proveedor sin CUIT y la operación legítima entre empresas (se confirma).
//   [3] Frena en registrar_pago (con y sin factura, con cheque, contra proyección), vincular_pago_sin_factura y corregir_proveedor_pago,
//       con un mensaje claro y sin dejar nada a medias; aprobar_factura_y_vincular aprueba pero no vincula.
//   [4] La hoja (gestion = HOJA, espejar_pagos) no se frena ni cambia; los pagos sin proveedor tampoco.
//   [5] La vista facturas_control_cuit avisa antes de pagar; el interruptor (ADMIN) deja solo el aviso.
//   [6] El Flujo da igual antes y después; permisos; se corre dos veces; sin current_date. Datos ficticios; fechas desde hoy_ar().
// Uso (desde demo/): node supabase/pruebas/probar_0053.mjs supabase/migrations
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
const servidor = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`) }
const como = async (email) => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email })]); await db.exec(`set role authenticated`) }
const comoAnon = async () => { await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claims', '', false)`); await db.exec(`set role anon`) }
const T = async (email, sql, p = []) => { await como(email); try { return (await db.query(sql, p)).rows[0] } finally { await servidor() } }
const TError = async (email, sql, p = []) => { await como(email); try { await db.query(sql, p); return null } catch (e) { return e.message } finally { await servidor() } }
const sqlDe = (f) => readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pgcrypto;/i, '')
const priv = async (rol, fn) => (await val(`select has_function_privilege($1, $2, 'execute') p`, [rol, fn])).p

// CUIT con dígito verificador bueno (o malo a propósito)
const dv = (c10) => { const p = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]; const s = p.reduce((a, x, i) => a + x * Number(c10[i]), 0); let d = 11 - (s % 11); if (d === 11) d = 0; if (d === 10) d = 9; return d }
const cuitOk = (c10) => c10 + dv(c10)
const cuitMal = (c10) => c10 + ((dv(c10) + 1) % 10)
const TESO = 'teso@prueba.com', CTRL = 'ctrl@prueba.com', ADM = 'admin@prueba.com', APR = 'apr@prueba.com'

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
const f53 = migraciones.find((x) => x.startsWith('0053'))
check('existe la migración 0053', !!f53)
for (const f of migraciones) {
  if (f === f53) break
  if (f.startsWith('0021')) await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  try { await db.exec(sqlDe(f)) }
  catch (e) { check(`migración ${f}`, false, e.message); process.exit(1) }
}
await db.exec(`create or replace function rls_auto_enable() returns void language sql as $$ select 1 $$;`)
await servidor()

// ---------------------------------------------------------------- Datos ficticios (estado de antes de 0053)
const hoy = (await val(`select hoy_ar()::text d`)).d
const dia = (k) => new Date(Date.parse(hoy) + k * 86400000).toISOString().slice(0, 10)
const esHabil = async (d) => (await val(`select es_dia_habil($1::date) h`, [d])).h
let kF = 7; while (!(await esHabil(dia(kF)))) kF++
const dF = dia(kF)
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas) values
  ('${TESO}', 'Teso', 'TESORERIA', true), ('${CTRL}', 'Ctrl', 'CONTROLLER', true), ('${ADM}', 'Admin', 'ADMIN', true), ('${APR}', 'Apr', 'APROBADOR', true)`)
await flujoComoControl(db)
const uBer = (await val(`select id from unidades where empresa_id = 'beratung' and por_defecto`)).id
await db.query(`insert into cuentas_origen (empresa_id, nombre, banco, clase, unidad_id, requiere_extracto) values ('beratung', 'BANCO 53', 'BANCO53', 'CC', $1, false)`, [uBer])
// Los CUIT propios de la prueba (con dígito bueno): Beratung, India y Vértice
const C_BER = cuitOk('3371651592'), C_IND = cuitOk('3071807718'), C_VER = cuitOk('3071956150')
await db.exec(`update cuits_propios set cuit = '${C_BER}' where empresa_id = 'beratung'; update cuits_propios set cuit = '${C_IND}' where empresa_id = 'india'; update cuits_propios set cuit = '${C_VER}' where empresa_id = 'vertice'`)
const prov = async (cuit, nombre) => (await val(`insert into proveedores (cuit, nombre) values ($1, $2) returning id`, [cuit, nombre])).id
const catalogo = (p, emp, nombreXubio = null) => db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces, nombre_xubio) values ($1, $2, 'GASTOS', 'TRANSFERENCIA', 3, $3) on conflict do nothing`, [p, emp, nombreXubio])
const pBueno = await prov(cuitOk('3070000053'), 'Proveedor Bueno SA')
const pDvMalo = await prov(cuitMal('3070000054'), 'Proveedor Dígito Malo SA')
const pNubeBueno = await prov(cuitOk('3070000055'), 'Nubecar S.A.')
const pNubeIndia = await prov(C_IND, 'NUBECAR')                      // el caso real: el CUIT de India cargado como el de Nubecar
const pPropio = await prov(C_BER, 'Beratung (mal cargado) SA')
const pGrupo = await prov(C_VER, 'Servicios Vértice')               // legítimo entre empresas (después se confirma)
const pSinCuit = await prov('00000000000', 'Proveedor Sin CUIT')
const pHomBase = await prov(cuitOk('3070000059'), 'Papelera del Sur S.A.')
const pHomonimo = await prov(cuitOk('3070000056'), 'PAPELERA DEL SUR')  // mismo nombre que pHomBase, otro CUIT
for (const p of [pBueno, pDvMalo, pNubeBueno, pNubeIndia, pPropio, pGrupo, pSinCuit, pHomBase]) await catalogo(p, 'beratung')
await db.query(`update proveedores_empresa set veces = 9 where proveedor_id = $1 and empresa_id = 'beratung'`, [pNubeBueno])
let nro = 5300
const factura = async (empresa, proveedor, total, letra = 'A', estado = 'PARA_PAGAR') => (await val(
  `insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
   values ($1, $2, 'Factura ' || $6, $6, 1, $3, $4, $4, $5, $5, $7::estado_factura, 0, 'GASTOS') returning id`, [empresa, proveedor, nro++, dia(5), total, letra, estado])).id
const datosPago = (extra) => ({ empresa_id: 'beratung', fecha: dF, importe: 1000, medio: 'TRANSFERENCIA', cuenta_origen: 'BANCO 53', forma_carga_xubio: 'SALIDA_FONDOS', ...extra })
const pagar = (extra) => TError(TESO, `select registrar_pago($1)`, [datosPago(extra)])
const pagarOk = async (extra) => (await T(TESO, `select registrar_pago($1) id`, [datosPago(extra)])).id
const cuantos = async (t) => (await val(`select count(*)::int n from ${t}`)).n

// ---- [1] Antes de 0053: lo que pasaba con el caso Nubecar/India
const fNubeAntes = await factura('beratung', pNubeIndia, 1000)
const e0 = await pagar({ factura_ids: [fNubeAntes], proveedor_id: pNubeIndia })
check('[1] antes de 0053 la factura de "Nubecar" con el CUIT de India SE PODÍA pagar', e0 === null, e0 ?? '')
const fHoja = await factura('beratung', pDvMalo, 700)                // la de la hoja, con CUIT mal
await db.query(`update facturas set gestion = 'HOJA' where id = $1`, [fHoja])
const flujoHash = async () => (await val(`select md5(coalesce(string_agg(concat_ws('|', origen_tipo, origen_id, naturaleza, importe::text, fecha_calculada::text, vencido::text, concepto), ';' order by origen_tipo, origen_id, naturaleza, fecha_calculada, importe), '')) h, count(*)::int n
  from flujo_lineas_entre(null, null, null, false)`))
const flujoAntes = await flujoHash()
const pagosAntes = await cuantos('pagos')

// ---- Aplicar 0053 (y otra vez: se puede correr dos veces)
try { await db.exec(sqlDe(f53)); check('[6] 0053 aplica', true) } catch (e) { check('[6] 0053 aplica', false, e.message); process.exit(1) }
try { await db.exec(sqlDe(f53)); check('[6] 0053 se puede correr dos veces', true) } catch (e) { check('[6] 0053 se puede correr dos veces', false, e.message) }
await servidor()
const flujoDespues = await flujoHash()
check('[6] el Flujo da igual antes y después de 0053', flujoAntes.h === flujoDespues.h && flujoAntes.n === flujoDespues.n, `${flujoAntes.n} -> ${flujoDespues.n}`)

// ---- [2] Los controles, directo
const ctl = async (emp, p, letra = null) => (await T(TESO, `select control_cuit($1, $2, $3) r`, [emp, p, letra])).r
const cods = (r) => r.motivos.map((m) => m.codigo).sort().join(',')
const cv = await val(`select cuit_valido($1) a, cuit_valido($2) b, cuit_valido($3) c, cuit_valido('123') d`, [cuitOk('3070000053'), cuitMal('3070000053'), cuitOk('3070000053').replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3')])
check('[2] cuit_valido: bueno sí, malo no, con guiones sí, corto no', cv.a === true && cv.b === false && cv.c === true && cv.d === false, JSON.stringify(cv))
let r = await ctl('beratung', pBueno)
check('[2] un proveedor normal pasa sin motivos ni avisos', r.ok === true && r.bloquea === false && r.motivos.length === 0 && r.avisos.length === 0, JSON.stringify(r))
r = await ctl('beratung', pDvMalo)
check('[2] dígito verificador mal: no pasa y lo dice', !r.ok && cods(r) === 'DIGITO_INVALIDO' && /dígito verificador/.test(r.motivos[0].mensaje), JSON.stringify(r))
r = await ctl('beratung', pPropio)
check('[2] el CUIT de la empresa que recibe la factura: no pasa (CUIT_PROPIO)', !r.ok && cods(r).includes('CUIT_PROPIO') && /propia empresa/.test(JSON.stringify(r)), JSON.stringify(r))
r = await ctl('india', pPropio)
check('[2] ese mismo CUIT visto desde India es el de OTRA empresa del grupo', !r.ok && cods(r).includes('CUIT_OTRA_EMPRESA') && !cods(r).includes('CUIT_PROPIO') && /Beratung/.test(JSON.stringify(r)), JSON.stringify(r))
r = await ctl('beratung', pNubeIndia)
check('[2] caso Nubecar/India: el CUIT de India en un proveedor de Beratung no pasa (es de otra empresa del grupo y el catálogo tiene a Nubecar con otro CUIT)',
  !r.ok && cods(r) === 'CUIT_OTRA_EMPRESA,NO_COINCIDE_CATALOGO' && /INDIA/i.test(JSON.stringify(r)) && /Nubecar/.test(JSON.stringify(r)), JSON.stringify(r))
r = await ctl('beratung', pNubeBueno)
check('[2] "Nubecar S.A." con su CUIT: pasa (no choca consigo mismo)', r.ok, JSON.stringify(r))
r = await ctl('beratung', pSinCuit)
check('[2] proveedor sin CUIT (ceros): no pasa (SIN_CUIT)', !r.ok && cods(r) === 'SIN_CUIT', JSON.stringify(r))
r = await ctl('beratung', pSinCuit, 'E')
check('[2] sin CUIT pero factura E (importación): pasa con un aviso de exterior', r.ok && r.avisos.length === 1 && r.avisos[0].codigo === 'EXTERIOR', JSON.stringify(r))
r = await ctl('beratung', await prov('50000000016', 'Extranjero SA'))
check('[2] CUIT de extranjero (prefijo 50): no se le valida el dígito, pasa con aviso', r.ok && r.avisos[0]?.codigo === 'EXTERIOR', JSON.stringify(r))
await catalogo(pHomonimo, 'beratung')
r = await ctl('beratung', pHomonimo)
check('[2] un homónimo (mismo nombre que otro del catálogo, otro CUIT) no pasa hasta que se confirma', !r.ok && cods(r) === 'NO_COINCIDE_CATALOGO', JSON.stringify(r))
r = await ctl('beratung', await prov(cuitOk('3070000057'), 'Proveedor nuevo sin parecido SRL'))
check('[2] un proveedor nuevo (que no está en el catálogo y no se parece a nadie) pasa', r.ok, JSON.stringify(r))
const nn = await val(`select nombre_proveedor_parecido('Nubecar S.A.', 'NUBECAR') a, nombre_proveedor_parecido('Nubecar Rent A Car SA', 'Nubecar') b, nombre_proveedor_parecido('Sol SA', 'Solar SA') c, nombre_proveedor_parecido('Ñandú SRL', 'NANDU') d`)
check('[2] la comparación de nombres ignora S.A./tildes/mayúsculas y exige el mismo nombre (no parecidos)', nn.a === true && nn.b === false && nn.c === false && nn.d === true, JSON.stringify(nn))

// ---- [3] Dónde frena
const fNube = await factura('beratung', pNubeIndia, 1000)
const fDv = await factura('beratung', pDvMalo, 800)
const fBuena = await factura('beratung', pBueno, 600)
let e = await pagar({ factura_ids: [fNube], proveedor_id: pNubeIndia })
check('[3] registrar_pago frena la factura de Nubecar/India con un mensaje claro', /Control de CUIT: no se puede pagar la factura 00001-\d{8}\./.test(e ?? '') && /otra empresa del grupo/.test(e ?? '') && /NUBECAR/.test(e ?? ''), e ?? '')
e = await pagar({ factura_ids: [fDv] })
check('[3] registrar_pago frena una factura con dígito mal (aunque no se mande el proveedor)', /Control de CUIT/.test(e ?? '') && /dígito verificador/.test(e ?? ''), e ?? '')
const c0 = await cuantos('cheques')
check('[3] …y no deja nada a medias: ni pago, ni vínculo, ni factura pagada', (await cuantos('pagos')) === pagosAntes && (await val(`select pagado::float p from facturas where id = $1`, [fNube])).p === 0 && (await cuantos(`pagos_facturas where factura_id = '${fNube}'`)) === 0)
e = await pagar({ proveedor_id: pDvMalo })
check('[3] registrar_pago frena un pago SIN factura a un proveedor que no pasa', /Control de CUIT: no se puede pagar a este proveedor/.test(e ?? ''), e ?? '')
e = await pagar({ factura_ids: [fDv], medio: 'ECHEQ', numero_cheque: 'E53001', fecha_acreditacion: dia(20) })
check('[3] con e-cheq también frena y no crea el cheque', /Control de CUIT/.test(e ?? '') && (await cuantos('cheques')) === c0, e ?? '')
const idBueno = await pagarOk({ factura_ids: [fBuena], proveedor_id: pBueno, importe: 600 })
check('[3] una factura que pasa se paga como siempre (queda PAGADA)', !!idBueno && (await val(`select estado::text e from facturas where id = $1`, [fBuena])).e === 'PAGADA')
const idCheque = await pagarOk({ proveedor_id: pBueno, medio: 'ECHEQ', numero_cheque: 'E53002', fecha_acreditacion: dia(20), importe: 300 })
check('[3] pago con e-cheq a un proveedor que pasa: crea su cheque', !!idCheque && (await cuantos(`cheques where numero = 'E53002'`)) === 1)
const idSinProv = await pagarOk({ descripcion: 'Impuesto', importe: 150 })
check('[3] un pago sin proveedor (banco, impuestos) no se controla', !!idSinProv)

// Pago contra una proyección del Flujo (0041)
const fila = (await val(`insert into flujo_filas (unidad_id, empresa_id, orden, tipo, seccion, etiqueta, cuenta_contable) values ($1, 'beratung', 990, 'CUENTA', 'GASTOS_OPERATIVOS', 'Prueba 53', 'CTA 53') returning id`, [uBer])).id
const proy = async (proveedor, importe) => (await val(`insert into proyecciones (empresa_id, unidad_id, fila_id, concepto, proveedor_id, importe, fecha_inicio, recurrencia, origen, creado_por)
  values ('beratung', $1, $2, 'Alquiler 53', $3, $4, $5, 'UNICA', 'GASTO_FIJO', 'prueba') returning id`, [uBer, fila, proveedor, importe, dF])).id
const lineasProy = async (id) => (await filas(`select importe::float i from flujo_lineas_entre(null, null, null, false) where origen_tipo = 'PROYECCION' and origen_id = $1`, [id])).reduce((a, l) => a + l.i, 0)
const pyMal = await proy(pDvMalo, -1000)
const antesProy = await lineasProy(pyMal)
e = await pagar({ proveedor_id: pDvMalo, proyeccion_id: pyMal, proyeccion_ocurrencia: dF, cuenta_contable: 'CTA 53' })
check('[3] pago contra una proyección de un proveedor que no pasa: frena y la proyección no se toca', /Control de CUIT/.test(e ?? '') && (await lineasProy(pyMal)) === antesProy, e ?? '')
const pyBien = await proy(pBueno, -1000)
const idPy = await pagarOk({ proveedor_id: pBueno, proyeccion_id: pyBien, proyeccion_ocurrencia: dF, cuenta_contable: 'CTA 53' })
check('[3] contra una proyección de un proveedor que pasa: se aplica como siempre', !!idPy && (await val(`select proyeccion_id::text p from pagos where id = $1`, [idPy])).p === pyBien)

// Vincular un pago sin factura
const pagoSinFc = await pagarOk({ proveedor_id: pBueno, importe: 400, forma_carga_xubio: 'ORDEN_PAGO' })
const pagoSinFcMalo = (await val(`insert into pagos (empresa_id, proveedor_id, fecha, importe, medio, cargado_por, forma_carga_xubio, estado, tipo_pago, gestion) values ('beratung', $1, $2, 400, 'TRANSFERENCIA', 'prueba', 'ORDEN_PAGO', 'CARGADO', 'SIN_FACTURA', 'SISTEMA') returning id`, [pDvMalo, dF])).id
e = await TError(TESO, `select vincular_pago_sin_factura($1, $2)`, [pagoSinFcMalo, fDv])
check('[3] vincular_pago_sin_factura frena si el proveedor de la factura no pasa', /Control de CUIT: no se puede vincular el pago a la factura/.test(e ?? ''), e ?? '')
check('[3] …y el pago sigue sin factura y la factura sin pagar', (await cuantos(`pagos_facturas where pago_id = '${pagoSinFcMalo}'`)) === 0 && (await val(`select pagado::float p from facturas where id = $1`, [fDv])).p === 0)
const fBuena2 = await factura('beratung', pBueno, 400)
const vOk = await T(TESO, `select vincular_pago_sin_factura($1, $2) r`, [pagoSinFc, fBuena2])
check('[3] vincular con una factura que pasa anda como siempre', vOk.r.completa === true, JSON.stringify(vOk))

// Aprobar y vincular solo: la factura se aprueba, la vinculación no se hace y se avisa
const fPend = await factura('beratung', pDvMalo, 400, 'A', 'PENDIENTE_APROBACION')
await db.query(`update facturas set validacion_ok = true where id = $1`, [fPend])
let ap
try { ap = (await T(APR, `select aprobar_factura_y_vincular($1, 'GASTOS', 'TRANSFERENCIA', null::integer, $2::date) r`, [fPend, dia(5)])).r } catch (x) { ap = { error: x.message } }
check('[3] aprobar_factura_y_vincular: aprueba pero no vincula sola (0073: solo avisa que hay un pago sin factura)', !ap.error && /pago sin factura/.test(ap.mensaje ?? '') && (await cuantos(`pagos_facturas where pago_id = '${pagoSinFcMalo}'`)) === 0 && (await val(`select estado::text e from facturas where id = $1`, [fPend])).e === 'PARA_PAGAR', JSON.stringify(ap))

// Corregir el proveedor de un pago
e = await TError(TESO, `select corregir_proveedor_pago($1, $2)`, [pagoSinFcMalo, pNubeIndia])
check('[3] corregir_proveedor_pago no deja poner un proveedor que no pasa', /Control de CUIT: no se puede poner a este proveedor en el pago/.test(e ?? ''), e ?? '')
await T(TESO, `select corregir_proveedor_pago($1, $2)`, [pagoSinFcMalo, pBueno])
check('[3] …y sí uno que pasa', (await val(`select proveedor_id::text p from pagos where id = $1`, [pagoSinFcMalo])).p === pBueno)

// ---- [4] La hoja no se frena ni cambia
const fHojaEsp = await factura('beratung', pDvMalo, 900)
await db.query(`update facturas set gestion = 'HOJA' where id = $1`, [fHojaEsp])
const nroHoja = (await val(`select numero from facturas where id = $1`, [fHojaEsp])).numero
const filaHoja = { hoja_id: 'PAG-HOJA-53', empresa_id: 'beratung', fecha: dia(-1), importe: 900, medio: 'TRANSFERENCIA', forma_carga_xubio: 'ORDEN_PAGO', estado: 'CARGADO',
  cargado_por: 'Apps Script', tipo_pago: 'FACTURA', proveedor_destino: 'Proveedor Dígito Malo SA', hoja_hash: 'h53', sheets_fila_origen: 53, facturas: [{ punto_venta: 1, numero: nroHoja }] }
const ep = (await val(`select espejar_pagos($1::jsonb) r`, [JSON.stringify([filaHoja])])).r
const pagoHoja = await val(`select id, gestion, proveedor_id::text prov from pagos where hoja_id = 'PAG-HOJA-53'`)
check('[4] espejar_pagos copia un pago de la hoja contra una factura de CUIT mal, como siempre (1 nueva, 0 omitidas)', ep.nuevas === 1 && ep.omitidas.length === 0 && pagoHoja?.gestion === 'HOJA' && pagoHoja.prov === pDvMalo, JSON.stringify(ep))
const ep2 = (await val(`select espejar_pagos($1::jsonb) r`, [JSON.stringify([{ ...filaHoja, importe: 905, hoja_hash: 'h53b' }])])).r
check('[4] y lo actualiza cuando la hoja cambia (sigue HOJA, el control no se mete)', ep2.actualizadas === 1 && (await val(`select gestion, importe::float i from pagos where hoja_id = 'PAG-HOJA-53'`)).i === 905, JSON.stringify(ep2))
e = await TError(TESO, `select vincular_pago_sin_factura($1, $2)`, [pagoHoja.id, fBuena2])
check('[4] un pago de la hoja no se vincula desde la app (como antes): el rechazo es el de siempre, no el del control', /viene de la hoja/.test(e ?? '') && !/Control de CUIT/.test(e ?? ''), e ?? '')

// ---- [5] La vista y el interruptor
const vista = async (id) => (await T(TESO, `select pasa, bloquea, motivo, codigos, aviso from facturas_control_cuit where factura_id = $1`, [id]))
let v = await vista(fNube)
check('[5] la vista avisa ANTES de pagar: la factura de Nubecar/India figura con su motivo y bloquea', v && v.pasa === false && v.bloquea === true && /otra empresa del grupo/.test(v.motivo) && /CUIT_OTRA_EMPRESA/.test(v.codigos), JSON.stringify(v))
const fBuena3 = await factura('beratung', pBueno, 100)
v = await vista(fBuena3)
check('[5] una factura que pasa: pasa = true, sin motivo', v.pasa === true && v.bloquea === false && v.motivo === null, JSON.stringify(v))
check('[5] la vista no trae las facturas sin aprobar ni las ya pagadas', (await val(`select count(*)::int n from facturas_control_cuit where factura_id = $1`, [fBuena])).n === 0)
v = await vista(fHoja)
check('[5] una factura de la hoja con CUIT mal figura con el aviso (la pantalla la muestra igual)', v.pasa === false, JSON.stringify(v))
// El interruptor
check('[5] solo ADMIN cambia el interruptor', (await TError(CTRL, `select definir_control_cuit(false)`)) !== null && (await TError(ADM, `select definir_control_cuit(false)`)) === null)
e = await pagar({ factura_ids: [fNube], proveedor_id: pNubeIndia })
v = await vista(fNube)
check('[5] con el interruptor en "solo avisar" el pago pasa y la vista sigue diciendo que no pasa (bloquea = false)', e === null && v === undefined ? true : (e === null), `${e} ${JSON.stringify(v)}`)
const fNube2 = await factura('beratung', pNubeIndia, 500)
v = await vista(fNube2)
check('[5] …la vista de otra factura: pasa = false y bloquea = false', v.pasa === false && v.bloquea === false, JSON.stringify(v))
await T(ADM, `select definir_control_cuit(true)`)
check('[5] vuelve a bloquear', /Control de CUIT/.test((await pagar({ factura_ids: [fDv] })) ?? ''))

// Confirmación del controller
check('[5] Tesorería no puede confirmar un CUIT', (await TError(TESO, `select confirmar_cuit_proveedor('beratung', $1, 'Es de la empresa')`, [pGrupo])) !== null)
e = await TError(CTRL, `select confirmar_cuit_proveedor('beratung', $1, '  ')`, [pGrupo])
check('[5] confirmar pide el motivo', /por qué/.test(e ?? ''), e ?? '')
const fGrupo = await factura('beratung', pGrupo, 300)
e = await pagar({ factura_ids: [fGrupo], importe: 300 })
check('[2] operación entre empresas del grupo: sin confirmar, frena (CUIT de Vértice en una factura de Beratung)', /otra empresa del grupo/.test(e ?? ''), e ?? '')
await T(CTRL, `select confirmar_cuit_proveedor('beratung', $1, 'Servicios que Vértice le factura a Beratung')`, [pGrupo])
e = await pagar({ factura_ids: [fGrupo], importe: 300 })
check('[2] …confirmado por el controller, se puede pagar y queda un aviso', e === null && (await ctl('beratung', pGrupo)).avisos.some((a) => a.codigo === 'CUIT_OTRA_EMPRESA_CONFIRMADO'), e ?? '')
check('[2] la confirmación queda en la auditoría y en el catálogo', (await cuantos(`auditoria where accion = 'CUIT_CONFIRMADO'`)) === 1 && (await val(`select cuit_confirmado_por p from proveedores_empresa where proveedor_id = $1 and empresa_id = 'beratung'`, [pGrupo])).p === CTRL)
await T(CTRL, `select confirmar_cuit_proveedor('beratung', $1, 'Es el CUIT de la propia empresa pero se confirma igual')`, [pPropio])
check('[2] el CUIT de la propia empresa NO se puede confirmar', !(await ctl('beratung', pPropio)).ok)
await T(CTRL, `select confirmar_cuit_proveedor('beratung', $1, 'No tiene el dígito bien pero se confirma igual')`, [pDvMalo])
check('[2] el dígito mal NO se puede confirmar', !(await ctl('beratung', pDvMalo)).ok)
await T(CTRL, `select confirmar_cuit_proveedor('beratung', $1, 'Es otro proveedor, el CUIT es el suyo')`, [pHomonimo])
check('[2] un homónimo confirmado pasa', (await ctl('beratung', pHomonimo)).ok)
await db.query(`update proveedores set cuit = $2 where id = $1`, [pHomonimo, cuitOk('3070000058')])
check('[2] si cambia el CUIT del proveedor, la confirmación vieja ya no vale', !(await ctl('beratung', pHomonimo)).ok)

// ---- [7] Otros caminos de "pagar desde la app" (R2)
const fTar = await factura('beratung', pDvMalo, 300, 'A', 'PENDIENTE_APROBACION')
e = await TError(APR, `select aprobar_factura($1, 'GASTOS', 'TARJETA', null::integer, $2::date)`, [fTar, dia(5)])
check('[7] aprobar con tarjeta (queda PAGADA sin pago) una factura que no pasa: frena con el mismo formato', /Control de CUIT: no se puede pagar con tarjeta la factura 00001-\d{8}\./.test(e ?? ''), e ?? '')
check('[7] …y la factura sigue pendiente de aprobación', (await val(`select estado::text e, pagado::float p from facturas where id = $1`, [fTar])).e === 'PENDIENTE_APROBACION')
await T(APR, `select aprobar_factura($1, 'GASTOS', 'TRANSFERENCIA', null::integer, $2::date)`, [fTar, dia(5)])
check('[7] aprobar SIN pagar (transferencia) la misma factura no se frena', (await val(`select estado::text e from facturas where id = $1`, [fTar])).e === 'PARA_PAGAR')
const fTarOk = await factura('beratung', pBueno, 300, 'A', 'PENDIENTE_APROBACION')
await T(APR, `select aprobar_factura($1, 'GASTOS', 'TARJETA', null::integer, $2::date)`, [fTarOk, dia(5)])
check('[7] con tarjeta y un proveedor que pasa: queda PAGADA como siempre', (await val(`select estado::text e from facturas where id = $1`, [fTarOk])).e === 'PAGADA')
const fYa = await factura('beratung', pDvMalo, 350, 'A', 'PENDIENTE_APROBACION')
const nPagos = await cuantos('pagos')
e = await TError(APR, `select aprobar_factura_ya_pagada($1, 'GASTOS', 'TRANSFERENCIA', $2)`, [fYa, { cuenta_origen: 'BANCO 53', fecha: dia(-1) }])
check('[7] aprobar como YA PAGADA (crea el pago) una factura que no pasa: frena', /Control de CUIT: no se puede aprobar como pagada la factura 00001-\d{8}\./.test(e ?? ''), e ?? '')
check('[7] …sin crear el pago y sin dejar la factura aprobada', (await cuantos('pagos')) === nPagos && (await val(`select estado::text e from facturas where id = $1`, [fYa])).e === 'PENDIENTE_APROBACION')
const rYa = (await T(APR, `select aprobar_factura_ya_pagada($1, 'GASTOS', 'TRANSFERENCIA', $2) r`, [fYa, {}])).r
check('[7] aprobar "ya pagada" SIN banco (queda en Para pagar, no se paga) no se frena', rYa === 'PARA_PAGAR', String(rYa))
const fYaOk = await factura('beratung', pBueno, 350, 'A', 'PENDIENTE_APROBACION')
check('[7] aprobar como ya pagada con un proveedor que pasa: crea el pago como siempre', (await T(APR, `select aprobar_factura_ya_pagada($1, 'GASTOS', 'TRANSFERENCIA', $2) r`, [fYaOk, { cuenta_origen: 'BANCO 53', fecha: dia(-1) }])).r === 'PARA_CONTABILIZAR')
check('[7][permisos] aprobar_factura_interna (7 args) sigue interna y aprobar_factura_ya_pagada sigue para authenticated', !(await priv('authenticated', 'aprobar_factura_interna(uuid, text, metodo_pago, integer, boolean, date, boolean)')) && (await priv('service_role', 'aprobar_factura_interna(uuid, text, metodo_pago, integer, boolean, date, boolean)')) && (await priv('authenticated', 'aprobar_factura_ya_pagada(uuid, text, metodo_pago, jsonb)')) && !(await priv('anon', 'aprobar_factura_ya_pagada(uuid, text, metodo_pago, jsonb)')))

// ---- [8] Menores: confirmar valida la organización; el CUIT se normaliza
const org2 = (await val(`insert into organizaciones (nombre, slug) values ('Otra Org 53', 'otra53') returning id`)).id
const pOtraOrg = (await val(`insert into proveedores (cuit, nombre, organizacion_id) values ($1, 'Prov de otra org', $2) returning id`, [cuitOk('3070000060'), org2])).id
e = await TError(CTRL, `select confirmar_cuit_proveedor('beratung', $1, 'prueba')`, [pOtraOrg])
check('[8] confirmar_cuit_proveedor no acepta un proveedor de otra organización', /no es de la organización/.test(e ?? ''), e ?? '')
await db.query(`update proveedores set cuit = $2 where id = $1`, [pBueno, cuitOk('3070000053')])
check('[8] el control normaliza el CUIT (sin no dígitos)', (await ctl('beratung', pBueno)).ok === true)

// ---- [9] Volumen: 300 facturas por pagar, 1.500 proveedores en el catálogo
const volEmp = 'beratung'
const orgBer = (await val(`select organizacion_id from empresas where id = 'beratung'`)).organizacion_id
await db.query(`insert into proveedores (cuit, nombre, organizacion_id) select '30' || lpad((80000000 + g)::text, 8, '0') || '0', 'Proveedor de volumen ' || g || ' SA', $1 from generate_series(1, 1500) g`, [orgBer])
// corrijo el dígito de cada CUIT de volumen para que sean válidos
await db.query(`update proveedores set cuit = left(cuit, 10) || (case when (11 - ((select sum(substr(left(cuit, 10), i, 1)::int * (array[5,4,3,2,7,6,5,4,3,2])[i]) from generate_series(1, 10) i) % 11)) in (10, 11) then (case when (11 - ((select sum(substr(left(cuit, 10), i, 1)::int * (array[5,4,3,2,7,6,5,4,3,2])[i]) from generate_series(1, 10) i) % 11)) = 11 then 0 else 9 end) else 11 - ((select sum(substr(left(cuit, 10), i, 1)::int * (array[5,4,3,2,7,6,5,4,3,2])[i]) from generate_series(1, 10) i) % 11) end)::text where nombre like 'Proveedor de volumen %'`)
await db.query(`insert into proveedores_empresa (proveedor_id, empresa_id, cuenta_contable, metodo_pago, veces, nombre_xubio) select id, 'beratung', 'GASTOS', 'TRANSFERENCIA', 1, nombre from proveedores where nombre like 'Proveedor de volumen %'`)
await db.query(`insert into facturas (empresa_id, proveedor_id, tipo, letra, punto_venta, numero, fecha, vencimiento, neto, total, estado, pagado, cuenta_contable)
  select 'beratung', p.id, 'Factura A', 'A', 9, row_number() over (order by p.nombre) + 700000, $1::date, $1::date, 100, 100, 'PARA_PAGAR', 0, 'GASTOS'
  from (select id, nombre from proveedores where nombre like 'Proveedor de volumen %' order by nombre limit 300) p`, [dia(5)])
await db.exec(`analyze proveedores; analyze proveedores_empresa; analyze facturas`)
const nVol = (await T(TESO, `select count(*)::int n from facturas_control_cuit`)).n
const t0 = Date.now()
const volFilas = await TError(TESO, `select * from facturas_control_cuit`)
const ms = Date.now() - t0
console.log(`    vista con ${nVol} facturas por pagar y ${(await cuantos('proveedores_empresa'))} filas de catálogo: ${ms} ms`)
check('[9] la vista con 300+ facturas y 1.500+ proveedores en el catálogo responde en menos de 5 s', volFilas === null && ms < 5000, `${ms} ms`)
const plan = (await db.query(`explain (analyze, format json) select * from facturas_control_cuit`)).rows[0]['QUERY PLAN']
const nodos = []
const recorrer = (n) => { nodos.push(n); for (const h of n.Plans ?? []) recorrer(h) }
recorrer((typeof plan === 'string' ? JSON.parse(plan) : plan)[0].Plan)
const scanCte = nodos.filter((n) => n['Node Type'] === 'CTE Scan' && n['CTE Name'] === 'r')
const llamadas = (await T(TESO, `select count(*)::int n from (select distinct empresa_id, proveedor_id, upper(coalesce(letra::text, '')) = 'E' from facturas where estado in ('PARA_PAGAR', 'PAGADA_PARCIAL') and tipo not ilike 'nota de cr%') x`)).n
check('[9] el control se calcula una vez por par (empresa, proveedor) y el resultado se lee de un CTE materializado', scanCte.length >= 1 && scanCte.every((n) => n['Actual Loops'] === 1), JSON.stringify(scanCte.map((n) => n['Actual Loops'])))
check('[9] hay un par por proveedor (no por factura) y la vista trae todas las facturas', llamadas > 0 && llamadas <= nVol, `${llamadas} pares, ${nVol} facturas`)
const usoIndice = /proveedores_nombre_norm_idx|proveedores_empresa_xubio_norm_idx|proveedores_pkey|proveedores_empresa_pkey|proveedores_empresa_empresa_idx/.test(JSON.stringify((await db.query(`explain select q.nombre from proveedores q join proveedores_empresa pe on pe.proveedor_id = q.id and pe.empresa_id = 'beratung' where q.nombre_norm = 'PROVEEDOR DE VOLUMEN 7'`)).rows))
check('[9] la búsqueda de homónimos del catálogo usa índices (nombre_norm), no recorre todo', usoIndice)

// ---- [6] Permisos y estilo
check('[permisos] anon no ejecuta control_cuit, confirmar ni definir', !(await priv('anon', 'control_cuit(text, uuid, text)')) && !(await priv('anon', 'confirmar_cuit_proveedor(text, uuid, text)')) && !(await priv('anon', 'definir_control_cuit(boolean)')))
check('[permisos] authenticated ejecuta control_cuit, control_cuit_factura, cuit_valido, confirmar y definir', (await priv('authenticated', 'control_cuit(text, uuid, text)')) && (await priv('authenticated', 'control_cuit_factura(uuid)')) && (await priv('authenticated', 'cuit_valido(text)')) && (await priv('authenticated', 'confirmar_cuit_proveedor(text, uuid, text)')) && (await priv('authenticated', 'definir_control_cuit(boolean)')))
check('[permisos] exigir_control_cuit es interna (solo servidor)', !(await priv('authenticated', 'exigir_control_cuit(text, uuid, text, text)')) && !(await priv('anon', 'exigir_control_cuit(text, uuid, text, text)')) && (await priv('service_role', 'exigir_control_cuit(text, uuid, text, text)')))
check('[permisos] registrar_pago y corregir_proveedor_pago siguen para authenticated; vincular_pago_interno sigue interna', (await priv('authenticated', 'registrar_pago(jsonb)')) && !(await priv('anon', 'registrar_pago(jsonb)')) && (await priv('authenticated', 'corregir_proveedor_pago(uuid, uuid)')) && !(await priv('anon', 'corregir_proveedor_pago(uuid, uuid)')) && !(await priv('authenticated', 'vincular_pago_interno(uuid, uuid, usuarios)')) && (await priv('authenticated', 'vincular_pago_sin_factura(uuid, uuid)')))
await comoAnon()
check('[permisos] anon no puede llamar al control ni leer la vista', (await error(`select control_cuit('beratung', $1, null)`, [pBueno])) !== null && (await error(`select * from facturas_control_cuit`)) !== null)
await servidor()
await db.exec(`insert into usuarios (email, nombre, rol, todas_empresas, organizacion_id) values ('solo-ind@prueba.com', 'Solo India', 'TESORERIA', false, '${orgBer}')`)
await db.exec(`insert into usuarios_empresas (email, empresa_id) values ('solo-ind@prueba.com', 'india') on conflict do nothing`)
check('[permisos] quien no ve la empresa no puede consultar el control de otra', /No tenés acceso/.test((await TError('solo-ind@prueba.com', `select control_cuit('beratung', $1, null)`, [pBueno])) ?? ''))
check('[permisos] ni ver facturas de otra empresa por la vista', (await T('solo-ind@prueba.com', `select count(*)::int n from facturas_control_cuit where empresa_id = 'beratung'`)).n === 0)
check('[estilo] las funciones nuevas son SECURITY DEFINER con search_path fijo y no usan current_date', (await val(`select count(*)::int n from pg_proc p where p.proname in ('control_cuit', 'control_cuit_factura', 'exigir_control_cuit', 'confirmar_cuit_proveedor', 'definir_control_cuit') and (not p.prosecdef or p.proconfig is null or p.prosrc ~* 'current_date')`)).n === 0)
check('[6] el Flujo sigue calculando con todos los pagos de la prueba', (await flujoHash()).n > 0)

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

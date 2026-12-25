// Endurecimiento del envío a Xubio (informe de paridad 25/12/2026: M2, X3, X7, X10, X12, B9, D18).
// Todo con datos inventados y un fetch falso: no llama a Xubio ni a una base. El envío real se prende solo dentro de la prueba, en el simulador.
// Uso: npm run test:xubio-endurecido   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/xubio-endurecido.prueba.mts)
import { cerrar, check, json, pedido, simular, type Externo, type Fila, type Mundo, type Pedido } from './simulador.mts'
import {
  armarPercepciones, buscarProveedor, codigoPercepcionIibb, elegirProveedor, facturaCompra, facturasSinIdXubio, opMismoImporte, textoObservacionPago, type CatalogoIibb,
} from '../functions/lib/xubio-armado.ts'

delete process.env.XUBIO_ENVIO_REAL
delete process.env.XUBIO_CREDS_JSON
delete process.env.XUBIO_PAGO_EN_FACTURA

const xubioLib = await import('../functions/lib/xubio.ts')
const contabilizar = (await import('../functions/contabilizar.mts')).default

// ================================================================ B9 · percepciones con el código del catálogo
const CAT: CatalogoIibb = [
  { codigo: 'IIBB_CABA', jurisdiccion: 'Ingresos Brutos CABA (Percepción)' },
  { codigo: 'IIBB_BA', jurisdiccion: 'Ingresos Brutos Buenos Aires (Percepción)' },
]
const perc = [
  { nombre: 'Percepción IVA', descripcion: 'Percepción IVA', importe: 3000 },
  { nombre: 'Percepción IIBB Buenos Aires', descripcion: 'x', importe: 1500, provincia: 'Buenos Aires' },
  { nombre: 'Percepción IIBB Capital Federal', descripcion: 'x', importe: 1000 }, // factura vieja: sin `provincia`, va dentro del nombre
]
let a = armarPercepciones(perc, CAT)
check('B9: percepción de IVA va con código IVA', a.items[0].percepcionImpuesto.codigo === 'IVA' && a.items[0].percepcionImpuesto.nombre === 'IVA')
check('B9: IIBB Buenos Aires toma el código del catálogo (y no el de CABA)', a.items[1].percepcionImpuesto.codigo === 'IIBB_BA', a.items[1].percepcionImpuesto.codigo)
check('B9: "Capital Federal" (sinónimo de CABA, factura vieja sin campo provincia) toma el código de CABA', a.items[2].percepcionImpuesto.codigo === 'IIBB_CABA', a.items[2].percepcionImpuesto.codigo)
check('B9: con todo resuelto no hay advertencias', a.advertencias.length === 0)

a = armarPercepciones([{ nombre: 'Percepción IIBB Tucumán', importe: 200, provincia: 'Tucumán' }], CAT)
check('B9: provincia sin código en el catálogo → queda OTRO (como hoy) con advertencia visible', a.items[0].percepcionImpuesto.codigo === 'OTRO' && a.advertencias.length === 1 && /Tucumán/.test(a.advertencias[0]), a.advertencias.join('|'))
a = armarPercepciones([{ nombre: 'Percepción IIBB Buenos Aires', importe: 200, provincia: 'Buenos Aires' }], [])
check('B9: catálogo vacío → OTRO con advertencia (no se rompe)', a.items[0].percepcionImpuesto.codigo === 'OTRO' && a.advertencias.length === 1)
const dos: CatalogoIibb = [{ codigo: 'N', jurisdiccion: 'IIBB Salta Norte' }, { codigo: 'S', jurisdiccion: 'IIBB Salta Sur' }]
check('B9: si la coincidencia parcial da dos jurisdicciones no se elige ninguna', codigoPercepcionIibb('Salta', dos).fila === null && codigoPercepcionIibb('Salta', dos).ambiguo.length === 2)
check('B9: importe 0 no genera renglón', armarPercepciones([{ nombre: 'Percepción IVA', importe: 0 }], CAT).items.length === 0)
// Lo que no debe cambiar: renglones del comprobante del extracto (tipo y cuenta) y los que ya traen código
a = armarPercepciones([{ tipo: 'PERCEPCION_IIBB', cuenta: 'RETENCIÓN BANCARIA IIBB', importe: 50 }, { nombre: 'Otra', codigo: 'XYZ', importe: 5 }], CAT)
check('B9: sin cambios para el comprobante del extracto y para códigos ya cargados', a.items[0].percepcionImpuesto.codigo === 'PERCEPCION_IIBB' && a.items[1].percepcionImpuesto.codigo === 'XYZ' && a.advertencias.length === 0)

const prov = { ID: 501, id: 501, nombre: 'Proveedor Ejemplo', codigo: '' }
const prod = { ID: 77, id: 77, nombre: 'Gastos', codigo: 'GG' }
const base = { id: 'f1', tipo: 'Factura A', letra: 'A', punto_venta: 1, numero: 10, fecha: '2026-12-01', vencimiento: null, cotizacion: 1, neto: 1000, iva: 210, exento: 0, total: 1500, percepciones_json: perc }
const fc = facturaCompra(base, prov, prod, null, CAT)
check('B9: la factura armada lleva los códigos y el total de impuestos no cambia', fc.transaccionPercepcionItems.map((p) => p.percepcionImpuesto.codigo).join() === 'IVA,IIBB_BA,IIBB_CABA' && fc.importeImpuestos === 210 + 5500)
check('B9: sin catálogo, igual que antes salvo IVA (compatibilidad)', facturaCompra(base, prov, prod).transaccionPercepcionItems.map((p) => p.percepcionImpuesto.codigo).join() === 'IVA,OTRO,OTRO')

// ================================================================ D18 · proveedor en Xubio
const lista = [
  { proveedorid: 1, nombre: 'ACME LIMPIEZA SUR', CUIT: '' },
  { proveedorid: 2, nombre: 'Perez Juan Carlos' },
  { proveedorid: 3, nombre: 'Estudio Ejemplo SRL', CUIT: '30-70000000-1' },
]
check('D18: por nombre "como está en Xubio" de la empresa', buscarProveedor(lista, '', 'LIMPIEZA SUR SRL', 'Acme Limpieza Sur').ref?.ID === 1)
check('D18: sin ese nombre y sin otra coincidencia, no se adivina por parecido', buscarProveedor(lista, '', 'LIMPIEZA SUR SRL').ref === null && buscarProveedor(lista, '', 'LIMPIEZA SUR SRL').candidatos.length === 0)
check('D18: mismas palabras en otro orden (apellido primero)', buscarProveedor(lista, '', 'JUAN CARLOS PEREZ').ref?.ID === 2 && buscarProveedor(lista, '', 'JUAN CARLOS PEREZ').via === 'PALABRAS')
check('D18: por CUIT sigue primero (aunque el nombre difiera)', buscarProveedor(lista, '30700000001', 'Otro nombre').ref?.ID === 3 && buscarProveedor(lista, '30700000001', 'x').via === 'CUIT')
check('D18: nombre exacto sigue andando', elegirProveedor(lista, '', 'estudio ejemplo srl')?.ID === 3)
const dup = [...lista, { proveedorid: 9, nombre: 'Juan Perez Carlos' }]
const amb = buscarProveedor(dup, '', 'Carlos Juan Perez')
check('D18: dos proveedores con las mismas palabras → no elige y devuelve los candidatos', amb.ref === null && amb.candidatos.length === 2 && /id 2/.test(amb.candidatos.join()), amb.candidatos.join('|'))
check('D18: dos proveedores con el mismo CUIT → tampoco elige', buscarProveedor([{ ID: 5, nombre: 'A', CUIT: '30700000001' }, { ID: 6, nombre: 'B', cuit: '30-70000000-1' }], '30700000001', 'A').candidatos.length === 2)
check('D18: un nombre de una palabra no se compara por palabras', buscarProveedor([{ ID: 7, nombre: 'Gamma SA' }], '', 'Gamma Sur').ref === null)

// ================================================================ X3 · X7 · X10 · X12 (funciones puras)
check('X3: lista las facturas sin id de Xubio', facturasSinIdXubio([{ xubioId: '9', nro: 'A-00001-00000001' }, { xubioId: null, nro: 'A-00001-00000002' }]).join() === 'A-00001-00000002')
check('X3: todas con id → nada que frenar', facturasSinIdXubio([{ xubioId: '9', nro: 'x' }]).length === 0)
const ops = [{ transaccionid: 2541, transaccionInstrumentoDePago: [{ importe: 84325.12 }] }, { transaccionid: 2542, transaccionInstrumentoDePago: [{ importe: 10 }] }]
check('X7: OP con el mismo importe (±1) es posible duplicado', opMismoImporte(ops, 84325.5) === '2541')
check('X7: importe distinto no lo es', opMismoImporte(ops, 500) === null && opMismoImporte([], 500) === null)
const obs = textoObservacionPago({ forma: 'ORDEN_PAGO', facturas: [{ nro: 'A-00001-00000002' }], observaciones: 'Cuota 2', descripcion: 'otra', idPago: 'ID-1' })
check('X12: "Pago FC <números> | observaciones | ID <pago>" (la descripción solo si hay menos de 2 partes)', obs === 'Pago FC A-00001-00000002 | Cuota 2 | ID ID-1', obs)
check('X12: sin facturas ni observaciones queda descripción + ID', textoObservacionPago({ forma: 'ORDEN_PAGO', facturas: [], descripcion: 'Seguro', idPago: 'P' }) === 'Seguro | ID P')
check('X12: tope de 250 caracteres', textoObservacionPago({ forma: 'ORDEN_PAGO', facturas: [], observaciones: 'x'.repeat(400), idPago: 'P' }).length === 250)
const ctaEcheq = { ID: 1, id: 1, nombre: 'Cheque Diferido BANCO', codigo: '' }
const ctaBanco = { ID: 2, id: 2, nombre: 'Banco Galicia CC', codigo: '' }
const instr = (d: Partial<Parameters<typeof xubioLib.ordenDePago>[0]> & { cuentaOrigen: typeof ctaBanco }) =>
  (xubioLib.ordenDePago({ idPago: 'p', importe: 10, fecha: '2026-12-01', observacion: 'o', proveedor: prov, ...d }) as { transaccionInstrumentoDePago: Fila[] }).transaccionInstrumentoDePago[0]
check('X10: cheque sobre cuenta de e-cheqs: se manda 5 (Xubio solo acepta 1, 2 o 5 al crear), no 4', instr({ cuentaOrigen: ctaEcheq, cheque: { numero: '1', vencimiento: '2026-12-10' } }).tipoCuenta === 5)
check('X10: tipo 4 aprendido de cuentas_origen también se manda como 5', instr({ cuentaOrigen: ctaBanco, tipoCuenta: 4 }).tipoCuenta === 5)
check('X10: cheque sobre cuenta de banco conserva el tipo de la cuenta (2), con sus datos de cheque', instr({ cuentaOrigen: ctaBanco, cheque: { numero: '7', vencimiento: '2026-12-10' } }).tipoCuenta === 2 && instr({ cuentaOrigen: ctaBanco, cheque: { numero: '7', vencimiento: '2026-12-10' } }).chequePropio === '7')
check('X10: sin cambios para banco (2) y caja (1)', instr({ cuentaOrigen: ctaBanco }).tipoCuenta === 2 && instr({ cuentaOrigen: { ...ctaBanco, nombre: 'Caja chica' } }).tipoCuenta === 1)

// ================================================================ contabilizar entero contra el simulador
const ID = '11111111-2222-3333-4444-555555555555'
const CUENTA = 'Banco Hipotecario CC 0319 BERATUNG'
const PROV_ID = 'prov-1'
const FAC_OK = { id: 'f-ok', xubio_id: '95139854', letra: 'A', punto_venta: 1, numero: 2604 }
const FAC_SIN = { id: 'f-sin', xubio_id: null, letra: 'A', punto_venta: 1, numero: 2605 }
function mundo(pago: Fila = {}, extra: Partial<Mundo> = {}, facturas: Fila[] = []): Mundo {
  return simular({
    sesiones: { guido: 'administracion@prueba.com' },
    tablas: {
      usuarios: [{ email: 'administracion@prueba.com', nombre: 'Guido', rol: 'ADMINISTRACION', activo: true, todas_empresas: true }],
      pagos: [{
        id: ID, estado: 'CARGADO', gestion: 'SISTEMA', importe: 60500, fecha: '2026-10-22', medio: 'TRANSFERENCIA', cuenta_origen: CUENTA, proveedor_id: PROV_ID,
        numero_cheque: null, fecha_acreditacion: null, descripcion: 'Pago factura 2604', observaciones: null, envio_xubio_en: null, cuenta_contable: null,
        proveedores: { nombre: 'LIMPIEZA SUR SRL', cuit: '30715555551' }, empresas: { id: 'beratung', nombre: 'Beratung S.A.', erp: 'XUBIO' }, ...pago,
      }],
      cuentas_origen: [{ empresa_id: 'beratung', nombre: CUENTA, tipo_cuenta: 2 }],
      pagos_facturas: facturas.map((f) => ({ pago_id: ID, importe: 60500, facturas: f })),
      proveedores_empresa: [],
      xubio_log: [],
    },
    rpc: {
      usuario_ve_empresa: () => true,
      marcar_pago_revisado: (x, m) => void Object.assign(m.tablas.pagos[0], { estado: 'REVISADO', cuenta_contable: x.p_cuenta, forma_carga_xubio: x.p_forma }),
      marcar_pago_contabilizado: (x, m) => void Object.assign(m.tablas.pagos[0], { estado: 'CONTABILIZADO', cuenta_contable: x.p_cuenta, forma_carga_xubio: x.p_forma, xubio_id: x.p_xubio_id }),
    },
    ...extra,
  })
}
/** Hace fallar con 500 los pedidos a la base que cumplan la condición (como una base caída o una política que rechaza). */
function fallaSi(cond: (metodo: string, ruta: string, cuerpo: Fila) => boolean) {
  const anterior = globalThis.fetch
  globalThis.fetch = (async (entrada: string | URL | Request, opciones?: RequestInit) => {
    const req = new Request(entrada, opciones)
    const texto = req.method === 'GET' ? '' : await req.clone().text()
    let cuerpo: Fila = {}
    try { cuerpo = texto ? JSON.parse(texto) : {} } catch { /* no es JSON */ }
    if (req.url.startsWith('http://supabase.prueba/rest/v1/') && cond(req.method, new URL(req.url).pathname.replace('/rest/v1/', ''), cuerpo)) return json({ code: '23505', message: 'falla de prueba: duplicate key value violates unique constraint "pagos_pkey"' }, 500)
    return anterior(entrada, opciones)
  }) as typeof fetch
}
const pedir = (extra: Fila = {}) => contabilizar(pedido('guido', { pagoId: ID, cuentaContable: 'Gastos Generales', formaCargaXubio: 'ORDEN_PAGO', cuentaOrigen: CUENTA, ...extra }))
const pago = (m: Mundo) => m.tablas.pagos[0]
const envios = (m: Mundo) => m.pedidos.filter((p) => p.url.includes('xubio.com') && p.metodo !== 'GET' && !p.ruta.endsWith('/TokenEndpoint'))
const PROVEEDORES_XUBIO: Fila[] = [{ ID: 1, nombre: 'Consumidor final' }, { ID: 501, nombre: 'LIMPIEZA SUR SRL', CUIT: '30-71555555-1' }]
const xubioCon = (envio: Externo, opciones: { proveedores?: Fila[]; pagos?: Fila[] } = {}): Externo => (p: Pedido, corte) => {
  if (p.ruta.endsWith('/TokenEndpoint')) return json({ access_token: 't', token_type: 'Bearer' })
  if (p.metodo !== 'GET') return envio(p, corte)
  if (p.ruta.endsWith('/cuenta')) return json([{ ID: 10, codigo: '', nombre: CUENTA }, { ID: 11, codigo: '', nombre: 'Gastos Generales' }])
  if (p.ruta.endsWith('/ProveedorBean')) return json(opciones.proveedores ?? PROVEEDORES_XUBIO)
  if (p.ruta.endsWith('/pagoBean')) return json(opciones.pagos ?? [])
  return json([])
}

// ---- M2 en una prueba en seco (sin credenciales): si el registro falla, el pago no queda revisado
let m = mundo()
fallaSi((met, ruta) => met === 'POST' && ruta === 'xubio_log')
let r = await pedir()
let c = await r.json()
check('M2: en seco, si falla el registro de Xubio se corta con error claro y el pago no cambia', r.status === 500 && /registro de Xubio/.test(c.error) && pago(m).estado === 'CARGADO', `${r.status} ${c.error}`)
check('mensajes: el texto crudo de la base no llega al navegador (queda en el registro del servidor)', !/violates|constraint|pagos_pkey|falla de prueba/.test(c.error), c.error)
m = mundo()
fallaSi((met, ruta, cuerpo) => met === 'PATCH' && ruta === 'pagos' && 'detalle_contabilizacion' in cuerpo)
r = await pedir()
c = await r.json()
check('M2: en seco, si falla guardar el detalle en el pago, no responde "ok"', r.status === 500 && /no se pudo guardar el detalle/.test(c.error), `${r.status} ${c.error}`)
m = mundo()
r = await pedir()
c = await r.json()
check('M2 (caso normal): en seco sin fallas sigue igual', r.status === 200 && c.enSeco === true && pago(m).estado === 'REVISADO' && m.tablas.xubio_log.length === 1)

// ---- Envío real
process.env.XUBIO_ENVIO_REAL = 'true'
process.env.XUBIO_CREDS_JSON = JSON.stringify({ beratung: { clientId: 'id', secret: 's' } })
process.env.XUBIO_TIMEOUT_MS = '500'

m = mundo({}, { xubio: xubioCon(() => json({ ID: 9001 })) })
fallaSi((met, ruta, cuerpo) => met === 'PATCH' && ruta === 'pagos' && 'envio_xubio_en' in cuerpo && cuerpo.envio_xubio_en !== null)
r = await pedir()
c = await r.json()
check('M2: si falla la reserva del pago no se manda nada a Xubio', r.status === 500 && /reservar/.test(c.error) && envios(m).length === 0 && pago(m).envio_xubio_en === null, `${r.status} ${c.error}`)

m = mundo({}, { xubio: xubioCon(() => json({ error: 'cuenta inválida' }, 400)) })
fallaSi((met, ruta, cuerpo) => met === 'PATCH' && ruta === 'pagos' && cuerpo.envio_xubio_en === null)
r = await pedir()
c = await r.json()
check('M2: Xubio rechaza y no se puede liberar la reserva: error claro y el pago sigue reservado (no se reenvía)', r.status === 500 && /liberar la reserva/.test(c.error) && pago(m).envio_xubio_en != null && envios(m).length === 1, `${r.status} ${c.error}`)
r = await pedir()
check('…y un reintento no manda una segunda vez', r.status === 409 && envios(m).length === 1)

m = mundo({}, { xubio: xubioCon(() => json({ ID: 9001 })) })
fallaSi((met, ruta) => met === 'POST' && ruta === 'xubio_log')
r = await pedir()
c = await r.json()
check('M2: Xubio acepta pero falla el registro: igual se guarda el id y el resultado lo avisa', r.status === 200 && c.id === 'OP-9001' && pago(m).estado === 'CONTABILIZADO' && /registro de Xubio/.test(c.detalle), `${r.status} ${JSON.stringify(c)}`)

m = mundo({}, { xubio: xubioCon(() => json({ ID: 9001 })) })
fallaSi((met, ruta) => met === 'rpc' || (met === 'POST' && ruta === 'rpc/marcar_pago_contabilizado'))
r = await pedir()
c = await r.json()
check('M2: Xubio acepta pero no se puede marcar el pago: error con el id, el pago queda reservado y no se reenvía', r.status === 500 && /OP-9001/.test(c.error) && /No reenviar/.test(c.error) && pago(m).envio_xubio_en != null, `${r.status} ${c.error}`)

m = mundo({}, { xubio: xubioCon(() => json({ ID: 9001 })) }, [FAC_OK])
fallaSi((met, ruta) => met === 'GET' && ruta === 'pagos_facturas')
r = await pedir()
c = await r.json()
check('M2: si no se pueden leer las facturas del pago, no se envía (antes seguía sin facturas)', r.status === 500 && /facturas del pago/.test(c.error) && envios(m).length === 0, `${r.status} ${c.error}`)

m = mundo({}, { xubio: xubioCon(() => json({ ID: 9001 })) })
fallaSi((met, ruta) => met === 'GET' && ruta === 'cuentas_origen')
r = await pedir()
c = await r.json()
check('M2: si no se puede leer la cuenta de origen, no se envía', r.status === 500 && envios(m).length === 0, `${r.status} ${c.error}`)

// ---- X3 + X12
m = mundo({}, { xubio: xubioCon(() => json({ ID: 9002 })) }, [FAC_OK, FAC_SIN])
r = await pedir()
c = await r.json()
check('X3: una factura del pago sin id de Xubio frena el envío y dice cuál es', r.status === 422 && /A-00001-00002605/.test(c.error) && !/00002604/.test(c.error) && envios(m).length === 0 && pago(m).envio_xubio_en === null, `${r.status} ${c.error}`)
check('X3: el 422 trae el código FALTA_ID_XUBIO y las facturas que faltan, para que la pantalla lo explique', c.codigo === 'FALTA_ID_XUBIO' && Array.isArray(c.facturas) && c.facturas.length === 1 && /00002605/.test(c.facturas[0]), JSON.stringify(c))
m = mundo({}, { xubio: xubioCon(() => json({ ID: 9002 })) }, [FAC_OK])
r = await pedir()
c = await r.json()
const orden = envios(m)[0]?.cuerpo as { observacion?: string; transaccionInstrumentoDePago?: { tipoCuenta?: number }[] } | undefined
check('X3 (caso normal): con todas las facturas con id se envía', r.status === 200 && c.id === 'OP-9002' && envios(m).length === 1, `${r.status} ${JSON.stringify(c)}`)
check('X12: la observación de la OP dice "Pago FC <número> | … | ID <pago>"', /^Pago FC A-00001-00002604 \| Pago factura 2604 \| ID 11111111-2222/.test(orden?.observacion ?? ''), orden?.observacion)
check('X10: la OP por transferencia sigue con tipoCuenta 2', orden?.transaccionInstrumentoDePago?.[0]?.tipoCuenta === 2)

// ---- B-P11: el anticipo (pago a un proveedor que espera su factura) sale como orden de pago
const { formaDeCarga } = await import('../../src/lib/ia.ts')
check('B-P11: sin factura y sin aviso de espera sigue saliendo como salida de fondos', formaDeCarga([], 'anticipo') === 'SALIDA_FONDOS' && formaDeCarga([], 'sueldo') === 'ASIENTO_MANUAL')
check('B-P11: pago que espera su factura → orden de pago al proveedor', formaDeCarga([], 'anticipo', { esperaFactura: true }) === 'ORDEN_PAGO')

// ---- X7
const ASIENTO = { formaCargaXubio: 'ASIENTO_MANUAL' as const }
const OP_IGUAL = { transaccionid: 2541, transaccionInstrumentoDePago: [{ importe: 60500.4 }], proveedor: { ID: 999 } }
m = mundo({}, { xubio: xubioCon(() => json({ ID: 7001 }), { pagos: [OP_IGUAL] }) })
r = await pedir(ASIENTO)
c = await r.json()
check('X7: un asiento con una OP del mismo importe en Xubio se frena como posible duplicado', r.status === 409 && /2541/.test(c.error) && envios(m).length === 0 && pago(m).envio_xubio_en === null, `${r.status} ${c.error}`)
check('X7: el 409 trae el código POSIBLE_DUPLICADO y la OP encontrada, para el botón "Enviar igual" de la pantalla', c.codigo === 'POSIBLE_DUPLICADO' && c.duplicado?.op === '2541' && c.duplicado?.importe === 60500, JSON.stringify(c))
m = mundo({}, { xubio: xubioCon(() => json({ ID: 7001 }), { pagos: [OP_IGUAL] }) })
r = await pedir({ ...ASIENTO, confirmarDuplicado: true })
c = await r.json()
check('X7: con la confirmación explícita se envía igual', r.status === 200 && envios(m).length === 1 && envios(m)[0].ruta.endsWith('/asientoContableManualBean'), `${r.status} ${JSON.stringify(c)}`)
m = mundo({}, { xubio: xubioCon(() => json({ ID: 7001 }), { pagos: [{ ...OP_IGUAL, transaccionInstrumentoDePago: [{ importe: 99 }] }] }) })
r = await pedir(ASIENTO)
check('X7 (caso normal): sin OP del mismo importe el asiento sale como siempre', r.status === 200 && envios(m).length === 1)
m = mundo({}, { xubio: (p, corte) => (p.metodo === 'GET' && p.ruta.endsWith('/pagoBean') ? json({ error: 'caído' }, 500) : xubioCon(() => json({ ID: 7001 }))(p, corte)) })
r = await pedir(ASIENTO)
c = await r.json()
check('X7: si no se puede verificar en Xubio, con envío real no se manda (no se arriesga el duplicado)', r.status === 502 && envios(m).length === 0, `${r.status} ${c.error}`)

// ---- D18 dentro de contabilizar
m = mundo({}, { xubio: xubioCon(() => json({ ID: 9003 }), { proveedores: [{ ID: 1, nombre: 'Consumidor final' }, { ID: 777, nombre: 'ACME LIMPIEZA SUR' }] }) })
r = await pedir()
c = await r.json()
check('D18: sin CUIT ni nombre igual en Xubio, el proveedor no existe (error claro como hoy)', r.status === 422 && /no existe en Xubio/.test(c.error) && envios(m).length === 0, `${r.status} ${c.error}`)
m = mundo({}, { xubio: xubioCon(() => json({ ID: 9003 }), { proveedores: [{ ID: 1, nombre: 'Consumidor final' }, { ID: 777, nombre: 'ACME LIMPIEZA SUR' }] }) })
m.tablas.proveedores_empresa.push({ proveedor_id: PROV_ID, empresa_id: 'beratung', nombre_xubio: 'Acme Limpieza Sur' })
r = await pedir()
c = await r.json()
check('D18: con el nombre "como está en Xubio" cargado en la empresa, la OP va a ese proveedor', r.status === 200 && (envios(m)[0]?.cuerpo as { proveedor?: { ID?: number } })?.proveedor?.ID === 777, `${r.status} ${JSON.stringify(c)}`)
m = mundo({}, { xubio: xubioCon(() => json({ ID: 9003 }), { proveedores: [{ ID: 777, nombre: 'ACME LIMPIEZA SUR' }, { ID: 778, nombre: 'Acme Limpieza Sur' }] }) })
m.tablas.proveedores_empresa.push({ proveedor_id: PROV_ID, empresa_id: 'beratung', nombre_xubio: 'acme limpieza sur' })
r = await pedir()
c = await r.json()
check('D18: dos candidatos → se frena y pide confirmar cuál (no se envía nada)', r.status === 409 && /777/.test(c.error) && /778/.test(c.error) && envios(m).length === 0 && pago(m).envio_xubio_en === null, `${r.status} ${c.error}`)

delete process.env.XUBIO_ENVIO_REAL
delete process.env.XUBIO_CREDS_JSON
cerrar()

// Subida de facturas a Xubio cuando Xubio tarda (30/12/2026: "No se pudo verificar duplicados: Xubio no respondió en 8 s").
// El control de duplicados pide los 120 días por tramos, reintenta el tramo que no contesta y, si igual no hay respuesta,
// la factura sigue en la cola para que el subidor programado la reintente sola.
// Todo con datos inventados y un Xubio falso: no llama a Xubio ni a una base.
// Uso: npm run test:xubio-facturas   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/xubio-facturas.prueba.mts)
import { cerrar, check, json, noResponde, simular, ORG_PRUEBA, type Fila, type Mundo, type Pedido } from './simulador.mts'

process.env.XUBIO_CREDS_JSON = JSON.stringify({ beratung: { clientId: 'a', secret: 'b' } })
process.env.XUBIO_FACTURAS_ENVIO_REAL = 'true'
process.env.XUBIO_TIMEOUT_MS = '40'

const { supabaseAdmin, ErrorHttp } = await import('../functions/lib/comun.ts')
const { tramosDeFechas } = await import('../functions/lib/xubio.ts')
const { subirFacturaAXubio, esPasajero, INTENTOS_SOLA } = await import('../functions/lib/xubio-facturas.ts')

// ================================================================ tramos de fechas
const tr = tramosDeFechas('2026-10-30', '2027-02-27', 30)
check('120 días en tramos de 30: son 4', tr.length === 4, JSON.stringify(tr))
check('el primero empieza en el desde y el último termina en el hasta', tr[0][0] === '2026-10-30' && tr[3][1] === '2027-02-27')
check('cada tramo termina el día en que empieza el siguiente (ningún día queda sin mirar)', tr.every((t, i) => i === 0 || tr[i - 1][1] === t[0]))
check('ningún tramo pasa de 30 días', tr.every(([a, b]) => (Date.parse(b) - Date.parse(a)) / 86_400_000 <= 30))
check('un rango de un solo día es un tramo', JSON.stringify(tramosDeFechas('2026-12-01', '2026-12-01', 30)) === '[["2026-12-01","2026-12-01"]]')
check('31 días son dos tramos', tramosDeFechas('2026-12-01', '2027-01-01', 30).length === 2)
check('cruza el cambio de año sin saltearse días', JSON.stringify(tramosDeFechas('2026-12-20', '2027-01-10', 15)) === '[["2026-12-20","2027-01-04"],["2027-01-04","2027-01-10"]]')

// ================================================================ factura toda exenta: el renglón lleva precio
const { facturaCompra } = await import('../functions/lib/xubio-armado.ts')
const refP = { ID: 501, id: 501, nombre: 'Proveedor', codigo: '' }
const refQ = { ID: 77, id: 77, nombre: 'Gastos', codigo: 'GG' }
const baseF = { id: 'fx', tipo: 'Factura B', letra: 'B', punto_venta: 5, numero: 1912, fecha: '2026-12-30', vencimiento: null, cotizacion: 1, iva: 0, percepciones_json: [] }
const exenta = facturaCompra({ ...baseF, neto: 0, exento: 151232.88, total: 153879.46 }, refP, refQ).transaccionProductoItems[0]
check('factura toda exenta: el precio del renglón es el importe exento (Xubio rechaza precio 0)', exenta.precio === 151232.88 && exenta.importe === 0 && exenta.montoExento === 151232.88, JSON.stringify(exenta))
const gravada = facturaCompra({ ...baseF, neto: 1000, exento: 50, iva: 210, total: 1260 }, refP, refQ).transaccionProductoItems[0]
check('factura gravada: el precio sigue siendo el neto', gravada.precio === 1000 && gravada.importe === 1000 && gravada.total === 1210 && gravada.montoExento === 50)

// ================================================================ fecha contable (0073): solo cambia la fecha fiscal, como el Apps Script
const sinContable = facturaCompra({ ...baseF, fecha_contable: null, vencimiento: '2027-01-15', neto: 1000, exento: 0, iva: 210, total: 1210 }, refP, refQ)
check('sin fecha contable: fiscal, fecha y comprobante son la del papel', sinContable.fechaFiscal === '2026-12-30' && sinContable.fecha === '2026-12-30' && sinContable.fechaComprobante === '2026-12-30' && sinContable.fechaVto === '2027-01-15')
const conContable = facturaCompra({ ...baseF, fecha_contable: '2027-01-05', vencimiento: '2027-01-15', neto: 1000, exento: 0, iva: 210, total: 1210 }, refP, refQ)
check('con fecha contable: va en fechaFiscal y no cambia fecha, fechaComprobante ni vencimiento', conContable.fechaFiscal === '2027-01-05' && conContable.fecha === '2026-12-30' && conContable.fechaComprobante === '2026-12-30' && conContable.fechaVto === '2027-01-15', JSON.stringify(conContable))
check('el vencimiento nunca es anterior a la fecha que se manda', facturaCompra({ ...baseF, vencimiento: '2026-12-01', neto: 1000, exento: 0, total: 1000 }, refP, refQ).fechaVto === '2026-12-30')

// ================================================================ qué error es pasajero
check('pasajero: Xubio no respondió a tiempo', esPasajero(new ErrorHttp(504, 'Xubio no respondió en 8 s (GET comprobanteCompraBean)')))
check('pasajero: no se pudo conectar', esPasajero(new ErrorHttp(502, 'No se pudo conectar con Xubio (token): fetch failed')))
check('pasajero: Xubio no entrega el token por un error suyo (503)', esPasajero(new ErrorHttp(502, 'Xubio no entregó token (503)')))
check('pasajero: Xubio devolvió 503 o 429',esPasajero(new ErrorHttp(502, 'Xubio GET ProveedorBean → 503')) && esPasajero(new ErrorHttp(502, 'Xubio GET comprobanteCompraBean → 429')))
check('no es pasajero: credenciales rechazadas, 400 de Xubio u otro error', !esPasajero(new ErrorHttp(502, 'Xubio no entregó token (401)')) && !esPasajero(new ErrorHttp(502, 'Xubio GET comprobanteCompraBean → 400')) && !esPasajero(new Error('otro')))

// ================================================================ la subida entera contra el simulador
const NRO = 'A-00004-02308567'
const FACTURA: Fila = {
  id: 'f1', estado: 'PARA_PAGAR', estado_xubio: 'PENDIENTE', xubio_id: null, xubio_error: null, xubio_envio_en: null, tipo: 'Factura A', letra: 'A', punto_venta: 4, numero: 2308567,
  fecha: '2026-12-29', vencimiento: '2027-01-04', cotizacion: 1, neto: 1000, iva: 210, exento: 0, total: 1210, percepciones_json: [], proveedor_id: 'p1', cuenta_contable: 'Seguros',
  codigo_producto: null, cuenta_origen_extracto_id: null, proveedores: { nombre: 'Aseguradora Ejemplo S.A.', cuit: '30700000001' },
  empresas: { id: 'beratung', nombre: 'Beratung S.A.', erp: 'XUBIO', organizacion_id: ORG_PRUEBA },
}
type Lista = (desde: string, hasta: string, vez: number, p: Pedido, corte: AbortSignal | undefined) => Response | Promise<Response>
function mundo(lista: Lista, factura: Fila = {}): Mundo {
  const veces = new Map<string, number>()
  return simular({
    tablas: { facturas: [{ ...FACTURA, ...factura }], proveedores_empresa: [], conexiones_erp: [], auditoria: [], xubio_log: [] },
    rpc: {
      reservar_factura_xubio: (x, m) => {
        const f = m.tablas.facturas.find((r) => r.id === x.p_id)!
        if (f.xubio_envio_en || !['PENDIENTE', 'ERROR'].includes(String(f.estado_xubio))) return false
        f.xubio_envio_en = new Date().toISOString()
        return true
      },
      resultado_factura_xubio: (x, m) => {
        const f = m.tablas.facturas.find((r) => r.id === x.p_id)!
        const subida = x.p_estado === 'SUBIDA'
        Object.assign(f, { estado_xubio: x.p_estado, xubio_id: x.p_xubio_id || f.xubio_id, xubio_error: subida ? null : x.p_error, xubio_envio_en: x.p_liberar || subida ? null : f.xubio_envio_en })
        m.tablas.auditoria.push({ accion: subida ? 'XUBIO_FACTURA' : 'XUBIO_FACTURA_ERROR', entidad: 'FACTURA', entidad_id: String(x.p_id), detalle: subida ? `Subida a Xubio, id ${x.p_xubio_id}` : x.p_error, fecha: new Date().toISOString() })
      },
    },
    xubio: (p, corte) => {
      if (p.ruta.endsWith('/TokenEndpoint')) return json({ access_token: 't', token_type: 'Bearer' })
      if (p.metodo === 'POST' && p.ruta.endsWith('/comprobanteCompraBean')) return json({ transaccionid: 777 })
      if (p.ruta.endsWith('/ProveedorBean')) return json([{ ID: 501, nombre: 'Aseguradora Ejemplo S.A.', CUIT: '30-70000000-1' }])
      if (p.ruta.endsWith('/ProductoCompraBean')) return json([{ productoid: 77, nombre: 'Seguros', codigo: 'SEGUROS' }])
      if (p.metodo === 'GET' && p.ruta.endsWith('/comprobanteCompraBean')) {
        const q = new URL(p.url).searchParams
        const [desde, hasta] = [q.get('fechaDesde') ?? '', q.get('fechaHasta') ?? '']
        const vez = (veces.get(`${desde}|${hasta}`) ?? 0) + 1
        veces.set(`${desde}|${hasta}`, vez)
        return lista(desde, hasta, vez, p, corte)
      }
      return json({ error: 'La prueba no esperaba este pedido a Xubio' }, 500)
    },
  })
}
const factura = (m: Mundo) => m.tablas.facturas[0]
const listados = (m: Mundo) => m.pedidos.filter((p) => p.url.includes('xubio.com') && p.metodo === 'GET' && p.ruta.endsWith('/comprobanteCompraBean'))
const envios = (m: Mundo) => m.pedidos.filter((p) => p.url.includes('xubio.com') && p.metodo === 'POST' && p.ruta.endsWith('/comprobanteCompraBean'))
const dias = (p: Pedido) => {
  const q = new URL(p.url).searchParams
  return (Date.parse(q.get('fechaHasta')!) - Date.parse(q.get('fechaDesde')!)) / 86_400_000
}
const subir = (opciones: { real?: boolean; limite?: number } = {}) => subirFacturaAXubio(supabaseAdmin(), 'f1', 'Santi', opciones)

// ---- 1) Xubio contesta: se sube, y el control de duplicados nunca pide los 120 días juntos
let m = mundo(() => json([]))
let r = await subir()
check('Xubio contesta: la factura se sube y guarda su id', r.estado === 'SUBIDA' && r.xubioId === '777' && factura(m).estado_xubio === 'SUBIDA' && factura(m).xubio_id === '777', r.detalle)
check('se manda una sola vez', envios(m).length === 1)
check('el control de duplicados pide 4 tramos y ninguno pasa de 30 días', listados(m).length === 4 && listados(m).every((p) => dias(p) <= 30), listados(m).map(dias).join())
check('entre todos cubren desde 60 días antes hasta 60 días después de la factura', listados(m).some((p) => p.url.includes('fechaDesde=2026-10-30')) && listados(m).some((p) => p.url.includes('fechaHasta=2027-02-27')))

// ---- 2) Un tramo no contesta la primera vez y sí la segunda: se sube igual, sin error a la vista
m = mundo((desde, _h, vez, p, corte) => (desde === '2026-10-30' && vez === 1 ? noResponde(p, corte) : json([])))
r = await subir()
check('un tramo tarda la primera vez: se vuelve a pedir y la factura se sube', r.estado === 'SUBIDA' && factura(m).estado_xubio === 'SUBIDA' && factura(m).xubio_error === null, r.detalle)
check('ese tramo se pidió dos veces y los demás una', listados(m).length === 5 && envios(m).length === 1)

// ---- 3) Ya está en Xubio (aparece en el último tramo): se vincula y no se vuelve a crear
m = mundo((_d, hasta) => json(hasta === '2027-02-27' ? [{ transaccionid: 4242, numeroDocumento: NRO, proveedor: { ID: 501 } }] : []))
r = await subir()
check('ya estaba en Xubio: toma su id y no manda nada', r.estado === 'SUBIDA' && r.xubioId === '4242' && factura(m).xubio_id === '4242' && envios(m).length === 0, r.detalle)

// ---- 3b) Con fecha contable, el control de duplicados cubre las dos fechas y la factura sale con la fiscal
m = mundo(() => json([]), { fecha_contable: '2027-03-15' })
r = await subir()
check('con fecha contable: cubre desde 60 días antes de la factura hasta 60 días después de la fecha contable', r.estado === 'SUBIDA' && listados(m).some((p) => p.url.includes('fechaDesde=2026-10-30')) && listados(m).some((p) => p.url.includes('fechaHasta=2027-05-14')), listados(m).map((p) => p.url.split('?')[1]).join(' '))
const enviado = m.tablas.xubio_log[0]?.request as { payload: { fechaFiscal: string; fecha: string } } | undefined
check('…y lo enviado lleva la fecha contable como fiscal y la del comprobante como fecha', enviado?.payload.fechaFiscal === '2027-03-15' && enviado?.payload.fecha === '2026-12-29', JSON.stringify(enviado?.payload))

// ---- 3c) Factura corregida de 123 a 1234 que en Xubio quedó como 123: se vincula y no se crea otra
const corregida: Fila = { numero: 1234, numeros_anteriores: [{ letra: 'A', punto_venta: 4, numero: 123 }] }
const enXubio = (nro: string, id: number) => ({ transaccionid: id, numeroDocumento: nro, proveedor: { ID: 501 } })
m = mundo((_d, hasta) => json(hasta === '2027-02-27' ? [enXubio('A-00004-00000123', 6161)] : []), corregida)
r = await subir()
check('corregida: la encuentra con el número anterior, la vincula y no manda nada', r.estado === 'SUBIDA' && r.xubioId === '6161' && factura(m).xubio_id === '6161' && envios(m).length === 0, r.detalle)
check('…y el detalle lo dice', r.detalle === 'Ya estaba en Xubio con el número anterior A-00004-00000123 (id 6161); se vinculó sin volver a subirla', r.detalle)
m = mundo((_d, hasta) => json(hasta === '2027-02-27' ? [enXubio('A-00004-00000123', 6161)] : []), corregida)
m.tablas.facturas.push({ id: 'f2', empresa_id: 'beratung', xubio_id: '6161', numero: 123 })
r = await subir()
check('el número anterior era el de OTRA factura que ya está vinculada en la app: no se le vincula a esta; se sube', r.estado === 'SUBIDA' && r.xubioId === '777' && factura(m).xubio_id === '777' && envios(m).length === 1, r.detalle)
m = mundo((_d, hasta) => json(hasta === '2027-02-27' ? [enXubio('A-00004-00000123', 6161), enXubio('A-00004-00001234', 7171)] : []), corregida)
r = await subir()
check('si está con el número actual, vale ese', r.xubioId === '7171' && !/número anterior/.test(r.detalle), r.detalle)
m = mundo((_d, hasta) => json(hasta === '2027-02-27' ? [enXubio('A-00004-00000123', 6161)] : []), { numero: 1234, numeros_anteriores: [] })
r = await subir()
check('sin números anteriores: todo como antes (se sube)', r.estado === 'SUBIDA' && r.xubioId === '777' && envios(m).length === 1, r.detalle)

// ---- 4) Lista muy larga: el tramo se vuelve a pedir en mitades y el duplicado que la lista larga no traía aparece
const relleno = Array.from({ length: 200 }, (_x, i) => ({ transaccionid: 9000 + i, numeroDocumento: `A-00001-${String(i).padStart(8, '0')}`, proveedor: { ID: 1 } }))
m = mundo((desde, hasta) => {
  const largo = (Date.parse(hasta) - Date.parse(desde)) / 86_400_000 > 15
  if (largo) return json(relleno) // como si Xubio cortara la lista: el comprobante buscado no viene
  return json(desde <= '2026-12-29' && hasta >= '2026-12-29' ? [{ transaccionid: 5151, numeroDocumento: NRO, proveedor: { ID: 501 } }] : [])
})
r = await subir()
check('lista de 200 o más: se parte el tramo y se encuentra el duplicado', r.estado === 'SUBIDA' && r.xubioId === '5151' && envios(m).length === 0, r.detalle)
check('se pidieron las mitades (más pedidos que los 4 tramos)', listados(m).length > 4, String(listados(m).length))

// ---- 5) Un tramo no contesta nunca: no se manda nada y la factura sigue en la cola, hasta el tercer intento
m = mundo((desde, _h, _v, p, corte) => (desde === '2026-11-29' ? noResponde(p, corte) : json([])))
r = await subir()
check('Xubio no contesta: no se manda nada a Xubio', envios(m).length === 0)
check('la factura sigue PENDIENTE (el subidor la reintenta sola), con el motivo a la vista', factura(m).estado_xubio === 'PENDIENTE' && /No se pudo verificar duplicados.*Se reintenta sola/.test(String(factura(m).xubio_error)) && factura(m).xubio_envio_en === null, String(factura(m).xubio_error))
check('a quien tocó el botón se le avisa que se reintenta sola', r.estado === 'ERROR' && /Se reintenta sola/.test(r.detalle), r.detalle)
r = await subir()
check('segundo intento sin respuesta: sigue en la cola', factura(m).estado_xubio === 'PENDIENTE' && m.tablas.auditoria.length === 2)
r = await subir()
check(`tercer intento sin respuesta: queda en Error para que alguien la mire (no traba a las de atrás)`, INTENTOS_SOLA === 3 && factura(m).estado_xubio === 'ERROR' && /Ya se intentó 3 veces sola/.test(String(factura(m).xubio_error)) && envios(m).length === 0, String(factura(m).xubio_error))

// ---- 6) Los intentos de hace más de un día no cuentan
m = mundo((desde, _h, _v, p, corte) => (desde === '2026-11-29' ? noResponde(p, corte) : json([])))
const viejo = new Date(Date.now() - 3 * 86_400_000).toISOString()
m.tablas.auditoria.push({ accion: 'XUBIO_FACTURA_ERROR', entidad_id: 'f1', detalle: 'x. Se reintenta sola en unos minutos', fecha: viejo }, { accion: 'XUBIO_FACTURA_ERROR', entidad_id: 'f1', detalle: 'x. Se reintenta sola en unos minutos', fecha: viejo })
await subir()
check('intentos de hace tres días no cuentan: vuelve a la cola', factura(m).estado_xubio === 'PENDIENTE')

// ---- 7) Xubio rechaza la consulta (no es pasajero): Error directo, como antes
m = mundo(() => json({ error: 'invalid' }, 400))
r = await subir()
check('Xubio rechaza la consulta: queda en Error (no se reintenta sola algo que no va a pasar)', factura(m).estado_xubio === 'ERROR' && !/Se reintenta sola/.test(String(factura(m).xubio_error)) && envios(m).length === 0, String(factura(m).xubio_error))

// ---- 8) Sin respuesta al pedir el token: también vuelve a la cola
m = mundo(() => json([]))
const xubioAnterior = m.xubio
m.xubio = (p, corte) => (p.ruta.endsWith('/TokenEndpoint') ? noResponde(p, corte) : xubioAnterior(p, corte))
r = await subir()
check('Xubio no entrega el token a tiempo: sigue PENDIENTE y nada enviado', factura(m).estado_xubio === 'PENDIENTE' && /No se pudo consultar Xubio.*Se reintenta sola/.test(String(factura(m).xubio_error)) && envios(m).length === 0, String(factura(m).xubio_error))

// ---- 9) Comprobantes del extracto (los maneja Bancos) y modo prueba: sin cambios
m = mundo((desde, _h, _v, p, corte) => (desde === '2026-11-29' ? noResponde(p, corte) : json([])))
await subir({ real: true })
check('envío pedido por Bancos sin respuesta: queda en Error, como antes', factura(m).estado_xubio === 'ERROR' && !/Se reintenta sola/.test(String(factura(m).xubio_error)))
process.env.XUBIO_FACTURAS_ENVIO_REAL = 'false'
m = mundo((desde, _h, _v, p, corte) => (desde === '2026-11-29' ? noResponde(p, corte) : json([])))
await subir()
check('modo prueba sin respuesta: queda en Error, como antes (no hay subidor que la reintente)', factura(m).estado_xubio === 'ERROR')
m = mundo(() => json([]))
r = await subir()
check('modo prueba con respuesta: no manda nada y avisa que Xubio la aceptaría', r.estado === 'EN_SECO' && envios(m).length === 0 && factura(m).estado_xubio === 'PENDIENTE', r.detalle)
process.env.XUBIO_FACTURAS_ENVIO_REAL = 'true'

// ---- 10) Subidor programado sin tiempo: no empieza un envío que Netlify cortaría a medias
m = mundo(() => json([]))
r = await subir({ limite: Date.now() + 20 })
check('sin tiempo en la vuelta: no reserva ni manda, y la factura queda como estaba', envios(m).length === 0 && factura(m).estado_xubio === 'PENDIENTE' && factura(m).xubio_envio_en === null && factura(m).xubio_error === null && m.tablas.auditoria.length === 0, r.detalle)
r = await subir({ limite: Date.now() + 28_500 })
check('con tiempo: se sube', r.estado === 'SUBIDA' && envios(m).length === 1, r.detalle)
m = mundo((desde, _h, _v, p, corte) => (desde === '2026-11-29' ? noResponde(p, corte) : json([])))
r = await subir({ limite: Date.now() + 1_300 })
check('con hora de corte y Xubio sin contestar: el intento se anota y se cuenta (no queda reintentando sin que se vea)', factura(m).estado_xubio === 'PENDIENTE' && /Se reintenta sola/.test(String(factura(m).xubio_error)) && m.tablas.auditoria.length === 1, r.detalle)

// ---- 11) Factura con un envío anterior sin confirmar (reservada): ningún error le saca la reserva ni la devuelve a la cola
const RESERVADA = { estado_xubio: 'ERROR', xubio_envio_en: '2026-12-30T12:00:00Z', xubio_error: 'Xubio no respondió en 8 s (POST comprobanteCompraBean): verificar en Xubio si la creó antes de reintentar' }
m = mundo((desde, _h, _v, p, corte) => (desde === '2026-11-29' ? noResponde(p, corte) : json([])), RESERVADA)
r = await subir()
check('reservada y Xubio no contesta: NO vuelve a la cola y sigue reservada', factura(m).estado_xubio === 'ERROR' && factura(m).xubio_envio_en === RESERVADA.xubio_envio_en && envios(m).length === 0, String(factura(m).xubio_error))
check('y el aviso de verificar en Xubio sigue a la vista', /envío anterior sin confirmar: verificar en Xubio/.test(String(factura(m).xubio_error)), String(factura(m).xubio_error))
m = mundo((_d, hasta) => json(hasta === '2026-12-29' ? [{ transaccionid: 6060, numeroDocumento: NRO, proveedor: { ID: 501 } }] : []), RESERVADA)
r = await subir()
check('reservada y Xubio sí la tiene: se vincula con su id y queda resuelta', r.estado === 'SUBIDA' && factura(m).xubio_id === '6060' && factura(m).xubio_envio_en === null && envios(m).length === 0, r.detalle)
m = mundo(() => json([]), RESERVADA)
let rechazo = ''
try {
  await subir()
} catch (e) {
  rechazo = e instanceof Error ? e.message : String(e)
}
check('reservada y Xubio no la tiene: no se reenvía sola (alguien tiene que mirar)', /sin confirmar/.test(rechazo) && envios(m).length === 0 && factura(m).xubio_envio_en === RESERVADA.xubio_envio_en, rechazo)

// ---- 12) Mientras esta vuelta esperaba a Xubio, otra la subió: no se le pisa el estado
m = mundo((desde, _h, _v, p, corte) => {
  if (desde !== '2026-11-29') return json([])
  Object.assign(m.tablas.facturas[0], { estado_xubio: 'SUBIDA', xubio_id: '8080' })
  return noResponde(p, corte)
})
r = await subir()
check('otra vuelta la subió mientras tanto: sigue SUBIDA con su id', factura(m).estado_xubio === 'SUBIDA' && factura(m).xubio_id === '8080' && r.estado === 'SUBIDA' && m.tablas.auditoria.length === 0, r.detalle)

// ---- 13) Si no se puede contar cuántas veces se intentó, queda en Error (no se reintenta para siempre)
m = mundo((desde, _h, _v, p, corte) => (desde === '2026-11-29' ? noResponde(p, corte) : json([])))
const fetchDelMundo = globalThis.fetch
globalThis.fetch = (async (entrada: string | URL | Request, opciones?: RequestInit) => {
  const req = new Request(entrada, opciones)
  if (req.method === 'GET' && new URL(req.url).pathname === '/rest/v1/auditoria') return json({ message: 'falla de prueba' }, 500)
  return fetchDelMundo(entrada, opciones)
}) as typeof fetch
r = await subir()
check('no se pudo leer la auditoría: queda en Error', factura(m).estado_xubio === 'ERROR' && envios(m).length === 0, String(factura(m).xubio_error))

cerrar()

// Subida de facturas aprobadas a Xubio (lo que hoy hace subirUnaFilaAXubio_ en el Apps Script).
// XUBIO_FACTURAS_ENVIO_REAL=false (default): prueba en seco, verifica proveedor y producto en Xubio y
// guarda en xubio_log lo que se enviaría. true: la crea en Xubio y guarda su id (para imputar pagos).

import type { SupabaseClient } from '@supabase/supabase-js'
import { env, ErrorHttp } from './comun'
import * as xubio from './xubio'
import { armarPercepciones, buscarProveedor, elegirProducto, esExtractoBancario, facturaCompra, facturaYaExiste, idCreado, mensajeProveedorAmbiguo, numeroDocumento, tipoComprobante, type CatalogoIibb, type Ref } from './xubio-armado'

export type ResultadoXubioFactura = { estado: 'SUBIDA' | 'EN_SECO' | 'ERROR' | 'NO_APLICA'; xubioId?: string; detalle: string; advertencias?: string[] }

const masDias = (iso: string, n: number) => {
  const d = new Date(iso + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Producto de compra del comprobante "Extracto Bancario" cuando la factura no trae código (el neto va a gastos bancarios). */
export const PRODUCTO_GASTOS_BANCARIOS = 'GASTOS_BANCARIOS'

/** Cuántas veces se intenta sola una factura a la que Xubio no le contestó, antes de dejarla en Error para que alguien la mire. */
export const INTENTOS_SOLA = 3
const MARCA_REINTENTO = 'Se reintenta sola en unos minutos'

/** Xubio no contestó a tiempo, no se pudo conectar o devolvió un error suyo (5xx, 429): es de Xubio y pasa solo, no es de la factura. */
export const esPasajero = (e: unknown) => e instanceof ErrorHttp && (e.status === 504 || /^No se pudo conectar con Xubio|→ (5\d\d|429)$|no entregó token \((5\d\d|429)\)$/.test(e.message))

/**
 * opciones.real: lo decide quien llama (los envíos bancarios usan XUBIO_BANCOS_ENVIO_REAL). Si no, XUBIO_FACTURAS_ENVIO_REAL.
 * opciones.limite: hora (ms) en que Netlify corta la función que llama; cerca de esa hora no se empieza un envío.
 */
export async function subirFacturaAXubio(db: SupabaseClient, facturaId: string, usuario: string, opciones: { real?: boolean; limite?: number } = {}): Promise<ResultadoXubioFactura> {
  const { data: f, error } = await db.from('facturas').select('*, proveedores(nombre, cuit), empresas(id, nombre, erp, organizacion_id)').eq('id', facturaId).single()
  if (error || !f) throw new ErrorHttp(404, 'Factura inexistente')
  if (f.empresas.erp !== 'XUBIO') return { estado: 'NO_APLICA', detalle: `${f.empresas.nombre} no usa Xubio: va al sector Ralpharma` }
  if (f.estado_xubio === 'SUBIDA') return { estado: 'SUBIDA', xubioId: f.xubio_id, detalle: 'Ya estaba en Xubio' }
  if (!['PARA_PAGAR', 'PAGADA_PARCIAL', 'PAGADA'].includes(f.estado)) throw new ErrorHttp(409, 'Solo se suben a Xubio facturas aprobadas')

  const real = opciones.real ?? env('XUBIO_FACTURAS_ENVIO_REAL', false) === 'true'
  // La factura ya venía reservada: quedó un envío anterior sin confirmar (no se sabe si Xubio la creó). Se la deja seguir hasta el
  // control de duplicados, que la vincula si Xubio la tiene; pero ningún error de esta vuelta le saca la reserva ni la devuelve
  // a la cola: si no, se reenviaría sin que nadie haya mirado en Xubio.
  const reservadaAntes = !!f.xubio_envio_en
  const SIN_CONFIRMAR = 'Sigue con un envío anterior sin confirmar: verificar en Xubio si la creó'
  const fallo = async (motivoBase: string, liberar = !reservadaAntes): Promise<ResultadoXubioFactura> => {
    const motivo = reservadaAntes ? `${motivoBase} · ${SIN_CONFIRMAR}` : motivoBase
    const { error: eR } = await db.rpc('resultado_factura_xubio', { p_id: f.id, p_estado: 'ERROR', p_xubio_id: null, p_error: motivo, p_usuario: usuario, p_liberar: liberar && !reservadaAntes })
    return { estado: 'ERROR', detalle: eR ? `${motivo} (además no se pudo anotar el error en la factura: ${eR.message})` : motivo }
  }
  /** No se toca la factura: no hubo tiempo de intentarlo en esta vuelta del subidor programado. */
  const SIN_TIEMPO: ResultadoXubioFactura = { estado: 'ERROR', detalle: 'Sin tiempo en esta vuelta: sigue pendiente y se sube en la próxima' }
  // Xubio no contestó mientras solo se leía (token, catálogos, control de duplicados): no se creó nada. La factura sigue
  // en la cola (PENDIENTE, con el motivo a la vista) y el subidor programado la reintenta sola, como el Apps Script
  // ("se reintenta en la próxima vuelta"). Al tercer intento queda en Error: una que nunca pasa trabaría a las de atrás.
  // Los comprobantes del extracto (opciones.real) siguen como antes: los maneja Bancos.
  const sinRespuesta = async (motivo: string): Promise<ResultadoXubioFactura> => {
    if (!real || opciones.real !== undefined || reservadaAntes) return fallo(motivo)
    // Si no se puede contar cuántas veces se intentó, queda en Error: sin la cuenta podría reintentarse para siempre.
    const { data: previos, error: eP } = await db.from('auditoria').select('detalle').eq('accion', 'XUBIO_FACTURA_ERROR').eq('entidad_id', String(f.id)).gte('fecha', new Date(Date.now() - 86_400_000).toISOString())
    if (eP) return fallo(motivo)
    const yaIntentados = ((previos as { detalle?: string | null }[] | null) ?? []).filter((a) => String(a.detalle ?? '').includes(MARCA_REINTENTO)).length
    if (yaIntentados >= INTENTOS_SOLA - 1) return fallo(`${motivo}. Ya se intentó ${INTENTOS_SOLA} veces sola: reintentar con el botón`)
    // Mientras esta vuelta leía, otra pudo haberla subido o estar enviándola (el botón y el subidor a la vez): no se le pisa el estado.
    const { data: ahora } = await db.from('facturas').select('estado_xubio, xubio_id, xubio_envio_en').eq('id', f.id).maybeSingle()
    if (ahora?.estado_xubio === 'SUBIDA') return { estado: 'SUBIDA', xubioId: ahora.xubio_id ?? undefined, detalle: 'Ya estaba en Xubio' }
    if (ahora?.xubio_envio_en) return { estado: 'ERROR', detalle: 'Hay otro envío de esta factura en curso: no se tocó' }
    const detalle = `${motivo}. ${MARCA_REINTENTO}`
    const { error: eR } = await db.rpc('resultado_factura_xubio', { p_id: f.id, p_estado: 'PENDIENTE', p_xubio_id: null, p_error: detalle, p_usuario: usuario, p_liberar: false })
    return { estado: 'ERROR', detalle: eR ? `${motivo} (además no se pudo anotar en la factura: ${eR.message})` : detalle }
  }

  // Lo que Xubio no puede recibir se frena acá con un error visible en la factura: si quedara PENDIENTE, la tarea programada
  // la reintentaría cada 10 minutos sin que nadie lo vea y trabaría a las que vienen detrás.
  if (!f.proveedores) return fallo('La factura no tiene proveedor: corregirla antes de subirla a Xubio')
  if (tipoComprobante(String(f.tipo ?? '')) === 0) return fallo(`Xubio no tiene un tipo de comprobante para "${f.tipo ?? ''}": corregir el tipo de la factura o cargarla a mano en Xubio`)

  let creds: xubio.Credenciales | null
  try {
    creds = await xubio.credencialesDe(db, f.empresas.id)
  } catch (e) {
    return fallo(e instanceof Error ? e.message : String(e))
  }
  if (!creds) {
    if (real) return fallo(`Faltan las credenciales de Xubio de ${f.empresas.nombre} (ni en la base ni en XUBIO_CREDS_JSON)`)
    return { estado: 'EN_SECO', detalle: `Sin credenciales de Xubio para ${f.empresas.nombre}: no se pudo verificar proveedor ni producto` }
  }

  let t: xubio.Token
  let proveedores: Record<string, unknown>[]
  let productos: Record<string, unknown>[]
  try {
    t = await xubio.token(creds)
    ;[proveedores, productos] = await Promise.all([xubio.listarProveedores(t), xubio.listarProductosCompra(t)])
  } catch (e) {
    return (esPasajero(e) ? sinRespuesta : fallo)(`No se pudo consultar Xubio: ${e instanceof Error ? e.message : e}`)
  }

  // D18: CUIT → nombre "como está en Xubio" de la empresa → nombre exacto → mismas palabras. Con más de un candidato no se elige.
  let nombreXubio: string | null
  try {
    nombreXubio = await xubio.nombreEnXubio(db, f.proveedor_id, f.empresas.id)
  } catch (e) {
    return fallo(e instanceof Error ? e.message : String(e))
  }
  const busqueda = buscarProveedor(proveedores, f.proveedores.cuit, f.proveedores.nombre, nombreXubio)
  if (!busqueda.ref && busqueda.candidatos.length) return fallo(mensajeProveedorAmbiguo(f.proveedores.nombre, busqueda.candidatos))
  const proveedor: Ref | null = busqueda.ref
  if (!proveedor) return fallo(`El proveedor ${f.proveedores.nombre} (CUIT ${f.proveedores.cuit}) no está dado de alta en el Xubio de ${f.empresas.nombre}`)
  const codigoProducto: string | null = f.codigo_producto ?? (f.cuenta_origen_extracto_id ? PRODUCTO_GASTOS_BANCARIOS : null)
  const producto = elegirProducto(productos, codigoProducto, f.cuenta_contable)
  if (!producto)
    return fallo(`No hay producto de compra en Xubio para la cuenta "${f.cuenta_contable ?? ''}"${codigoProducto ? ` ni con el código ${codigoProducto}` : ''}. Crear el producto en Xubio o cargar el código en la memoria del proveedor.`)

  // Extracto Bancario: Xubio pide la cuenta bancaria (la contable de la cuenta del banco, buscada en el plan de
  // cuentas como los asientos). Si no está, error claro: no se manda vacía.
  let cuentaBancaria: Ref | null = null
  if (f.cuenta_origen_extracto_id && esExtractoBancario(f.tipo)) {
    const { data: co } = await db.from('cuentas_origen').select('id, nombre, cuenta_contable_id').eq('id', f.cuenta_origen_extracto_id).maybeSingle()
    if (!co) return fallo('El comprobante del extracto apunta a una cuenta bancaria que no existe')
    if (!co.cuenta_contable_id) return fallo(`La cuenta ${co.nombre} no tiene su cuenta contable de Xubio: cargarla en Cuentas antes de subir el comprobante`)
    const { data: cc } = await db.from('cuentas_contables').select('nombre').eq('id', co.cuenta_contable_id).maybeSingle()
    if (!cc?.nombre) return fallo(`La cuenta contable de ${co.nombre} no existe`)
    let plan: xubio.RefXubio[]
    try {
      plan = await xubio.cuentas(t)
    } catch (e) {
      return fallo(`No se pudo leer el plan de cuentas de Xubio: ${e instanceof Error ? e.message : e}`)
    }
    cuentaBancaria = xubio.buscarCuenta(plan, String(cc.nombre))
    if (!cuentaBancaria || !(cuentaBancaria.ID > 0)) return fallo(`No encuentro en el plan de cuentas de Xubio la cuenta bancaria "${cc.nombre}" (${co.nombre}): el comprobante necesita la cuenta del banco`)
  }

  // Percepciones (B9): el código de Xubio sale del catálogo percepciones_iibb de la organización, según la provincia.
  let catalogoIibb: CatalogoIibb = []
  if (armarPercepciones(f.percepciones_json).items.some((p) => p.percepcionImpuesto.codigo === 'OTRO')) {
    const org = f.empresas.organizacion_id
    if (!org) return fallo('La empresa de la factura no tiene organización: no se puede leer el catálogo de percepciones de IIBB')
    const { data: cat, error: eCat } = await db.from('percepciones_iibb').select('codigo, jurisdiccion').eq('organizacion_id', org)
    if (eCat) return fallo(`No se pudo leer el catálogo de percepciones de IIBB: ${eCat.message}`)
    catalogoIibb = (cat ?? []) as CatalogoIibb
  }
  const advertencias = armarPercepciones(f.percepciones_json, catalogoIibb).advertencias
  const avisos = advertencias.length ? ` · Avisos: ${advertencias.join(' ')}` : ''
  let payload: ReturnType<typeof facturaCompra>
  let nroDoc: string
  try {
    payload = facturaCompra(f, proveedor, producto, cuentaBancaria, catalogoIibb)
    nroDoc = numeroDocumento(f.letra, f.punto_venta, f.numero)
  } catch (e) {
    return fallo(`No se pudo armar el comprobante para Xubio: ${e instanceof Error ? e.message : e}`)
  }

  // Duplicado: si ya está en Xubio (subida por el Apps Script o a mano), se toma su id y no se vuelve a crear.
  // Los 120 días se piden por tramos: en un solo pedido Xubio no llega a contestar a tiempo en las empresas con mucho movimiento.
  // Con hora de corte (subidor programado), el control usa el tiempo que queda dejando lugar para el envío: así termina
  // antes del corte y un intento sin respuesta se anota y se cuenta. Si no queda ni para un pedido, no se intenta en esta vuelta.
  let presupuesto: number | undefined
  if (opciones.limite) {
    presupuesto = opciones.limite - Date.now() - xubio.topeXubioMs() - 1_000
    if (presupuesto < xubio.topeXubioMs()) return SIN_TIEMPO
  }
  let existentes: Record<string, unknown>[]
  // Con fecha contable (0073) el rango cubre las dos fechas.
  const [primera, ultima] = [f.fecha, f.fecha_contable || f.fecha].sort()
  try {
    existentes = await xubio.listarFacturasCompraPorTramos(t, masDias(primera, -60), masDias(ultima, 60), { presupuestoMs: presupuesto })
  } catch (e) {
    return (esPasajero(e) ? sinRespuesta : fallo)(`No se pudo verificar duplicados en Xubio: ${e instanceof Error ? e.message : e}`)
  }
  try {
    let yaEsta = facturaYaExiste(existentes, nroDoc, proveedor.ID)
    // (0073) Si se corrigió el número, Xubio puede tenerla con uno anterior (cargada a mano o por el sistema viejo).
    let anterior = ''
    for (const a of (f.numeros_anteriores ?? []) as { letra: string | null; punto_venta: number; numero: number }[]) {
      if (yaEsta) break
      const n = numeroDocumento(a.letra, a.punto_venta, a.numero)
      yaEsta = facturaYaExiste(existentes, n, proveedor.ID)
      if (yaEsta && yaEsta !== 'EXISTENTE') {
        // El número que estaba mal cargado puede ser el de OTRA factura real del proveedor, que ya está en Xubio y en la app:
        // ese comprobante es de la otra; no se le vincula a esta.
        const { data: otra, error: eO } = await db.from('facturas').select('id').eq('empresa_id', f.empresas.id).eq('xubio_id', yaEsta).neq('id', f.id).limit(1)
        if (eO) return fallo(`No se pudo verificar duplicados en Xubio: ${eO.message}`)
        if (otra?.length) {
          yaEsta = null
          continue
        }
      }
      if (yaEsta) anterior = n
    }
    if (yaEsta) {
      if (yaEsta === 'EXISTENTE') return fallo(`La factura ${nroDoc} ya está en Xubio pero no se pudo leer su id: cargarlo a mano`)
      const { error: eV } = await db.rpc('resultado_factura_xubio', { p_id: f.id, p_estado: 'SUBIDA', p_xubio_id: yaEsta, p_error: null, p_usuario: usuario, p_liberar: true })
      if (eV) return fallo(`La factura ${nroDoc} ya está en Xubio (id ${yaEsta}) pero no se pudo vincular: ${eV.message}`)
      const conNumero = anterior ? ` con el número anterior ${anterior}` : ''
      return { estado: 'SUBIDA', xubioId: yaEsta, detalle: `Ya estaba en Xubio${conNumero} (id ${yaEsta}); se vinculó sin volver a subirla` }
    }
  } catch (e) {
    return fallo(`No se pudo verificar duplicados en Xubio: ${e instanceof Error ? e.message : e}`)
  }

  if (!real) {
    await db.from('xubio_log').insert({ empresa_id: f.empresas.id, entidad: 'FACTURA', entidad_id: f.id, en_seco: true, request: { path: 'comprobanteCompraBean', payload }, usuario })
    return { estado: 'EN_SECO', detalle: `Xubio la aceptaría: proveedor ${proveedor.nombre}, producto ${producto.nombre}, ${nroDoc}${avisos}`, ...(advertencias.length ? { advertencias } : {}) }
  }

  // Sin tiempo para esperar la respuesta antes de que Netlify corte la función: no se empieza un envío que podría quedar
  // a medias (reservada y sin saber si Xubio la creó). No se toca la factura: sigue en la cola para la próxima vuelta.
  if (opciones.limite && Date.now() + xubio.topeXubioMs() + 1_000 > opciones.limite) return SIN_TIEMPO

  const { data: reservada } = await db.rpc('reservar_factura_xubio', { p_id: f.id })
  if (!reservada) throw new ErrorHttp(409, 'La factura ya se está subiendo a Xubio o quedó un envío sin confirmar')
  let r: { status: number; body: unknown }
  try {
    r = await xubio.post(t, 'comprobanteCompraBean', payload)
  } catch (e) {
    // Sin respuesta: no se sabe si Xubio la creó. Queda reservada (no se reintenta sola) y se libera a mano.
    const motivo = e instanceof Error ? e.message : String(e)
    await db.from('xubio_log').insert({ empresa_id: f.empresas.id, entidad: 'FACTURA', entidad_id: f.id, en_seco: false, request: { path: 'comprobanteCompraBean', payload }, response: { error: motivo }, usuario })
    return fallo(`${motivo}: verificar en Xubio si la creó antes de reintentar`, false)
  }
  await db.from('xubio_log').insert({ empresa_id: f.empresas.id, entidad: 'FACTURA', entidad_id: f.id, en_seco: false, request: { path: 'comprobanteCompraBean', payload }, response: r.body, http_status: r.status, usuario })
  const cuerpo = typeof r.body === 'string' ? r.body : JSON.stringify(r.body)
  if (r.status >= 400 && r.status < 500) return fallo(`Xubio rechazó la factura (${r.status}): ${cuerpo.slice(0, 250)}`)
  if (r.status < 200 || r.status >= 300) return fallo(`Xubio respondió ${r.status}: verificar en Xubio si la creó antes de reintentar`, false)
  const id = idCreado(r.body)
  if (!id) return fallo('Xubio aceptó pero no devolvió el id: buscarla en Xubio y vincularla a mano', false)
  // Xubio ya la creó: si no se puede guardar el id, la factura queda reservada (no se reenvía) y el mensaje trae el id para vincularla a mano.
  const { error: eS } = await db.rpc('resultado_factura_xubio', { p_id: f.id, p_estado: 'SUBIDA', p_xubio_id: id, p_error: null, p_usuario: usuario, p_liberar: true })
  if (eS) return { estado: 'ERROR', detalle: `Xubio la creó (id ${id}) pero no se pudo guardar en la factura: ${eS.message}. Vincularla a mano con ese id; no reenviar.` }
  return { estado: 'SUBIDA', xubioId: id, detalle: `Subida a Xubio con id ${id}${avisos}`, ...(advertencias.length ? { advertencias } : {}) }
}

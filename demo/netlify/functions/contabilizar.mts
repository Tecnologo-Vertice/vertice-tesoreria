// POST /api/contabilizar  { pagoId, cuentaContable, formaCargaXubio, cuentaOrigen? }
// Guido contabiliza un pago. Arma el comprobante para Xubio, lo registra en xubio_log y:
//   - XUBIO_ENVIO_REAL=false (default): prueba en seco. El pago queda REVISADO con la cuenta y la forma.
//   - XUBIO_ENVIO_REAL=true: lo envía, guarda el id de Xubio y el pago queda CONTABILIZADO.
// Si el envío real se corta sin respuesta, el pago queda reservado (no se sabe si Xubio lo creó) y
// Administración lo resuelve desde la tarjeta: liberar_pago_xubio (migración 0015).
// Una prueba en seco no cambia quién gestiona el pago: si vino de la hoja, la hoja lo sigue actualizando.
// Por eso la cuenta de origen elegida en la tarjeta no se guarda antes de validar ni en una prueba sobre
// un pago de la hoja (ese cambio lo pasaría a "del sistema" sin haber contabilizado nada).

import type { Config } from '@netlify/functions'
import { env, exigirEmpresa, exigirRol, json, leerJson, manejar, supabaseAdmin, usuarioDesde, ErrorHttp } from './lib/comun'
import * as xubio from './lib/xubio'
import { facturasSinIdXubio, itemPagoEnFactura, opMismoImporte, opsCandidatas, pagoYaExiste, textoObservacionPago } from './lib/xubio-armado'

interface Body {
  pagoId: string
  cuentaContable: string
  formaCargaXubio: 'ORDEN_PAGO' | 'SALIDA_FONDOS' | 'ASIENTO_MANUAL'
  /** La que elige Guido en la tarjeta (los pagos copiados de la hoja suelen traer solo el banco). */
  cuentaOrigen?: string
  /** Salida de fondos / asiento: sigue aunque Xubio ya tenga una OP por el mismo importe (CONFIRMAR_DUPLICADO del Apps Script). */
  confirmarDuplicado?: boolean
}

const masDias = (iso: string, n: number) => {
  const d = new Date(iso + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// El texto crudo de la base (PostgREST: tablas, columnas, restricciones) no llega al navegador: queda en el registro del servidor.
// Los mensajes de negocio que levantan las funciones de la base (raise exception → código P0001) sí se muestran.
type ErrorDb = { message: string; code?: string }
const dbLog = (donde: string, e: ErrorDb) => console.error('contabilizar:', donde, e.code ?? '', e.message)
const rpcFalla = (donde: string, e: ErrorDb) => {
  dbLog(donde, e)
  return new ErrorHttp(500, e.code === 'P0001' ? e.message : 'No se pudo guardar el cambio en el pago. Reintentá y, si se repite, avisale a Tecnología con la hora.')
}
/** Texto para meter dentro de un mensaje: el de negocio si la base lo levantó a propósito, si no uno genérico. */
const dbAviso = (donde: string, e: ErrorDb) => {
  dbLog(donde, e)
  return e.code === 'P0001' ? e.message : 'la base no respondió; el detalle quedó en el registro del servidor'
}

export default manejar(async (req) => {
  const u = await usuarioDesde(req)
  exigirRol(u, 'ADMINISTRACION', 'ADMIN')
  const b = await leerJson<Body>(req)
  if (!b.pagoId || !b.cuentaContable || !b.formaCargaXubio) throw new ErrorHttp(400, 'Faltan pagoId, cuentaContable o formaCargaXubio')

  const db = supabaseAdmin()
  const { data: pago, error } = await db.from('pagos').select('*, proveedores(nombre, cuit), empresas(id, nombre, erp)').eq('id', b.pagoId).single()
  if (error) dbLog('pagos.select', error)
  if (error || !pago) throw new ErrorHttp(404, 'Pago inexistente')
  await exigirEmpresa(u, pago.empresas?.id)
  if (!['CARGADO', 'REVISADO'].includes(pago.estado)) throw new ErrorHttp(409, `El pago está en estado ${pago.estado}`)
  // (0049) Un e-cheq marcado para el robot (CARGAR_A_MANO) lo carga el robot: crearlo también por API lo duplicaría.
  if (String(pago.estado_xubio_pago ?? '').toUpperCase() === 'CARGAR_A_MANO')
    throw new ErrorHttp(400, 'Este e-cheq está marcado para que lo cargue el robot en Xubio (CARGAR_A_MANO): no se contabiliza por API para no duplicarlo.')
  // Pagos que vinieron de la planilla ya cargados en Xubio por el Apps Script (SUBIDO o YA_EN_XUBIO, con su id) pero que acá
  // figuran sin contabilizar: mandarlos de nuevo los duplicaría, y la salida de fondos y el asiento no tienen control de duplicado.
  const enXubio = String(pago.estado_xubio_pago ?? '').toUpperCase()
  if (['SUBIDO', 'YA_EN_XUBIO'].includes(enXubio) || (pago.gestion === 'HOJA' && pago.xubio_id))
    throw new ErrorHttp(409, `Este pago ya figura cargado en Xubio${pago.xubio_id ? ` (id ${pago.xubio_id})` : ''}: no se vuelve a enviar para no duplicarlo. Si falta cerrarlo acá, cargale el número de Xubio a mano.`)
  if (pago.empresas.erp !== 'XUBIO') throw new ErrorHttp(422, 'Esta empresa no usa Xubio: confirmá la carga en Ralpharma')
  if (!(Number(pago.importe) > 0)) throw new ErrorHttp(422, 'Falta el importe del pago: la IA no lo leyó del comprobante')

  // Cuenta de origen: la elegida en la tarjeta manda. Acá solo se usa para armar y validar el comprobante;
  // se guarda en el pago recién cuando se contabiliza (o al terminar una prueba sobre un pago del sistema).
  const origenTexto = (b.cuentaOrigen ?? '').trim() || pago.cuenta_origen || ''
  if (!origenTexto) throw new ErrorHttp(422, 'Falta la cuenta de origen (de qué banco o caja salió el pago)')
  const origenNuevo = origenTexto !== pago.cuenta_origen ? { cuenta_origen: origenTexto } : {}
  // (0067) Con la convivencia con la hoja terminada ya no hay una hoja que lo siga actualizando: el pago se trata como del sistema. Si la base todavía
  // no tiene la función, la hoja sigue activa (el comportamiento de siempre).
  const { data: hojaViva } = await db.rpc('hoja_activa', { p_organizacion: u.organizacionId })
  const origenSiEsDelSistema = pago.gestion === 'HOJA' && hojaViva !== false ? {} : origenNuevo
  pago.cuenta_origen = origenTexto
  // E-cheq contra la cuenta de e-cheqs emitidos (tipo 4): Xubio no acepta crear esa OP por API (producción: CARGAR_A_MANO).
  const { data: co4, error: eCo } = await db.from('cuentas_origen').select('tipo_cuenta').eq('empresa_id', pago.empresas.id).eq('nombre', origenTexto).maybeSingle()
  if (eCo) throw new ErrorHttp(500, `No se pudo leer la cuenta de origen (${dbAviso('cuentas_origen', eCo)}). No se envió nada.`)
  const echeqAMano = !!pago.numero_cheque && b.formaCargaXubio === 'ORDEN_PAGO' && (co4?.tipo_cuenta === 4 || xubio.tipoCuentaPara(origenTexto) === 4)

  const envioReal = env('XUBIO_ENVIO_REAL', false) === 'true'
  // E-cheq contra una cuenta de e-cheqs (como el CARGAR_A_MANO del Apps Script): Xubio no deja crear esa OP por API. Con el envío real, el pago
  // queda REVISADO con su cuenta contable y marcado para que lo cargue el robot de e-cheqs (migración 0039). No se escribe nada en Xubio acá.
  if (echeqAMano && envioReal) {
    const detalle = `E-cheq ${pago.numero_cheque}: Xubio no permite crear esta orden de pago por API; queda marcado para que lo cargue el robot en Xubio (${pago.empresas.nombre})`
    const { error: e0 } = await db.rpc('marcar_echeq_a_mano', { p_id: pago.id, p_cuenta: b.cuentaContable, p_forma: b.formaCargaXubio, p_detalle: detalle, p_usuario: u.nombre, p_rol: u.rol })
    if (e0) throw rpcFalla('marcar_echeq_a_mano', e0)
    if (origenNuevo.cuenta_origen) {
      const { error: eO } = await db.from('pagos').update(origenNuevo).eq('id', pago.id)
      if (eO) throw new ErrorHttp(500, `El e-cheq quedó marcado para el robot, pero no se pudo guardar la cuenta de origen (${dbAviso('pagos.cuenta_origen', eO)}). Corregir la cuenta de origen en la tarjeta del pago.`)
    }
    return json({ ok: true, id: 'ROBOT-ECHEQ', enSeco: false, detalle })
  }
  const creds = await xubio.credencialesDe(db, pago.empresas.id)
  const notas: string[] = []
  if (echeqAMano) notas.push('e-cheq: en real hay que cargar la OP a mano en Xubio')

  // Con credenciales: verifica cuentas y proveedor contra Xubio real (solo lectura).
  let t: xubio.Token | null = null
  let cuentaOrigen: xubio.RefXubio = { ID: 0, id: 0, nombre: pago.cuenta_origen ?? '', codigo: '' }
  let cuentaGasto: xubio.RefXubio = { ID: 0, id: 0, nombre: b.cuentaContable, codigo: '' }
  let proveedor: xubio.RefXubio | undefined
  if (creds) {
    t = await xubio.token(creds)
    const lista = await xubio.cuentas(t)
    const co = xubio.buscarCuenta(lista, pago.cuenta_origen ?? '')
    const cg = xubio.buscarCuenta(lista, b.cuentaContable)
    if (!co) throw new ErrorHttp(422, `La cuenta de origen "${pago.cuenta_origen}" no existe en Xubio de ${pago.empresas.nombre}`)
    if (!cg) throw new ErrorHttp(422, `La cuenta "${b.cuentaContable}" no existe en el plan de Xubio de ${pago.empresas.nombre}`)
    cuentaOrigen = co
    cuentaGasto = cg
    if (b.formaCargaXubio === 'ORDEN_PAGO') {
      if (!pago.proveedores) throw new ErrorHttp(422, 'Una orden de pago necesita proveedor')
      const p = await xubio.proveedorPorCuit(t, pago.proveedores.cuit, pago.proveedores.nombre, await xubio.nombreEnXubio(db, pago.proveedor_id, pago.empresas.id))
      if (!p) throw new ErrorHttp(422, `El proveedor ${pago.proveedores.nombre} no existe en Xubio: darlo de alta primero`)
      proveedor = p
    }
  } else {
    notas.push('sin credenciales de Xubio para esta empresa: cuentas y proveedor sin verificar')
    if (pago.proveedores) proveedor = { ID: 0, id: 0, nombre: pago.proveedores.nombre, codigo: '' }
  }

  const datos: xubio.DatosPago = {
    idPago: pago.id,
    importe: Number(pago.importe),
    fecha: pago.fecha,
    observacion: '', // se completa abajo, cuando se saben las facturas
    tipoCuenta: co4?.tipo_cuenta ?? null,
    cuentaOrigen,
    cuentaGasto,
    proveedor,
    cheque: pago.numero_cheque ? { numero: String(pago.numero_cheque), vencimiento: pago.fecha_acreditacion ?? pago.fecha } : undefined,
  }
  // Facturas que cancela este pago, con su id en Xubio.
  const { data: vinculos, error: eV } = await db.from('pagos_facturas').select('importe, facturas(id, xubio_id, letra, punto_venta, numero)').eq('pago_id', pago.id)
  if (eV) throw new ErrorHttp(500, `No se pudieron leer las facturas del pago (${dbAviso('pagos_facturas', eV)}). No se envió nada.`)
  const facturas = ((vinculos ?? []) as unknown as { importe: number; facturas: { xubio_id: string | null; letra: string | null; punto_venta: number; numero: number } }[]).map((v) => ({
    importe: Number(v.importe),
    xubioId: v.facturas?.xubio_id && /^\d+$/.test(v.facturas.xubio_id) ? v.facturas.xubio_id : null,
    nro: `${v.facturas?.letra ? v.facturas.letra + '-' : ''}${String(v.facturas?.punto_venta ?? '').padStart(5, '0')}-${String(v.facturas?.numero ?? '').padStart(8, '0')}`,
  }))

  datos.observacion = textoObservacionPago({ forma: b.formaCargaXubio, facturas, observaciones: pago.observaciones, descripcion: pago.descripcion, idPago: pago.id })

  // X3: una OP no se envía si a alguna de sus facturas le falta el id de Xubio (como el Apps Script): saldría a cuenta del proveedor sin saber qué cancela.
  if (b.formaCargaXubio === 'ORDEN_PAGO' && facturas.length) {
    const sinId = facturasSinIdXubio(facturas)
    if (sinId.length) {
      const msg = `Falta el id de Xubio de la factura ${sinId.join(', ')}: todavía no se subió a Xubio (o no se pudo leer su id). Subirla primero y volver a contabilizar el pago.`
      if (envioReal) return json({ error: msg, codigo: 'FALTA_ID_XUBIO', facturas: sinId }, 422)
      notas.push(msg)
    }
  }

  // ¿Ya está en Xubio? Producción lo revisa antes de crear la OP: los pagos copiados de la hoja suelen estar
  // contabilizados allá. Mismo proveedor, mismo importe, ±5 días (buscarPagoXubioExistente_).
  if (t && b.formaCargaXubio === 'ORDEN_PAGO' && proveedor?.ID) {
    let existente: string | null = null
    try {
      // (0049) Las OP que ya tienen otros pagos de esta empresa (no anulados) no se reutilizan: con dos cuotas iguales al mismo
      // proveedor, la segunda tomaba la OP de la primera y nunca se mandaba.
      // Se mira solo si tienen dueño las OP candidatas que devolvió Xubio (la consulta no depende de cuántos pagos hay). Todo esto va ANTES
      // de crear nada en Xubio: si falla, con el envío real no se envía (502); el índice único de la base es solo la red de seguridad.
      const ops = await xubio.listarPagos(t, masDias(pago.fecha, -5), masDias(pago.fecha, 5))
      const candidatas = opsCandidatas(ops, proveedor.ID, datos.importe)
      const usadas = new Set<string>()
      if (candidatas.length) {
        const { data: otras, error: eu } = await db.from('pagos').select('xubio_id').eq('empresa_id', pago.empresas.id).neq('id', pago.id).neq('estado', 'ANULADO')
          .in('xubio_id', [...candidatas, ...candidatas.map((c) => 'OP-' + c)])
        if (eu) { dbLog('pagos.xubio_id', eu); throw new Error('no se pudieron leer los pagos ya vinculados') }
        for (const o of (otras ?? []) as { xubio_id: string | null }[]) usadas.add(String(o.xubio_id ?? '').replace(/^OP-/, ''))
      }
      existente = pagoYaExiste(ops, proveedor.ID, datos.importe, usadas)
    } catch (e) {
      if (envioReal) throw new ErrorHttp(502, `No se pudo verificar en Xubio si el pago ya está cargado (${e instanceof Error ? e.message : e}). No se envía para no duplicar.`)
      notas.push('no se pudo verificar si ya estaba en Xubio')
    }
    if (existente) {
      const detalle = `Ya está en Xubio (OP ${existente}, mismo proveedor e importe): no se vuelve a cargar`
      if (envioReal) {
        const { error: e4 } = await db.rpc('marcar_pago_contabilizado', { p_id: pago.id, p_cuenta: b.cuentaContable, p_forma: b.formaCargaXubio, p_xubio_id: `OP-${existente}`, p_usuario: u.nombre, p_rol: u.rol })
        if (e4) throw rpcFalla('marcar_pago_contabilizado (ya en Xubio)', e4)
        const { error: e4b } = await db.from('pagos').update({ detalle_contabilizacion: detalle, ...origenNuevo }).eq('id', pago.id)
        if (e4b) throw new ErrorHttp(500, `El pago quedó contabilizado con la OP ${existente} que ya estaba en Xubio, pero no se pudo guardar el detalle ni la cuenta de origen (${dbAviso('pagos.detalle (ya en Xubio)', e4b)})`)
        return json({ ok: true, id: `OP-${existente}`, enSeco: false, detalle })
      }
      const { error: e5 } = await db.rpc('marcar_pago_revisado', { p_id: pago.id, p_cuenta: b.cuentaContable, p_forma: b.formaCargaXubio, p_detalle: 'En seco: ' + detalle, p_usuario: u.nombre, p_rol: u.rol })
      if (e5) throw rpcFalla('marcar_pago_revisado (ya en Xubio)', e5)
      const { error: e5b } = await db.from('pagos').update({ detalle_contabilizacion: 'En seco: ' + detalle, ...origenSiEsDelSistema }).eq('id', pago.id)
      if (e5b) throw new ErrorHttp(500, `La prueba en seco terminó pero no se pudo guardar el detalle en el pago (${dbAviso('pagos.detalle (en seco, ya en Xubio)', e5b)})`)
      return json({ ok: true, id: 'EN-SECO', enSeco: true, detalle })
    }
  }

  // X7 (T-146 del Apps Script): salida de fondos o asiento → ¿Xubio ya tiene una OP por el mismo importe (±1) en ±2 días? Se fuerza con confirmarDuplicado.
  if (t && (b.formaCargaXubio === 'SALIDA_FONDOS' || b.formaCargaXubio === 'ASIENTO_MANUAL') && b.confirmarDuplicado !== true) {
    let ops: Record<string, unknown>[] | null = null
    try {
      ops = await xubio.listarPagos(t, masDias(pago.fecha, -2), masDias(pago.fecha, 2))
    } catch (e) {
      if (envioReal) throw new ErrorHttp(502, `No se pudo verificar en Xubio si ya hay una orden de pago por el mismo importe (${e instanceof Error ? e.message : e}). No se envía para no duplicar.`)
      notas.push('no se pudo verificar si ya había una OP por el mismo importe')
    }
    const dup = ops ? opMismoImporte(ops, datos.importe) : null
    if (dup) return json({ codigo: 'POSIBLE_DUPLICADO', duplicado: { op: String(dup), importe: datos.importe, fecha: pago.fecha, forma: b.formaCargaXubio }, error: `Posible duplicado: Xubio ya tiene la OP ${dup} por el mismo importe (±1) en ±2 días de la fecha. No se cargó. Si es otro pago, confirmar el duplicado y volver a contabilizar.` }, 409)
  }

  if (b.confirmarDuplicado === true) notas.push('se confirmó a mano que no es un duplicado (no se buscó otra OP por el mismo importe)')

  // Camino B (docs/08): con XUBIO_PAGO_EN_FACTURA=true y una sola factura ya subida, el pago se registra
  // DENTRO de la factura y queda imputado. La API de Xubio no permite tildar facturas en una orden de pago.
  const enFactura = b.formaCargaXubio === 'ORDEN_PAGO' && env('XUBIO_PAGO_EN_FACTURA', false) === 'true' && facturas.length === 1 && !!facturas[0].xubioId
  let payload: unknown
  let path: string
  let metodo: 'POST' | 'PUT' = 'POST'
  if (enFactura) {
    const item = itemPagoEnFactura({ cuentaOrigen, importe: datos.importe, descripcion: datos.observacion, cheque: datos.cheque })
    const actual = t ? await xubio.facturaCompraPorId(t, facturas[0].xubioId!) : {}
    const items = Array.isArray(actual.transaccionOrdenPagoItems) ? actual.transaccionOrdenPagoItems : []
    payload = { ...actual, condicionDePago: 2, transaccionOrdenPagoItems: [...items, item] }
    path = `comprobanteCompraBean/${facturas[0].xubioId}`
    metodo = 'PUT'
    notas.push(`pago registrado dentro de la factura ${facturas[0].nro}: queda imputado`)
  } else {
    payload = b.formaCargaXubio === 'ORDEN_PAGO' ? xubio.ordenDePago(datos) : xubio.asientoManual(datos)
    path = xubio.pathPara(b.formaCargaXubio)
    if (b.formaCargaXubio === 'ORDEN_PAGO' && facturas.length)
      notas.push(`la OP queda a cuenta del proveedor: en Xubio hay que tildar ${facturas.map((x) => `${x.nro} por ${x.importe}`).join(', ')}`)
  }

  if (!envioReal || !t) {
    const { error: eL } = await db.from('xubio_log').insert({ empresa_id: pago.empresas.id, entidad: 'PAGO', entidad_id: pago.id, en_seco: true, request: { path, payload }, usuario: u.nombre })
    if (eL) throw new ErrorHttp(500, `No se pudo escribir en el registro de Xubio (${dbAviso('xubio_log', eL)}). El pago no cambió.`)
    const detalle = `En seco: ${enFactura ? 'PAGO EN FACTURA' : b.formaCargaXubio} por ${datos.importe} contra ${cuentaOrigen.nombre}${notas.length ? ' (' + notas.join('; ') + ')' : ''}`
    const { error: e2 } = await db.rpc('marcar_pago_revisado', { p_id: pago.id, p_cuenta: b.cuentaContable, p_forma: b.formaCargaXubio, p_detalle: detalle, p_usuario: u.nombre, p_rol: u.rol })
    if (e2) throw rpcFalla('marcar_pago_revisado', e2)
    const { error: e2b } = await db.from('pagos').update({ detalle_contabilizacion: detalle, ...origenSiEsDelSistema }).eq('id', pago.id)
    if (e2b) throw new ErrorHttp(500, `La prueba en seco terminó pero no se pudo guardar el detalle en el pago (${dbAviso('pagos.detalle (en seco)', e2b)})`)
    return json({ ok: true, id: 'EN-SECO', enSeco: true, detalle, ...(notas.length ? { avisos: notas } : {}) })
  }

  // Reserva atómica: solo un envío real por pago. Si dos clics o un reintento llegan juntos, el
  // segundo no encuentra la fila libre y se corta acá, antes de crear una segunda OP en Xubio.
  const { data: reservado, error: eRes } = await db
    .from('pagos')
    .update({ envio_xubio_en: new Date().toISOString() })
    .eq('id', pago.id)
    .in('estado', ['CARGADO', 'REVISADO'])
    .is('envio_xubio_en', null)
    .select('id')
  if (eRes) throw new ErrorHttp(500, `No se pudo reservar el pago para el envío (${dbAviso('pagos.reserva', eRes)}). No se envió nada a Xubio; se puede reintentar.`)
  if (!reservado?.length)
    throw new ErrorHttp(409, 'Este pago ya se está enviando a Xubio o quedó un envío sin confirmar. Revisá en Xubio si el comprobante existe y resolvelo desde la tarjeta del pago ("Envío a Xubio sin confirmar").')

  // No se sabe si Xubio creó el comprobante: la reserva queda puesta para que nadie reintente a ciegas, y en el
  // pago queda con qué cuenta y forma se envió, para que Administración lo resuelva desde la tarjeta.
  // El pago pasa a gestión del sistema aunque viniera de la hoja: puede haber un comprobante en Xubio creado
  // desde acá, y sin eso la próxima copia de la hoja borraba el aviso, la cuenta y la forma.
  const sinConfirmar = async (motivo: string): Promise<ErrorHttp> => {
    const { error: eS } = await db.from('pagos').update({ cuenta_contable: b.cuentaContable, forma_carga_xubio: b.formaCargaXubio, ...origenNuevo, gestion: 'SISTEMA', detalle_contabilizacion: `Envío a Xubio sin confirmar: ${motivo}` }).eq('id', pago.id)
    // Si esto falla, la reserva (envio_xubio_en) ya está puesta: el pago sigue trabado y no se puede reenviar.
    const extra = eS ? ` Además no se pudo anotar el aviso en el pago (${dbAviso('pagos.sin_confirmar', eS)}); sigue reservado.` : ''
    return new ErrorHttp(502, `${motivo} El pago queda trabado: buscá el comprobante en Xubio (${pago.empresas.nombre}) y resolvelo desde la tarjeta del pago.${extra}`)
  }

  let r: { status: number; body: unknown }
  try {
    r = metodo === 'PUT' ? await xubio.put(t, path, payload) : await xubio.post(t, path, payload)
  } catch (e) {
    const motivo = e instanceof Error ? e.message : String(e)
    const { error: eL1 } = await db.from('xubio_log').insert({ empresa_id: pago.empresas.id, entidad: 'PAGO', entidad_id: pago.id, en_seco: false, request: { path, payload }, response: { error: motivo }, usuario: u.nombre })
    throw await sinConfirmar(`${motivo}: no se sabe si Xubio creó el comprobante.${eL1 ? ` (Tampoco se pudo escribir en el registro: ${dbAviso('xubio_log (error)', eL1)}.)` : ''}`)
  }
  // El registro es auditoría: si falla no se corta (Xubio ya contestó y hay que guardar su id); se avisa en el resultado.
  const { error: eL2 } = await db.from('xubio_log').insert({ empresa_id: pago.empresas.id, entidad: 'PAGO', entidad_id: pago.id, en_seco: false, request: { path, payload }, response: r.body, http_status: r.status, usuario: u.nombre })
  const avisoLog = eL2 ? `no se pudo escribir en el registro de Xubio (${dbAviso('xubio_log (respuesta)', eL2)})` : ''
  if (r.status >= 400 && r.status < 500) {
    // Rechazo claro de Xubio: no se creó nada, se libera la reserva para corregir y reintentar.
    const { error: eLib } = await db.from('pagos').update({ envio_xubio_en: null }).eq('id', pago.id)
    const rechazo = `Xubio rechazó el comprobante (${r.status}): ${typeof r.body === 'string' ? r.body.slice(0, 200) : JSON.stringify(r.body).slice(0, 200)}`
    if (eLib) throw new ErrorHttp(500, `${rechazo}. Además no se pudo liberar la reserva del pago (${dbAviso('pagos.liberar', eLib)}): resolverlo desde la tarjeta del pago ("Envío a Xubio sin confirmar").`)
    throw new ErrorHttp(502, rechazo)
  }
  // 5xx o 2xx sin id: no se sabe si Xubio lo creó. La reserva queda puesta para que nadie reintente a ciegas.
  if (r.status < 200 || r.status >= 300) throw await sinConfirmar(`Xubio respondió ${r.status}: no se sabe si creó el comprobante.`)
  const id = enFactura ? `FC-${facturas[0].xubioId}` : xubio.idDeRespuesta(r.body)
  if (!id) throw await sinConfirmar('Xubio aceptó el envío pero no devolvió un id.')
  const { error: e3 } = await db.rpc('marcar_pago_contabilizado', { p_id: pago.id, p_cuenta: b.cuentaContable, p_forma: b.formaCargaXubio, p_xubio_id: id, p_usuario: u.nombre, p_rol: u.rol })
  // Con la reserva puesta el pago no se puede reenviar; el mensaje trae el id para vincularlo a mano.
  if (e3) throw new ErrorHttp(500, `Xubio aceptó (${id}) pero no se pudo marcar el pago (${dbAviso('marcar_pago_contabilizado', e3)}). No reenviar: el pago sigue reservado; vincularlo con ese id desde la tarjeta del pago.${avisoLog ? ' Además: ' + avisoLog + '.' : ''}`)
  if (avisoLog) notas.push(avisoLog)
  if (origenNuevo.cuenta_origen) {
    const { error: eO2 } = await db.from('pagos').update(origenNuevo).eq('id', pago.id)
    if (eO2) notas.push(`el pago quedó contabilizado pero no se pudo guardar la cuenta de origen (${dbAviso('pagos.cuenta_origen (final)', eO2)}): corregirla en la tarjeta`)
  }
  return json({ ok: true, id, enSeco: false, detalle: notas.join('; ') || undefined, ...(notas.length ? { avisos: notas } : {}) })
})

export const config: Config = { path: '/api/contabilizar' }

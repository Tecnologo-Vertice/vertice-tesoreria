import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CategoriaVertice, AprobacionDia, Auditoria, ComprobanteEjemplo, Documento, Empresa, EstadoConvivencia, EstadoEspejo, Factura, LecturaComprobante, Pago, Proveedor, Usuario } from './types'
import type { AlcanceProyeccion, Bucket, CambioLinea, Catalogos, DatosAprobacion, DatosContabilizacion, DatosCorreccionXubio, DatosEdicion, DatosLiberacion, DatosMarcarPagada, DatosTesoreria, DatosYaPagada, Fuente, NuevaProyeccion, NuevoCheque, NuevoPago, OpcionesExtracto, ProyeccionParaPago, ResultadoCorridaBancos, ResultadoExtracto, ResultadoXubio } from './data/fuente'
import type { CategoriaMovimiento, MetodoPagoLinea, OrigenSaldo, RefLinea, TipoPagoFactura } from './types'
import { fecha as fmtFecha, money } from './lib/format'
import type { LineaPlanilla } from './lib/gastosMes'

type Toast = { id: number; texto: string; tipo: 'ok' | 'error' | 'info' }

interface Store {
  modo: Fuente['modo']
  cargando: boolean
  facturas: Factura[]
  pagos: Pago[]
  auditoria: Auditoria[]
  documentos: Documento[]
  catalogos: Catalogos
  espejo: EstadoEspejo[]
  /** ¿Sigue conviviendo la hoja del Apps Script? Con false (0067) la app tomó el control: nada se corrige "allá". */
  hojaActiva: boolean
  /** Pase al sistema nuevo (solo ADMIN en la base): terminar o reanudar la convivencia con la hoja. Devuelven el estado nuevo, o null si falló. */
  estadoConvivencia: () => Promise<EstadoConvivencia | null>
  terminarConvivencia: () => Promise<EstadoConvivencia | null>
  reanudarConvivencia: () => Promise<EstadoConvivencia | null>
  usuario: Usuario
  setUsuario: (u: Usuario) => void
  /** Empresa elegida arriba a la derecha ('' = todas las que ve la persona). Filtra facturas y pagos en todo el sistema. */
  empresaActiva: string
  setEmpresaActiva: (id: string) => void
  aprobarFactura: (id: string, datos: DatosAprobacion) => Promise<void>
  rechazarFactura: (id: string, motivo: string) => Promise<void>
  aprobarYaPagada: (id: string, datos: DatosAprobacion, pago: DatosYaPagada) => Promise<boolean>
  aplicarNotaCredito: (ncId: string, facturaId: string, importe: number) => Promise<boolean>
  anularPago: (id: string, motivo: string) => Promise<boolean>
  /** Vincula un pago sin factura a una factura aprobada del mismo proveedor (la factura baja por lo pagado). */
  vincularPagoSinFactura: (pagoId: string, facturaId: string) => Promise<boolean>
  corregirProveedorPago: (pagoId: string, proveedorId: string) => Promise<boolean>
  confirmarCuitProveedor: (empresaId: string, proveedorId: string, motivo: string) => Promise<boolean>
  /** Sube el archivo a la carpeta de la empresa del pago y lo adjunta (reemplaza el que había). */
  adjuntarComprobantePago: (pagoId: string, archivo: File, cuentaOrigen?: string) => Promise<boolean>
  quitarComprobantePago: (pagoId: string) => Promise<boolean>
  /** Carga a mano el N° de OP o de asiento de un pago contabilizado. */
  guardarNumeroOp: (pagoId: string, numero: string, confirmar?: boolean) => Promise<boolean>
  liberarPagoXubio: (id: string, xubioId: string, datos: DatosLiberacion) => Promise<void>
  guardarEmailProveedor: (proveedorId: string, email: string) => Promise<boolean>
  marcarMailPreparado: (facturaIds: string[]) => Promise<void>
  linksComprobantes: (pagos: Pago[]) => Promise<Record<string, string | null>>
  catalogosXubio: () => Promise<void>
  corregirFactura: (id: string) => Promise<void>
  definirMetodosPago: (id: string, metodos: MetodoPagoLinea[]) => Promise<boolean>
  editarFactura: (id: string, datos: DatosEdicion) => Promise<boolean>
  registrarPago: (p: NuevoPago) => Promise<Pago | null>
  proyeccionesParaPago: (empresaId: string) => Promise<ProyeccionParaPago[]>
  /** Devuelve el resultado para que la pantalla muestre el aviso de posible duplicado o de falta de id de Xubio (esos dos no salen como cartel). */
  contabilizarPago: (id: string, datos: DatosContabilizacion) => Promise<ResultadoXubio | null>
  marcarRalpharma: (id: string) => Promise<void>
  leerComprobante: (archivo: File | ComprobanteEjemplo) => Promise<LecturaComprobante>
  comprobantesEjemplo: () => ComprobanteEjemplo[]
  subirComprobante: (archivo: File, empresaId: string) => Promise<string>
  abrirArchivo: (bucket: Bucket, path: string) => Promise<void>
  subirFactura: (archivo: File) => Promise<void>
  leerAhora: () => Promise<void>
  reintentarDocumento: (id: string) => Promise<void>
  subirFacturaXubio: (id: string) => Promise<void>
  definirCategoriaFactura: (id: string, categoria: CategoriaVertice) => Promise<void>
  /** Una por una: las que fallan no frenan a las demás. Devuelve cuántas quedaron hechas y por qué fallaron las otras (0074). */
  marcarFacturasYaPagadas: (ids: string[], pago: DatosMarcarPagada, confirmadas?: string[]) => Promise<{ hechas: number; errores: { id: string; error: string }[] }>
  /** Corrige una factura que Xubio rechazó y la vuelve a subir. false si no se pudo corregir (0073). */
  corregirFacturaXubio: (id: string, datos: DatosCorreccionXubio) => Promise<boolean>
  marcarFacturaRalpharma: (id: string) => Promise<void>
  descartarDocumento: (id: string, motivo: string) => Promise<void>
  reiniciar: () => Promise<void>
  recargar: () => Promise<void>
  /** Hay una recarga completa en camino por detrás (después de una acción): lo que no es factura ni pago se pone al día al terminar. */
  refrescando: boolean
  /** Bancos, cheques y Flujo (0023 a 0027). Null mientras carga. */
  tesoreria: DatosTesoreria | null
  /** Egresos de hoy de una unidad con sus marcas y el historial de aprobaciones (0072). */
  aprobacionDelDia: (unidadId: string) => Promise<AprobacionDia>
  /** Aprueba esos egresos de hoy y avisa a Tesorería. */
  aprobarDiaFlujo: (unidadId: string, lineas: { origenTipo: string; origenId: string; ocurrencia: string }[]) => Promise<boolean>
  subirExtracto: (archivo: File, cuentaId: string, opciones?: OpcionesExtracto) => Promise<ResultadoExtracto | null>
  borrarExtracto: (id: string) => Promise<boolean>
  reclasificarMovimiento: (id: string, categoria: CategoriaMovimiento, cuenta: string | null, aprender: string | null) => Promise<boolean>
  asignarContraparte: (movimientoId: string, cuentaId: string | null) => Promise<boolean>
  marcarSinMovimientos: (cuentaId: string, fecha: string, confirmo: boolean) => Promise<boolean>
  registrarSaldo: (cuentaId: string, fecha: string, saldo: number, origen: Extract<OrigenSaldo, 'TENENCIA' | 'MANUAL'>) => Promise<boolean>
  generarComprobanteGastos: (cuentaId: string, fecha: string) => Promise<void>
  generarAsientoBancario: (cuentaId: string, fecha: string) => Promise<void>
  emitirCheque: (c: NuevoCheque) => Promise<boolean>
  marcarChequeDebitado: (id: string, numero: string, fecha: string) => Promise<boolean>
  anularCheque: (id: string, motivo: string) => Promise<boolean>
  cambiarEstadoCheque: (id: string, estado: 'DEVOLUCION' | 'VENCIDO' | 'ROLL' | 'EMITIDO', motivo: string) => Promise<boolean>
  marcarAnulacionXubioManual: (tipo: 'PAGO' | 'CHEQUE' | 'ASIENTO', id: string, nota: string) => Promise<boolean>
  correrEnviosBancos: (enSeco: boolean) => Promise<ResultadoCorridaBancos | null>
  ajustarLineaFlujo: (ref: RefLinea, cambio: CambioLinea, motivo: string) => Promise<boolean>
  /** Mueve de día varias líneas proyectadas de una vez (arrastre de una celda entera): un solo aviso y una sola recarga. */
  moverLineasFlujo: (refs: RefLinea[], fecha: string, motivo: string) => Promise<boolean>
  restaurarLineaFlujo: (ref: RefLinea) => Promise<boolean>
  crearProyeccion: (p: NuevaProyeccion) => Promise<boolean>
  /** "Esta y las siguientes" (0038): cambia o borra una ocurrencia de una proyección recurrente. */
  cambiarProyeccion: (id: string, ocurrencia: string, alcance: AlcanceProyeccion, accion: 'EDITAR' | 'BORRAR', cambio: { importe?: number; fecha?: string }, motivo: string) => Promise<boolean>
  /** Marca una fila del Flujo como manual o como la de las personas físicas (0038). */
  marcarFilaFlujo: (filaId: string, manual: boolean, personaFisica: boolean) => Promise<boolean>
  /** Foto mensual de la proyección (0038): devuelve qué pasó en cada unidad. */
  sacarFotoFlujo: (forzar: boolean) => Promise<{ unidad: string; resultado: string }[] | null>
  /** Carga la planilla GASTOS de una unidad: devuelve cuántos renglones cruzaron con factura, quedaron pendientes o se saltearon (0043). */
  cargarGastosMes: (unidadId: string, anio: number, mes: number, archivo: string, lineas: LineaPlanilla[]) => Promise<{ lineas: number; conFactura: number; pendientes: number; salteadas: number } | null>
  cancelarProyeccion: (id: string, motivo: string) => Promise<boolean>
  cambiarEstadoProyeccion: (id: string, estado: 'ACTIVA' | 'PAUSADA') => Promise<boolean>
  definirPagoFactura: (id: string, tipoPago: TipoPagoFactura, anticipoPct: number | null, unidadId: string | null) => Promise<boolean>
  toasts: Toast[]
  toast: (texto: string, tipo?: Toast['tipo']) => void
  cerrarToast: (id: number) => void
  proveedor: (id?: string) => Proveedor | undefined
  empresa: (id: string) => Empresa
}

const Ctx = createContext<Store | null>(null)

const CLAVE_EMPRESA = 'vertice.empresa'
const CATALOGOS_VACIOS: Catalogos = { empresas: [], proveedores: [], cuentasOrigen: [], planCuentas: [], planPorEmpresa: {}, productos: [], codigosProducto: {} }

export function StoreProvider({ fuente, usuarioInicial, children }: { fuente: Fuente; usuarioInicial: Usuario; children: ReactNode }) {
  const [facturas, setFacturas] = useState<Factura[]>([])
  const [pagos, setPagos] = useState<Pago[]>([])
  const [auditoria, setAuditoria] = useState<Auditoria[]>([])
  const [documentos, setDocumentos] = useState<Documento[]>([])
  const [catalogos, setCatalogos] = useState<Catalogos>(CATALOGOS_VACIOS)
  const [espejo, setEspejo] = useState<EstadoEspejo[]>([])
  const [hojaActiva, setHojaActiva] = useState(true)
  const [tesoreria, setTesoreria] = useState<DatosTesoreria | null>(null)
  const [usuario, setUsuario] = useState<Usuario>(usuarioInicial)
  const [empresaElegida, setEmpresaElegida] = useState(() => {
    try {
      return localStorage.getItem(CLAVE_EMPRESA) ?? ''
    } catch {
      return ''
    }
  })
  const setEmpresaActiva = useCallback((id: string) => {
    setEmpresaElegida(id)
    try {
      localStorage.setItem(CLAVE_EMPRESA, id)
    } catch {
      /* sin almacenamiento: no se recuerda */
    }
  }, [])
  const [cargando, setCargando] = useState(true)
  const [toasts, setToasts] = useState<Toast[]>([])

  const toast = useCallback((texto: string, tipo: Toast['tipo'] = 'ok') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, texto, tipo }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tipo === 'error' ? 7000 : 3800)
  }, [])
  const cerrarToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), [])

  // Lo último que se mostró, para mezclarle la recarga corta sin esperar a que React vuelva a dibujar.
  const datos = useRef<{ facturas: Factura[]; pagos: Pago[]; auditoria: Auditoria[] }>({ facturas: [], pagos: [], auditoria: [] })
  // Turnos: si se pide otra recarga mientras una está en camino, la vieja no pisa a la nueva.
  const turnoCompleta = useRef(0)
  const completasAplicadas = useRef(0)
  const turnoCorta = useRef(0)
  const completasEnCamino = useRef(0)
  const [refrescando, setRefrescando] = useState(false)

  const recargar = useCallback(async () => {
    const mio = ++turnoCompleta.current
    try {
      // Con la base real las dos lecturas no dependen una de otra y salen a la vez; la demo arma la Tesorería con las facturas.
      const aparte = fuente.tesoreriaAparte ? fuente.cargarTesoreria([]) : null
      const d = await fuente.cargar()
      // Tesorería se lee aparte (si la base todavía no tiene 0023 a 0027, el resto sigue andando), pero todo se
      // muestra junto: si no, la copia de la hoja aparecía al día mientras Cheques, Bancos y Flujo seguían viejos.
      const t = aparte ? await aparte : await fuente.cargarTesoreria(d.facturas)
      if (mio !== turnoCompleta.current) return // ya salió otra más nueva: esa es la que se muestra
      completasAplicadas.current++
      datos.current = { facturas: d.facturas, pagos: d.pagos, auditoria: d.auditoria }
      setFacturas(d.facturas)
      setPagos(d.pagos)
      setAuditoria(d.auditoria)
      setDocumentos(d.documentos)
      setCatalogos(d.catalogos)
      setEspejo(d.espejo)
      setHojaActiva(d.hojaActiva !== false)
      setTesoreria(t)
    } catch (e) {
      toast(`No se pudieron cargar los datos: ${e instanceof Error ? e.message : e}`, 'error')
    } finally {
      if (mio === turnoCompleta.current) setCargando(false)
    }
  }, [fuente, toast])

  useEffect(() => {
    void recargar()
  }, [recargar])

  /**
   * Después de una acción. Con la base real no se espera a bajar toda la historia: la recarga completa sale por detrás y
   * mientras tanto se trae solo lo abierto (facturas y pagos que siguen en juego, y la auditoría nueva). Si la corta
   * falla, o la fuente no la tiene (demo), se espera la completa como siempre.
   * Solo en las pantallas de facturas, pagos y Movimientos: Bancos, Cheques y Flujo muestran datos de Tesorería, que la
   * corta no trae, así que ahí se espera la completa para no dejar a la vista una fila vieja con el botón habilitado.
   */
  const recargarTrasAccion = useCallback(async () => {
    const enFacturasOPagos = /^#(facturas(?!\/vencimientos)|pagos|auditoria)/.test(location.hash)
    if (!fuente.cargarVivo || !enFacturasOPagos) return recargar()
    completasEnCamino.current++
    setRefrescando(true)
    const completa = recargar().finally(() => {
      if (--completasEnCamino.current === 0) setRefrescando(false)
    })
    const mio = ++turnoCorta.current
    const aplicadas = completasAplicadas.current
    try {
      const v = await fuente.cargarVivo(datos.current)
      // Si mientras tanto llegó la completa o salió otra corta más nueva, esta ya no hace falta.
      if (mio !== turnoCorta.current || aplicadas !== completasAplicadas.current) return
      datos.current = { facturas: v.facturas, pagos: v.pagos, auditoria: v.auditoria }
      setFacturas(v.facturas)
      setPagos(v.pagos)
      setAuditoria(v.auditoria)
      setDocumentos(v.documentos)
    } catch {
      await completa
    }
  }, [fuente, recargar])

  /** Ejecuta una acción de la fuente, recarga y muestra el resultado. */
  const accion = useCallback(
    async <T,>(fn: () => Promise<T>, okMsg?: string | ((r: T) => string)): Promise<T | null> => {
      try {
        const r = await fn()
        await recargarTrasAccion()
        if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg)
        return r
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'error')
        return null
      }
    },
    [recargarTrasAccion, toast],
  )

  // Responsable de unidad (0072): el Flujo ofrece solo sus unidades.
  const tesoreriaVista = useMemo(() => {
    // El responsable de unidad sin unidades asignadas no ve ninguna.
    const mias = usuario.rol === 'RESPONSABLE_UNIDAD' ? (usuario.unidades ?? []) : usuario.unidades
    if (!tesoreria || !mias) return tesoreria
    return { ...tesoreria, unidades: tesoreria.unidades.filter((u) => mias.includes(u.id)), lineas: tesoreria.lineas.filter((l) => mias.includes(l.unidadId)), alertasFlujo: usuario.rol === 'RESPONSABLE_UNIDAD' ? [] : tesoreria.alertasFlujo.filter((a) => mias.includes(a.unidadId ?? '')) }
  }, [tesoreria, usuario.unidades, usuario.rol])
  const aprobacionDelDia = useCallback((unidadId: string) => fuente.aprobacionDelDia(unidadId), [fuente])

  const value = useMemo<Store>(() => {
    const empresaDe = (id: string) => catalogos.empresas.find((e) => e.id === id) ?? { id, nombre: id, corto: id, cuit: '', erp: 'NINGUNO' as const }
    const subirXubio = async (id: string) => {
      const r = await accion(() => fuente.subirFacturaXubio(id, usuario))
      if (!r) return
      if (r.estado === 'SUBIDA') toast(r.detalle)
      else if (r.estado === 'EN_SECO') toast(`Xubio en modo prueba: ${r.detalle}`, 'info')
      else if (r.estado === 'ERROR') toast(`No se pudo subir a Xubio: ${r.detalle}`, 'error')
    }
    // Si la empresa guardada ya no está entre las que ve la persona, vale "todas".
    const empresaActiva = usuario.rol !== 'RESPONSABLE_UNIDAD' && catalogos.empresas.some((e) => e.id === empresaElegida) ? empresaElegida : ''
    const deLaEmpresa = <T extends { empresaId?: string }>(l: T[]) => (empresaActiva ? l.filter((x) => !x.empresaId || x.empresaId === empresaActiva) : l)
    return {
      modo: fuente.modo,
      cargando,
      facturas: deLaEmpresa(facturas),
      pagos: deLaEmpresa(pagos),
      auditoria,
      documentos,
      empresaActiva,
      setEmpresaActiva,
      catalogos,
      espejo,
      hojaActiva,
      estadoConvivencia: async () => {
        try {
          return await fuente.estadoConvivencia()
        } catch (e) {
          toast(e instanceof Error ? e.message : String(e), 'error')
          return null
        }
      },
      terminarConvivencia: async () => {
        const r = await accion(() => fuente.terminarConvivencia(usuario), 'La app tomó el control: la copia de la hoja ya no se acepta y lo que venía de la hoja se trabaja acá')
        if (r) setHojaActiva(r.hojaActiva)
        return r
      },
      reanudarConvivencia: async () => {
        const r = await accion(() => fuente.reanudarConvivencia(usuario), 'Vuelve la convivencia con la hoja')
        if (r) setHojaActiva(r.hojaActiva)
        return r
      },
      usuario,
      setUsuario,
      aprobarFactura: async (id, d) => {
        const f = facturas.find((x) => x.id === id)
        const erp = f ? empresaDe(f.empresaId).erp : 'NINGUNO'
        const r = await accion(
          () => fuente.aprobarFactura(id, d, usuario),
          (r) =>
            (r.tarjeta ? 'Factura aprobada y pagada con la tarjeta de crédito' : r.estadoXubio === 'SIN_ERP' ? 'Factura aprobada: este proveedor no va a Xubio, no se sube' : erp === 'XUBIO' ? 'Factura aprobada; subiendo a Xubio…' : 'Factura aprobada; queda en el sector Ralpharma para Guido') +
            (r.mensaje ? `. ${r.mensaje}` : ''),
        )
        // Xubio automático: al aprobar, la factura se sube sola (salvo un proveedor que no va a Xubio). Si falla, queda el motivo y se reintenta.
        if (r && erp === 'XUBIO' && r.estadoXubio !== 'SIN_ERP') await subirXubio(id)
      },
      aprobarYaPagada: async (id, d, p) => {
        const f = facturas.find((x) => x.id === id)
        const erp = f ? empresaDe(f.empresaId).erp : 'NINGUNO'
        const r = await accion(
          () => fuente.aprobarYaPagada(id, d, p, usuario),
          (r) =>
            r === 'CONTABILIZADO'
              ? 'Aprobada y pagada: el pago ya estaba en Xubio y queda contabilizado'
              : r === 'PARA_CONTABILIZAR'
                ? 'Aprobada y pagada: el pago quedó en la bandeja de Contabilización'
                : 'Aprobada: queda en Para pagar marcada como ya pagada; Tesorería adjunta el comprobante',
        )
        if (r && erp === 'XUBIO') await subirXubio(id)
        return r !== null
      },
      aplicarNotaCredito: async (nc, f, imp) =>
        (await accion(() => fuente.aplicarNotaCredito(nc, f, imp, usuario).then(() => true), 'Nota de crédito aplicada; queda registrado quién y por cuánto')) === true,
      guardarEmailProveedor: async (id, email) =>
        (await accion(() => fuente.guardarEmailProveedor(id, email, usuario).then(() => true), 'Mail del proveedor guardado para la próxima')) === true,
      // Se registra sin recargar ni avisar: la pantalla ya abrió Gmail y sigue con el próximo mail.
      marcarMailPreparado: async (ids) => {
        try {
          await fuente.marcarMailPreparado(ids, usuario)
          await recargar()
        } catch (e) {
          toast(e instanceof Error ? e.message : String(e), 'error')
        }
      },
      linksComprobantes: (ps) => fuente.linksComprobantes(ps),
      catalogosXubio: async () => {
        const log = await accion(() => fuente.catalogosXubio())
        if (log) toast(log.join(' · '), 'info')
      },
      anularPago: async (id, m) =>
        (await accion(
          () => fuente.anularPago(id, m, usuario).then(() => true),
          pagos.find((x) => x.id === id)?.estado === 'CONTABILIZADO'
            ? 'Pago anulado: lo aplicado vuelve a sus facturas. Queda pendiente de anular también en Xubio (o donde se cargó): lo ves en Pendientes de Xubio.'
            : 'Pago anulado: lo aplicado vuelve a sus facturas',
        )) === true,
      vincularPagoSinFactura: async (pagoId, facturaId) => {
        const r = await accion(() => fuente.vincularPagoSinFactura(pagoId, facturaId, usuario))
        if (!r) return false
        toast(
          `Pago vinculado a la FC ${r.numero}: la factura bajó ${money(r.monto)}${r.yaEnXubio ? '. Ya estaba registrado en Xubio: no se vuelve a cargar' : ''}${r.sobra >= 1 ? `. Ojo: el pago es ${money(r.sobra)} mayor que el saldo de la factura` : ''}`,
          r.sobra >= 1 ? 'info' : 'ok',
        )
        return true
      },
      confirmarCuitProveedor: async (empresaId, proveedorId, motivo) =>
        (await accion(() => fuente.confirmarCuitProveedor(empresaId, proveedorId, motivo, usuario).then(() => true), 'CUIT confirmado: la factura ya se puede pagar')) === true,
      corregirProveedorPago: async (pagoId, proveedorId) =>
        (await accion(() => fuente.corregirProveedorPago(pagoId, proveedorId, usuario).then(() => true), 'Proveedor del pago corregido')) === true,
      adjuntarComprobantePago: async (pagoId, archivo, cuentaOrigen) => {
        const p = pagos.find((x) => x.id === pagoId)
        if (!p) return false
        if (archivo.size > 4 * 1024 * 1024) {
          toast('El archivo pesa más de 4 MB. Mandá una captura o un PDF más liviano.', 'error')
          return false
        }
        return (
          (await accion(async () => {
            const ruta = await fuente.subirComprobante(archivo, p.empresaId)
            await fuente.adjuntarComprobantePago(pagoId, ruta, cuentaOrigen, usuario)
            return true
          }, 'Comprobante adjuntado al pago')) === true
        )
      },
      quitarComprobantePago: async (pagoId) =>
        (await accion(() => fuente.quitarComprobantePago(pagoId, usuario).then(() => true), 'Comprobante quitado del pago')) === true,
      guardarNumeroOp: async (pagoId, numero, confirmar) => (await accion(() => fuente.guardarNumeroOp(pagoId, numero, usuario, confirmar).then(() => true), 'N° guardado')) === true,
      liberarPagoXubio: async (id, nro, d) => {
        await accion(
          () => fuente.liberarPagoXubio(id, nro, d, usuario),
          (r) => (r === 'CONTABILIZADO' ? 'Queda contabilizado con el número de Xubio que cargaste, sin enviar nada' : 'Liberado: se puede volver a enviar a Xubio o anular'),
        )
      },
      rechazarFactura: async (id, m) => {
        await accion(() => fuente.rechazarFactura(id, m, usuario), 'Factura rechazada; queda registrado quién y por qué')
      },
      definirMetodosPago: async (id, metodos) => {
        const r = await accion(() => fuente.definirMetodosPago(id, metodos, usuario), metodos.length ? 'Métodos de pago guardados' : 'Se quitó el detalle de métodos de pago')
        return r !== null
      },
      corregirFactura: async (id) => {
        await accion(() => fuente.corregirFactura(id, usuario), 'Corregida: vuelve a la bandeja de aprobación')
      },
      editarFactura: async (id, d) => {
        const r = await accion(() => fuente.editarFactura(id, d, usuario))
        if (!r) return false
        if (r.motivo) toast(`Guardado. Queda en "Con error": ${r.motivo}`, 'info')
        else toast(r.estado === 'PENDIENTE_APROBACION' ? 'Guardado: los datos cierran y la factura queda lista para aprobar' : 'Guardado')
        return true
      },
      proyeccionesParaPago: (empresaId) => fuente.proyeccionesParaPago(empresaId),
      registrarPago: (p) =>
        accion(
          () => fuente.registrarPago(p, usuario),
          (r) => (r.estado === 'PENDIENTE_RALPHARMA' ? 'Pago cargado; queda pendiente de carga en Ralpharma' : 'Pago cargado y en la bandeja de Guido') + (r.avisoCheque ? `. ${r.avisoCheque}` : ''),
        ).then((r) => {
          // Aviso, no bloqueo: se carga igual, pero Tesorería ve que se parece a otro.
          if (r?.posibleDuplicado) toast(`Ojo, puede ser un pago repetido: ${r.posibleDuplicado}`, 'info')
          return r
        }),
      contabilizarPago: async (id, d) => {
        const r = await accion(() => fuente.contabilizarPago(id, d, usuario))
        if (!r) return null
        if (!r.ok) {
          if (!r.codigo) toast(r.error, 'error')
        } else if (r.enSeco && fuente.modo === 'conectado') toast(`Prueba en seco OK: ${r.detalle ?? 'Xubio aceptaría el comprobante'}. Queda como revisado.`, 'info')
        else toast(`Registrado en Xubio como ${r.id}`)
        return r
      },
      marcarRalpharma: async (id) => {
        await accion(() => fuente.marcarRalpharma(id, usuario), 'Marcado como cargado en Ralpharma, con tu nombre')
      },
      leerComprobante: (a) => fuente.leerComprobante(a),
      comprobantesEjemplo: () => fuente.comprobantesEjemplo(facturas),
      subirComprobante: (a, empresaId) => fuente.subirComprobante(a, empresaId),
      abrirArchivo: async (bucket, path) => {
        if (fuente.modo === 'demo') return toast('En la demo los archivos son de ejemplo: no hay nada para abrir', 'info')
        // La pestaña se abre antes del await: si no, el navegador la bloquea como popup.
        const ventana = window.open('', '_blank')
        try {
          const url = await fuente.urlArchivo(bucket, path)
          if (url && ventana) ventana.location.href = url
          else ventana?.close()
        } catch (e) {
          ventana?.close()
          toast(e instanceof Error ? e.message : String(e), 'error')
        }
      },
      subirFactura: async (archivo) => {
        const desde = Date.now()
        try {
          const r = await fuente.subirFactura(archivo, usuario)
          await recargarTrasAccion()
          toast(
            r.estado === 'LEIDO'
              ? `Factura leída: quedó en Nuevas${r.detalle ? ` (${r.detalle})` : ''}`
              : r.estado === 'DUPLICADO'
                ? 'Esa factura ya estaba cargada'
                : r.estado === 'PENDIENTE'
                  ? 'La factura quedó guardada. La IA estaba ocupada: se vuelve a leer sola y aparece en unos minutos'
                  : `La IA no pudo leerla: ${r.detalle ?? 'ver Archivos recibidos'}`,
          )
        } catch (e) {
          // El archivo se guarda antes de leerlo. Si la IA tarda o está saturada, el servidor puede cortar la respuesta con un error
          // aunque la factura ya haya quedado guardada y en la cola: se mira si quedó antes de avisar que falló.
          let guardada = false
          try {
            const d = await fuente.cargar()
            guardada = d.documentos.some((x) => x.origen === 'MANUAL' && x.nombre === archivo.name && Date.parse(x.recibidoEn) >= desde - 120_000)
          } catch {
            /* si tampoco se puede consultar, vale el error original */
          }
          if (guardada) {
            await recargarTrasAccion()
            toast('La factura quedó guardada. La IA estaba ocupada: se vuelve a leer sola y aparece en unos minutos. No hace falta subirla de nuevo.', 'info')
          } else toast(e instanceof Error ? e.message : String(e), 'error')
        }
      },
      leerAhora: async () => {
        await accion(() => fuente.leerAhora(), (n) => (n ? `Se leyeron ${n} documento(s)` : 'No había nada esperando lectura'))
      },
      subirFacturaXubio: subirXubio,
      definirCategoriaFactura: async (id, categoria) => {
        await accion(() => fuente.definirCategoriaFactura(id, categoria, usuario), 'Categoría guardada')
      },
      marcarFacturasYaPagadas: async (ids, pago, confirmadas = []) => {
        const errores: { id: string; error: string }[] = []
        await accion(async () => {
          for (const id of ids) {
            try {
              // La confirmación de "es otro pago" viaja solo con las facturas donde se tildó.
              await fuente.marcarFacturaYaPagada(id, { ...pago, confirmarPagoSinFactura: confirmadas.includes(id) }, usuario)
            } catch (e) {
              errores.push({ id, error: e instanceof Error ? e.message : String(e) })
            }
          }
        })
        const hechas = ids.length - errores.length
        if (!errores.length) toast(hechas === 1 ? 'Factura marcada como pagada' : `${hechas} facturas marcadas como pagadas`)
        else toast(`Quedaron marcadas ${hechas} de ${ids.length}`, 'error')
        return { hechas, errores }
      },
      corregirFacturaXubio: async (id, datos) => {
        const ok = await accion(() => fuente.corregirFacturaXubio(id, datos, usuario).then(() => true))
        if (ok) await subirXubio(id)
        return !!ok
      },
      marcarFacturaRalpharma: async (id) => {
        await accion(() => fuente.marcarFacturaRalpharma(id, usuario), 'Factura marcada como cargada en Ralpharma, con tu nombre')
      },
      reintentarDocumento: async (id) => {
        await accion(() => fuente.reintentarDocumento(id, usuario), 'Vuelve a la cola de lectura')
      },
      descartarDocumento: async (id, motivo) => {
        await accion(() => fuente.descartarDocumento(id, motivo, usuario), 'Documento descartado; queda registrado quién y por qué')
      },
      reiniciar: async () => {
        await fuente.reiniciar()
        await recargar()
        toast('Demo reiniciada', 'info')
      },
      recargar,
      refrescando,
      tesoreria: tesoreriaVista,
      aprobacionDelDia,
      aprobarDiaFlujo: async (unidadId, lineas) => {
        try {
          const a = await fuente.aprobarDiaFlujo(unidadId, lineas, usuario)
          toast(`Aprobado: ${a.cantidad} egreso(s) por ${money(a.total)}`)
          // El aviso va aparte: si falla, la aprobación ya quedó y la pantalla dice que el mail no salió.
          try {
            await fuente.avisarAprobacion(a.id)
          } catch {
            /* queda PENDIENTE */
          }
          return true
        } catch (e) {
          toast(e instanceof Error ? e.message : String(e), 'error')
          return false
        }
      },
      borrarExtracto: async (id) => (await accion(() => fuente.borrarExtracto(id, usuario).then(() => true), 'Extracto deshecho: se borraron sus movimientos y saldos')) === true,
      subirExtracto: (a, c, o) =>
        accion(
          () => fuente.subirExtracto(a, c, usuario, o),
          (r) =>
            r.otraEmpresa
              ? 'Ojo: ese extracto parece ya cargado en otra empresa. No se importó nada'
              : r.repetido
              ? 'Ese archivo ya estaba importado: no se agregó nada'
              : r.tenencia
                ? 'Tenencia importada: el rendimiento sale solo de la conciliación'
                : `Extracto importado: ${r.nuevos} movimiento(s) nuevo(s)${r.movimientos !== undefined ? ` de ${r.movimientos}` : ''}${(r.cuentas?.length ?? 0) > 1 ? ` en ${r.cuentas!.length} cuentas` : ''}${r.aRevisar ? ` · ${r.aRevisar} a revisar` : ''}`,
        ),
      reclasificarMovimiento: async (id, cat, cta, apr) =>
        (await accion(() => fuente.reclasificarMovimiento(id, cat, cta, apr, usuario).then(() => true), apr ? 'Reclasificado. Regla aprendida: la próxima vez entra sola' : 'Reclasificado')) === true,
      asignarContraparte: async (id, cuentaId) =>
        (await accion(() => fuente.asignarContraparte(id, cuentaId, usuario).then(() => true), cuentaId ? 'Contraparte asignada: la conciliación del fondo ya la descuenta' : 'Contraparte quitada')) === true,
      marcarSinMovimientos: async (c, f, conf) =>
        (await accion(() => fuente.marcarSinMovimientos(c, f, conf, usuario).then((s) => s), (s) => `Sin movimientos el ${fmtFecha(f)}: se repitió el saldo ${money(s)}`)) !== null,
      registrarSaldo: async (c, f, s, o) =>
        (await accion(() => fuente.registrarSaldo(c, f, s, o, usuario).then(() => true), o === 'TENENCIA' ? 'Tenencia cargada: el rendimiento sale solo de la conciliación' : 'Saldo cargado')) === true,
      generarComprobanteGastos: async (c, f) => {
        await accion(() => fuente.generarComprobanteGastos(c, f, usuario), (id) => (id ? 'Comprobante de gastos generado: queda para aprobar, ya nace pagado' : 'Ese día no hubo gastos facturables del banco'))
      },
      generarAsientoBancario: async (c, f) => {
        await accion(() => fuente.generarAsientoBancario(c, f, usuario), (id) => (id ? 'Asiento del día generado: queda pendiente de subir a Xubio' : 'Ese día no hubo nada para el asiento'))
      },
      emitirCheque: async (c) => (await accion(() => fuente.emitirCheque(c, usuario), 'Cheque emitido: el Flujo lo proyecta en su fecha de pago')) !== null,
      marcarChequeDebitado: async (id, nro, f) =>
        (await accion(() => fuente.marcarChequeDebitado(id, nro, f, usuario).then(() => true), `Cheque marcado debitado el ${fmtFecha(f)}: pasa a real en el Flujo`)) === true,
      cambiarEstadoCheque: async (id, e, m) => (await accion(() => fuente.cambiarEstadoCheque(id, e, m, usuario).then(() => true), e === 'EMITIDO' ? 'Cheque vuelto a abrir' : 'Estado del cheque cambiado; queda registrado quién y por qué')) === true,
      anularCheque: async (id, m) => (await accion(() => fuente.anularCheque(id, m, usuario).then(() => true), 'Cheque anulado; queda registrado quién y por qué')) === true,
      marcarAnulacionXubioManual: async (t, id, nota) =>
        (await accion(() => fuente.marcarAnulacionXubioManual(t, id, nota, usuario).then(() => true), 'Anulación en Xubio marcada como hecha a mano, con tu nombre y la nota')) === true,
      correrEnviosBancos: (enSeco) =>
        accion(
          () => fuente.correrEnviosBancos(enSeco, usuario),
          (r) =>
            r.omitido
              ? `No se corrió: ${r.omitido}`
              : `${r.real ? 'Envío a Xubio' : 'Prueba en seco'}: ${r.items.length} procesado(s)${r.items.some((i) => i.estado === 'ERROR') ? ` · ${r.items.filter((i) => i.estado === 'ERROR').length} con error` : ''}`,
        ),
      ajustarLineaFlujo: async (ref, c, m) =>
        (await accion(() => fuente.ajustarLineaFlujo(ref, c, m, usuario).then(() => true), c.eliminar ? 'Línea eliminada del Flujo (se puede restaurar)' : c.fecha ? `Línea movida al ${fmtFecha(c.fecha)}` : 'Importe cambiado')) === true,
      moverLineasFlujo: async (refs, f, m) => {
        let hechas = 0
        try {
          for (const ref of refs) {
            await fuente.ajustarLineaFlujo(ref, { fecha: f }, m, usuario)
            hechas++
          }
          await recargarTrasAccion()
          toast(`${hechas} líneas movidas al ${fmtFecha(f)}`)
          return true
        } catch (e) {
          await recargarTrasAccion()
          toast(`Se movieron ${hechas} de ${refs.length} líneas. La siguiente no se pudo mover: ${e instanceof Error ? e.message : String(e)}`, 'error')
          return false
        }
      },
      restaurarLineaFlujo: async (ref) => (await accion(() => fuente.restaurarLineaFlujo(ref, usuario).then(() => true), 'Línea restaurada: vuelve a como la calcula el sistema')) === true,
      crearProyeccion: async (p) => (await accion(() => fuente.crearProyeccion(p, usuario), 'Proyección creada')) !== null,
      cambiarProyeccion: async (id, oc, alcance, acc, cambio, m) =>
        (await accion(
          () => fuente.cambiarProyeccion(id, oc, alcance, acc, cambio, m, usuario).then(() => true),
          acc === 'BORRAR' ? (alcance === 'DESDE_ESTA' ? 'Proyección cortada: esta y las siguientes ya no están' : 'Esa ocurrencia quedó fuera del Flujo') : alcance === 'DESDE_ESTA' ? 'Cambio guardado: vale para esta y las siguientes' : 'Cambio guardado solo para esta ocurrencia',
        )) === true,
      marcarFilaFlujo: async (filaId, manual, pf) => (await accion(() => fuente.marcarFilaFlujo(filaId, manual, pf, usuario).then(() => true), 'Fila actualizada')) === true,
      sacarFotoFlujo: (forzar) => accion(() => fuente.sacarFotoFlujo(forzar, usuario), (r) => r.map((x) => `${x.unidad}: ${x.resultado}`).join(' · ') || 'No hay unidades para sacar la foto'),
      cargarGastosMes: (unidadId, anio, mes, archivo, lineas) =>
        accion(() => fuente.cargarGastosMes(unidadId, anio, mes, archivo, lineas, usuario), (r) => `Planilla cargada: ${r.lineas} renglones · ${r.conFactura} con factura · ${r.pendientes} pendientes de factura · ${r.salteadas} salteados (vencidos o sin fecha)`),
      cancelarProyeccion: async (id, m) => (await accion(() => fuente.cancelarProyeccion(id, m, usuario).then(() => true), 'Proyección cancelada')) === true,
      cambiarEstadoProyeccion: async (id, estado) => (await accion(() => fuente.cambiarEstadoProyeccion(id, estado, usuario).then(() => true), estado === 'PAUSADA' ? 'Proyección pausada' : 'Proyección activada')) === true,
      definirPagoFactura: async (id, t, pct, u) => (await accion(() => fuente.definirPagoFactura(id, t, pct, u, usuario).then(() => true), 'Forma de pago guardada: el Flujo la proyecta en tramos')) === true,
      toasts,
      toast,
      cerrarToast,
      proveedor: (id) => catalogos.proveedores.find((p) => p.id === id),
      empresa: empresaDe,
    }
  }, [empresaElegida, setEmpresaActiva, fuente, cargando, facturas, pagos, auditoria, documentos, catalogos, espejo, hojaActiva, tesoreriaVista, aprobacionDelDia, refrescando, usuario, toasts, toast, cerrarToast, accion, recargar])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore fuera del provider')
  return s
}

/**
 * Selector de empresa de una pantalla (Bancos, Cheques, Vencimientos, Flujo): si arriba hay una empresa elegida, manda esa
 * y el selector de la pantalla la cambia para todo el sistema; si no, cada pantalla lleva la suya.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useEmpresaLocal(todas: string): [string, (id: string) => void] {
  const { empresaActiva, setEmpresaActiva } = useStore()
  const [local, setLocal] = useState(todas)
  return [empresaActiva || local, (id) => (empresaActiva ? (setEmpresaActiva(id === todas ? '' : id), setLocal(todas)) : setLocal(id))]
}

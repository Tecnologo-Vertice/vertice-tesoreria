// Modelo de dominio de la demo. Es el borrador del esquema de la base nueva:
// cada tipo acá se corresponde con una tabla en docs/historico/02-modelo-datos.md.

export type Erp = 'XUBIO' | 'RALPHARMA' | 'NINGUNO'

export interface Empresa {
  id: string
  nombre: string
  corto: string
  cuit: string
  erp: Erp
  /** La organización (el cliente) dueña de la empresa. Sin dato en modo demo. */
  organizacionId?: string
}

export interface Proveedor {
  id: string
  nombre: string
  cuit: string
  email: string
  categoriaVertice: CategoriaVertice
  cuentaHabitual?: string
}

export type CategoriaVertice =
  | 'PROVEEDOR'
  | 'PRESTADOR_MEDICO'
  | 'FINANCIERA'
  | 'IMPUESTOS_SERVICIOS'
  | 'INSUMOS_MEDICOS'

export type TipoComprobante = 'Factura A' | 'Factura B' | 'Factura C' | 'Factura M' | 'Nota de Crédito'

export type EstadoFactura =
  | 'PENDIENTE_APROBACION'
  | 'PARA_PAGAR'
  | 'PAGADA_PARCIAL'
  | 'PAGADA'
  | 'RECHAZADA'
  | 'ERROR'

export type EstadoXubio = 'PENDIENTE' | 'SUBIDA' | 'ERROR' | 'SIN_ERP' | 'PENDIENTE_RALPHARMA' | 'CARGADA_RALPHARMA'

export type MetodoPago = 'TRANSFERENCIA' | 'CHEQUE' | 'ECHEQ' | 'DEBITO' | 'TARJETA' | 'CAJA'

/** Una línea de "con qué se paga" una factura (0066). Cheque y E-cheq llevan días; Transferencia, CBU/alias y CUIT. */
export interface MetodoPagoLinea {
  metodo: MetodoPago
  dias?: number
  cbu?: string
  cuit?: string
  importe?: number
  nota?: string
}

export type Origen = 'GMAIL' | 'DRIVE' | 'MANUAL'

export interface Factura {
  id: string
  empresaId: string
  proveedorId: string
  tipo: TipoComprobante
  puntoVenta: number
  numero: number
  fecha: string // ISO
  vencimiento: string // ISO
  /** Vencimiento que traía la factura, guardado una sola vez al aprobar con fecha de pago (0041). */
  vencimientoFactura?: string
  neto: number
  iva: number
  percepciones: number
  total: number
  cae: string
  caeVencimiento: string
  origen: Origen
  estado: EstadoFactura
  estadoXubio: EstadoXubio
  validacionOk: boolean
  motivoValidacion?: string
  categoriaVertice: CategoriaVertice
  cuentaContable?: string
  metodoPago?: MetodoPago
  diasCheque?: number
  /** Todos los métodos con los que se paga (0066). Vacío o ausente: la factura solo tiene el método de arriba (ver metodosDeFactura). */
  metodosPago?: MetodoPagoLinea[]
  /** Pagado en pesos: es el dato de verdad. pagadoPct es solo para mostrar. */
  pagado: number
  pagadoPct: number
  driveUrl?: string
  /** PDF en el bucket privado "facturas" (facturas que entraron por el sistema nuevo). */
  pdfPath?: string
  /** Avisos que no bloquean: redondeo, Factura M, CAE vencido después de emitir. */
  advertencia?: string
  /** Facturas parecidas de la misma empresa (mismo proveedor, total ±$1, fecha ±5 días): solo aviso, no bloquea (0042). */
  posibleDuplicado?: string
  /** Control de CUIT del proveedor (0053): si no pasa, no se puede vincular ni pagar. Solo facturas aprobadas sin pagar del todo. */
  controlCuit?: { pasa: boolean; bloquea: boolean; motivo?: string; aviso?: string; codigos?: string[] }
  /** Categoría genérica que sugirió la IA. No es la cuenta contable. */
  categoriaIa?: string
  /** Id en Xubio (para imputar pagos) y por qué falló la última subida. */
  xubioId?: string
  xubioError?: string
  /** Quién confirmó la carga en Ralpharma (empresas sin Xubio). */
  ralpharmaPor?: string
  ralpharmaEn?: string
  aprobadoPor?: string
  aprobadoEn?: string
  /** Facturas copiadas de la hoja real: HOJA mientras nadie la toque en el sistema nuevo. */
  gestion?: 'HOJA' | 'SISTEMA'
  /** Datos completos del comprobante, para editarlos a mano (como la tarjeta del dashboard de producción). */
  letra?: string
  exento?: number
  percepcionesJson?: Percepcion[]
  moneda?: string
  cotizacion?: number
  codigoProducto?: string
  /** Fecha que va a Xubio como fiscal cuando la del comprobante cae antes del cierre contable (0073). */
  fechaContable?: string
  /** Cuándo entró al sistema: marca de "Nueva" y orden "más nuevo primero". */
  creadoEn?: string
  /** Notas de crédito: lo que queda por aplicar a facturas del mismo proveedor y empresa. */
  saldoNc?: number
  /** Aprobada como ya pagada sin banco: Tesorería solo tiene que adjuntar el comprobante. */
  yaPagadaSegunAdmin?: string
  /** "Preparado en Gmail dd/mm/aaaa hh:mm" (mail al proveedor armado y abierto por Tesorería). */
  mailEnviado?: string
  /** Links de comprobantes de pago guardados en la fila de la factura (URLS_COMPROBANTE_PAGO_JSON del Apps Script). Se suman al mail al proveedor. */
  comprobantesPago?: { url: string; nombre?: string }[]
  /** Notas de crédito aplicadas a esta factura. */
  ncAplicadas?: { ncId: string; importe: number }[]
  /** Forma de pago (definir_pago_factura): cuenta corriente, anticipado o anticipo % + cuenta corriente. */
  tipoPago?: TipoPagoFactura
  /** Con ANTICIPO_PARCIAL: el porcentaje que se paga por adelantado (el resto, al vencimiento). */
  anticipoPct?: number
  /** Fecha de pago programada (la que mueve el Flujo). No es el vencimiento. */
  fechaPago?: string
  /** Pestaña del Flujo donde cae. Sin dato: la unidad por defecto de la empresa. */
  unidadId?: string
}

export type TipoPagoFactura = 'CUENTA_CORRIENTE' | 'ANTICIPADO' | 'ANTICIPO_PARCIAL'

export interface Percepcion {
  nombre: string
  importe: number
}

export type EstadoDocumento = 'PENDIENTE' | 'LEYENDO' | 'LEIDO' | 'DUPLICADO' | 'ERROR' | 'DESCARTADO'

/** Un archivo que entró al sistema (adjunto de mail, carga manual, Drive) y espera o ya tuvo su lectura. */
export interface Documento {
  id: string
  origen: Origen
  nombre: string
  estado: EstadoDocumento
  error?: string
  remitente?: string
  asunto?: string
  cargadoPor?: string
  recibidoEn: string
  intentos: number
  storagePath: string
  facturaId?: string
}

export type FormaCargaXubio = 'ORDEN_PAGO' | 'SALIDA_FONDOS' | 'ASIENTO_MANUAL'

export type EstadoPago = 'CARGADO' | 'REVISADO' | 'CONTABILIZADO' | 'CONCILIADO' | 'PENDIENTE_RALPHARMA' | 'ANULADO'

export type OrigenSugerencia = 'REGLA' | 'IA' | 'MANUAL'

export interface Pago {
  id: string
  empresaId: string
  proveedorId?: string
  fecha: string
  importe: number
  medio: MetodoPago
  cuentaOrigen: string
  bancoDestino?: string
  numeroCheque?: string
  fechaAcreditacion?: string
  facturaIds: string[]
  descripcion: string
  observaciones?: string
  cuentaContable?: string
  sugerenciaOrigen?: OrigenSugerencia
  sugerenciaConfianza?: number
  formaCargaXubio: FormaCargaXubio
  estado: EstadoPago
  comprobante: string
  cargadoPor: string
  cargadoEn: string
  contabilizadoPor?: string
  contabilizadoEn?: string
  xubioId?: string
  mailProveedorEnviado?: boolean
  /** Pagos copiados de la hoja real (producción). gestion SISTEMA = ya se tocó en el sistema nuevo. */
  hojaId?: string
  gestion?: 'HOJA' | 'SISTEMA'
  /** Link de Drive del comprobante (pagos de la hoja); los del sistema nuevo usan `comprobante` (Storage). */
  comprobanteUrl?: string
  bancoOrigen?: string
  numeroCuenta?: string
  proveedorDestino?: string
  /** Transferencia entre cuentas propias cargada como pago (0062): asiento manual, cuentaContable = banco de destino. */
  entreCuentas?: boolean
  tipoCheque?: string
  /** Proyección del Flujo que cubre este pago (0041): cuál, qué ocurrencia, cuánto descontó y si la dio de baja. */
  proyeccionId?: string
  proyeccionOcurrencia?: string
  proyeccionImporte?: number
  proyeccionBaja?: boolean
  /** Lectura del comprobante por la IA: OK · MANUAL_OK · ERROR_n · REVISION_MANUAL. */
  estadoExtraccion?: string
  /** El comprobante dice un importe y Tesorería cargó otro. */
  avisoImporte?: string
  /** Qué pasó en Xubio (texto de producción o del envío en seco). */
  detalleXubio?: string
  /** CARGAR_A_MANO: lo carga el robot de e-cheqs (0039); no se contabiliza por API. */
  estadoXubioPago?: string
  /** Cuándo se reservó para enviarlo a Xubio. Con fecha y sin contabilizar = envío sin confirmar (trabado). */
  envioXubioEn?: string
  /** Anulado: quién, cuándo y por qué. */
  anuladoPor?: string
  anuladoEn?: string
  motivoAnulacion?: string
  /** FACTURA, SIN_FACTURA (nunca va a tener factura) o SIN_FC_ESPERA (espera su factura; ver esperaFactura). */
  tipoPago?: string
  facturaAsociada?: string
  /** Otros pagos que parecen el mismo (mismo importe, empresa y destino a ±3 días). Es un aviso, no bloquea. */
  posibleDuplicado?: string
  /** Qué pasó con su fila en Cheques al cargar el pago con cheque o e-cheq. */
  avisoCheque?: string
  /** Pago registrado al aprobar una factura "ya pagada": falta el comprobante. */
  faltaComprobante?: boolean
  /** N° de la orden de pago (o del asiento) que le dio Xubio: lo trae el servidor a las 9 y a las 14 h o se carga a mano. */
  numeroOp?: string
  numeroOpOrigen?: 'XUBIO' | 'MANUAL'
}

export interface CuentaOrigen {
  id: string
  empresaId: string
  nombre: string
  saldo: number
  /** Datos de Xubio (Xubio_Cuentas_Origen): 1 caja · 2 banco · 4 e-cheq emitidos. */
  xubioId?: string
  tipoCuenta?: number
  /** Cuántas veces se usó en los últimos 180 días: ordena la lista. */
  usos?: number
  /** Banco y número de la cuenta, si están cargados: ayudan a reconocerla en un comprobante. */
  banco?: string
  numero?: string
}

export interface Auditoria {
  id: string
  fecha: string
  usuario: string
  rol: Rol
  accion: string
  entidad: 'FACTURA' | 'PAGO' | 'SISTEMA' | 'CHEQUE' | 'MOVIMIENTO' | 'CUENTA' | 'PROYECCION' | 'FLUJO'
  entidadId: string
  detalle: string
  /** Empresa del movimiento, cuando la base la conoce. Los generales (sistema) no tienen. */
  empresaId?: string
}

export type Rol = 'TESORERIA' | 'ADMINISTRACION' | 'APROBADOR' | 'DIRECCION' | 'CONTROLLER' | 'ADMIN' | 'RESPONSABLE_UNIDAD'

/** Interruptor "la app toma el control" (0067): si la hoja del Apps Script sigue conviviendo con la app, y cuánto queda marcado como "de la hoja". */
export interface EstadoConvivencia {
  hojaActiva: boolean
  terminadaEn?: string
  terminadaPor?: string
  facturasHoja: number
  pagosHoja: number
  pagosHojaCargados: number
  /** Pagos de la hoja con una OP que ya tiene otro pago del sistema (al tocarlos van a pedir resolver la repetida). Solo al terminarla. */
  opRepetidas?: number
}

/** Última copia de una pestaña de la hoja real (espejo, solo en modo conectado). */
export interface EstadoEspejo {
  hoja: string
  ultimaEn: string
  filas: number
  nuevas: number
  actualizadas: number
  omitidas: number
  detalle: { fila?: number; id?: string; motivo: string }[]
}

export interface Usuario {
  nombre: string
  rol: Rol
  email: string
  /** Ids de las empresas de las que se ocupa (0048). Sin definir o null = todas las que ve. */
  empresasACargo?: string[] | null
  /** Unidades del Flujo a las que está limitada la persona (0072). Sin definir o null = las de sus empresas. */
  unidades?: string[] | null
}

/** Un egreso proyectado de hoy de una unidad, con la aprobación que lo cubre (0072). El importe va en positivo. */
export interface EgresoHoy {
  origenTipo: string
  origenId: string
  ocurrencia: string
  fila?: string
  contraparte?: string
  concepto?: string
  importe: number
  /** Vacío = pendiente de aprobar. */
  aprobacionId?: string
  importeAprobado?: number
  /** Lo que falta aprobar: todo si nunca se aprobó, la diferencia si subió después, 0 si está aprobado. */
  pendiente: number
  /** Es el pago de facturas que ya se aprobaron hoy: no hace falta aprobarlo de nuevo. */
  cubierta: boolean
}

export interface AprobacionFlujo {
  id: string
  unidadId: string
  dia: string
  tipo: 'DIA' | 'COMPLEMENTO'
  aprobadoPor: string
  aprobadoEn: string
  total: number
  cantidad: number
  mailEstado: 'PENDIENTE' | 'ENVIADO' | 'EN_SECO' | 'SIN_PROVEEDOR' | 'ERROR'
  lineas: { origenTipo: string; origenId: string; ocurrencia: string; contraparte?: string; concepto?: string; importe: number; importePrevio?: number }[]
}

export interface AprobacionDia {
  /** False si la base todavía no tiene la 0072. */
  disponible: boolean
  egresos: EgresoHoy[]
  /** Las últimas de la unidad, la más nueva primero. */
  historial: AprobacionFlujo[]
}

export interface LecturaComprobante {
  banco: string
  importe: number
  fecha: string
  medio: MetodoPago
  numeroCheque?: string
  bancoDestino?: string
  beneficiario?: string
  /** CUIT o CUIL de quien cobra, solo dígitos, si el comprobante lo trae. */
  cuitBeneficiario?: string
  /** Quien hizo el pago (una empresa del grupo) y su CUIT: con esto se elige la empresa. */
  pagador?: string
  cuitPagador?: string
  /** Número de cuenta o CBU del que salió la plata: desempata entre dos cuentas del mismo banco. */
  cuentaOrigenNumero?: string
  referencia?: string
  confianza: number
  /** Solo en la demo: no hubo lectura de IA (se subió un archivo propio sin servidor). */
  simulada?: boolean
}

export interface ComprobanteEjemplo {
  id: string
  nombre: string
  descripcion: string
  lectura: LecturaComprobante
}

// ---------------------------------------------------------------- Tesorería sin planillas (migraciones 0023 a 0027)

/** Una pestaña del Flujo (Beratung S/Dax, Dax Salud, India…). */
export interface Unidad {
  id: string
  empresaId: string
  nombre: string
  porDefecto: boolean
  orden: number
}

export type ClaseCuenta = 'CC' | 'CA' | 'FCI' | 'REMUNERADA' | 'BILLETERA' | 'CAJA' | 'ECHEQ' | 'TARJETA'

/** cuentas_origen con los datos de banco (0023). */
export interface CuentaBancaria {
  id: string
  empresaId: string
  unidadId?: string
  nombre: string
  banco?: string
  clase: ClaseCuenta
  /** Rinde todos los días (Mercado Pago, remunerada): "Sin movimientos" pide confirmación. */
  rindeDiario: boolean
  requiereExtracto: boolean
  cuentaMadreId?: string
  orden: number
  /** Tipo de cuenta de Xubio (1 caja, 2 banco, 4 cheques emitidos). Las que vinieron del catálogo de Xubio no tienen bien la clase. */
  tipoCuenta?: number
}

/** Cuentas de las que se sube extracto: bancos, billeteras y fondos. La caja y las chequeras de cheques emitidos no tienen extracto. */
export const llevaExtracto = (c: Pick<CuentaBancaria, 'clase' | 'tipoCuenta'>) => c.clase !== 'CAJA' && c.clase !== 'ECHEQ' && c.tipoCuenta !== 1 && c.tipoCuenta !== 4

export type CategoriaMovimiento =
  | 'SIN_CLASIFICAR'
  | 'PAGO'
  | 'COBRO'
  | 'IMPUESTO'
  | 'GASTO_BANCARIO'
  | 'FCI'
  | 'FCI_RENDIMIENTO'
  | 'TRANSFERENCIA_PROPIA'
  | 'CHEQUE_PAGADO'
  | 'INTERESES'
  | 'PRESTAMO'
  | 'INFORMATIVO'
  | 'REMUNERACIONES'
  | 'HONORARIOS'

export type EstadoMovimiento = 'A_REVISAR' | 'PENDIENTE' | 'CONTABILIZADO' | 'CARGADO_A_MANO' | 'INFORMATIVO' | 'IGNORADO'
export type DestinoXubio = 'COMPROBANTE' | 'ASIENTO' | 'NINGUNO'

export interface MovimientoBancario {
  id: string
  empresaId: string
  cuentaId: string
  fecha: string
  descripcion: string
  importe: number
  referencia?: string
  numeroCheque?: string
  categoria: CategoriaMovimiento
  cuentaContable?: string
  destinoXubio: DestinoXubio
  componente?: 'NETO' | 'IVA' | 'PERCEPCION_IVA' | 'PERCEPCION_IIBB'
  estado: EstadoMovimiento
  /** Otra cuenta propia (FCI, remunerada, transferencia entre cuentas). */
  contraparteCuentaId?: string
  pagoId?: string
  cobroId?: string
  chequeId?: string
  /** Comprobante "Extracto Bancario" donde quedó. */
  facturaId?: string
  /** Asiento del día (o complementario) donde quedó. */
  asientoId?: string
  /** Solo demo: a quién se le pagó o quién cobró (en la base sale del pago o del cobro). */
  contraparte?: string
  revisadoPor?: string
}

export type OrigenSaldo = 'EXTRACTO' | 'TENENCIA' | 'SIN_MOVIMIENTOS' | 'MANUAL'

export interface SaldoBancario {
  cuentaId: string
  fecha: string
  saldo: number
  origen: OrigenSaldo
}

/** REVISAR: un FCI o remunerada "rindió" más del 1 % en un día: falta una suscripción o un rescate (0031). */
export type EstadoConciliacion = 'OK' | 'DIFERENCIA' | 'REVISAR' | 'SIN_EXTRACTO' | 'SIN_MOVIMIENTOS' | 'PRIMER_SALDO'

/** Una fila de la vista conciliacion_bancaria: banco vs calculado vs Xubio, por cuenta y día. */
export interface Conciliacion {
  empresaId: string
  unidadId?: string
  cuentaId: string
  cuenta: string
  clase: ClaseCuenta
  fecha: string
  fechaAnterior?: string
  saldoAnterior?: number
  creditos: number
  debitos: number
  movimientos: number
  saldoCalculado?: number
  saldoExtracto?: number
  origen?: OrigenSaldo
  diferencia?: number
  rendimiento?: number
  saldoXubio?: number
  diferenciaXubio?: number
  estado: EstadoConciliacion
}

/** Comprobante "Extracto Bancario" (0999X-AAAAMMDD, X = dígito de la cuenta) o asiento del día, por cuenta y fecha. */
export interface DocumentoBancario {
  id: string
  tipo: 'COMPROBANTE' | 'ASIENTO'
  cuentaId: string
  fecha: string
  numero?: string
  total?: number
  estado: string
  estadoXubio?: string
  /** Asiento complementario del día (0040): lo que llegó después de que el asiento del día subió a Xubio. */
  complemento?: boolean
}

/** Un FCI con tenencia un día en que su banco no tiene movimientos ni extracto (vista avisos_fci, 0040). */
export interface AvisoFci {
  cuentaId: string
  cuenta: string
  madre: string
  fecha: string
  detalle: string
}

/** Saldo de una cuenta un día hábil; arrastrado = repite el del día anterior con saldo (saldos_arrastrados, 0040). */
export interface SaldoArrastrado {
  cuentaId: string
  fecha: string
  saldo: number
  arrastrado: boolean
  saldoDe?: string
}

export interface Extracto {
  id: string
  cuentaId: string
  archivo: string
  desde?: string
  hasta?: string
  movimientos: number
  nuevos: number
  importadoPor: string
  importadoEn: string
}

export type TipoCheque = 'FISICO' | 'ECHEQ' | 'PAGARE'
export type EstadoCheque = 'EMITIDO' | 'ENTREGADO' | 'DEBITADO' | 'ANULADO' | 'RECHAZADO' | 'DEVOLUCION' | 'VENCIDO' | 'ROLL'

export interface Cheque {
  id: string
  empresaId: string
  cuentaId: string
  tipo: TipoCheque
  numero: string
  acreedor?: string
  proveedorId?: string
  beneficiario: string
  importe: number
  fechaEmision: string
  fechaPago: string
  estado: EstadoCheque
  origen: 'PAGO' | 'FINANCIERA' | 'MANUAL'
  debitadoEn?: string
  marcadoPor?: string
  anuladoPor?: string
  motivoAnulacion?: string
  /** Anulado en el sistema: si falta anularlo en Xubio (PENDIENTE/ERROR) o ya está (HECHA). */
  anulacionXubio?: 'PENDIENTE' | 'HECHA' | 'ERROR'
  /** Anulación hecha a mano en Xubio (0029): quién y la nota. */
  anulacionManualPor?: string
  anulacionManualNota?: string
  observaciones?: string
  /** Débito del cheque en Xubio (VBI+ v158): id del movimiento en Xubio si ya se registró. */
  xubioDebitoId?: string
  /** Lo que devolvió el robot al debitarlo en Xubio (0039): estado, modo (prueba/real) y detalle. */
  robotDebitoEstado?: string
  robotDebitoModo?: string
  robotDebitoDetalle?: string
  /** Pagos del lote que cubre (cheques_pagos). */
  pagos: { pagoId: string; importe: number }[]
}

export type SeccionFlujo =
  | 'INGRESOS_OPERATIVOS'
  | 'COSTOS'
  | 'GASTOS_OPERATIVOS'
  | 'IMPUESTOS'
  | 'CAPEX'
  | 'INGRESOS_FINANCIEROS'
  | 'TOMA_DEUDA'
  | 'DEVOLUCION_DEUDA'
  | 'SOCIOS'
  | 'INTERCOMPANY'
  | 'ENTRE_CUENTAS'
  | 'SIN_CLASIFICAR'

export interface FilaFlujo {
  id: string
  unidadId: string
  orden: number
  tipo: 'SECCION' | 'CUENTA' | 'APERTURA' | 'INTERNO'
  seccion: SeccionFlujo
  etiqueta: string
  cuentaContable?: string
  padreId?: string
  mueveCaja: boolean
  /** Fila MANUAL (0038): el importe se carga a mano de un día, sin recurrencia. */
  manual?: boolean
  /** Fila donde caen las personas físicas pagadas desde esta unidad (0038): Consultorios en Dax Salud. */
  personaFisica?: boolean
}

export type OrigenLinea = 'PAGO' | 'CHEQUE' | 'COBRO' | 'MOVIMIENTO' | 'RENDIMIENTO' | 'FACTURA' | 'PROYECCION' | 'HISTORICO'

/** Una línea de la vista flujo_lineas. Cada celda de la grilla es la suma de sus líneas. */
export interface LineaFlujo {
  empresaId: string
  unidadId: string
  filaId: string
  origenTipo: OrigenLinea
  origenId: string
  /** ANTICIPO · SALDO (facturas) · CHEQUE · fecha (proyecciones) · PAGO, MOVIMIENTO, CONTRAPARTE… (real). */
  ocurrencia: string
  naturaleza: 'REAL' | 'PROYECTADO'
  fecha: string
  fechaCalculada: string
  importe: number
  contraparte?: string
  concepto?: string
  vencido: boolean
  ajustada: boolean
  editable: boolean
}

/** Identifica una línea proyectada para moverla, editarla, eliminarla o restaurarla. */
export interface RefLinea {
  origenTipo: 'FACTURA' | 'CHEQUE' | 'PROYECCION'
  origenId: string
  ocurrencia: string
}

export type EstadoControlFlujo = 'OK' | 'F' | 'PRIMER_SALDO'

/** Vista flujo_control: el cambio en los bancos contra lo real del período, por unidad y día. */
export interface ControlFlujo {
  unidadId: string
  fecha: string
  fechaAnterior?: string
  saldoAnterior?: number
  saldoBancos: number
  realDelPeriodo: number
  diferencia: number
  estado: EstadoControlFlujo
}

/** flujo_saldo_actual_entre (0042): bancos del día hábil anterior − cheques del día − pagos del día, por unidad y día. */
export interface SaldoActual {
  unidadId: string
  fecha: string
  fechaAnterior: string
  saldoBancosAnterior?: number
  cuentas: number
  cuentasConSaldo: number
  chequesDelDia: number
  pagosDelDia: number
  /** Sin todos los saldos del día anterior no hay saldo actual. */
  saldoActual?: number
  completo: boolean
}

export type Recurrencia = 'UNICA' | 'SEMANAL' | 'QUINCENAL' | 'MENSUAL'

export interface Proyeccion {
  id: string
  empresaId: string
  unidadId: string
  filaId: string
  concepto: string
  /** Con signo: negativo = egreso. */
  importe: number
  fechaInicio: string
  recurrencia: Recurrencia
  diaMes?: number
  hasta?: string
  cuotas?: number
  ajustePctMensual: number
  estado: 'ACTIVA' | 'PAUSADA' | 'CANCELADA'
  origen: 'MANUAL' | 'GASTO_FIJO' | 'PLAN_PAGO' | 'PRESTAMO' | 'SUELDOS' | 'COBRANZA' | 'PLANILLA_GASTOS'
  nota?: string
  creadoPor: string
}

/** Foto mensual de la proyección (0038): cómo se veía el mes de una unidad el día que se sacó, por día. */
export interface FotoFlujo {
  unidadId: string
  /** aaaa-mm */
  mes: string
  dia: string
  ingresosOperativos: number
  costos: number
  gastosOperativos: number
  impuestos: number
  subtotal: number
  socios: number
  intercompany: number
  variacionCaja: number
  parcial: boolean
  tomadaEn: string
  tomadaPor: string
}

// ---------------------------------------------------------------- Gastos del mes y alertas del Flujo (0050)

/** Qué hizo la carga con el renglón de la planilla GASTOS: cruzó con una factura, quedó pendiente de factura o se salteó (vencido). */
export type ResultadoGastoMes = 'CON_FACTURA' | 'PENDIENTE' | 'SALTEADA'
/** Control ±1 %: CUADRA, DIFERENCIA (cruzó pero el importe se pasa), SIN_DATO (carga anterior a 0050), SIN_FACTURA o SALTEADA. */
export type EstadoGastoMes = 'CUADRA' | 'DIFERENCIA' | 'SIN_DATO' | 'SIN_FACTURA' | 'SALTEADA'

/** gastos_mes_control_vista (0050): un renglón de la planilla GASTOS cargada y su control contra la factura. */
export interface GastoMes {
  id: string
  empresaId: string
  unidadId: string
  unidad: string
  anio: number
  mes: number
  archivo?: string
  orden: number
  hoja?: string
  nombre: string
  cuit?: string
  factura?: string
  importe: number
  fecha?: string
  pami: boolean
  fila?: string
  resultado: ResultadoGastoMes
  fechaFlujo?: string
  facturaNumero?: string
  facturaProveedor?: string
  importeFactura?: number
  diferencia?: number
  diferenciaPct?: number
  estado: EstadoGastoMes
  cargadoPor: string
  cargadoEn: string
}

/** gastos_mes_control: las filas y los meses donde manda la planilla (en ellos lo del Flujo sale de la planilla). */
export interface ControlGastoMes {
  unidadId: string
  empresaId: string
  fila: string
  /** MM/AAAA */
  mes: string
  archivo?: string
}

export type TipoAlertaFlujo = 'FLUJO_F' | 'SIN_EXTRACTO' | 'EXTRACTO_ATRASADO'

/** alertas_flujo (0050): lo que VBI+ avisa por mail cada hora (verificarAlertasFlujo). */
export interface AlertaFlujo {
  empresaId: string
  unidadId?: string
  tipo: TipoAlertaFlujo
  clave: string
  fecha?: string
  sujeto: string
  detalle: string
  importe?: number
  /** 1 urgente, 2 para revisar. */
  gravedad: number
}

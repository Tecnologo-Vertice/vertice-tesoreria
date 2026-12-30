// Armado de comprobantes para Xubio, sin llamadas de red (se prueba con Node: netlify/pruebas/xubio.prueba.mts).
// La factura de compra replica construirFacturaCompra_ de Code.gs, que ya sube facturas reales en producción.
// El pago dentro de la factura ("camino B", docs/08) usa TransaccionOrdenPagoItems de la especificación
// oficial de la API (https://xubio.com/API/1.1/swagger.json): es la ÚNICA forma de que un pago quede
// imputado a su factura por API; PagoBean (orden de pago) no tiene campo para tildar facturas.

export interface Ref {
  ID: number
  id: number
  nombre: string
  codigo: string
}

export const MONEDA_ARS = { ID: -2, nombre: 'Pesos Argentinos', codigo: 'PESOS_ARGENTINOS', id: -2 }
export const CIRCUITO = { ID: -2, nombre: 'default', codigo: 'DEFAULT', id: -2 }
const VACIO = { ID: 0, nombre: '', codigo: '', id: 0 }

/** XUBIO_MAPA_TIPO_COMPROBANTE de Code.gs. Acepta "Nota de Crédito A" además de "Nota de Crédito". */
export function tipoComprobante(tipo: string): number {
  const t = tipo.trim().toLowerCase()
  if (/^factura [abcemt]$/.test(t)) return 1
  if (t.startsWith('nota de crédito') || t.startsWith('nota de credito')) return 3
  if (t.startsWith('nota de débito') || t.startsWith('nota de debito')) return 2
  if (t.startsWith('recibo')) return 6
  // Comprobante de gastos bancarios que sale del extracto (09990-AAAAMMDD). VBI+ lo sube con tipo 8.
  if (t === 'extracto bancario') return 8
  return 0
}

/** "A-00105-02121138": el formato con que Code.gs sube y con el que Xubio la muestra. */
export function numeroDocumento(letra: string | null | undefined, puntoVenta: number, numero: number): string {
  const l = (letra ?? '').trim().toUpperCase()
  return `${l ? l + '-' : ''}${String(puntoVenta).padStart(5, '0')}-${String(numero).padStart(8, '0')}`
}

/** Una percepción como la guarda la factura (`provincia` solo en las IIBB leídas desde 2026-12-25; antes va dentro del nombre). */
export interface PercepcionJson {
  nombre?: string
  codigo?: string
  descripcion?: string
  importe?: number
  tipo?: string
  cuenta?: string
  provincia?: string
}

export interface FacturaParaXubio {
  id: string
  tipo: string
  letra: string | null
  punto_venta: number
  numero: number
  fecha: string
  /** (0073) La cargada al corregir una factura que Xubio rechazó por el cierre contable: va como fecha fiscal. */
  fecha_contable?: string | null
  vencimiento: string | null
  /** El vencimiento que traía la factura (0041): al aprobar con fecha de pago, `vencimiento` pasa a ser la fecha de pago. */
  vencimiento_factura?: string | null
  cotizacion: number
  neto: number
  iva: number
  exento: number
  total: number
  /** De una factura leída: nombre/código. Del comprobante "Extracto Bancario" (generar_comprobante_gastos):
   *  tipo (PERCEPCION_IVA o PERCEPCION_IIBB) y cuenta (la de Xubio de la regla del extracto). */
  percepciones_json: PercepcionJson[]
  descripcion?: string
}

/** ¿Es el comprobante de gastos bancarios que sale del extracto? */
export const esExtractoBancario = (tipo: string) => tipoComprobante(tipo) === 8

/**
 * cuentaBancaria: obligatoria en el comprobante "Extracto Bancario" (sin ella Xubio responde "La cuenta bancaria
 * no existe", como pasó con el Apps Script de producción; Code.js construirFacturaCompra_). Es la cuenta del
 * banco en el plan de Xubio. En una factura común se manda vacía, como siempre.
 */
export function facturaCompra(f: FacturaParaXubio, proveedor: Ref, producto: Ref, cuentaBancaria?: Ref | null, catalogoIibb: CatalogoIibb = []) {
  const extracto = esExtractoBancario(f.tipo)
  if (extracto && !(cuentaBancaria && cuentaBancaria.ID > 0)) {
    throw new Error('El comprobante Extracto Bancario necesita la cuenta bancaria de Xubio: no se manda vacía')
  }
  const percepciones = armarPercepciones(f.percepciones_json, catalogoIibb).items
  const totalPercepciones = percepciones.reduce((a, p) => a + p.importe, 0)
  const importeImpuestos = Math.round((Number(f.iva) + totalPercepciones) * 100) / 100
  const neto = Number(f.neto)
  const vto = f.vencimiento_factura || f.vencimiento || f.fecha
  return {
    circuitoContable: CIRCUITO,
    comprobante: 0,
    // Como el Apps Script (construirFacturaCompraBase_): la fecha fiscal va aparte; fecha y fechaComprobante son las del papel.
    fechaFiscal: f.fecha_contable || f.fecha,
    cuentaBancaria: extracto && cuentaBancaria ? { ID: cuentaBancaria.ID, nombre: cuentaBancaria.nombre, codigo: cuentaBancaria.codigo, id: cuentaBancaria.ID } : VACIO,
    transaccionid: 0,
    externalId: f.id, // MEJORA: Code.gs dejaba "". Con el id propio, la factura se encuentra en Xubio sin adivinar.
    tipo: tipoComprobante(f.tipo),
    nombre: '',
    fecha: f.fecha,
    fechaVto: vto < f.fecha ? f.fecha : vto,
    puntoVenta: String(f.punto_venta).padStart(5, '0'),
    numeroDocumento: numeroDocumento(f.letra, f.punto_venta, f.numero),
    condicionDePago: 1, // cuenta corriente: se paga después
    deposito: VACIO,
    cotizacion: Number(f.cotizacion) || 1,
    importeMonPrincipal: Number(f.total),
    importetotal: Number(f.total),
    importeImpuestos,
    importeGravado: neto,
    provincia: { provincia_id: 0, codigo: '', nombre: '', pais: '' },
    fechaComprobante: f.fecha,
    proveedor,
    descripcion: f.descripcion ?? '',
    cbuinformada: true,
    transaccionProductoItems: [
      {
        transaccionCVItemId: 0,
        precioconivaincluido: 0,
        transaccionId: 0,
        producto,
        descripcion: producto.nombre,
        cantidad: 1,
        // Factura toda exenta: el neto es 0 y Xubio rechaza un renglón sin precio ("Debe especificar el precio para el producto").
        // El Apps Script mandaba el precio leído del comprobante; acá, el importe exento.
        precio: neto > 0 ? neto : Number(f.exento) || 0,
        iva: Number(f.iva),
        importe: neto,
        total: Math.round((neto + Number(f.iva)) * 100) / 100,
        montoExento: Number(f.exento) || 0,
        porcentajeDescuento: 0,
      },
    ],
    transaccionPercepcionItems: percepciones,
    transaccionOrdenPagoItems: [] as unknown[],
  }
}

/** tipoCuenta de Xubio por el nombre de la cuenta: 1 caja · 4 cheque diferido / e-cheq · 2 banco. */
export function tipoCuentaPara(nombreCuenta: string, conCheque: boolean): number {
  if (conCheque) return 4
  const n = nombreCuenta.toLowerCase()
  if (n.includes('caja')) return 1
  if (n.includes('cheq')) return 4
  return 2
}

/**
 * Ítem de pago para agregar DENTRO de la factura de compra (camino B). Nombres de campo según
 * TransaccionOrdenPagoItems de la especificación oficial. Sin probar contra Xubio real: se activa
 * con XUBIO_PAGO_EN_FACTURA=true después de la prueba de $1 con Guido (gas/PruebaPagoEnFactura.gs).
 */
export function itemPagoEnFactura(args: { cuentaOrigen: Ref; importe: number; descripcion: string; cheque?: { numero: string; vencimiento: string } }) {
  return {
    transaccionid: 0,
    itemId: 0,
    cuentaTipo: String(tipoCuentaPara(args.cuentaOrigen.nombre, !!args.cheque)),
    cuentaId: args.cuentaOrigen.ID,
    moneda: MONEDA_ARS,
    cotizacionMonTransaccion: 1,
    importeMonPrincipal: args.importe,
    importeMonTransaccion: args.importe,
    ...(args.cheque ? { chequePropios: args.cheque.numero, fechaVto: args.cheque.vencimiento } : {}),
    descripcion: args.descripcion,
  }
}

/** El id que devuelve Xubio al crear un comprobante, o '' si no vino ninguno. */
export function idCreado(body: unknown): string {
  const b = body as { transaccionid?: number; transaccionId?: number; ID?: number; id?: number } | null
  const n = b?.transaccionid ?? b?.transaccionId ?? b?.ID ?? b?.id
  return n != null && Number(n) > 0 ? String(n) : ''
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

// ---------------------------------------------------------------- Percepciones (B9)
/** Fila de percepciones_iibb: `jurisdiccion` es el nombre del catálogo y `codigo` el código de Xubio (Catalogo_Percepciones_IIBB del Apps Script). */
export type CatalogoIibb = { codigo: string; jurisdiccion: string }[]
export interface PercepcionXubio {
  percepcionImpuesto: { ID: number; nombre: string; codigo: string; id: number }
  transaccionId: number
  centroDeCosto: typeof VACIO
  descripcion: string
  importe: number
}

/** normalizarTexto_ del Apps Script: sin tildes, signos ni espacios. */
const normPlano = (s: unknown) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '')
const SINONIMOS_CABA = ['capital', 'capitalfederal', 'caba', 'ciudadautonomadebuenosaires', 'ciudaddebuenosaires']

/**
 * Código de Xubio de una percepción de IIBB según la provincia (buscarPercepcionIIBB_ del Apps Script): igual al nombre del catálogo o,
 * si no, que uno contenga al otro. Diferencia: si la coincidencia parcial da más de una jurisdicción NO se elige ninguna
 * ("Buenos Aires" también está dentro de "Ciudad de Buenos Aires"); el Apps Script tomaba la primera.
 */
export function codigoPercepcionIibb(provincia: string, catalogo: CatalogoIibb): { fila: CatalogoIibb[number] | null; ambiguo: string[] } {
  let prov = normPlano(provincia)
  if (SINONIMOS_CABA.includes(prov)) prov = 'caba'
  if (prov.length < 3) return { fila: null, ambiguo: [] }
  const validas = catalogo.filter((c) => c.codigo && c.jurisdiccion)
  const exactas = validas.filter((c) => normPlano(c.jurisdiccion) === prov)
  if (exactas.length) return { fila: exactas[0], ambiguo: [] }
  const parciales = validas.filter((c) => {
    const n = normPlano(c.jurisdiccion)
    return n.length > 3 && (n.includes(prov) || prov.includes(n))
  })
  if (parciales.length === 1) return { fila: parciales[0], ambiguo: [] }
  return { fila: null, ambiguo: parciales.map((c) => c.jurisdiccion) }
}

const provinciaDe = (p: PercepcionJson) => String(p.provincia ?? '').trim() || String(p.nombre ?? '').replace(/^percepci[oó]n\s+(iibb|ingresos brutos)\s*/i, '').trim()
const esPercIva = (p: PercepcionJson) => /^(perc_?iva|percepcion_iva)$/i.test(String(p.codigo ?? '')) || /^percepci[oó]n iva$/i.test(String(p.nombre ?? '').trim())
const esPercIibb = (p: PercepcionJson) => !!String(p.provincia ?? '').trim() || /iibb|ingresos brutos/i.test(String(p.nombre ?? ''))

/**
 * Renglones de percepción para Xubio. IVA → código `IVA`; IIBB → el código del catálogo según la provincia; lo que ya trae código
 * (o el tipo del comprobante del extracto) se respeta. Si no hay código para la provincia queda `OTRO`, como hasta ahora,
 * pero con una advertencia para mostrar en el resultado.
 */
export function armarPercepciones(percepciones: PercepcionJson[] | null | undefined, catalogo: CatalogoIibb = []): { items: PercepcionXubio[]; advertencias: string[] } {
  const items: PercepcionXubio[] = []
  const advertencias: string[] = []
  for (const p of percepciones ?? []) {
    const importe = Number(p.importe)
    if (!(importe > 0)) continue
    let nombre = p.nombre || p.cuenta || 'Otro'
    let codigo = 'OTRO'
    if (esPercIva(p)) {
      nombre = 'IVA'
      codigo = 'IVA'
    } else if (p.codigo) {
      codigo = p.codigo
    } else if (p.tipo) {
      codigo = p.tipo
    } else if (esPercIibb(p)) {
      const prov = provinciaDe(p)
      const { fila, ambiguo } = codigoPercepcionIibb(prov, catalogo)
      if (fila) {
        nombre = fila.jurisdiccion
        codigo = fila.codigo
      } else {
        advertencias.push(
          ambiguo.length
            ? `Percepción IIBB "${prov}": hay más de un código posible en el catálogo (${ambiguo.join(', ')}); va como OTRO, corregir en Xubio.`
            : `Percepción IIBB "${prov || 'sin provincia'}": no hay código en el catálogo de percepciones; va como OTRO, corregir en Xubio.`,
        )
      }
    } else {
      advertencias.push(`Percepción "${nombre}": no se sabe de qué tipo es; va como OTRO, corregir en Xubio.`)
    }
    items.push({
      percepcionImpuesto: { ID: 0, nombre, codigo, id: 0 },
      transaccionId: 0,
      centroDeCosto: VACIO,
      descripcion: p.descripcion || p.nombre || p.cuenta || 'Percepción',
      importe,
    })
  }
  return { items, advertencias }
}

// ---------------------------------------------------------------- Proveedor en Xubio (D18)
export interface BusquedaProveedor {
  ref: Ref | null
  /** Con qué criterio se eligió. */
  via?: 'CUIT' | 'NOMBRE_XUBIO' | 'NOMBRE' | 'PALABRAS'
  /** Si hay más de uno que cumple un criterio no se elige ninguno: acá van ("nombre (id N)") para que alguien confirme. */
  candidatos: string[]
}
const PALABRAS_SUELTAS = new Set(['sa', 'srl', 'sas', 's', 'a', 'r', 'l'])
const claveDePalabras = (t: unknown) =>
  norm(String(t ?? ''))
    .split(' ')
    .filter((w) => w && !PALABRAS_SUELTAS.has(w))
    .sort()
    .join(' ')
const idProveedor = (p: Record<string, unknown>) => Number(p.proveedorid ?? p.ID ?? p.id)
const cuitDeProveedor = (p: Record<string, unknown>) =>
  String(p.CUIT ?? p.cuit ?? (p.identificacionTributaria as { numero?: string } | undefined)?.numero ?? '').replace(/\D/g, '')

/**
 * Orden: CUIT (11 dígitos) → nombre "como está en Xubio" de esa empresa (proveedores_empresa.nombre_xubio) → nombre exacto →
 * mismas palabras en otro orden (como obtenerOProveedorId_ del Apps Script; el parecido parcial de su paso 3 NO se usa).
 * En cada paso, si hay UN solo proveedor se elige; si hay más de uno no se elige ninguno y se devuelven los candidatos.
 */
export function buscarProveedor(lista: Record<string, unknown>[], cuit: string, nombre: string, nombreXubio?: string | null): BusquedaProveedor {
  const c = String(cuit ?? '').replace(/\D/g, '')
  const pasos: { via: NonNullable<BusquedaProveedor['via']>; hits: () => Record<string, unknown>[] }[] = [
    { via: 'CUIT', hits: () => (c.length === 11 ? lista.filter((p) => cuitDeProveedor(p) === c) : []) },
    { via: 'NOMBRE_XUBIO', hits: () => (norm(nombreXubio ?? '') ? lista.filter((p) => norm(String(p.nombre ?? '')) === norm(nombreXubio ?? '')) : []) },
    { via: 'NOMBRE', hits: () => (norm(nombre ?? '') ? lista.filter((p) => norm(String(p.nombre ?? '')) === norm(nombre)) : []) },
    {
      via: 'PALABRAS',
      hits: () => {
        const k = claveDePalabras(nombre)
        return k.split(' ').length >= 2 ? lista.filter((p) => claveDePalabras(p.nombre) === k) : []
      },
    },
  ]
  for (const { via, hits } of pasos) {
    const unicos = [...new Map(hits().map((p) => [idProveedor(p), p])).values()]
    if (unicos.length === 1) {
      const p = unicos[0]
      const id = idProveedor(p)
      return { ref: { ID: id, id, nombre: String(p.nombre ?? nombre), codigo: String(p.codigo ?? '') }, via, candidatos: [] }
    }
    if (unicos.length > 1) return { ref: null, candidatos: unicos.map((p) => `${String(p.nombre ?? '')} (id ${idProveedor(p)})`) }
  }
  return { ref: null, candidatos: [] }
}

export const mensajeProveedorAmbiguo = (nombre: string, candidatos: string[]) =>
  `Hay ${candidatos.length} proveedores en Xubio que podrían ser "${nombre}": ${candidatos.join('; ')}. No se elige ninguno: confirmar cuál es (por ejemplo cargando su nombre como está en Xubio en el proveedor de la empresa).`

/** Proveedor de Xubio (ver buscarProveedor). Con más de un candidato devuelve null; para distinguirlo de "no existe" usar buscarProveedor. */
export function elegirProveedor(lista: Record<string, unknown>[], cuit: string, nombre: string, nombreXubio?: string | null): Ref | null {
  return buscarProveedor(lista, cuit, nombre, nombreXubio).ref
}

// ---------------------------------------------------------------- Controles antes de enviar un pago
/** X3: números de las facturas que cancela un pago y todavía no tienen id de Xubio (no se subieron). */
export const facturasSinIdXubio = (facturas: { xubioId: string | null; nro: string }[]): string[] => facturas.filter((f) => !f.xubioId).map((f) => f.nro)

/** X7 (T-146): número de una OP de Xubio con el mismo importe (±1), de cualquier proveedor, o null. La lista viene filtrada a ±2 días. */
export function opMismoImporte(lista: Record<string, unknown>[], importe: number): string | null {
  const hit = lista.find((p) => {
    const instrumentos = Array.isArray(p.transaccionInstrumentoDePago) ? (p.transaccionInstrumentoDePago as { importe?: unknown }[]) : []
    return Math.abs(instrumentos.reduce((a, i) => a + (Number(i.importe) || 0), 0) - Number(importe)) <= 1
  })
  return hit ? String(hit.numeroDocumento || hit.transaccionid || hit.transaccionId || hit.ID || 's/n') : null
}

/**
 * X12 (textoObservacionPago_ del Apps Script, sin la columna DESCRIPCION_XUBIO, que la app no tiene): una OP con facturas dice
 * "Pago FC <números>", después las observaciones y la descripción, y al final "ID <id del pago>"; tope de 250 caracteres.
 */
export function textoObservacionPago(a: { forma: string; facturas: { nro: string }[]; observaciones?: string | null; descripcion?: string | null; idPago: string }): string {
  const partes: string[] = []
  if (a.forma === 'SALIDA_FONDOS') partes.push('Salida de fondos')
  if (a.forma === 'ORDEN_PAGO' && a.facturas.length) partes.push('Pago FC ' + a.facturas.map((f) => f.nro).join(', '))
  const obs = String(a.observaciones ?? '').trim()
  if (obs) partes.push(obs)
  const desc = String(a.descripcion ?? '').trim()
  if (desc && partes.length < 2) partes.push(desc)
  partes.push('ID ' + a.idPago)
  return partes.join(' | ').slice(0, 250)
}

/** Producto de compra: el código recordado para el proveedor; si no, el que se llama como la cuenta contable. */
export function elegirProducto(lista: Record<string, unknown>[], codigo: string | null | undefined, cuentaContable: string | null | undefined): Ref | null {
  const ref = (p: Record<string, unknown>): Ref => {
    const id = Number(p.productoid ?? p.ID ?? p.id ?? 0)
    return { ID: id, id, nombre: String(p.nombre ?? ''), codigo: String(p.codigo ?? '') }
  }
  if (codigo) {
    const porCodigo = lista.find((p) => String(p.codigo ?? '').trim().toLowerCase() === codigo.trim().toLowerCase())
    if (porCodigo) return ref(porCodigo)
  }
  if (cuentaContable) {
    const porNombre = lista.find((p) => norm(String(p.nombre ?? '')) === norm(cuentaContable))
    if (porNombre) return ref(porNombre)
  }
  return null
}

/** ¿Ya existe en Xubio una factura con este número para este proveedor? (comprobanteYaExiste_ de Code.gs) */
export function facturaYaExiste(lista: Record<string, unknown>[], numeroDoc: string, proveedorId: number): string | null {
  const hit = lista.find((c) => {
    const nd = String(c.numeroDocumento ?? '').trim().toUpperCase()
    const p = c.proveedor as { ID?: number; id?: number } | undefined
    return nd === numeroDoc.toUpperCase() && (!p || Number(p.ID ?? p.id) === proveedorId)
  })
  return hit ? idCreado(hit) || 'EXISTENTE' : null
}

/**
 * ¿Ya hay en Xubio una orden de pago a este proveedor por este importe? (buscarPagoXubioExistente_ de producción:
 * mismo proveedor, mismo importe ±1 peso; la lista viene filtrada a ±5 días). Devuelve el número de la OP.
 * `usadas`: números de OP (sin el prefijo OP-) que ya tienen otros pagos de la empresa; no se vuelven a tomar.
 */
export function pagoYaExiste(lista: Record<string, unknown>[], proveedorId: number, importe: number, usadas: ReadonlySet<string> = new Set()): string | null {
  const hit = lista.find((p) => coincidePago(p, proveedorId, importe) && !usadas.has(idOp(p)))
  return hit ? idOp(hit) : null
}

const idOp = (p: Record<string, unknown>) => String(p.transaccionid ?? p.transaccionId ?? p.numeroRecibo ?? 's/n')
function coincidePago(p: Record<string, unknown>, proveedorId: number, importe: number): boolean {
  const pr = p.proveedor as { ID?: number; id?: number } | undefined
  if (!pr || Number(pr.ID ?? pr.id) !== proveedorId) return false
  const instrumentos = Array.isArray(p.transaccionInstrumentoDePago) ? (p.transaccionInstrumentoDePago as { importe?: unknown }[]) : []
  const total = instrumentos.reduce((a, i) => a + (Number(i.importe) || 0), 0)
  return Math.abs(total - importe) < 1
}
/** (0049) Números de las OP de Xubio que podrían ser este pago (mismo proveedor e importe): son las únicas que hace falta mirar si ya tienen dueño. */
export const opsCandidatas = (lista: Record<string, unknown>[], proveedorId: number, importe: number): string[] => lista.filter((p) => coincidePago(p, proveedorId, importe)).map(idOp)

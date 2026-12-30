import type { Factura, MetodoPago, MetodoPagoLinea } from '../types'

export const METODOS_PAGO: { id: MetodoPago; label: string }[] = [
  { id: 'TRANSFERENCIA', label: 'Transferencia' },
  { id: 'CHEQUE', label: 'Cheque' },
  { id: 'ECHEQ', label: 'E-cheq' },
  { id: 'DEBITO', label: 'Débito automático' },
  { id: 'TARJETA', label: 'Tarjeta' },
  { id: 'CAJA', label: 'Caja' },
]

export const nombreMetodo = (m: MetodoPago) => METODOS_PAGO.find((x) => x.id === m)?.label ?? m
export const esMetodoCheque = (m: MetodoPago) => m === 'CHEQUE' || m === 'ECHEQ'

/** Deja cada línea como la guarda la base (0066): CBU/alias y CUIT solo en transferencias, días solo en cheques, texto sin espacios de más. */
export function limpiarMetodos(lista: MetodoPagoLinea[]): MetodoPagoLinea[] {
  return lista.map((l) => {
    const cbu = l.metodo === 'TRANSFERENCIA' ? l.cbu?.replace(/\s+/g, '') || undefined : undefined
    const cuit = l.metodo === 'TRANSFERENCIA' ? l.cuit?.replace(/\D/g, '') || undefined : undefined
    return {
      metodo: l.metodo,
      dias: esMetodoCheque(l.metodo) && l.dias != null && !Number.isNaN(l.dias) ? l.dias : undefined,
      cbu,
      cuit,
      importe: l.importe != null && l.importe > 0 ? l.importe : undefined,
      nota: l.nota?.trim() || undefined,
    }
  })
}

/**
 * Con qué se paga una factura: la lista guardada (0066) o, si no hay, una sola línea con el método de siempre
 * (las facturas viejas y las que copia la hoja solo tienen ese). Sin ningún método: lista vacía.
 */
export function metodosDeFactura(f: Pick<Factura, 'metodosPago' | 'metodoPago' | 'diasCheque'>): MetodoPagoLinea[] {
  if (f.metodosPago?.length) return f.metodosPago
  return f.metodoPago ? [{ metodo: f.metodoPago, dias: esMetodoCheque(f.metodoPago) ? f.diasCheque : undefined }] : []
}

/** "Cheque 30 días", "Transferencia" … sin los datos de cuenta (esos se muestran aparte para poder copiarlos). */
export function etiquetaMetodo(l: MetodoPagoLinea): string {
  return nombreMetodo(l.metodo) + (esMetodoCheque(l.metodo) && l.dias != null ? ` ${l.dias} días` : '')
}

/** ¿Vale la pena mostrar el detalle? Con un solo método sin datos alcanza con el texto corto de la fila. */
export const tieneDetalleMetodos = (f: Pick<Factura, 'metodosPago' | 'metodoPago' | 'diasCheque'>) => {
  const l = metodosDeFactura(f)
  return l.length > 1 || l.some((x) => x.cbu || x.cuit || x.importe != null || x.nota)
}

export type ErroresLinea = { dias?: string; cuit?: string; importe?: string; nota?: string }
export type ErroresMetodos = { porLinea: ErroresLinea[]; generales: string[]; hay: boolean; motivo: string }

/**
 * Las mismas reglas que aplica la base (0066), dichas en palabras simples, para avisar antes de guardar.
 * Todo es opcional: una lista vacía, o líneas sin datos, no da errores. `total` es el total de la factura (si se conoce).
 */
export function validarMetodos(lineas: MetodoPagoLinea[], total?: number): ErroresMetodos {
  const generales: string[] = []
  if (lineas.length > 10) generales.push('Hay más de 10 métodos de pago: dejá 10 como máximo.')
  let suma = 0
  const porLinea = lineas.map((l) => {
    const e: ErroresLinea = {}
    if (esMetodoCheque(l.metodo) && l.dias != null) {
      if (Number.isNaN(l.dias) || !Number.isInteger(l.dias)) e.dias = 'Poné un número entero de días.'
      else if (l.dias < 0 || l.dias > 365) e.dias = 'Los días del cheque van de 0 a 365.'
    }
    if (l.metodo === 'TRANSFERENCIA') {
      const cuit = (l.cuit ?? '').replace(/\D/g, '')
      if (cuit && cuit.length !== 11) e.cuit = 'El CUIT tiene que tener 11 números.'
    }
    if (l.importe != null) {
      if (Number.isNaN(l.importe)) e.importe = 'Poné un importe válido.'
      else if (l.importe <= 0) e.importe = 'El importe tiene que ser mayor a cero.'
      else suma += Math.round(l.importe * 100) / 100
    }
    if ((l.nota ?? '').trim().length > 200) e.nota = 'La nota es demasiado larga: máximo 200 letras.'
    return e
  })
  if (total != null && suma > total + 0.01) generales.push('Los importes de los métodos suman más que el total de la factura.')
  const hay = generales.length > 0 || porLinea.some((e) => Object.keys(e).length > 0)
  const primero = generales[0] ?? porLinea.flatMap((e) => Object.values(e))[0] ?? ''
  return { porLinea, generales, hay, motivo: hay ? `Revisá "Con qué se paga": ${primero.charAt(0).toLowerCase()}${primero.slice(1)}` : '' }
}

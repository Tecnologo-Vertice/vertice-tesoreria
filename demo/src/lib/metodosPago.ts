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

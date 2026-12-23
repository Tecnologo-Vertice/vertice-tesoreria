// "Falta aprobar": facturas que ya vencieron (o vencen hoy) y siguen en la bandeja de Administración. No están en el Flujo
// (solo se proyectan las aprobadas), así que la Consulta diaria las muestra aparte para que Tesorería sepa que están trabadas.
// Sin imports de la pantalla: se puede probar con Node.

import type { Factura } from '../types'

const esNotaCredito = (f: Pick<Factura, 'tipo'>) => f.tipo.startsWith('Nota de Cr')

const aDia = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export interface FaltaAprobar {
  factura: Factura
  /** Días que lleva vencida; 0 si vence hoy. */
  diasVencida: number
}

/**
 * Facturas PENDIENTE_APROBACION con vencimiento hoy o anterior, sin notas de crédito, de las empresas indicadas
 * (vacío = todas). La más vencida primero; a igual vencimiento, la de mayor importe.
 */
export function faltaAprobar(facturas: Factura[], hoy: string, empresaIds?: string[]): { items: FaltaAprobar[]; total: number } {
  const empresas = empresaIds && empresaIds.length ? new Set(empresaIds) : null
  const items = facturas
    .filter((f) => f.estado === 'PENDIENTE_APROBACION' && !esNotaCredito(f) && !!f.vencimiento && f.vencimiento.slice(0, 10) <= hoy.slice(0, 10) && (!empresas || empresas.has(f.empresaId)))
    .map((f) => ({ factura: f, diasVencida: Math.round((aDia(hoy) - aDia(f.vencimiento)) / 86400000) }))
    .sort((a, b) => b.diasVencida - a.diasVencida || b.factura.total - a.factura.total)
  return { items, total: items.reduce((s, x) => s + x.factura.total, 0) }
}

/** Dónde se deja, para la bandeja, qué buscar al llegar (se lee una sola vez). */
export const claveBusquedaPedida = (clave: string) => `buscar:${clave}`

export function pedirBusqueda(clave: string, texto: string) {
  try {
    sessionStorage.setItem(claveBusquedaPedida(clave), texto)
  } catch {
    /* sin almacenamiento: la bandeja se abre sin búsqueda */
  }
}

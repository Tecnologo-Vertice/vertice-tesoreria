// Posible duplicado de una factura (VBI+ v161). La regla de verdad está en la base (vista facturas_posible_duplicado,
// 0042); esto la replica para la demo, que no tiene base: misma empresa, mismo proveedor (o mismo CUIT), total a
// menos de $1, fecha a ±5 días, misma clase (factura con factura, nota de crédito con nota de crédito) y sin contar
// las rechazadas. Hasta 3 parecidas, la más cercana en fecha primero. Solo para facturas sin aprobar o con error.

import type { Factura } from '../types'
import { fecha, nroComprobante } from './format'

const esNc = (f: Factura) => /^Nota de Cr/i.test(f.tipo)
const dias = (a: string, b: string) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400000
const pesos = (n: number) => `$ ${n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function posibleDuplicadoLocal(f: Factura, todas: Factura[], cuitDe: (proveedorId: string) => string | undefined): string | undefined {
  if (f.estado !== 'PENDIENTE_APROBACION' && f.estado !== 'ERROR') return undefined
  const cuit = cuitDe(f.proveedorId)?.trim()
  const parecidas = todas
    .filter(
      (o) =>
        o.id !== f.id &&
        o.empresaId === f.empresaId &&
        o.estado !== 'RECHAZADA' &&
        (o.proveedorId === f.proveedorId || (!!cuit && cuitDe(o.proveedorId)?.trim() === cuit)) &&
        Math.abs(o.total - f.total) < 1 &&
        dias(o.fecha, f.fecha) <= 5 &&
        esNc(o) === esNc(f),
    )
    .sort((a, b) => dias(a.fecha, f.fecha) - dias(b.fecha, f.fecha) || a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id))
    .slice(0, 3)
  if (!parecidas.length) return undefined
  return parecidas.map((o) => `${nroComprobante(o.puntoVenta, o.numero)} (${fecha(o.fecha)}, ${pesos(o.total)}, ${o.estado})`).join(' | ')
}

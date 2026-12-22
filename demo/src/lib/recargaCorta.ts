// Recarga corta tras una acción: en vez de bajar toda la historia, se trae solo lo que sigue abierto y se mezcla sobre lo
// que ya había. La recarga completa sigue por detrás y pisa todo, así que esta mezcla solo tiene que ser correcta para lo
// abierto durante los segundos que tarda la completa.
import type { Auditoria, Factura, Pago } from '../types'

/** Facturas que todavía se mueven: sin aprobar, con error o con saldo. */
export const FACTURA_ABIERTA: Factura['estado'][] = ['PENDIENTE_APROBACION', 'ERROR', 'PARA_PAGAR', 'PAGADA_PARCIAL']
/** Pagos que ya no se mueven solos: contabilizados, conciliados o anulados. */
export const PAGO_CERRADO: Pago['estado'][] = ['CONTABILIZADO', 'CONCILIADO', 'ANULADO']

export const facturaAbierta = (f: Factura) => FACTURA_ABIERTA.includes(f.estado)
export const pagoAbierto = (p: Pago) => !PAGO_CERRADO.includes(p.estado)

/** Los que estaban abiertos y ya no vinieron entre los abiertos: se cerraron o se borraron, hay que pedirlos por id. */
export function idsQueSalieron<T extends { id: string }>(previos: T[], abierto: (x: T) => boolean, abiertosAhora: { id: string }[]): string[] {
  const siguen = new Set(abiertosAhora.map((x) => x.id))
  return previos.filter((x) => abierto(x) && !siguen.has(x.id)).map((x) => x.id)
}

/**
 * Lo de antes que estaba cerrado se conserva; lo abierto de antes se reemplaza por lo que vino: `abiertosAhora` (lo que
 * sigue abierto) y `salieron` (lo que se cerró, pedido por id). Lo que estaba abierto y no vino en ninguno de los dos ya
 * no existe. Si algo cerrado se reabrió, viene en `abiertosAhora` y pisa a la versión vieja.
 */
export function mezclar<T extends { id: string }>(previos: T[], abierto: (x: T) => boolean, abiertosAhora: T[], salieron: T[]): T[] {
  const nuevos = new Map<string, T>()
  for (const x of salieron) nuevos.set(x.id, x)
  for (const x of abiertosAhora) nuevos.set(x.id, x)
  return [...previos.filter((x) => !abierto(x) && !nuevos.has(x.id)), ...nuevos.values()]
}

/** La auditoría solo crece: se agregan los eventos nuevos que no estuvieran, en orden de fecha. */
export function sumarAuditoria(previa: Auditoria[], nueva: Auditoria[]): Auditoria[] {
  const ya = new Set(previa.map((a) => a.id))
  const agregar = nueva.filter((a) => !ya.has(a.id))
  return agregar.length ? [...previa, ...agregar].sort((a, b) => a.fecha.localeCompare(b.fecha)) : previa
}

/** Mismo orden que la carga completa: facturas por id; pagos del último cargado al primero. */
export const ordenarFacturas = (l: Factura[]) => l.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
export const ordenarPagos = (l: Pago[]) => l.sort((a, b) => new Date(b.cargadoEn).getTime() - new Date(a.cargadoEn).getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

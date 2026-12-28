// Reglas de pagos que comparten las pantallas y la demo. Las de verdad están en la base (migración 0036).
import type { Pago } from '../types'

/**
 * Un pago que espera su factura (ESPERA_FC del Apps Script): no anulado, con importe, sin factura vinculada y marcado
 * sin factura (o cargado como orden de pago). Es la misma condición de la vista pagos_sin_factura.
 */
// SIN_FC_ESPERA es la marca del Apps Script para el pago cargado con "+ Pago sin FC": Tesorería sabe que la factura
// va a llegar. SIN_FACTURA a secas es un pago que nunca va a tener factura (entre cuentas propias, salidas de fondos,
// impuestos): no espera nada y no va en esta lista. La excepción es el pago cargado en este sistema (sin hojaId) a un
// proveedor: registrar_pago lo marca SIN_FACTURA y sí espera su factura. Misma regla que la migración 0055.
const TIPOS_ESPERA = new Set(['SIN_FC_ESPERA'])

export function esperaFactura(p: Pago): boolean {
  const tipo = (p.tipoPago ?? '').toUpperCase()
  return (
    p.estado !== 'ANULADO' &&
    p.importe > 0 &&
    p.facturaIds.length === 0 &&
    !(p.facturaAsociada ?? '').trim() &&
    (TIPOS_ESPERA.has(tipo) || p.formaCargaXubio === 'ORDEN_PAGO' || (tipo === 'SIN_FACTURA' && !p.hojaId && !!p.proveedorId))
  )
}

/** Un pago ya contabilizado (en Xubio o en Ralpharma). */
export const estaContabilizado = (p: Pago): boolean => p.estado === 'CONTABILIZADO' || p.estado === 'CONCILIADO'

/**
 * "N° OP / Asiento" (PAGOS_SIN_NUMERO del Apps Script): orden de pago contabilizada en Xubio, de una empresa con ERP Xubio,
 * a la que todavía le falta el número que le dio Xubio. Mismo criterio que numero_op_pendientes (migración 0037), sin su
 * límite de 90 días. Los pagos de la hoja quedan afuera mientras la hoja convive con la app (hojaActiva): su NUMERO_OP_ASIENTO lo
 * gobierna la hoja y no se copia acá, así que con numeroOp vacío no se sabe si les falta. Terminada la convivencia (0067) entran
 * también, pero solo los de los últimos 90 días (los viejos no se buscan en Xubio). Lo cargado en Ralpharma, a mano o como
 * factura no lleva N° de OP.
 */
export const faltaNumeroOp = (p: Pago, erpDeLaEmpresa: string, hojaActiva = true, ahora: Date = new Date()): boolean =>
  estaContabilizado(p) &&
  erpDeLaEmpresa === 'XUBIO' &&
  (p.gestion !== 'HOJA' || (!hojaActiva && p.fecha >= new Date(ahora.getTime() - 90 * 86400000 - 3 * 3600000).toISOString().slice(0, 10))) &&
  p.formaCargaXubio === 'ORDEN_PAGO' &&
  p.importe > 0 &&
  !/^(FC-|RALPHARMA|CARGADO_A_MANO)/.test(p.xubioId ?? '') &&
  !(p.numeroOp ?? '').trim()

/** Un pago "ya pagado" que Administración registró al aprobar y al que todavía le falta el comprobante. */
export const faltaComprobante = (p: Pago): boolean => p.estado !== 'ANULADO' && p.faltaComprobante === true && !p.comprobante && !p.comprobanteUrl

// Cuentas del tablero Proyecciones (como prPintar del Apps Script): "$ por mes", próxima fecha y próximos 30 días.
// Funciones puras, sin pantalla: se prueban con Node (netlify/pruebas/proyecciones.prueba.mts).

import type { Proyeccion } from '../types'
import { addDays, iso, parseIso } from './format'
import { ocurrenciasProyeccion } from './tesoreria'

/** Veces por mes que cuenta cada recurrencia: mensual ×1, quincenal ×2, semanal ×52/12; las únicas no suman. */
export const FACTOR_MES: Record<Proyeccion['recurrencia'], number> = { MENSUAL: 1, QUINCENAL: 2, SEMANAL: 52 / 12, UNICA: 0 }

/** Importe por mes con signo (negativo = egreso). No aplica el ajuste mensual: es el importe de la cuota por la frecuencia. */
export const importePorMes = (p: Pick<Proyeccion, 'importe' | 'recurrencia'>): number => p.importe * FACTOR_MES[p.recurrencia]

/** Egresos e ingresos por separado, siempre en valor absoluto (mezclarlos en una sola suma no dice nada). */
export interface Montos { egresos: number; ingresos: number }
export const sinMontos = (): Montos => ({ egresos: 0, ingresos: 0 })
export function sumarMonto(m: Montos, importe: number): Montos {
  return importe < 0 ? { ...m, egresos: m.egresos + Math.abs(importe) } : { ...m, ingresos: m.ingresos + importe }
}

/** Las ocurrencias de una proyección de hoy a hoy + dias (con la fecha ya corrida al día hábil). Solo tiene sentido en las activas. */
export function proximasOcurrencias(p: Proyeccion, hoy: string, dias: number, feriados: Set<string>) {
  return ocurrenciasProyeccion(p, hoy, iso(addDays(parseIso(hoy), dias)), feriados)
}

/** Lo que una proyección activa mete al Flujo de hoy a hoy + dias, con signo. */
export function importeProximos(p: Proyeccion, hoy: string, dias: number, feriados: Set<string>): number {
  if (p.estado !== 'ACTIVA') return 0
  return proximasOcurrencias(p, hoy, dias, feriados).reduce((a, o) => a + o.importe, 0)
}

/** La próxima fecha en que cae (de hoy a 400 días), o undefined si ya no cae más. */
export function proximaFecha(p: Proyeccion, hoy: string, feriados: Set<string>): string | undefined {
  if (p.estado === 'CANCELADA') return undefined
  return proximasOcurrencias(p, hoy, 400, feriados)[0]?.fecha
}

export interface ResumenUnidad { unidadId: string; activas: Montos; pausadas: Montos }
export interface ResumenProyecciones {
  activas: Montos
  pausadas: Montos
  proximos30: Montos
  cantidad: { ACTIVA: number; PAUSADA: number; CANCELADA: number }
  porUnidad: ResumenUnidad[]
}

/** Totales del tablero. Las dadas de baja solo se cuentan, no suman importes. */
export function resumir(lista: Proyeccion[], hoy: string, feriados: Set<string>): ResumenProyecciones {
  const r: ResumenProyecciones = { activas: sinMontos(), pausadas: sinMontos(), proximos30: sinMontos(), cantidad: { ACTIVA: 0, PAUSADA: 0, CANCELADA: 0 }, porUnidad: [] }
  const unidades = new Map<string, ResumenUnidad>()
  for (const p of lista) {
    r.cantidad[p.estado]++
    if (p.estado === 'CANCELADA') continue
    const u = unidades.get(p.unidadId) ?? { unidadId: p.unidadId, activas: sinMontos(), pausadas: sinMontos() }
    unidades.set(p.unidadId, u)
    const m = importePorMes(p)
    if (p.estado === 'ACTIVA') {
      r.activas = sumarMonto(r.activas, m)
      u.activas = sumarMonto(u.activas, m)
      for (const o of proximasOcurrencias(p, hoy, 30, feriados)) r.proximos30 = sumarMonto(r.proximos30, o.importe)
    } else {
      r.pausadas = sumarMonto(r.pausadas, m)
      u.pausadas = sumarMonto(u.pausadas, m)
    }
  }
  r.porUnidad = [...unidades.values()]
  return r
}

/** Texto de recurrencia para la lista ("Mensual · día 10", "Semanal", "Una vez"). */
export function textoRecurrencia(p: Pick<Proyeccion, 'recurrencia' | 'diaMes'>): string {
  const base = { UNICA: 'Una vez', SEMANAL: 'Semanal', QUINCENAL: 'Quincenal', MENSUAL: 'Mensual' }[p.recurrencia]
  return p.recurrencia === 'MENSUAL' && p.diaMes ? `${base} · día ${p.diaMes}` : base
}

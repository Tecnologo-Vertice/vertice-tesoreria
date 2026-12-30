// Secciones y pestañas de la navegación: una sola definición para la barra lateral, la barra de pestañas y el hash
// (#seccion/pestana). Sin imports de la pantalla: se puede probar con Node.
import type { Rol } from '../types'

export type Seccion = 'facturas' | 'pagos' | 'cheques' | 'bancos' | 'flujo' | 'auditoria'

/** Quién ve el panel del robot de e-cheqs (los mismos roles que acepta robot_estado_panel). */
export const ROLES_ROBOT: Rol[] = ['TESORERIA', 'ADMINISTRACION', 'DIRECCION', 'CONTROLLER', 'ADMIN']

export interface PestanaDef {
  id: string
  label: string
  /** Si se indica, solo estos roles ven la pestaña. */
  roles?: Rol[]
}

export interface SeccionDef {
  id: Seccion
  titulo: string
  sub: string
  pestanas: PestanaDef[]
}

/** Orden de la barra lateral (Auditoría va aparte, abajo de todo). */
export const SECCIONES: SeccionDef[] = [
  {
    id: 'facturas',
    titulo: 'Facturas de compra',
    sub: 'Aprobación y pagos',
    pestanas: [
      { id: 'pendientes', label: '1. Pendientes aprobación' },
      { id: 'para-pagar', label: '2. Para pagar' },
      { id: 'pagadas', label: '3. Pagadas' },
      { id: 'notas-credito', label: '4. Notas de crédito' },
      { id: 'sin-factura', label: '5. Pagos esperando FC' },
      { id: 'falta-comprobante', label: 'Falta comprobante' },
      { id: 'vencimientos', label: 'Vencimientos' },
    ],
  },
  {
    id: 'pagos',
    titulo: 'Pagos',
    sub: 'Contabilización y Xubio',
    pestanas: [
      { id: 'para-contabilizar', label: 'Para contabilizar' },
      { id: 'numero-op', label: 'N° OP / Asiento' },
      { id: 'contabilizados', label: 'Contabilizados' },
      { id: 'ralpharma', label: 'Ralpharma' },
      { id: 'todos', label: 'Todos los pagos' },
    ],
  },
  {
    id: 'cheques',
    titulo: 'Cheques',
    sub: 'Emitidos · robot de e-cheqs',
    pestanas: [
      { id: 'emitidos', label: 'Cheques emitidos' },
      { id: 'robot', label: 'Robot e-cheqs', roles: ROLES_ROBOT },
    ],
  },
  {
    id: 'bancos',
    titulo: 'Bancos',
    sub: 'Movimientos y conciliación',
    pestanas: [
      { id: 'movimientos', label: 'Movimientos bancarios' },
      { id: 'faltantes', label: 'Faltantes para contabilizar' },
      { id: 'conciliacion', label: 'Conciliación bancaria' },
      { id: 'xubio', label: 'Pendiente en Xubio' },
    ],
  },
  {
    id: 'flujo',
    titulo: 'Flujo de caja',
    sub: 'Caja por día · proyecciones',
    pestanas: [
      { id: 'consulta', label: 'Consulta diaria' },
      { id: 'detalle', label: 'Detalle del Flujo' },
      { id: 'gastos-mes', label: 'Gastos del mes' },
      { id: 'proyecciones', label: 'Proyecciones' },
    ],
  },
]

export const AUDITORIA: SeccionDef = { id: 'auditoria', titulo: 'Movimientos', sub: 'Quién hizo qué y cuándo', pestanas: [] }

export const TODAS_LAS_SECCIONES: SeccionDef[] = [...SECCIONES, AUDITORIA]

export const seccionDef = (s: Seccion): SeccionDef => TODAS_LAS_SECCIONES.find((x) => x.id === s)!

/** Pestañas de una sección que ve ese rol. */
export function pestanasVisibles(s: Seccion, rol: Rol): PestanaDef[] {
  if (rol === 'RESPONSABLE_UNIDAD') return s === 'flujo' ? seccionDef(s).pestanas.filter((p) => PESTANAS_RESPONSABLE.includes(p.id)) : []
  return seccionDef(s).pestanas.filter((p) => !p.roles || p.roles.includes(rol))
}

/** El responsable de unidad (0072) solo ve el Flujo: la consulta diaria y la grilla. */
const PESTANAS_RESPONSABLE = ['consulta', 'detalle']

export const seccionesDe = <T extends { id: Seccion }>(lista: T[], rol: Rol): T[] => (rol === 'RESPONSABLE_UNIDAD' ? lista.filter((s) => s.id === 'flujo') : lista)

/** La ruta que ese rol puede abrir: lo que no ve lo devuelve a su primera pantalla. */
export function rutaPermitida(r: Ruta, rol: Rol): Ruta {
  if (rol === 'RESPONSABLE_UNIDAD' && r.seccion !== 'flujo') return { seccion: 'flujo', pestana: 'consulta' }
  const visibles = pestanasVisibles(r.seccion, rol)
  return visibles.length === 0 || visibles.some((p) => p.id === r.pestana) ? r : { seccion: r.seccion, pestana: visibles[0].id }
}

export interface Ruta {
  seccion: Seccion
  /** Vacía en las secciones sin pestañas. */
  pestana: string
}

export const RUTA_INICIAL: Ruta = { seccion: 'facturas', pestana: 'pendientes' }

/** Primera pestaña de la sección ('' si no tiene). */
export const pestanaPorDefecto = (s: Seccion): string => seccionDef(s).pestanas[0]?.id ?? ''

/** Hashes de antes de la reorganización (una pantalla por entrada) y adónde van ahora. */
const HASH_VIEJO: Record<string, Ruta> = {
  aprobacion: { seccion: 'facturas', pestana: 'pendientes' },
  pagos: { seccion: 'facturas', pestana: 'para-pagar' },
  vencimientos: { seccion: 'facturas', pestana: 'vencimientos' },
  contabilizacion: { seccion: 'pagos', pestana: 'para-contabilizar' },
  ralpharma: { seccion: 'pagos', pestana: 'ralpharma' },
  robot: { seccion: 'cheques', pestana: 'robot' },
  cheques: { seccion: 'cheques', pestana: 'emitidos' },
  bancos: { seccion: 'bancos', pestana: 'movimientos' },
  flujo: { seccion: 'flujo', pestana: 'consulta' },
  auditoria: { seccion: 'auditoria', pestana: '' },
}

/** Lee "#seccion/pestana" (o un hash viejo). Lo que no se reconoce cae en Facturas de compra / Pendientes. */
export function leerRuta(hash: string): Ruta {
  const [s, p] = hash.replace(/^#/, '').split('/')
  const sec = TODAS_LAS_SECCIONES.find((x) => x.id === s)
  // "#pagos" a secas era la pantalla de pagos de facturas; la sección nueva "pagos" siempre lleva su pestaña.
  if (sec && p && sec.pestanas.some((x) => x.id === p)) return { seccion: sec.id, pestana: p }
  if (s && s in HASH_VIEJO && !p) return HASH_VIEJO[s]
  if (sec) return { seccion: sec.id, pestana: pestanaPorDefecto(sec.id) }
  return RUTA_INICIAL
}

export const armarHash = (r: Ruta): string => (r.pestana ? `${r.seccion}/${r.pestana}` : r.seccion)

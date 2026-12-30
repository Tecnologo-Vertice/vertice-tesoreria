// "Buscar en el Flujo": qué líneas (y qué facturas que no están) coinciden con lo que se escribió. Funciones puras.
import type { EstadoFactura, LineaFlujo } from '../types'
import { diaHabilDesde, parseMonto, sumarHabiles } from './tesoreria'

/** Sin mayúsculas, sin tildes y con un solo espacio entre palabras. */
export const normalizar = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/** El importe que se escribió ("285000", "285.000", "$ 285.000,00"), o null si lo escrito no es un número. */
export function montoBuscado(q: string): number | null {
  const t = q.trim()
  if (!/^-?\s*\$?\s*\d[\d.,\s]*$/.test(t)) return null
  const n = parseMonto(t)
  return n === null ? null : Math.abs(n)
}

/** Se busca desde 3 letras; un número se busca siempre (por importe). */
export const alcanzaParaBuscar = (q: string): boolean => normalizar(q).length >= 3 || montoBuscado(q) !== null

/** Coincide si el importe está a no más de 1 peso, o si todas las palabras escritas aparecen en los textos. */
export function coincide(q: string, textos: (string | undefined)[], importe: number): boolean {
  if (!alcanzaParaBuscar(q)) return false
  const monto = montoBuscado(q)
  if (monto !== null && Math.abs(Math.abs(importe) - monto) <= 1.000001) return true
  const texto = normalizar(q)
  if (texto.length < 3) return false
  const donde = normalizar(textos.filter(Boolean).join(' '))
  return texto.split(' ').every((palabra) => donde.includes(palabra))
}

/**
 * Las líneas que coinciden. Primero lo proyectado (lo que falta), de lo más próximo a lo más lejano;
 * después lo real, de lo más nuevo a lo más viejo. `comprobantes` da los números de comprobante de una línea.
 */
export function buscarLineas(q: string, lineas: LineaFlujo[], comprobantes: (l: LineaFlujo) => string[] = () => []): LineaFlujo[] {
  if (!alcanzaParaBuscar(q)) return []
  return lineas
    .filter((l) => coincide(q, [l.contraparte, l.concepto, ...comprobantes(l)], l.importe))
    .sort((a, b) => {
      if (a.naturaleza !== b.naturaleza) return a.naturaleza === 'PROYECTADO' ? -1 : 1
      return a.naturaleza === 'PROYECTADO' ? a.fecha.localeCompare(b.fecha) : b.fecha.localeCompare(a.fecha)
    })
}

/** Por qué una factura no está en el Flujo según su estado; null si ese estado sí entra. */
export function motivoFueraDelFlujo(estado: EstadoFactura): string | null {
  switch (estado) {
    case 'PENDIENTE_APROBACION':
      return 'pendiente de aprobación'
    case 'RECHAZADA':
      return 'rechazada'
    case 'ERROR':
      return 'con error'
    case 'PAGADA':
      return 'ya pagada'
    default:
      return null
  }
}

/** Cuántos días hábiles hay que correr la grilla (desde hoy) para que un día quede en el lugar donde arranca hoy. */
export function corrimientoPara(hoy: string, dia: string, feriados: Set<string>): number {
  const desde = diaHabilDesde(hoy, feriados)
  const hasta = diaHabilDesde(dia, feriados)
  const paso = hasta >= desde ? 1 : -1
  let n = 0
  for (let x = desde; x !== hasta && Math.abs(n) < 2000; x = sumarHabiles(x, paso, feriados)) n += paso
  return n
}

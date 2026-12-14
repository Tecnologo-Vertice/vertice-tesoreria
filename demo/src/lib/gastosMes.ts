// Planilla GASTOS del mes (0043 y 0050): leer lo que se pega desde el Excel y clasificar el control ±1 %.
// Sin imports de la pantalla: se puede probar con Node.

/** Un renglón como lo espera cargar_gastos_mes(p_lineas). */
export interface LineaPlanilla {
  hoja: string
  nombre: string
  cuit: string
  factura: string
  importe: number
  /** AAAA-MM-DD o null. */
  fecha: string | null
  /** Se paga cuando PAMI acredita. */
  pami: boolean
  /** Fila del Flujo que dice la planilla. */
  fila: string
}

/** Importe en formato argentino (10.100,50) o simple (10100.5), con o sin $. Como gmNum_ del Apps Script. */
export function leerImporte(v: string): number {
  let t = String(v ?? '').replace(/[^0-9.,-]/g, '')
  if (!t) return 0
  const lc = t.lastIndexOf(','), ld = t.lastIndexOf('.')
  if (lc > ld) t = t.split('.').join('').replace(',', '.')
  else if (lc >= 0 && ld < 0) t = t.replace(',', '.')
  else if (lc < 0 && /^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.split('.').join('')   // 20.000 = veinte mil (Excel en español)
  else t = t.split(',').join('')
  const n = parseFloat(t)
  return Number.isFinite(n) ? n : 0
}

/** dd/mm/aaaa, dd/mm o aaaa-mm-dd → AAAA-MM-DD (sin año, el que se pasa). null si no se entiende. */
export function leerFecha(v: string, anio: number): string | null {
  const t = String(v ?? '').trim()
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  let y: number, mo: number, d: number
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]]
  else {
    m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/)
    if (!m) return null
    d = +m[1]
    mo = +m[2]
    y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : anio
  }
  const f = new Date(Date.UTC(y, mo - 1, d))
  if (f.getUTCFullYear() !== y || f.getUTCMonth() !== mo - 1 || f.getUTCDate() !== d) return null
  return f.toISOString().slice(0, 10)
}

const COLUMNAS = ['hoja', 'nombre', 'cuit', 'factura', 'importe', 'fecha', 'pami', 'fila'] as const
type Columna = (typeof COLUMNAS)[number]
const ENCABEZADOS: Record<string, Columna> = { HOJA: 'hoja', NOMBRE: 'nombre', CUIT: 'cuit', FACTURA: 'factura', IMPORTE: 'importe', FECHA: 'fecha', PAMI: 'pami', FILA: 'fila' }

/**
 * Lee lo pegado desde el Excel (separado por tabulaciones) o un CSV con punto y coma (cada línea con el suyo). Con encabezado (NOMBRE, IMPORTE…) toma las
 * columnas por nombre; sin encabezado, en este orden: HOJA, NOMBRE, CUIT, FACTURA, IMPORTE, FECHA, PAMI, FILA.
 * Los renglones vacíos se ignoran; los que no tienen nombre o importe se informan en `errores`.
 */
export function analizarPlanilla(texto: string, anio = new Date().getFullYear()): { lineas: LineaPlanilla[]; errores: string[] } {
  const filas = String(texto ?? '').split(/\r?\n/)
  let orden: Columna[] = [...COLUMNAS]
  const lineas: LineaPlanilla[] = []
  const errores: string[] = []
  filas.forEach((fila, i) => {
    if (!fila.trim()) return
    const celdas = fila.split(fila.includes('\t') ? '\t' : ';').map((c) => c.trim())
    const nombres = celdas.map((c) => ENCABEZADOS[c.toUpperCase()])
    if (nombres.filter(Boolean).length >= 2 && nombres.includes('nombre') && nombres.includes('importe')) {
      orden = nombres.map((n) => n ?? ('' as Columna))
      return
    }
    const v: Partial<Record<Columna, string>> = {}
    celdas.forEach((c, k) => {
      const col = orden[k]
      if (col) v[col] = c
    })
    const importe = leerImporte(v.importe ?? '')
    const nombre = (v.nombre ?? '').trim()
    if (!nombre || !importe) {
      errores.push(`Renglón ${i + 1}: falta ${!nombre && !importe ? 'el nombre y el importe' : !nombre ? 'el nombre' : 'el importe'}`)
      return
    }
    const fecha = (v.fecha ?? '') === '' ? null : leerFecha(v.fecha ?? '', anio)
    if ((v.fecha ?? '') !== '' && !fecha) {
      errores.push(`Renglón ${i + 1}: la fecha "${v.fecha}" no se entiende (usá dd/mm/aaaa)`)
      return
    }
    lineas.push({
      hoja: v.hoja ?? '',
      nombre,
      cuit: v.cuit ?? '',
      factura: v.factura ?? '',
      importe,
      fecha,
      pami: /^(si|sí|s|x|1|true)$/i.test((v.pami ?? '').trim()),
      fila: v.fila ?? '',
    })
  })
  return { lineas, errores }
}

/** Misma regla que importes_cercanos (0038) y gmCerca_ del Apps Script: hasta 1 % de diferencia, y $1 como mínimo. */
export function clasificarImporte(importe: number, importeFactura: number): 'CUADRA' | 'DIFERENCIA' {
  return Math.abs(importe - importeFactura) <= Math.max(1, Math.abs(importeFactura) * 0.01) ? 'CUADRA' : 'DIFERENCIA'
}

/** Las líneas como las espera la base. */
export const lineasParaBase = (l: LineaPlanilla[]) =>
  l.map((x) => ({ hoja: x.hoja, nombre: x.nombre, cuit: x.cuit, factura: x.factura, importe: x.importe, fecha: x.fecha ?? '', pami: x.pami, fila: x.fila }))

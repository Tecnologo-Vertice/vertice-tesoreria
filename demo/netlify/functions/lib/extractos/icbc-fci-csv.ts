// ICBC · tenencia del FCI Alpha, CSV "<aaaammdd>_<hhmm>_tenencia_Alpha_Fondos.csv".
//   Nro Inversor;Fondo;Clase;Moneda;Valor cuotapartes;Cantidad cuotapartes;Saldo valorizado;
//   Suscripciones del día;Rescates del día;Fecha valorización del saldo;Perfil del fondo
// Separador ;, coma decimal, sin separador de miles, fecha aaaammdd. Una fila por fondo y clase.
// Es una tenencia (igual que Macro): un saldo, sin movimientos. La fecha del saldo es la que dice el archivo
// ("Fecha valorización del saldo"), no se corre. Igual que el Apps Script (iebParse_, FCI Alpha): el saldo es el
// "Saldo valorizado" MÁS los "Rescates del día" (el rescate en tránsito todavía cuenta como saldo del fondo). Las suscripciones
// del día no se usan. Si el archivo no trae la columna de rescates, el saldo es el valorizado.
// Varias filas (otro fondo u otra clase): se suman como en Macro, pero solo si son del mismo inversor, la misma
// moneda y la misma fecha de valorización; si no, el archivo no se importa (no se suma a ciegas).

import { buscarEncabezado, clave, numero, redondear2, texto } from './normalizar'
import { ErrorExtracto, type Celda, type FilaPlanilla, type Lector } from './tipos'

const COLUMNAS = ['Nro Inversor', 'Fondo', 'Clase', 'Moneda', 'Saldo valorizado']

/** "Fecha valorización del saldo" aunque la ó venga rota (latin1/UTF-8 mal leído: ?, �, Ã³). */
const FECHA_VAL = /^FECHA VALORIZACI.*DEL SALDO$/

/** "Rescates del día" aunque la í venga rota. */
const RESCATES = /^RESCATES DEL D/

/** Encabezado de la tenencia: las columnas fijas y la de la fecha de valorización (posición de esta última). */
function encabezado(filas: FilaPlanilla[]): { fila: number; col: Record<string, number>; fecha: number; rescates: number } | null {
  const e = buscarEncabezado(filas, COLUMNAS)
  if (!e) return null
  const fecha = filas[e.fila].findIndex((x) => FECHA_VAL.test(clave(x)))
  return fecha < 0 ? null : { ...e, fecha, rescates: filas[e.fila].findIndex((x) => RESCATES.test(clave(x))) }
}

/** aaaammdd → aaaa-mm-dd (con fecha de calendario válida), o null. */
function fechaCompacta(v: Celda): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(texto(v))
  if (!m) return null
  const f = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  if (f.getUTCFullYear() !== +m[1] || f.getUTCMonth() !== +m[2] - 1 || f.getUTCDate() !== +m[3]) return null
  return `${m[1]}-${m[2]}-${m[3]}`
}

export const icbcFciCsv: Lector = {
  formato: 'ICBC_FCI_TENENCIA_CSV',
  banco: 'ICBC',
  tenencia: true,
  tipos: ['CSV'],
  reconoce: (a) => encabezado(a.filas().slice(0, 10)) != null,
  leer(a) {
    const filas = a.filas()
    const enc = encabezado(filas)!
    const c = enc.col
    const col = (n: string) => c[n]
    let total = 0
    let rescatesTotal = 0
    const detalle: string[] = []
    const inversores = new Set<string>()
    const monedas = new Set<string>()
    const fechas = new Set<string>()
    const vistos = new Set<string>()
    for (let i = enc.fila + 1; i < filas.length; i++) {
      const f = filas[i]
      if (f.every((x) => texto(x) === '')) continue
      const fondo = texto(f[col('Fondo')] ?? null)
      const clase = texto(f[col('Clase')] ?? null)
      if (!fondo) throw new ErrorExtracto(`Fila ${i + 1}: falta el nombre del fondo`)
      const saldo = numero(f[col('Saldo valorizado')] ?? null)
      if (saldo == null) throw new ErrorExtracto(`Fila ${i + 1}: el fondo "${fondo}" no tiene saldo valorizado`)
      const fecha = fechaCompacta(f[enc.fecha] ?? null)
      if (!fecha) throw new ErrorExtracto(`Fila ${i + 1}: no se entiende la fecha de valorización "${texto(f[enc.fecha] ?? null)}"`)
      const k = `${clave(fondo)}|${clave(clase)}`
      if (vistos.has(k)) throw new ErrorExtracto(`Fila ${i + 1}: el fondo "${fondo}" clase ${clase} está repetido`)
      vistos.add(k)
      inversores.add(texto(f[col('Nro Inversor')] ?? null))
      monedas.add(texto(f[col('Moneda')] ?? null))
      fechas.add(fecha)
      const rescate = enc.rescates >= 0 ? (numero(f[enc.rescates] ?? null) ?? 0) : 0
      total += saldo + rescate
      rescatesTotal += rescate
      detalle.push(`${fondo} clase ${clase}: ${saldo.toFixed(2)}${rescate ? ` + rescates del día ${rescate.toFixed(2)}` : ''}`)
    }
    if (!detalle.length) throw new ErrorExtracto('El informe de tenencia del ICBC no tiene fondos')
    if (inversores.size > 1) throw new ErrorExtracto(`El archivo mezcla varios números de inversor (${inversores.size}): no se suman. Subí un archivo por inversor`)
    if (monedas.size > 1) throw new ErrorExtracto(`El archivo mezcla monedas (${[...monedas].join(', ')}): no se suman`)
    if (fechas.size > 1) throw new ErrorExtracto(`El archivo tiene fondos valorizados a distintas fechas (${[...fechas].sort().join(', ')}): no se suman`)
    const fecha = [...fechas][0]
    const avisos = [`Tenencia al ${fecha} (fecha de valorización del archivo): ${detalle.join('; ')}`]
    if (rescatesTotal) avisos.push(`El saldo incluye ${redondear2(rescatesTotal).toFixed(2)} de rescates del día todavía en tránsito (como en el Apps Script)`)
    return { cuentas: [{ parte: 'UNICA', movimientos: [], saldos: [{ fecha, saldo: redondear2(total) }] }], avisos }
  },
}

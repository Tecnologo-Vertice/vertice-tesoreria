// Lectores de extractos bancarios: detectan el formato por el contenido del archivo y lo convierten a lo
// que espera importar_extracto (0024). Para sumar un banco: un módulo nuevo con su Lector, agregarlo a
// LECTORES y sacarlo de PENDIENTES, con su prueba en netlify/pruebas/extractos.prueba.mts.

import { abrirArchivo } from './abrir'
import { brubankXlsx } from './brubank-xlsx'
import { chubutCsv } from './chubut-csv'
import { credicoopCsv, credicoopXls } from './credicoop-xls'
import { galiciaXlsx } from './galicia-xlsx'
import { genericoPorEncabezados } from './generico'
import { hipotecarioCsv } from './hipotecario-csv'
import { hipotecarioFciPdf } from './hipotecario-fci-pdf'
import { icbcCsv } from './icbc-csv'
import { icbcFciCsv } from './icbc-fci-csv'
import { macroFciXls } from './macro-fci-xls'
import { macroXls } from './macro-xls'
import { santanderCsv } from './santander-csv'
import { huellaArchivo } from './normalizar'
import { ErrorExtracto, type Banco, type Lector, type LecturaExtracto, type OpcionesLectura } from './tipos'

export { huellaArchivo, totales } from './normalizar'
export { ErrorExtracto } from './tipos'
export type { CuentaLeida, LecturaExtracto, MovimientoExtracto, ParteCuenta, SaldoExtracto } from './tipos'

/** Formatos probados con un ejemplo real del banco (estructura) y fixtures ficticios. */
// santanderCsv, icbcCsv y chubutCsv (0044, 02/12/2026): portados de VBI+ (iebParse_) sin archivo real en el repo; validar con el primero.
export const LECTORES: Lector[] = [hipotecarioCsv, hipotecarioFciPdf, brubankXlsx, credicoopXls, credicoopCsv, galiciaXlsx, macroXls, macroFciXls, santanderCsv, icbcCsv, icbcFciCsv, chubutCsv]

/** Formatos del grupo que todavía no tienen lector porque no hay un archivo de ejemplo. No se inventan. */
export const PENDIENTES: { banco: Banco; formato: string; nota: string }[] = [
  { banco: 'MP', formato: 'Mercado Pago', nota: '[FALTA ejemplo] del grupo; el resumen PDF de MP viene cifrado: hace falta el Excel/CSV' },
  { banco: 'GALICIA', formato: 'Tenencia FCI', nota: '[FALTA ejemplo]' },
  { banco: 'BBVA', formato: 'Tenencia FCI', nota: '[FALTA ejemplo]' },
  { banco: 'HIPOTECARIO', formato: 'Informe FCI en CSV', nota: '[FALTA ejemplo] (el PDF sí se lee)' },
]

export interface Leido extends LecturaExtracto {
  hash: string
  tipoArchivo: string
}

/** Lee el archivo de un banco. Si no reconoce el formato, dice cuáles conoce y cuáles faltan. */
export function leerExtracto(nombre: string, bytes: Uint8Array, opciones: OpcionesLectura = {}): Leido {
  const a = abrirArchivo(nombre, bytes)
  const candidatos = LECTORES.filter((l) => l.tipos.includes(a.tipo)).filter((l) => {
    try {
      return l.reconoce(a)
    } catch (e) {
      if (e instanceof ErrorExtracto) throw e // el archivo está dañado: mejor decir por qué
      return false
    }
  })
  if (!candidatos.length) {
    // Ningún banco conocido lo reconoce: lector genérico por encabezados (CSV, Excel o página web guardada como Excel), como el Apps Script.
    if (a.tipo !== 'PDF' && genericoPorEncabezados.tipos.includes(a.tipo)) {
      let g: ReturnType<Lector['leer']> | null = null
      try {
        if (genericoPorEncabezados.reconoce(a)) g = genericoPorEncabezados.leer(a, opciones)
      } catch (e) {
        if (!(e instanceof ErrorExtracto)) throw e
      }
      if (g) {
        return { formato: genericoPorEncabezados.formato, banco: genericoPorEncabezados.banco, tenencia: false, cuentas: g.cuentas, avisos: g.avisos, hash: huellaArchivo(bytes), tipoArchivo: a.tipo }
      }
    }
    const conocidos = LECTORES.map((l) => l.formato).join(', ')
    const faltan = PENDIENTES.map((p) => `${p.banco} ${p.formato}`).join('; ')
    throw new ErrorExtracto(`No se reconoce el formato del archivo (${a.tipo}). Se leen: ${conocidos}. Sin lector todavía: ${faltan}`)
  }
  if (candidatos.length > 1) throw new ErrorExtracto(`El archivo coincide con más de un formato (${candidatos.map((l) => l.formato).join(', ')})`)
  const l = candidatos[0]
  const { cuentas, avisos } = l.leer(a, opciones)
  return { formato: l.formato, banco: l.banco, tenencia: l.tenencia, cuentas, avisos, hash: huellaArchivo(bytes), tipoArchivo: a.tipo }
}

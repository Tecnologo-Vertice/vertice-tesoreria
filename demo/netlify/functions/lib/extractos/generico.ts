// Lector genérico por encabezados: para el banco que no tiene lector propio (CSV, Excel o página web guardada como Excel).
// Portado de cbDetectarColumnas_ y cbMovimientosDesdeMatriz_ del Apps Script (ConciliacionBancaria.js): busca, en las
// primeras 40 filas, una fila con FECHA y (DÉBITO + CRÉDITO, o IMPORTE/MONTO/VALOR); saldo, descripción y referencia por
// nombre de columna; y suma al texto las columnas de concepto, leyenda, observación, grupo, detalle y tipo de movimiento.
// Es la red de seguridad: solo se usa si ningún lector de un banco reconoce el archivo. Sin archivo real de ningún banco.

import { fechaISO, numero, numeroCheque, ordenCronologico, redondear2, texto } from './normalizar'
import { ErrorExtracto, type Celda, type FilaPlanilla, type MovimientoExtracto, type Lector } from './tipos'

const norm = (v: Celda) =>
  texto(v)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, '')
    .trim()

/** Como cbMonto_: lo que no se entiende es "sin importe", no un error (el genérico es tolerante). */
function monto(v: Celda): number | null {
  try {
    return numero(v)
  } catch {
    return null
  }
}

interface Columnas {
  fila: number
  fecha: number
  debito: number
  credito: number
  importe: number
  saldo: number
  descripcion: number
  referencia: number
  extras: number[]
}

export function detectarColumnas(filas: FilaPlanilla[]): Columnas | null {
  for (let r = 0; r < Math.min(filas.length, 40); r++) {
    const h = (filas[r] ?? []).map(norm)
    const buscar = (pruebas: RegExp[], excluir: number[] = []) => {
      for (const p of pruebas) {
        const i = h.findIndex((x, k) => x && p.test(x) && !excluir.includes(k))
        if (i !== -1) return i
      }
      return -1
    }
    const fecha = buscar([/^FECHA$/, /^FECHA (DE )?MOV/, /^FECHA (DE )?OPERACION/, /^FECHA CONTABLE/, /^FECHA/])
    if (fecha === -1) continue
    const debito = buscar([/^DEBITOS?$/, /DEBITO/, /^DEBE$/, /EGRESO/])
    const credito = buscar([/^CREDITOS?$/, /CREDITO/, /^HABER$/, /INGRESO/])
    const importe = buscar([/^IMPORTE$/, /^MONTO$/, /IMPORTE/, /MONTO/, /^VALOR$/])
    if ((debito === -1 || credito === -1) && importe === -1) continue
    const usados = [fecha, debito, credito, importe].filter((x) => x !== -1)
    const saldo = buscar([/^SALDO$/, /SALDO/], usados)
    if (saldo !== -1) usados.push(saldo)
    const descripcion = buscar([/^DESCRIPCION/, /^CONCEPTO$/, /^DETALLE/, /^MOVIMIENTO/, /CONCEPTO/, /LEYENDA/], usados)
    if (descripcion !== -1) usados.push(descripcion)
    const referencia = buscar([/COMPROBANTE/, /^NRO/, /^NUMERO/, /REFERENCIA/, /CHEQUE/, /DOCUMENTO/], usados)
    if (referencia !== -1) usados.push(referencia)
    const extras: number[] = []
    h.forEach((x, k) => {
      if (x && !usados.includes(k) && /CONCEPTO|LEYENDA|OBSERVACION|GRUPO|DETALLE|TIPO DE MOV/.test(x)) extras.push(k)
    })
    return { fila: r, fecha, debito, credito, importe, saldo, descripcion, referencia, extras }
  }
  return null
}

/** Lee el archivo con el criterio del Apps Script. Si no hay encabezados reconocibles, ErrorExtracto. */
export function leerGenerico(filas: FilaPlanilla[]): { movimientos: MovimientoExtracto[]; avisos: string[] } {
  const col = detectarColumnas(filas)
  if (!col) throw new ErrorExtracto('No se encontraron los encabezados del extracto (tiene que haber una columna FECHA y columnas de débito/crédito o importe)')
  const movs: MovimientoExtracto[] = []
  let saldoAnterior: number | null = null
  for (let r = col.fila + 1; r < filas.length; r++) {
    const f = filas[r] ?? []
    const fecha = fechaISO(f[col.fecha] ?? null)
    if (!fecha) {
      // "Saldo anterior" / "Saldo inicial" suelen venir sin fecha
      if (/SALDO (ANTERIOR|INICIAL)/.test(norm(f.join(' '))) && col.saldo !== -1) {
        const s = monto(f[col.saldo] ?? null)
        if (s != null) saldoAnterior = s
      }
      continue
    }
    let deb = 0
    let cred = 0
    if (col.debito !== -1 && col.credito !== -1) {
      deb = Math.abs(monto(f[col.debito] ?? null) ?? 0)
      cred = Math.abs(monto(f[col.credito] ?? null) ?? 0)
      if (!deb && !cred && col.importe !== -1) {
        const i = monto(f[col.importe] ?? null)
        if (i != null) i < 0 ? (deb = -i) : (cred = i)
      }
    } else {
      const i = monto(f[col.importe] ?? null)
      if (i != null) i < 0 ? (deb = -i) : (cred = i)
    }
    const saldo = col.saldo !== -1 ? monto(f[col.saldo] ?? null) : null
    if (!deb && !cred) continue
    const partes = [col.descripcion !== -1 ? f[col.descripcion] : '', ...col.extras.map((k) => f[k])]
      .map((x) => texto(x ?? null))
      .filter(Boolean)
      .filter((x, i, a) => a.indexOf(x) === i)
    const ref = col.referencia !== -1 ? texto(f[col.referencia] ?? null) : ''
    const desc = partes.join(' · ')
    movs.push({
      fecha,
      descripcion: desc,
      referencia: ref === '' || ref === '0' ? null : ref,
      importe: redondear2(cred - deb),
      saldo,
      numero_cheque: numeroCheque(ref, desc),
    })
  }
  if (!movs.length) throw new ErrorExtracto('El extracto no tiene movimientos con fecha e importe')
  const avisos = [
    'Formato genérico: no es el archivo de un banco conocido, se leyó por los nombres de las columnas. Revisá que los importes y los saldos estén bien antes de seguir',
  ]
  if (saldoAnterior != null) avisos.push(`El archivo trae un saldo anterior de ${saldoAnterior.toFixed(2)} (no se guarda: la cadena arranca con el primer saldo del archivo)`)
  if (!movs.some((m) => m.saldo != null)) avisos.push('El archivo no trae saldos: no se puede controlar contra el banco')
  return { movimientos: ordenCronologico(movs), avisos }
}

/** Lector de respaldo: no entra en LECTORES (no compite con los de cada banco); leerExtracto lo usa si ninguno reconoce el archivo. */
export const genericoPorEncabezados: Lector = {
  formato: 'GENERICO',
  banco: 'GENERICO',
  tenencia: false,
  tipos: ['CSV', 'XLSX', 'XLS', 'HTML'],
  reconoce: (a) => detectarColumnas(a.filas()) != null,
  leer(a) {
    const { movimientos, avisos } = leerGenerico(a.filas())
    return { cuentas: [{ parte: 'UNICA', movimientos, saldos: [] }], avisos }
  },
}

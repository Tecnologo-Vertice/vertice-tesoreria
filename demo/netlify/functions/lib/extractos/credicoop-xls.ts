// Banco Credicoop · "SaldMovs_CC-<cuenta>_<dd-mm-aaaa>.xls" (Excel 97-2003, hoja "saldos_y_movimientos").
//   Fecha | Concepto | Nro.Cpbte. | Débito | Crédito | Saldo | Cód.
//   12/11/2026 | Impuesto Ley 25.413 ... | 0 | 300 | 0 | 49700 | IDCC3
// Viene del más nuevo al más viejo y con filas vacías entre medio: se ordena por la cadena de saldos.
// El mismo contenido baja también como CSV ("saldos_y_movimientos": FECHA,CONCEPTO,NRO.CPBTE,DEBITO,CREDITO,SALDO; coma de separador,
// como en el Apps Script) y como página web guardada como Excel: los tres entran por el mismo lector de filas.

import { avisoSaldos, buscarEncabezado, fechaObligatoria, importeDesde, numero, ordenCronologico, referencia, texto } from './normalizar'
import { ErrorExtracto, type ArchivoAbierto, type Lector, type MovimientoExtracto } from './tipos'

const COLUMNAS = ['Fecha', 'Concepto', 'Nro.Cpbte.', 'Débito', 'Crédito', 'Saldo']

const reconoce = (a: ArchivoAbierto) => buscarEncabezado(a.filas().slice(0, 10), COLUMNAS) != null

function leerFilas(a: ArchivoAbierto) {
    const filas = a.filas()
    const enc = buscarEncabezado(filas, COLUMNAS)!
    const c = enc.col
    const movs: MovimientoExtracto[] = []
    for (let i = enc.fila + 1; i < filas.length; i++) {
      const f = filas[i] ?? []
      if (texto(f[c.Fecha] ?? null) === '') continue
      const importe = importeDesde(f[c['Débito']] ?? null, f[c['Crédito']] ?? null, i + 1)
      if (importe === 0) continue // "Saldo inicial" y filas sin importe: no son movimientos (como en el Apps Script)
      movs.push({
        fecha: fechaObligatoria(f[c.Fecha], i + 1),
        descripcion: texto(f[c.Concepto]),
        referencia: referencia(f[c['Nro.Cpbte.']] ?? null),
        importe,
        saldo: numero(f[c.Saldo] ?? null),
        numero_cheque: null, // [FALTA ejemplo] de un cheque debitado en Credicoop para saber dónde viene el número
      })
    }
    if (!movs.length) throw new ErrorExtracto('El archivo de Credicoop no tiene movimientos')
    const orden = ordenCronologico(movs)
    return { cuentas: [{ parte: 'UNICA' as const, movimientos: orden, saldos: [] }], avisos: avisoSaldos(orden) }
}

export const credicoopXls: Lector = {
  formato: 'CREDICOOP_XLS',
  banco: 'CREDICOOP',
  tenencia: false,
  tipos: ['XLS', 'HTML'],
  reconoce,
  leer: (a) => leerFilas(a),
}

/** El mismo extracto de Credicoop bajado como CSV (lo que usa el Apps Script). Sin archivo real: probado con datos inventados. */
export const credicoopCsv: Lector = {
  formato: 'CREDICOOP_CSV',
  banco: 'CREDICOOP',
  tenencia: false,
  tipos: ['CSV'],
  reconoce,
  leer: (a) => leerFilas(a),
}

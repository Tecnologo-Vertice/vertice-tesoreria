// ICBC · cuenta corriente, CSV "<fecha>_<cuenta>_movimientos.csv".
// Portado de VBI+ (iebParse_, rama ICBC). Encabezado "Fecha contable;Cod de concepto;…".
//   Por movimiento (posiciones de VBI+): 0 fecha · 2 descripción · 3 y 4 importes (débito negativo y crédito; se suman) ·
//   5 saldo · 6 referencia · 7 número de cheque. Viene del más nuevo al más viejo.
// [FALTA] un archivo real en el repo: la prueba usa un fixture armado con las posiciones de VBI+.

import { avisoSaldos, fechaObligatoria, numero, numeroCheque, ordenCronologico, texto } from './normalizar'
import { ErrorExtracto, type Lector, type MovimientoExtracto } from './tipos'

const esEncabezado = (f: unknown[]) => /^FECHA CONTABLE$/i.test(texto(f[0] as string)) && /CONCEPTO/i.test(texto(f[1] as string))

export const icbcCsv: Lector = {
  formato: 'ICBC_CSV',
  banco: 'ICBC',
  tenencia: false,
  tipos: ['CSV'],
  reconoce: (a) => a.filas().slice(0, 15).some(esEncabezado),
  leer(a) {
    const filas = a.filas()
    const i0 = filas.findIndex(esEncabezado)
    const movs: MovimientoExtracto[] = []
    for (let i = i0 + 1; i < filas.length; i++) {
      const f = filas[i]
      if (texto(f[0]) === '') continue
      const importe = Math.round(((numero(f[3]) ?? 0) + (numero(f[4]) ?? 0)) * 100) / 100
      if (!importe) continue
      const ref = texto(f[6])
      const cheque = texto(f[7]).replace(/\D/g, '')
      movs.push({
        fecha: fechaObligatoria(f[0], i + 1),
        descripcion: texto(f[2]).replace(/\s+/g, ' '),
        referencia: ref || null,
        importe,
        saldo: numero(f[5]),
        numero_cheque: cheque ? cheque.replace(/^0+/, '') || null : numeroCheque(ref, texto(f[2])),
      })
    }
    if (!movs.length) throw new ErrorExtracto('El archivo del ICBC no tiene movimientos')
    const ordenados = ordenCronologico(movs)
    return { cuentas: [{ parte: 'UNICA', movimientos: ordenados, saldos: [] }], avisos: avisoSaldos(ordenados) }
  },
}

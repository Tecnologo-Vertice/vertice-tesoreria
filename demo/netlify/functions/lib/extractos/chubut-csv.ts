// Banco del Chubut · CSV "BEE_Reporte_*.csv" (Banca Electrónica Empresas).
// Portado de VBI+ (iebParse_, rama Chubut). Encabezado con "CUIT cuenta" y "Comprobante".
//   Por movimiento (posiciones de VBI+): 2 fecha · 3 importe con signo · 4 comprobante · 5 descripción · 6 saldo (puede venir vacío:
//   el banco lo informa solo en algunos movimientos).
// [FALTA] un archivo real en el repo: la prueba usa un fixture armado con las posiciones de VBI+.

import { fechaObligatoria, numero, numeroCheque, ordenCronologico, texto } from './normalizar'
import { ErrorExtracto, type Lector, type MovimientoExtracto } from './tipos'

const esEncabezado = (f: unknown[]) => {
  const t = (f as string[]).map((x) => texto(x)).join(' ').toUpperCase()
  return /CUIT CUENTA/.test(t) && /COMPROBANTE/.test(t)
}

export const chubutCsv: Lector = {
  formato: 'CHUBUT_CSV',
  banco: 'CHUBUT',
  tenencia: false,
  tipos: ['CSV'],
  reconoce: (a) => a.filas().slice(0, 5).some(esEncabezado),
  leer(a) {
    const filas = a.filas()
    const i0 = filas.findIndex(esEncabezado)
    const movs: MovimientoExtracto[] = []
    for (let i = i0 + 1; i < filas.length; i++) {
      const f = filas[i]
      if (texto(f[2]) === '') continue
      const importe = numero(f[3])
      if (importe == null || importe === 0) continue
      const ref = texto(f[4])
      movs.push({
        fecha: fechaObligatoria(f[2], i + 1),
        descripcion: texto(f[5]).replace(/\s+/g, ' '),
        referencia: ref || null,
        importe,
        saldo: texto(f[6]) === '' ? null : numero(f[6]),
        numero_cheque: numeroCheque(ref, texto(f[5])),
      })
    }
    if (!movs.length) throw new ErrorExtracto('El archivo del Chubut no tiene movimientos')
    // El Chubut informa el saldo solo en algunos movimientos: la cadena de saldos no se puede controlar movimiento a movimiento.
    return { cuentas: [{ parte: 'UNICA', movimientos: ordenCronologico(movs), saldos: [] }], avisos: [] }
  },
}

// Banco Santander · CSV "descargaUltimosMovimientos" (cuenta corriente en pesos).
// Portado de VBI+ (iebParse_, rama Santander, y cbFechaTxt_ de la v155: la fecha llega como TEXTO dd/mm/aaaa).
//   Encabezado del archivo: "Cuenta Corriente en pesos Nro. 217-008767/2" y una fila cuyo primer campo es "Fecha".
//   Por movimiento (posiciones de VBI+): 0 fecha · 4 referencia · 5 descripción · 6 importe con signo · 7 saldo.
//   Viene del más nuevo al más viejo (el primer saldo de cada día es el de cierre): ordenCronologico lo da vuelta.
// [FALTA] un archivo real en el repo para la prueba de estructura: la prueba usa un fixture armado con las posiciones de VBI+.

import { avisoSaldos, fechaObligatoria, numero, numeroCheque, ordenCronologico, texto } from './normalizar'
import { ErrorExtracto, type Lector, type MovimientoExtracto } from './tipos'

const MARCA = /CUENTA CORRIENTE EN PESOS NRO\.?\s*\d{3}-\d{6}/i

export const santanderCsv: Lector = {
  formato: 'SANTANDER_CSV',
  banco: 'SANTANDER',
  tenencia: false,
  tipos: ['CSV'],
  reconoce: (a) =>
    (/descargaUltimosMovimientos/i.test(a.nombre) || MARCA.test(a.filas().slice(0, 12).map((f) => f.map(texto).join(' ')).join(' '))) &&
    a.filas().some((f) => /^FECHA$/i.test(texto(f[0]))),
  leer(a) {
    const filas = a.filas()
    const i0 = filas.findIndex((f) => /^FECHA$/i.test(texto(f[0])))
    if (i0 < 0) throw new ErrorExtracto('El archivo de Santander no trae la fila de encabezados (Fecha)')
    const movs: MovimientoExtracto[] = []
    for (let i = i0 + 1; i < filas.length; i++) {
      const f = filas[i]
      if (f.length < 8 || texto(f[0]) === '' || texto(f[6]) === '') continue
      const importe = numero(f[6])
      if (importe == null || importe === 0) continue
      const ref = texto(f[4])
      movs.push({
        fecha: fechaObligatoria(f[0], i + 1),
        descripcion: texto(f[5]).replace(/\s+/g, ' '),
        referencia: ref || null,
        importe,
        saldo: numero(f[7]),
        numero_cheque: numeroCheque(ref, texto(f[5])),
      })
    }
    if (!movs.length) throw new ErrorExtracto('El archivo de Santander no tiene movimientos')
    const ordenados = ordenCronologico(movs)
    return { cuentas: [{ parte: 'UNICA', movimientos: ordenados, saldos: [] }], avisos: avisoSaldos(ordenados) }
  },
}

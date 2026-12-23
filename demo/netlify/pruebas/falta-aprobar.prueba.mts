// Prueba de "Falta aprobar" de la Consulta diaria: qué facturas sin aprobar se avisan. Datos ficticios.
// Uso: npm run test:faltaaprobar
import { faltaAprobar } from '../../src/lib/faltaAprobar.ts'
import type { Factura } from '../../src/types.ts'

let ok = 0
let mal = 0
function check(nombre: string, cond: boolean, extra = '') {
  if (cond) ok++
  else mal++
  console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${extra ? ' · ' + extra : ''}`)
}

const hoy = '2026-12-23'
const fc = (id: string, venc: string, extra: Partial<Factura> = {}) =>
  ({ id, empresaId: 'e1', proveedorId: 'p1', tipo: 'Factura A', puntoVenta: 1, numero: 1, vencimiento: venc, total: 1000, estado: 'PENDIENTE_APROBACION', ...extra }) as unknown as Factura

const fs = [
  fc('hoy', '2026-12-23'),
  fc('ayer', '2026-12-22', { total: 500 }),
  fc('vieja', '2026-12-13', { total: 200 }),
  fc('futura', '2026-12-24'),
  fc('aprobada', '2026-12-10', { estado: 'PARA_PAGAR' }),
  fc('nc', '2026-12-10', { tipo: 'Nota de Crédito A' }),
  fc('otra', '2026-12-10', { empresaId: 'e2', total: 300 }),
  fc('mismo-dia-mayor', '2026-12-13', { total: 900 }),
]

const r = faltaAprobar(fs, hoy, ['e1'])
check('solo pendientes vencidas o de hoy, sin NC ni otra empresa ni futuras', r.items.map((x) => x.factura.id).join() === 'mismo-dia-mayor,vieja,ayer,hoy', r.items.map((x) => x.factura.id).join())
check('la más vencida primero; a igual vencimiento, la de mayor importe', r.items[0].factura.id === 'mismo-dia-mayor' && r.items[1].factura.id === 'vieja')
check('días vencida: 10, 1 y 0 el mismo día', r.items[0].diasVencida === 10 && r.items[2].diasVencida === 1 && r.items[3].diasVencida === 0)
check('total = suma de importes', r.total === 900 + 200 + 500 + 1000, String(r.total))
check('sin lista de empresas, entran todas', faltaAprobar(fs, hoy).items.length === 5)
check('empresa sin facturas: nada', faltaAprobar(fs, hoy, ['e9']).items.length === 0)
check('vencimiento con hora se toma por el día', faltaAprobar([fc('h', '2026-12-23T00:00:00Z')], hoy, ['e1']).items.length === 1)

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

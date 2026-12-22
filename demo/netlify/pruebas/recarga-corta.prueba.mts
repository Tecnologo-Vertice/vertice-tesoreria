// Pruebas de la recarga corta tras una acción: qué se conserva, qué se reemplaza y qué se pide por id. Datos ficticios.
// Uso: npm run test:recarga   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/recarga-corta.prueba.mts)
import { facturaAbierta, idsQueSalieron, mezclar, ordenarFacturas, ordenarPagos, pagoAbierto, sumarAuditoria } from '../../src/lib/recargaCorta.ts'
import type { Auditoria, Factura, Pago } from '../../src/types.ts'

let ok = 0
let mal = 0
function check(nombre: string, cond: boolean, extra = '') {
  if (cond) ok++
  else mal++
  console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${extra ? ' · ' + extra : ''}`)
}

const f = (id: string, estado: Factura['estado'], total = 100) => ({ id, estado, total }) as Factura
const p = (id: string, estado: Pago['estado'], cargadoEn = '2026-12-01T10:00:00+00:00', importe = 50) => ({ id, estado, cargadoEn, importe }) as Pago
const a = (id: string, fecha: string) => ({ id, fecha }) as Auditoria
const ids = (l: { id: string }[]) => l.map((x) => x.id).sort().join(',')

// Antes: a pendiente, b para pagar, c pagada en parte, d pagada, e rechazada.
const antes = [f('a', 'PENDIENTE_APROBACION'), f('b', 'PARA_PAGAR'), f('c', 'PAGADA_PARCIAL'), f('d', 'PAGADA'), f('e', 'RECHAZADA')]

// Se aprobó a (sigue abierta, ahora para pagar) y se terminó de pagar c (se cerró).
{
  const abiertas = [f('a', 'PARA_PAGAR'), f('b', 'PARA_PAGAR')]
  const salieron = idsQueSalieron(antes, facturaAbierta, abiertas)
  check('[facturas] la que dejó de estar abierta se pide por id', salieron.join(',') === 'c')
  const r = mezclar(antes, facturaAbierta, abiertas, [f('c', 'PAGADA')])
  check('[facturas] quedan las cinco', ids(r) === 'a,b,c,d,e')
  check('[facturas] la aprobada pasa a para pagar', r.find((x) => x.id === 'a')!.estado === 'PARA_PAGAR')
  check('[facturas] la que se cerró queda pagada', r.find((x) => x.id === 'c')!.estado === 'PAGADA')
  check('[facturas] las cerradas de antes no se tocan (mismo objeto)', r.find((x) => x.id === 'd') === antes[3] && r.find((x) => x.id === 'e') === antes[4])
  check('[facturas] no se cambia la lista de antes', antes.length === 5 && antes[0].estado === 'PENDIENTE_APROBACION')
}

// Entró una factura nueva (n) y se borró una pendiente (a): no viene abierta ni por id.
{
  const abiertas = [f('b', 'PARA_PAGAR'), f('c', 'PAGADA_PARCIAL'), f('n', 'PENDIENTE_APROBACION')]
  const salieron = idsQueSalieron(antes, facturaAbierta, abiertas)
  check('[facturas] la borrada se pide por id', salieron.join(',') === 'a')
  const r = mezclar(antes, facturaAbierta, abiertas, [])
  check('[facturas] la nueva aparece y la borrada desaparece', ids(r) === 'b,c,d,e,n')
}

// Se anuló un pago y una factura pagada (d) volvió a tener saldo: viene entre las abiertas y pisa a la vieja.
{
  const abiertas = [f('a', 'PENDIENTE_APROBACION'), f('b', 'PARA_PAGAR'), f('c', 'PAGADA_PARCIAL'), f('d', 'PARA_PAGAR')]
  const r = mezclar(antes, facturaAbierta, abiertas, [])
  check('[facturas] la que se reabrió queda una sola vez y abierta', r.filter((x) => x.id === 'd').length === 1 && r.find((x) => x.id === 'd')!.estado === 'PARA_PAGAR')
  check('[facturas] nada sale si todo sigue abierto', idsQueSalieron(antes, facturaAbierta, abiertas).length === 0)
}

// Sin cambios: queda lo mismo.
{
  const abiertas = [f('a', 'PENDIENTE_APROBACION'), f('b', 'PARA_PAGAR'), f('c', 'PAGADA_PARCIAL')]
  check('[facturas] sin cambios queda igual', ids(mezclar(antes, facturaAbierta, abiertas, [])) === 'a,b,c,d,e')
}

// Pagos: cargado y pendiente de Ralpharma son abiertos; contabilizado, conciliado y anulado, cerrados.
{
  const pagosAntes = [p('p1', 'CARGADO'), p('p2', 'PENDIENTE_RALPHARMA'), p('p3', 'CONTABILIZADO'), p('p4', 'ANULADO'), p('p5', 'REVISADO')]
  check('[pagos] cuáles cuentan como abiertos', pagosAntes.filter(pagoAbierto).map((x) => x.id).join(',') === 'p1,p2,p5')
  // Se contabilizó p1, se anuló p2 y se cargó p6.
  const abiertos = [p('p5', 'REVISADO'), p('p6', 'CARGADO', '2026-12-02T09:00:00+00:00')]
  const salieron = idsQueSalieron(pagosAntes, pagoAbierto, abiertos)
  check('[pagos] los que se cerraron se piden por id', salieron.sort().join(',') === 'p1,p2')
  const r = ordenarPagos(mezclar(pagosAntes, pagoAbierto, abiertos, [p('p1', 'CONTABILIZADO'), p('p2', 'ANULADO')]))
  check('[pagos] quedan los seis con su estado nuevo', ids(r) === 'p1,p2,p3,p4,p5,p6' && r.find((x) => x.id === 'p1')!.estado === 'CONTABILIZADO' && r.find((x) => x.id === 'p2')!.estado === 'ANULADO')
  check('[pagos] el último cargado va primero', r[0].id === 'p6')
  check('[pagos] a igual momento de carga, por id', r.slice(1).map((x) => x.id).join(',') === 'p1,p2,p3,p4,p5')
  const mili = ordenarPagos([p('x', 'CARGADO', '2026-12-01T10:00:00.8+00:00'), p('y', 'CARGADO', '2026-12-01T10:00:00.817+00:00')])
  check('[pagos] ordena por el momento real aunque cambie la cantidad de decimales', mili[0].id === 'y')
}

// Orden de facturas y auditoría.
{
  check('[facturas] orden por id', ordenarFacturas([f('c', 'PAGADA'), f('a', 'PAGADA'), f('b', 'PAGADA')]).map((x) => x.id).join('') === 'abc')
  const previa = [a('1', '2026-12-01T10:00:00+00:00'), a('2', '2026-12-01T11:00:00+00:00')]
  const r = sumarAuditoria(previa, [a('2', '2026-12-01T11:00:00+00:00'), a('3', '2026-12-01T12:00:00+00:00')])
  check('[auditoría] agrega solo lo que no estaba', r.map((x) => x.id).join(',') === '1,2,3')
  check('[auditoría] sin nada nuevo devuelve la misma lista', sumarAuditoria(previa, []) === previa && sumarAuditoria(previa, [a('1', '2026-12-01T10:00:00+00:00')]) === previa)
}

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

// Pruebas de las cuentas del tablero Proyecciones (src/lib/proyecciones.ts): "$ por mes", próximos 30 días y próxima fecha.
// Datos ficticios, con un "hoy" fijo y sin feriados: no dependen del día. Uso: npm run test:proyecciones
import { FACTOR_MES, importePorMes, importeProximos, proximaFecha, resumir, textoRecurrencia } from '../../src/lib/proyecciones.ts'
import type { Proyeccion } from '../../src/types.ts'

let ok = 0
let mal = 0
function check(nombre: string, cond: boolean, extra = '') {
  if (cond) ok++
  else mal++
  console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra ? ' · ' + extra : ''}`)
}
const cerca = (a: number, b: number) => Math.abs(a - b) < 0.01

const HOY = '2026-12-02' // miércoles
const SIN_FERIADOS = new Set<string>()
const p = (x: Partial<Proyeccion>): Proyeccion => ({
  id: 'x', empresaId: 'e', unidadId: 'u1', filaId: 'f', concepto: 'Prueba', importe: -1000, fechaInicio: '2026-12-01', recurrencia: 'MENSUAL', diaMes: 10,
  ajustePctMensual: 0, estado: 'ACTIVA', origen: 'MANUAL', creadoPor: 'Prueba', ...x,
})

check('factores: mensual 1, quincenal 2, semanal 52/12, única 0', FACTOR_MES.MENSUAL === 1 && FACTOR_MES.QUINCENAL === 2 && cerca(FACTOR_MES.SEMANAL, 4.3333) && FACTOR_MES.UNICA === 0)
check('$ por mes: mensual', importePorMes(p({ importe: -1000 })) === -1000)
check('$ por mes: quincenal ×2', importePorMes(p({ importe: 500, recurrencia: 'QUINCENAL' })) === 1000)
check('$ por mes: semanal ×52/12', cerca(importePorMes(p({ importe: 1200, recurrencia: 'SEMANAL' })), 5200))
check('$ por mes: la única no suma', importePorMes(p({ recurrencia: 'UNICA' })) === 0)

// Próximos 30 días (del 02/12 al 01/01): una mensual del día 10 cae el 10/12 y el 10/01 queda afuera.
check('próximos 30 días: mensual cae una vez', importeProximos(p({}), HOY, 30, SIN_FERIADOS) === -1000)
check('próximos 30 días: semanal cae 5 veces (miércoles 2/12 al 30/12)', importeProximos(p({ recurrencia: 'SEMANAL', fechaInicio: '2026-12-02', importe: 100 }), HOY, 30, SIN_FERIADOS) === 500)
check('próximos 30 días: una pausada no entra al Flujo', importeProximos(p({ estado: 'PAUSADA' }), HOY, 30, SIN_FERIADOS) === 0)
check('próximos 30 días: una dada de baja tampoco', importeProximos(p({ estado: 'CANCELADA' }), HOY, 30, SIN_FERIADOS) === 0)
check('próximos 30 días: una única fuera de la ventana no cuenta', importeProximos(p({ recurrencia: 'UNICA', fechaInicio: '2027-02-01' }), HOY, 30, SIN_FERIADOS) === 0)

check('próxima fecha: mensual del día 10', proximaFecha(p({}), HOY, SIN_FERIADOS) === '2026-12-10')
check('próxima fecha: se corre al día hábil (sábado 12 pasa al lunes 14)', proximaFecha(p({ diaMes: 12 }), HOY, SIN_FERIADOS) === '2026-12-14')
check('próxima fecha: respeta un feriado', proximaFecha(p({ diaMes: 10 }), HOY, new Set(['2026-12-10'])) === '2026-12-11')
check('próxima fecha: ya terminó (hasta en el pasado)', proximaFecha(p({ hasta: '2026-12-01' }), HOY, SIN_FERIADOS) === undefined)
check('próxima fecha: la dada de baja no tiene', proximaFecha(p({ estado: 'CANCELADA' }), HOY, SIN_FERIADOS) === undefined)

const lista: Proyeccion[] = [
  p({ id: '1', importe: -1000 }), // activa, egreso 1000/mes
  p({ id: '2', importe: 2000, recurrencia: 'QUINCENAL', fechaInicio: '2026-12-04' }), // activa, ingreso 4000/mes
  p({ id: '3', importe: -300, estado: 'PAUSADA', unidadId: 'u2' }), // pausada, egreso 300/mes
  p({ id: '4', importe: -50, estado: 'CANCELADA', unidadId: 'u2' }),
  p({ id: '5', importe: -700, recurrencia: 'UNICA', fechaInicio: '2026-12-20' }), // activa única: no suma por mes, sí en 30 días
]
const r = resumir(lista, HOY, SIN_FERIADOS)
check('resumen: activas egresos', r.activas.egresos === 1000, JSON.stringify(r.activas))
check('resumen: activas ingresos', r.activas.ingresos === 4000)
check('resumen: pausadas', r.pausadas.egresos === 300 && r.pausadas.ingresos === 0)
check('resumen: cantidades por estado', r.cantidad.ACTIVA === 3 && r.cantidad.PAUSADA === 1 && r.cantidad.CANCELADA === 1, JSON.stringify(r.cantidad))
// 30 días: egresos = 1000 (día 10) + 700 (única); ingresos = quincenal 4/12, 18/12, 1/1 = 3 × 2000
check('resumen: próximos 30 días', r.proximos30.egresos === 1700 && r.proximos30.ingresos === 6000, JSON.stringify(r.proximos30))
const u1 = r.porUnidad.find((u) => u.unidadId === 'u1')
const u2 = r.porUnidad.find((u) => u.unidadId === 'u2')
check('resumen: por unidad (u1 activas, u2 solo pausadas; la baja no suma)', u1?.activas.egresos === 1000 && u1.activas.ingresos === 4000 && u2?.pausadas.egresos === 300 && u2.activas.egresos === 0, JSON.stringify(r.porUnidad))
check('resumen: la suma por unidad da el total', r.porUnidad.reduce((a, u) => a + u.activas.egresos, 0) === r.activas.egresos)

check('texto de recurrencia', textoRecurrencia({ recurrencia: 'MENSUAL', diaMes: 10 }) === 'Mensual · día 10' && textoRecurrencia({ recurrencia: 'UNICA' }) === 'Una vez' && textoRecurrencia({ recurrencia: 'SEMANAL' }) === 'Semanal')

console.log(`\n${ok} OK · ${mal} MAL`)
if (mal) process.exit(1)

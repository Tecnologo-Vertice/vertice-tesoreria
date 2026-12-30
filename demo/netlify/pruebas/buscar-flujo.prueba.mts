// "Buscar en el Flujo" (30/12/2026, pedido del controller): qué encuentra el buscador y cuánto hay que correr la grilla.
// Datos inventados y fechas fijas que solo se comparan entre sí (no dependen de hoy); no llama a ninguna base.
// Uso: npm run test:buscar-flujo   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/buscar-flujo.prueba.mts)
import { cerrar, check } from './simulador.mts'
import { alcanzaParaBuscar, buscarLineas, coincide, corrimientoPara, montoBuscado, motivoFueraDelFlujo, normalizar } from '../../src/lib/buscarFlujo.ts'
import { diasHabiles, sumarHabiles } from '../../src/lib/tesoreria.ts'
import type { LineaFlujo } from '../../src/types.ts'

const linea = (origenId: string, contraparte: string, concepto: string, importe: number, fecha: string, naturaleza: LineaFlujo['naturaleza'] = 'PROYECTADO'): LineaFlujo => ({
  empresaId: 'e1', unidadId: 'u1', filaId: 'f1', origenTipo: 'FACTURA', origenId, ocurrencia: 'SALDO', naturaleza, fecha, fechaCalculada: fecha, importe, contraparte, concepto, vencido: false, ajustada: false, editable: true,
})
const LINEAS = [
  linea('a', 'Energía Ejemplo S.A.', 'Luz depósito', -285000, '2030-03-12'),
  linea('b', 'Seguros Inventados SRL', 'Póliza flota', -285000.8, '2030-03-08'),
  linea('c', 'Energía Ejemplo S.A.', 'Luz oficina', -90000, '2030-03-01', 'REAL'),
  linea('d', 'Energía Ejemplo S.A.', 'Luz oficina', -91000, '2030-03-04', 'REAL'),
  linea('e', 'Limpieza Ficticia', 'Abono', -285002, '2030-03-11'),
]
const ids = (q: string, comprobantes?: (l: LineaFlujo) => string[]) => buscarLineas(q, LINEAS, comprobantes).map((l) => l.origenId).join('')

check('normalizar saca tildes, mayúsculas y espacios de más', normalizar('  Energía   EJEMPLO ') === 'energia ejemplo')
check('las tres formas de escribir el importe', [montoBuscado('285000'), montoBuscado('285.000'), montoBuscado('285.000,00'), montoBuscado('$ 285.000,00')].every((n) => n === 285000))
check('lo que no es un número no se busca como importe', montoBuscado('luz 2') === null && montoBuscado('') === null && montoBuscado('$') === null)
check('mínimo 3 letras, o un número', !alcanzaParaBuscar('lu') && !alcanzaParaBuscar('  ') && alcanzaParaBuscar('luz') && alcanzaParaBuscar('9'))
check('importe con 1 peso de tolerancia, sin importar el signo', ids('285000') === 'ba' && ids('285.000') === 'ba' && ids('285.000,00') === 'ba')
check('a 2 pesos ya no coincide', !coincide('285000', ['x'], -285002))
check('proveedor sin tildes ni mayúsculas; primero lo proyectado, después lo real de lo más nuevo', ids('ENERGIA') === 'adc')
check('concepto', ids('póliza') === 'b' && ids('poliza flota') === 'b')
check('varias palabras entre proveedor y concepto', ids('energia oficina') === 'dc')
check('por número de comprobante', ids('0003-00001234', (l) => (l.origenId === 'e' ? ['0003-00001234'] : [])) === 'e' && ids('1234', (l) => (l.origenId === 'e' ? ['0003-00001234'] : [])) === 'e')
check('sin coincidencias o muy corto: lista vacía', ids('inexistente') === '' && ids('en') === '')
check('solo se dice por qué no está lo que no entra al Flujo', motivoFueraDelFlujo('PENDIENTE_APROBACION') === 'pendiente de aprobación' && motivoFueraDelFlujo('RECHAZADA') === 'rechazada' && motivoFueraDelFlujo('ERROR') === 'con error' && motivoFueraDelFlujo('PAGADA') === 'ya pagada' && motivoFueraDelFlujo('PARA_PAGAR') === null && motivoFueraDelFlujo('PAGADA_PARCIAL') === null)

// La grilla arranca 5 días hábiles antes de hoy: corrida, el día buscado tiene que quedar en la sexta columna.
const feriados = new Set(['2030-03-06'])
const columna = (hoy: string, dia: string) => diasHabiles(sumarHabiles(hoy, -5 + corrimientoPara(hoy, dia, feriados), feriados), 15, feriados).indexOf(dia)
check('hoy: no se corre', corrimientoPara('2030-03-05', '2030-03-05', feriados) === 0)
check('adelante y atrás, saltando fin de semana y feriado', corrimientoPara('2030-03-05', '2030-03-11', feriados) === 3 && corrimientoPara('2030-03-11', '2030-03-05', feriados) === -3)
check('el día queda visible', ['2030-05-20', '2030-01-15', '2030-03-07'].every((d) => columna('2030-03-05', d) === 5))
check('desde un sábado cuenta desde el lunes', columna('2030-03-09', '2030-04-02') === 5)

cerrar()

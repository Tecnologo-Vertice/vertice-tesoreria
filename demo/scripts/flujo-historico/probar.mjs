// Prueba del lector y del armado de la carga, con una pestaña inventada. Uso (desde demo/): node scripts/flujo-historico/probar.mjs
import { armarCarga } from './armar-carga.mjs'
import { correrFormula, leerHoja, leerSuma } from './leer-planilla.mjs'

let ok = 0, mal = 0
const check = (nombre, cond, extra = '') => { if (cond) ok++; else mal++; console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra !== '' ? ' · ' + extra : ''}`) }
const t = (f) => leerSuma(f, 'C')?.terminos.map((x) => `${x.s > 0 ? '+' : '-'}${x.r}`).join('') ?? null

check('suma y resta', t('C$4-C$7-C11') === '+4-7-11')
check('paréntesis con menos adelante', t('-(C$5+C$6)+C$7') === '-5-6+7')
check('SUM con rango y sueltos', t('SUM(C5:C7,C9)') === '+5+6+7+9' && t('(C$8+sum(C10))') === '+8+10')
check('números, otras pestañas, productos, otras columnas y totales horizontales no son subtotales',
  [t('100+200'), t("'Otra'!C14+C2"), t('C45*0.82'), t('D45'), t('SUM(A5:B5)'), t('IF(C2>0,C3,0)')].every((x) => x === null))
check('fórmula compartida: corre lo relativo y deja fijo lo que tiene $', correrFormula('SUM(B5:B7)+$B$2+C$3', 1, 2) === 'SUM(C7:C9)+$B$2+D$3')

// ---- Pestaña inventada: columnas C y D son dos días. Celdas: [concepto, fórmula o null, valor día 1, valor día 2]
const serial = (iso) => (Date.parse(iso) - Date.UTC(1899, 11, 30)) / 86400000
const DIA1 = '2026-01-05', DIA2 = '2026-01-06'
const renglones = {
  4: ['1. INGRESOS OPERATIVOS', '#5', 1000, 0],
  5: ['Ventas de prueba', null, 1000, 0],
  6: ['2. COSTOS', 'SUM(#7:#7)', 100, 0],
  7: ['Insumos inventados', null, 100, 0],
  8: ['3. GASTOS OPERATIVOS', '#9+#12', 230, 50],
  9: ['Alquiler', '#10+#11', 200, 50],
  10: ['Alquiler local uno', null, 150, 50],
  11: ['Alquiler local dos', null, 50, 0],
  12: ['Aguinaldo', null, 30, 0],
  13: ['FLUJO DE CAJA OPERATIVO', '#4-#6-#8', 670, -50],
  14: ['8. DEVOLUCIÓN DE DEUDA', '#15', 40, 0],
  15: ['Cuota inventada', null, 40, 0],
  16: ['9. SOCIOS', '-#17+#18', -5, 0],
  17: ['Retiro de socio', null, 25, 0],
  18: ['Aporte de socio', null, 20, 0],
  19: ['10. INTERCOMPANY', '#20+#23', 7, 0],
  20: ['Entre cuentas', '#22-#21', 0, 0],
  21: ['Transferencias realizadas', null, 500, 0],
  22: ['Transferencias recibidas', null, 500, 0],
  23: ['Cuenta con la otra', null, 7, 0],
  24: ['FCI no mueve caja', null, 999, 0],
  25: ['VARIACIÓN DE CAJA', '#13-#14+#16+#19', 632, -50],
  26: ['Caja Acumulada', '#25', 632, -50],
}
const texto = (ref, s) => `<c r="${ref}" t="str"><v>${s}</v></c>`
const celda = (col, r, f, v) => `<c r="${col}${r}">${f ? `<f>${f.replaceAll('#', col)}</f>` : ''}<v>${v}</v></c>`
const xml = `<row r="2">${texto('A2', 'Cuenta')}${texto('B2', 'Concepto')}<c r="C2"><v>${serial(DIA1)}</v></c><c r="D2"><v>${serial(DIA2)}</v></c></row>`
  + Object.entries(renglones).map(([r, [c, f, v1, v2]]) => `<row r="${r}">${texto('B' + r, c)}${celda('C', r, f, v1)}${celda('D', r, f, v2)}</row>`).join('')
const hoja = leerHoja('Inventada', xml, [])
check('el lector encuentra las dos fechas y los renglones', hoja.fechas.join() === `${DIA1},${DIA2}` && hoja.filas.length === 23)
check('el lector marca los subtotales', hoja.filas.filter((f) => f.suma).map((f) => f.r).join() === '4,6,8,9,13,14,16,19,20,25,26')

let n = 0
const fila = (etiqueta, seccion, tipo = 'CUENTA') => ({ id: 'f' + ++n, etiqueta, seccion, tipo })
const app = [
  fila('1. Ingresos operativos', 'INGRESOS_OPERATIVOS', 'SECCION'),
  fila('ventas de PRUEBA', 'INGRESOS_OPERATIVOS'),
  fila('Insumos inventados', 'COSTOS'),
  fila('Alquiler', 'GASTOS_OPERATIVOS'),
  fila('Alquiler local uno', 'GASTOS_OPERATIVOS'),
  fila('Aguinaldo', 'GASTOS_OPERATIVOS'),
  fila('Cuota inventada', 'DEVOLUCION_DEUDA'),
  fila('Retiro de socio', 'SOCIOS'),
  fila('Aporte de socio', 'SOCIOS'),
  fila('Cuenta con la otra', 'INTERCOMPANY'),
  fila('Fila que no está en la planilla', 'GASTOS_OPERATIVOS'),
  fila('Entre cuentas propias', 'ENTRE_CUENTAS', 'INTERNO'),
]
const id = (e) => app.find((f) => f.etiqueta === e).id
const r = armarCarga(hoja, app, { hasta: DIA2 })
const c = (e, d = DIA1) => r.celdas.find((x) => x.fila_id === id(e) && x.fecha === d)?.importe
check('ingresos suman; costos, gastos y devolución restan', c('ventas de PRUEBA') === 1000 && c('Insumos inventados') === -100 && c('Alquiler local uno') === -150 && c('Alquiler local uno', DIA2) === -50 && c('Aguinaldo') === -30 && c('Cuota inventada') === -40)
check('socios e intercompany: el signo sale de la fórmula', c('Retiro de socio') === -25 && c('Aporte de socio') === 20 && c('Cuenta con la otra') === 7)
check('el subtotal no se carga (la fila de la app con su nombre queda libre)', c('Alquiler') === undefined && r.noSeCargan.some((x) => x.concepto === 'Alquiler'))
check('lo de debajo de la variación de caja ni aparece', !JSON.stringify(r).includes('Caja Acumulada'))
check('renglón con importes sin fila en la app: a revisión', r.sinFilaEnApp.map((x) => x.concepto).join() === 'Alquiler local dos,Transferencias realizadas,Transferencias recibidas', JSON.stringify(r.sinFilaEnApp))
check('filas de la app sin renglón en la planilla', r.filasAppSinPlanilla.map((x) => x.etiqueta).join() === 'Alquiler,Fila que no está en la planilla')
check('lo que la planilla no suma no se carga y queda avisado', r.noSeCargan.some((x) => x.concepto === 'FCI no mueve caja') && r.avisos.some((x) => x.concepto === 'FCI no mueve caja'))
check('el control muestra el día que no cierra (falta el alquiler del local dos)', r.control.length === 1 && r.control[0].fecha === DIA1 && r.control[0].diferencia === -50 && r.control[0].renglones === 632, JSON.stringify(r.control))

const eq = armarCarga(hoja, app, { hasta: DIA2, equivalencias: { 'Alquiler local dos': 'Alquiler', 'Transferencias realizadas': 'Entre cuentas propias', 'Transferencias recibidas': 'Entre cuentas propias' } })
check('con equivalencias el control cierra y lo que se anula entre sí no se carga', eq.control.length === 0 && eq.sinFilaEnApp.length === 0 && !eq.celdas.some((x) => x.fila_id === id('Entre cuentas propias')), JSON.stringify(eq.control))
check('hasta recorta las fechas', armarCarga(hoja, app, { hasta: DIA1 }).celdas.every((x) => x.fecha === DIA1))

const conPropio = structuredClone(hoja)
conPropio.filas.find((f) => f.r === 9).vals[DIA1] = 260
check('subtotal con importe propio: a revisión', armarCarga(conPropio, app, { hasta: DIA2 }).avisos.some((x) => x.r === 9 && x.importe === 60))

// Un día la planilla suma otra cosa: se respeta la fórmula de ese día
const porDia = structuredClone(hoja)
porDia.filas.find((f) => f.r === 9).otras = { [DIA2]: { terminos: [{ r: 11, s: 1 }], rango: true } }
const rd = armarCarga(porDia, app, { hasta: DIA2 })
check('el día que la fórmula deja un renglón afuera, ese día no se carga y se avisa', !rd.celdas.some((x) => x.fila_id === id('Alquiler local uno') && x.fecha === DIA2)
  && rd.celdas.some((x) => x.fila_id === id('Alquiler local uno') && x.fecha === DIA1) && rd.avisos.some((x) => x.r === 10 && x.fecha === DIA2))
const conOtra = leerHoja('Otra', `<row r="2">${texto('A2', 'Cuenta')}${texto('B2', 'Concepto')}${['C', 'D', 'E'].map((c, i) => `<c r="${c}2"><v>${serial(DIA1) + i}</v></c>`).join('')}</row>`
  + `<row r="3">${texto('B3', 'Total')}${celda('C', 3, '#4', 1)}${celda('D', 3, '#4', 1)}${celda('E', 3, '#4+#5', 2)}</row>`, [])
check('el lector guarda los días con otra fórmula', conOtra.filas[0].suma.terminos.length === 1 && Object.keys(conOtra.filas[0].otras ?? {}).length === 1)

console.log(`\n${ok} OK, ${mal} MAL`)
process.exit(mal ? 1 : 0)

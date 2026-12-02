// Pruebas de 0044 del lado de la app: el mail del cierre del día (VBI+ cierreDelDia) y los pagos por VEP de ARCA (VBI+ v163 y v164).
// Datos ficticios. Uso: npm run test:cierre   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/cierre-vep.prueba.mts)
import { armarMailCierre, correrCierreDelDia, type Cierre } from '../functions/lib/cierre-dia.ts'
import { cuentasImpuestos, esVep, esVepIibb } from '../../src/lib/cuentas.ts'
import { formaDeCarga, sugerirCuenta } from '../../src/lib/ia.ts'
import type { Catalogos } from '../../src/data/fuente.ts'

let ok = 0
let mal = 0
function check(nombre: string, cond: boolean, extra = '') {
  if (cond) ok++
  else mal++
  console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${extra ? ' · ' + extra : ''}`)
}

// ---------------------------------------------------------------- Mail del cierre
const cierre: Cierre = {
  fecha: '2026-12-02',
  pasan_a: '2026-12-02',
  simulado: false,
  empresas: [
    { empresa_id: 'india', empresa: 'India', facturas: 2, importe: 1500.5, detalle: [], proyecciones: [] },
    {
      empresa_id: 'beratung', empresa: 'Beratung', facturas: 1, importe: 1000, detalle: [],
      proyecciones: [{ proyeccion_id: 'p1', fila: 'Alquiler <oficina>', concepto: 'Alquiler', fecha: '2026-11-30', importe: -500 }],
    },
  ],
}
const m = armarMailCierre(cierre)
check('asunto como el Apps Script: fecha y cuántas facturas pasan a hoy', m.asunto === 'Cierre del día 02/12 · 3 factura(s) pasan a hoy', m.asunto)
check('una fila por empresa con facturas y el total (control de totales)', m.html.includes('India') && m.html.includes('Beratung') && m.html.includes('<b>3</b>'))
check('el total suma los importes de las empresas: 2.500,50', m.html.includes('2.500,50'), m.html.match(/<b>\$[^<]*<\/b>/)?.[0] ?? '')
check('proyecciones de la semana: cuántas y la lista', m.proyecciones === 1 && m.html.includes('1 (ya no figuran en el Flujo: revisá si se pagaron o reprogramalas)') && m.html.includes('30/11'))
check('el texto se escapa (sin HTML inyectado)', m.html.includes('Alquiler &lt;oficina&gt;') && !m.html.includes('<oficina>'))
check('aclara que el vencimiento no se toca', m.html.includes('El vencimiento de cada factura no se modifica'))
const sim = armarMailCierre({ ...cierre, simulado: true })
check('simulación: lo dice en el mail', sim.html.includes('SIMULACIÓN'))
const vacio = armarMailCierre({ fecha: '2026-12-02', simulado: false, empresas: [] })
check('sin nada: 0 facturas y "ninguna" proyección', vacio.facturas === 0 && vacio.html.includes('ninguna'))

// correrCierreDelDia contra una base de mentira: en seco no manda, sin nada que avisar no manda, día no hábil se omite.
type Llamada = { tabla?: string; rpc?: string; fila?: unknown }
function baseFalsa(respuesta: unknown, controllers: string[]) {
  const llamadas: Llamada[] = []
  const consulta = (tabla: string) => {
    const q: Record<string, unknown> = {}
    const fin = { data: tabla === 'usuarios' ? controllers.map((email) => ({ email })) : [], error: null }
    for (const k of ['select', 'eq', 'in']) q[k] = () => q
    q.then = (r: (x: unknown) => unknown) => r(fin)
    q.insert = async (fila: unknown) => (llamadas.push({ tabla, fila }), { error: null })
    return q
  }
  return {
    llamadas,
    db: { rpc: async (n: string) => (llamadas.push({ rpc: n }), { data: respuesta, error: null }), from: consulta } as never,
  }
}
{
  const b = baseFalsa(cierre, ['controller@prueba.com'])
  const r = await correrCierreDelDia(b.db, { organizacionId: 'o1', real: false, enviador: null })
  check('en seco: PRUEBA_OK y no manda', r.estado === 'PRUEBA_OK' && r.facturas === 3, JSON.stringify(r))
  check('…queda en procesos_log como CIERRE_DIA', b.llamadas.some((l) => l.tabla === 'procesos_log' && (l.fila as { proceso: string }).proceso === 'CIERRE_DIA'))
}
{
  let enviados = 0
  const b = baseFalsa(cierre, ['controller@prueba.com'])
  const r = await correrCierreDelDia(b.db, { organizacionId: 'o1', real: true, enviador: { nombre: 'prueba', enviar: async () => (enviados++, { id: 'm1' }) } })
  check('real con proveedor: manda un mail al Controller', r.estado === 'OK' && enviados === 1, JSON.stringify(r))
}
{
  const b = baseFalsa(cierre, ['controller@prueba.com'])
  const r = await correrCierreDelDia(b.db, { organizacionId: 'o1', real: true, enviador: null })
  check('real sin proveedor de mail: no se envía (PENDIENTE DE FIRMA)', r.estado === 'OMITIDO' && /proveedor/.test(r.detalle))
}
{
  const b = baseFalsa({ fecha: '2026-12-02', simulado: false, empresas: [] }, ['controller@prueba.com'])
  const r = await correrCierreDelDia(b.db, { organizacionId: 'o1', real: true, enviador: { nombre: 'x', enviar: async () => ({}) } })
  check('sin facturas ni proyecciones: no manda mail', r.estado === 'OMITIDO')
}
{
  const b = baseFalsa({ fecha: '2026-12-06', saltado: 'no hábil', simulado: false, empresas: [] }, ['controller@prueba.com'])
  const r = await correrCierreDelDia(b.db, { organizacionId: 'o1', real: true, enviador: null })
  check('día no hábil: se omite', r.estado === 'OMITIDO' && /no hábil/.test(r.detalle))
}
{
  const b = baseFalsa(cierre, [])
  const r = await correrCierreDelDia(b.db, { organizacionId: 'o1', real: true, enviador: null })
  check('sin Controller activo: se omite', r.estado === 'OMITIDO' && /Controller/.test(r.detalle))
}

// ---------------------------------------------------------------- VEP de ARCA
check('VEP: lo reconoce por VEP, ARCA, AFIP, IIBB o convenio multilateral', esVep('ARCA - VEP') && esVep('pago afip') && esVep('Convenio Multilateral 123') && esVep('IIBB'))
check('VEP: no confunde palabras que contienen "arca"', !esVep('Marcas registradas') && !esVep('Barcala SRL'))
check('VEP de Ingresos Brutos', esVepIibb('Convenio Multilateral') && !esVepIibb('ARCA - VEP Ganancias'))

const catalogos = {
  planCuentas: [],
  planPorEmpresa: {
    india: [
      'INGRESOS BRUTOS A PAGAR', 'IVA A PAGAR', 'ANTICIPO GANANCIAS', 'PLAN DE FACILIDADES AFIP', 'RETENCION IVA A DEPOSITAR',
      'IMPUESTO DEB/CRED BANCARIO', 'PERCEPCION IIBB SUFRIDA', 'SUELDOS A PAGAR', 'PROVEEDORES LOCALES', 'ALQUILER DE OFICINA', 'IVA A PAGAR',
    ],
  },
} as unknown as Catalogos
const imp = cuentasImpuestos(catalogos, 'india')
check('cuentas de impuestos: solo las que se cancelan con un VEP', imp.includes('PLAN DE FACILIDADES AFIP') && imp.includes('ANTICIPO GANANCIAS') && imp.includes('RETENCION IVA A DEPOSITAR'), imp.join(' | '))
check('…sin bancarios, percepciones sufridas, sueldos ni proveedores', !imp.some((c) => /BANCARIO|SUFRIDA|SUELDOS|PROVEEDORES|ALQUILER/.test(c)), imp.join(' | '))
check('…primero las "A PAGAR" y sin repetidas', imp[0] === 'INGRESOS BRUTOS A PAGAR' && imp[1] === 'IVA A PAGAR' && imp.filter((c) => c === 'IVA A PAGAR').length === 1, imp.join(' | '))

const sIibb = sugerirCuenta({ facturas: [], descripcion: 'ARCA - VEP Convenio Multilateral 5512', pagosPrevios: [] })
check('VEP de IIBB → INGRESOS BRUTOS A PAGAR', sIibb.cuenta === 'INGRESOS BRUTOS A PAGAR', JSON.stringify(sIibb))
const prov = { id: 'pv', nombre: 'ARCA - VEP', cuentaHabitual: 'BANCO CHUBUT' } as never
const sOtro = sugerirCuenta({ proveedor: prov, facturas: [], descripcion: 'ARCA - VEP 991', pagosPrevios: [{ proveedorId: 'pv', cuentaContable: 'BANCO CHUBUT' } as never] })
check('otro VEP: no usa la memoria del proveedor (antes sugería la cuenta propia)', sOtro.cuenta === undefined && /VEP/.test(sOtro.motivo), JSON.stringify(sOtro))
check('VEP: forma de carga salida de fondos', formaDeCarga([], 'ARCA - VEP 991') === 'SALIDA_FONDOS')
check('sueldos siguen como asiento manual', formaDeCarga([], 'sueldo noviembre') === 'ASIENTO_MANUAL')
const sFac = sugerirCuenta({ facturas: [{ cuentaContable: 'IMPUESTOS Y TASAS' } as never], descripcion: 'VEP', pagosPrevios: [] })
check('con factura vinculada manda la cuenta de la factura', sFac.cuenta === 'IMPUESTOS Y TASAS')

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

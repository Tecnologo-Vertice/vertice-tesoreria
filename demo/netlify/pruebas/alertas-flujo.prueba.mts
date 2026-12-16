// Pruebas de la función de alertas del Flujo (VBI+ verificarAlertasFlujo, 0050): horario, en seco, no repetir la misma alerta,
// destinatarios y errores. Base de mentira, datos ficticios. Uso: npm run test:alertas
//   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/alertas-flujo.prueba.mts)
import { armarMailAlertas, correrAlertasFlujo, horaBuenosAires, huellaAlertas, type AlertaFlujo } from '../functions/lib/alertas-flujo.ts'
import { analizarPlanilla, clasificarImporte } from '../../src/lib/gastosMes.ts'

let ok = 0
let mal = 0
function check(nombre: string, cond: boolean, extra = '') {
  if (cond) ok++
  else mal++
  console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra ? ' · ' + extra : ''}`)
}

// Un jueves a las 11 de Buenos Aires (14 UTC); el reloj no depende del día de hoy.
const jueves11 = new Date('2026-12-10T14:00:00Z')
const jueves8 = new Date('2026-12-10T11:00:00Z')   // 8:00 AR: antes del horario
const jueves19 = new Date('2026-12-10T22:30:00Z')  // 19:30 AR: todavía dentro
const jueves20 = new Date('2026-12-10T23:00:00Z')  // 20:00 AR: ya no
const noche = new Date('2026-12-11T01:30:00Z')     // 22:30 del jueves 10 en AR (01:30 UTC del viernes): el día es el 10

check('hora de Buenos Aires: 14 UTC es 11', horaBuenosAires(jueves11) === 11)
check('hora de Buenos Aires: 01:30 UTC es 22', horaBuenosAires(noche) === 22)

const alertas: AlertaFlujo[] = [
  { empresa_id: 'india', unidad_id: 'u1', tipo: 'FLUJO_F', clave: 'FLUJO_F|u1|2026-12-07', fecha: '2026-12-07', sujeto: 'India <srl>', detalle: 'Diferencia real de $ 3.000,00 entre bancos y caja acumulada', importe: 3000, gravedad: 1 },
  { empresa_id: 'india', unidad_id: 'u1', tipo: 'SIN_EXTRACTO', clave: 'SIN_EXTRACTO|u1|2026-12-08', fecha: '2026-12-08', sujeto: 'India', detalle: 'Falta el extracto de BANCO A', importe: null, gravedad: 1 },
  { empresa_id: 'beratung', unidad_id: 'u2', tipo: 'EXTRACTO_ATRASADO', clave: 'EXTRACTO_ATRASADO|c1|2026-12-03', fecha: '2026-12-03', sujeto: 'beratung · BANCO B', detalle: 'Último extracto importado: 03/12', importe: null, gravedad: 2 },
]

// ---------------------------------------------------------------- Mail
const m = armarMailAlertas('2026-12-10', 11, { india: 'India SA', beratung: 'Beratung' }, alertas)
check('asunto como el Apps Script: "Flujo de caja: N alerta(s)"', m.asunto === 'Flujo de caja: 3 alerta(s)', m.asunto)
check('trae las tres clases de alerta con la empresa', m.html.includes('India SA') && m.html.includes('Beratung') && m.html.includes('Control del Flujo en F') && m.html.includes('Falta el extracto') && m.html.includes('Extractos atrasados'))
check('el texto se escapa (sin HTML inyectado)', m.html.includes('India &lt;srl&gt;') && !m.html.includes('<srl>'))
check('muestra la fecha de la alerta', m.html.includes('07/12/2026'))

// ---------------------------------------------------------------- Huella
check('la huella no depende del orden', huellaAlertas('2026-12-10', alertas) === huellaAlertas('2026-12-10', [...alertas].reverse()))
check('la huella cambia con el día', huellaAlertas('2026-12-10', alertas) !== huellaAlertas('2026-12-11', alertas))
check('la huella cambia si cambia una alerta', huellaAlertas('2026-12-10', alertas) !== huellaAlertas('2026-12-10', alertas.slice(1)))

// ---------------------------------------------------------------- Base de mentira
interface Estado {
  habil: boolean
  alertas: AlertaFlujo[] | null
  errorAlertas?: string
  ultimo: { fecha: string; huella: string } | null
  controllers: string[]
  /** Empresas que ve cada mail (empresas_visibles_de). Por defecto, las dos. */
  visibles?: Record<string, string[]>
}
function baseFalsa(e: Estado) {
  const log: { tabla?: string; rpc?: string; fila?: Record<string, unknown> }[] = []
  const consulta = (tabla: string) => {
    const q: Record<string, unknown> = {}
    const respuesta = () => {
      if (tabla === 'usuarios') return { data: e.controllers.map((email) => ({ email })), error: null }
      if (tabla === 'empresas') return { data: [{ id: 'india', nombre: 'India SA' }, { id: 'beratung', nombre: 'Beratung' }], error: null }
      return { data: [], error: null }
    }
    for (const k of ['select', 'eq', 'in']) q[k] = () => q
    q.maybeSingle = async () => ({ data: tabla === 'alertas_flujo_avisos' ? e.ultimo : null, error: null })
    q.then = (r: (x: unknown) => unknown) => r(respuesta())
    q.insert = async (fila: Record<string, unknown>) => (log.push({ tabla, fila }), { error: null })
    q.upsert = async (fila: Record<string, unknown>) => {
      log.push({ tabla, fila })
      if (tabla === 'alertas_flujo_avisos') e.ultimo = { fecha: String(fila.fecha), huella: String(fila.huella) }
      return { error: null }
    }
    return q
  }
  return {
    log,
    db: {
      rpc: async (n: string, args?: { p_email?: string }) => {
        log.push({ rpc: n })
        if (n === 'empresas_visibles_de') return { data: (e.visibles ?? {})[String(args?.p_email)] ?? ['india', 'beratung'], error: null }
        if (n === 'es_dia_habil') return { data: e.habil, error: null }
        if (n === 'alertas_flujo') return e.errorAlertas ? { data: null, error: { message: e.errorAlertas } } : { data: e.alertas, error: null }
        return { data: null, error: { message: 'rpc desconocida ' + n } }
      },
      from: consulta,
    } as never,
  }
}
const nuevo = (extra: Partial<Estado> = {}): Estado => ({ habil: true, alertas, ultimo: null, controllers: ['controller@prueba.com'], ...extra })
const enviador = () => {
  const enviados: { para: string[]; asunto: string }[] = []
  return { enviados, enviador: { nombre: 'prueba', enviar: async (x: { para: string[]; asunto: string }) => (enviados.push(x), { id: 'm1' }) } }
}
const avisos = (b: ReturnType<typeof baseFalsa>) => b.log.filter((l) => l.tabla === 'alertas_flujo_avisos')

{
  const b = baseFalsa(nuevo()); const env = enviador()
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: false, enviador: env.enviador, ahora: jueves11 })
  check('en seco: PRUEBA_OK, aunque haya proveedor de mail no manda', r.estado === 'PRUEBA_OK' && r.alertas === 2 && env.enviados.length === 0, JSON.stringify(r))
  check('en seco: queda en procesos_log como ALERTAS_FLUJO (modo PRUEBA)', b.log.some((l) => l.tabla === 'procesos_log' && l.fila?.proceso === 'ALERTAS_FLUJO' && l.fila?.modo === 'PRUEBA'))
  check('en seco: no anota el aviso (al prenderlo, avisa)', avisos(b).length === 0)
}
{
  const e = nuevo(); const b = baseFalsa(e); const env = enviador()
  const r1 = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: jueves11 })
  check('real con proveedor: manda un mail al Controller', r1.estado === 'OK' && env.enviados.length === 1 && env.enviados[0].para[0] === 'controller@prueba.com' && env.enviados[0].asunto === 'Flujo de caja: 2 alerta(s)', JSON.stringify(r1))
  check('…y anota qué avisó', avisos(b).length === 1 && avisos(b)[0].fila?.cantidad === 2)
  const r2 = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: new Date('2026-12-10T15:00:00Z') })
  check('la hora siguiente, con las mismas alertas: no repite el mail', r2.estado === 'OMITIDO' && /mismas alertas/.test(r2.detalle) && env.enviados.length === 1, JSON.stringify(r2))
  e.alertas = alertas.slice(2)
  const r3 = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: new Date('2026-12-10T16:00:00Z') })
  check('si cambian las alertas (una se resolvió): avisa de nuevo', r3.estado === 'OK' && env.enviados.length === 2 && env.enviados[1].asunto === 'Flujo de caja: 1 alerta(s)', JSON.stringify(r3))
  const r4 = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: new Date('2026-12-11T14:00:00Z') })
  check('al día siguiente, aunque sean las mismas: avisa de nuevo (como el Apps Script)', r4.estado === 'OK' && env.enviados.length === 3, JSON.stringify(r4))
  e.alertas = []
  const r5 = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: new Date('2026-12-11T15:00:00Z') })
  check('sin alertas: no manda y borra el último aviso', r5.estado === 'OMITIDO' && env.enviados.length === 3 && e.ultimo?.huella === '', JSON.stringify(r5))
  e.alertas = alertas.slice(1)
  const r6 = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: new Date('2026-12-11T16:00:00Z') })
  check('si la alerta vuelve a aparecer después de resolverse: avisa otra vez', r6.estado === 'OK' && env.enviados.length === 4, JSON.stringify(r6))
}
{
  const b = baseFalsa(nuevo())
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: null, ahora: jueves11 })
  check('real sin proveedor de mail: no se envía (PENDIENTE DE FIRMA) y no anota el aviso', r.estado === 'OMITIDO' && /proveedor/.test(r.detalle) && avisos(b).length === 0, JSON.stringify(r))
}
{
  const e = nuevo(); const b = baseFalsa(e)
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: { nombre: 'roto', enviar: async () => { throw new Error('sin red') } }, ahora: jueves11 })
  check('si el envío falla: ERROR y no anota el aviso (la próxima hora reintenta)', r.estado === 'ERROR' && /sin red/.test(r.detalle) && e.ultimo === null, JSON.stringify(r))
}
for (const [nombre, ahora, habil] of [['antes de las 9', jueves8, true], ['después de las 19:59', jueves20, true], ['día no hábil', jueves11, false]] as const) {
  const b = baseFalsa(nuevo({ habil })); const env = enviador()
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora })
  check(`${nombre}: se omite y no manda`, r.estado === 'OMITIDO' && env.enviados.length === 0 && !b.log.some((l) => l.rpc === 'alertas_flujo'), JSON.stringify(r))
}
{
  const b = baseFalsa(nuevo()); const env = enviador()
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: jueves19 })
  check('19:30 todavía está dentro del horario', r.estado === 'OK', JSON.stringify(r))
}
{
  const b = baseFalsa(nuevo({ controllers: [] }))
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: enviador().enviador, ahora: jueves11 })
  check('sin Controller activo: se omite', r.estado === 'OMITIDO' && /Controller/.test(r.detalle))
}
{
  const b = baseFalsa(nuevo({ errorAlertas: 'boom' }))
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: enviador().enviador, ahora: jueves11 })
  check('si la base falla al leer las alertas: ERROR (no manda nada)', r.estado === 'ERROR' && /boom/.test(r.detalle))
}
{
  const b = baseFalsa(nuevo({ alertas: [] })); const env = enviador()
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: jueves11 })
  check('sin alertas: no manda mail ni deja registro', r.estado === 'OMITIDO' && r.alertas === 0 && env.enviados.length === 0 && !b.log.some((l) => l.tabla === 'procesos_log'))
}

// ---------------------------------------------------------------- Destinatarios
{
  // En la base real el controller figura como ADMIN: se toman CONTROLLER y ADMIN (la consulta de usuarios los pide a los dos).
  const b = baseFalsa(nuevo({ controllers: ['santi@prueba.com'] })); const env = enviador()
  let roles: unknown = null
  const from = (b.db as unknown as { from: (t: string) => Record<string, unknown> }).from
  ;(b.db as unknown as { from: unknown }).from = (t: string) => {
    const q = from(t)
    if (t === 'usuarios') { const i = q.in as (c: string, v: unknown) => unknown; q.in = (c: string, v: unknown) => { roles = v; return i(c, v) } }
    return q
  }
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: jueves11 })
  check('destinatarios: usuarios activos con rol CONTROLLER o ADMIN', JSON.stringify(roles) === '["CONTROLLER","ADMIN"]' && r.estado === 'OK' && env.enviados[0].para[0] === 'santi@prueba.com', JSON.stringify([roles, r]))
}
{
  // Cada uno recibe solo las empresas que ve.
  const b = baseFalsa(nuevo({ controllers: ['santi@prueba.com', 'ana@prueba.com', 'nadie@prueba.com'], visibles: { 'santi@prueba.com': ['india', 'beratung'], 'ana@prueba.com': ['beratung'], 'nadie@prueba.com': ['otra'] } }))
  const mails: { para: string[]; asunto: string; html: string }[] = []
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: { nombre: 'p', enviar: async (m) => (mails.push(m), {}) }, ahora: jueves11 })
  const ana = mails.find((m) => m.para.includes('ana@prueba.com'))
  const santi = mails.find((m) => m.para.includes('santi@prueba.com'))
  check('por empresa: dos mails distintos y el que no ve ninguna no recibe', r.estado === 'OK' && mails.length === 2 && !mails.some((m) => m.para.includes('nadie@prueba.com')), JSON.stringify(r))
  check('por empresa: Ana (solo Beratung) recibe 1 alerta y no ve las de India', ana?.asunto === 'Flujo de caja: 1 alerta(s)' && !ana.html.includes('India SA') && ana.html.includes('Beratung'))
  check('por empresa: Santi recibe las 2 (sin la F)', santi?.asunto === 'Flujo de caja: 2 alerta(s)')
}
{
  const b = baseFalsa(nuevo({ controllers: ['santi@prueba.com'], visibles: { 'santi@prueba.com': ['otra'] } })); const env = enviador()
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: jueves11 })
  check('si nadie ve las empresas de las alertas: se omite y no anota el aviso', r.estado === 'OMITIDO' && env.enviados.length === 0 && avisos(b).length === 0, JSON.stringify(r))
}
{
  process.env.ALERTAS_FLUJO_PARA = 'Brian@Prueba.com; santi@prueba.com,brian@prueba.com'
  const b = baseFalsa(nuevo({ controllers: ['otro@prueba.com'] })); const env = enviador()
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: env.enviador, ahora: jueves11 })
  delete process.env.ALERTAS_FLUJO_PARA
  check('ALERTAS_FLUJO_PARA manda solo a esos mails (sin repetidos) y no mira los roles', r.estado === 'OK' && JSON.stringify(env.enviados[0].para) === '["brian@prueba.com","santi@prueba.com"]' && !b.log.some((l) => l.tabla === 'usuarios'), JSON.stringify([r, env.enviados]))
}
{
  const e = nuevo({ controllers: ['a@prueba.com', 'b@prueba.com'], visibles: { 'a@prueba.com': ['india'], 'b@prueba.com': ['beratung'] } }); const b = baseFalsa(e)
  let n = 0
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: { nombre: 'p', enviar: async () => { if (++n === 2) throw new Error('rebotó'); return {} } }, ahora: jueves11 })
  check('si falla uno de los mails: ERROR y no anota el aviso (reintenta)', r.estado === 'ERROR' && /1 de 2/.test(r.detalle) && e.ultimo === null, JSON.stringify(r))
}

{
  // Decisión de Santi: el mail por hora no avisa las F (solo el control diario de las 8).
  const e = nuevo(); const b = baseFalsa(e)
  const mails: { para: string[]; asunto: string; html: string }[] = []
  const r = await correrAlertasFlujo(b.db, { organizacionId: 'o1', real: true, enviador: { nombre: 'p', enviar: async (m) => (mails.push(m), {}) }, ahora: jueves11 })
  check('F: el mail por hora no la incluye (ni el título ni el detalle)', r.estado === 'OK' && mails.length === 1 && !mails[0].html.includes('Control del Flujo en F') && !mails[0].html.includes('3.000,00') && mails[0].html.includes('Falta el extracto'), JSON.stringify(r))
  check('F: no se registra en alertas_flujo_avisos', avisos(b).length === 1 && JSON.stringify(avisos(b)[0].fila?.claves) === JSON.stringify(['EXTRACTO_ATRASADO|c1|2026-12-03', 'SIN_EXTRACTO|u1|2026-12-08']), JSON.stringify(avisos(b)[0]?.fila))
  const soloF = nuevo({ alertas: alertas.filter((a) => a.tipo === 'FLUJO_F') }); const b2 = baseFalsa(soloF); const env2 = enviador()
  const r2 = await correrAlertasFlujo(b2.db, { organizacionId: 'o1', real: true, enviador: env2.enviador, ahora: jueves11 })
  check('F: si solo hay una F no se manda nada ni se registra el aviso', r2.estado === 'OMITIDO' && r2.alertas === 0 && env2.enviados.length === 0 && avisos(b2).length === 0, JSON.stringify(r2))
}

// ---------------------------------------------------------------- Planilla GASTOS en pantalla (src/lib/gastosMes.ts)
const texto = [
  'HOJA\tNOMBRE\tCUIT\tFACTURA\tIMPORTE\tFECHA\tPAMI\tFILA',
  'COLAB\tALFA SERVICIOS\t20-10000000-1\t00001-00000601\t$ 10.100,50\t15/12/2026\t\tHonorarios',
  'COLAB;BRAVO;;;20.000;2026-12-20;SI;Insumos',
  'sin importe\t\t\t\t0\t\t\t',
].join('\n')
const p = analizarPlanilla(texto)
check('planilla: lee 2 renglones (ignora el encabezado y el de importe 0)', p.lineas.length === 2, JSON.stringify(p))
check('planilla: importe argentino, fecha dd/mm/aaaa', p.lineas[0].importe === 10100.5 && p.lineas[0].fecha === '2026-12-15' && p.lineas[0].factura === '00001-00000601')
check('planilla: separado por punto y coma, fecha ISO y PAMI', p.lineas[1].importe === 20000 && p.lineas[1].fecha === '2026-12-20' && p.lineas[1].pami === true)
check('planilla: avisa del renglón que no se entendió', p.errores.length === 1 && /importe/.test(p.errores[0]), JSON.stringify(p.errores))
check('control ±1 %: 1 % exacto cuadra, un centavo más no', clasificarImporte(10100, 10000) === 'CUADRA' && clasificarImporte(10100.01, 10000) === 'DIFERENCIA')
check('control ±1 %: en importes chicos vale $1 como mínimo', clasificarImporte(100.9, 100) === 'CUADRA' && clasificarImporte(101.5, 100) === 'DIFERENCIA' && clasificarImporte(505, 500) === 'CUADRA' && clasificarImporte(506, 500) === 'DIFERENCIA')

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

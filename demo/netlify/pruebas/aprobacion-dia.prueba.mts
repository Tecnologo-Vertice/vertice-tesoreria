// Pruebas de 0072 del lado del servidor: el aviso a Tesorería de una aprobación del día. Datos ficticios.
// Uso: node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/aprobacion-dia.prueba.mts
import { cerrar, check, pedido, simular, type Fila, type Mundo } from './simulador.mts'

// Sin proveedor de mail, aunque la máquina donde corre lo tenga configurado.
delete process.env.MAIL_GOOGLE_REFRESH_TOKEN
const { default: avisar } = await import('../functions/flujo-avisar-aprobacion.mts')
const { armarMailAprobacion, avisarAprobacion } = await import('../functions/lib/aprobacion-dia.ts')
const { supabaseAdmin } = await import('../functions/lib/comun.ts')

const VARIABLE = 'APROBACION_DIA_ENVIO_REAL'
const { hoyBuenosAires } = await import('../functions/lib/control-diario.ts')
const HOY = hoyBuenosAires()
const persona = (email: string, rol: string, extra: Fila = {}) => ({ email, nombre: email.split('@')[0], rol, activo: true, todas_empresas: false, ...extra })
const aprobacion = (extra: Fila = {}) => ({
  id: 'a1', empresa_id: 'beratung', unidad_id: 'u-dax', dia: HOY, tipo: 'DIA', aprobado_por: 'Resp <Dax>', aprobado_email: 'dax@prueba.com',
  aprobado_en: '2026-03-02T12:30:00Z', total: 1500.5, cantidad: 2, mail_estado: 'PENDIENTE', ...extra,
})
function mundo(extra: Fila = {}): Mundo {
  return simular({
    sesiones: { sin: 'sinunidad@prueba.com', dax: 'dax@prueba.com', otra: 'otra@prueba.com', teso: 'teso@prueba.com', ajeno: 'ajeno@prueba.com' },
    tablas: {
      usuarios: [persona('dax@prueba.com', 'RESPONSABLE_UNIDAD'), persona('otra@prueba.com', 'RESPONSABLE_UNIDAD'), persona('ajeno@prueba.com', 'RESPONSABLE_UNIDAD'),
        persona('teso@prueba.com', 'TESORERIA'), persona('teso.otra@prueba.com', 'TESORERIA'), persona('sinunidad@prueba.com', 'RESPONSABLE_UNIDAD'), persona('baja@prueba.com', 'TESORERIA', { activo: false }), persona('admi@prueba.com', 'ADMINISTRACION')],
      usuarios_unidades: [{ email: 'dax@prueba.com', unidad_id: 'u-dax' }, { email: 'otra@prueba.com', unidad_id: 'u-ber' }],
      unidades: [{ id: 'u-dax', nombre: 'Dax Salud' }],
      flujo_aprobaciones: [aprobacion(extra)],
      flujo_aprobaciones_lineas: [
        { aprobacion_id: 'a1', contraparte: 'Proveedor <X>', concepto: 'Factura A 1', importe: '500.50' },
        { aprobacion_id: 'a1', contraparte: 'Proveedor Y', concepto: 'Alquiler', importe: '1000.00' },
      ],
    },
    rpc: {
      usuario_ve_empresa: (a) => a.p_email !== 'ajeno@prueba.com' && a.p_email !== 'teso.otra@prueba.com',
      tomar_bloqueo: () => true,
      soltar_bloqueo: () => null,
    },
  })
}
const llamar = async (token: string, cuerpo: unknown = { aprobacionId: 'a1' }) => {
  const r = await avisar(pedido(token, cuerpo))
  return { status: r.status, cuerpo: (await r.json()) as { estado?: string; error?: string; detalle?: string } }
}

{
  const m = armarMailAprobacion({ ...aprobacion(), unidad: 'Dax Salud', dia: '2026-03-02', lineas: [{ contraparte: 'Proveedor <X>', concepto: 'Factura A 1', importe: 1500.5 }] } as never)
  check('asunto: unidad y fecha con año', m.asunto === 'Flujo aprobado · Dax Salud · 02/03/2026', m.asunto)
  check('cuerpo: quién, cuándo (hora argentina), detalle y total', m.html.includes('09:30') && m.html.includes('Factura A 1') && m.html.includes('1.500,50') && m.html.includes('dax@prueba.com'))
  const aumento = armarMailAprobacion({ ...aprobacion(), unidad: 'Dax Salud', lineas: [{ contraparte: 'Proveedor Y', concepto: 'Alquiler', importe: 150, importe_previo: 250 }] } as never)
  check('un aumento se dice como aumento, de cuánto a cuánto', /Aumento de Proveedor Y: de \$\s250,00 a \$\s400,00/.test(aumento.html), aumento.html)
  check('empieza como pidió el dueño', m.html.includes('<p>Resp &lt;Dax&gt; aprobó el flujo del día de hoy de Dax Salud con el siguiente detalle:</p>'), m.html)
  check('complemento: un egreso más', armarMailAprobacion({ ...aprobacion({ tipo: 'COMPLEMENTO' }), unidad: 'Dax Salud', lineas: [{ contraparte: 'Proveedor Y', concepto: 'Alquiler', importe: 10, importe_previo: null }] } as never).html.includes('aprobó un egreso más del día de hoy de Dax Salud:'))
  check('complemento: el aumento', armarMailAprobacion({ ...aprobacion({ tipo: 'COMPLEMENTO' }), unidad: 'Dax Salud', lineas: [{ contraparte: 'Proveedor Y', concepto: 'Alquiler', importe: 150, importe_previo: 250 }] } as never).html.includes('aprobó el aumento de Proveedor Y del día de hoy de Dax Salud:'))
  check('HTML escapado', m.html.includes('Proveedor &lt;X&gt;') && m.html.includes('Resp &lt;Dax&gt;') && !m.html.includes('<X>'))
}
{
  delete process.env[VARIABLE]
  const w = mundo()
  const r = await llamar('dax')
  const a = w.tablas.flujo_aprobaciones[0]
  check('sin la variable: EN_SECO, con el asunto en el detalle', r.status === 200 && r.cuerpo.estado === 'EN_SECO' && /Flujo aprobado · Dax Salud/.test(String(a.mail_detalle)), JSON.stringify(r))
  check('…queda en la aprobación con fecha', a.mail_estado === 'EN_SECO' && !!a.mail_en)
  const log = w.tablas.procesos_log?.[0]
  check('…en el registro va el resumen, sin el HTML', !JSON.stringify(log?.datos).includes('<') && (log?.datos as { cantidad: number; total: number }).cantidad === 2, JSON.stringify(log?.datos))
  check('…y en procesos_log, solo a Tesorería activa que ve la empresa', log?.proceso === 'APROBACION_DIA' && log.estado === 'PRUEBA_OK' && JSON.stringify((log.datos as { para: string[] }).para) === '["teso@prueba.com"]', JSON.stringify(log))
}
{
  process.env[VARIABLE] = 'true'
  const w = mundo()
  const r = await llamar('dax')
  check('con la variable y sin proveedor: SIN_PROVEEDOR', r.cuerpo.estado === 'SIN_PROVEEDOR' && w.tablas.flujo_aprobaciones[0].mail_estado === 'SIN_PROVEEDOR', JSON.stringify(r))
  delete process.env[VARIABLE]
}
{
  const w = mundo()
  const enviados: unknown[] = []
  const datos = { ...aprobacion(), unidad: 'Dax Salud', lineas: [] } as never
  const o = { organizacionId: 'org-prueba', real: true, enviador: { nombre: 'prueba', enviar: async (x: unknown) => (enviados.push(x), { id: 'm1' }) } }
  const r = await avisarAprobacion(supabaseAdmin(), datos, o)
  check('con proveedor: ENVIADO una vez', r.estado === 'ENVIADO' && enviados.length === 1 && w.tablas.flujo_aprobaciones[0].mail_estado === 'ENVIADO')
  const r2 = await avisarAprobacion(supabaseAdmin(), { ...aprobacion({ mail_estado: 'ENVIADO' }), unidad: 'Dax Salud', lineas: [] } as never, o)
  check('ya enviado: no reenvía', r2.estado === 'ENVIADO' && enviados.length === 1)
  for (const previo of ['EN_SECO', 'SIN_PROVEEDOR']) {
    const x = await avisarAprobacion(supabaseAdmin(), { ...aprobacion({ mail_estado: previo }), unidad: 'Dax Salud', lineas: [] } as never, o)
    check(`${previo}: no se vuelve a procesar`, x.estado === previo && enviados.length === 1)
  }
  const r3 = await avisarAprobacion(supabaseAdmin(), datos, { ...o, enviador: { nombre: 'x', enviar: async () => { throw new Error('caído') } } })
  check('si el proveedor falla: ERROR', r3.estado === 'ERROR' && /caído/.test(r3.detalle))
}
{
  const w = mundo({ mail_estado: 'ENVIADO' })
  const r = await llamar('dax')
  check('por la API, una ya enviada no se vuelve a registrar', r.cuerpo.estado === 'ENVIADO' && !w.tablas.procesos_log?.length)
}
{
  const w = mundo({ dia: '2020-01-02' })
  const r = await llamar('dax')
  check('una aprobación que no es de hoy: 409 y no se registra nada', r.status === 409 && !w.tablas.procesos_log?.length, JSON.stringify(r))
}
{
  mundo()
  check('el responsable sin unidades asignadas: 403', (await llamar('sin')).status === 403)
  check('Tesorería no puede pedir el aviso', (await llamar('teso')).status === 403)
  check('de otra unidad de la misma empresa: 403', (await llamar('otra')).status === 403)
  check('sin acceso a la empresa: 403', (await llamar('ajeno')).status === 403)
  check('sin sesión: 401', (await llamar('nadie')).status === 401)
  check('sin aprobacionId: 400', (await llamar('dax', {})).status === 400)
  check('aprobación inexistente: 404', (await llamar('dax', { aprobacionId: 'zzz' })).status === 404)
}
cerrar()

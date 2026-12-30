// POST /api/flujo/avisar-aprobacion  { aprobacionId }
// La pantalla la llama después de aprobar el día (0072): avisa a Tesorería. En seco salvo APROBACION_DIA_ENVIO_REAL=true.

import type { Config } from '@netlify/functions'
import { ErrorHttp, exigirEmpresa, exigirRol, json, leerJson, manejar, supabaseAdmin, usuarioDesde } from './lib/comun'
import { avisarAprobacion, envioRealAprobacion, type AprobacionMail } from './lib/aprobacion-dia'
import { enviadorConfigurado, hoyBuenosAires } from './lib/control-diario'
import { conBloqueo } from './lib/xubio-ida-vuelta'

export default manejar(async (req) => {
  const u = await usuarioDesde(req)
  exigirRol(u, 'RESPONSABLE_UNIDAD', 'ADMIN')
  const { aprobacionId } = await leerJson<{ aprobacionId?: string }>(req)
  if (!aprobacionId) throw new ErrorHttp(400, 'Falta aprobacionId')
  const db = supabaseAdmin()
  const leer = async () => {
    const { data, error } = await db.from('flujo_aprobaciones').select('*').eq('id', aprobacionId).maybeSingle()
    if (error) throw new ErrorHttp(500, error.message)
    if (!data) throw new ErrorHttp(404, 'Aprobación inexistente')
    return data
  }
  const a = await leer()
  await exigirEmpresa(u, a.empresa_id)
  // Solo el día: al prender el envío real no tienen que salir avisos viejos.
  if (a.dia !== hoyBuenosAires()) throw new ErrorHttp(409, 'Esa aprobación no es de hoy: ya no se avisa')
  // Con la clave de servicio no corre el RLS: la restricción por unidad se controla a mano.
  const { data: mias, error: eMias } = await db.from('usuarios_unidades').select('unidad_id').eq('email', u.email)
  if (eMias) throw new ErrorHttp(500, eMias.message)
  // El responsable de unidad sin unidades asignadas no tiene ninguna.
  if ((u.rol === 'RESPONSABLE_UNIDAD' || mias?.length) && !mias?.some((x) => x.unidad_id === a.unidad_id)) throw new ErrorHttp(403, 'No tenés acceso a esa unidad')

  // Un aviso a la vez por aprobación: dos pedidos juntos mandarían el mail dos veces.
  const r = await conBloqueo(db, `APROBACION_DIA:${aprobacionId}`, async () => {
    const [actual, { data: unidad }, { data: lineas, error }] = await Promise.all([
      leer(),
      db.from('unidades').select('nombre').eq('id', a.unidad_id).maybeSingle(),
      db.from('flujo_aprobaciones_lineas').select('contraparte, concepto, importe, importe_previo').eq('aprobacion_id', aprobacionId),
    ])
    if (error) throw new ErrorHttp(500, error.message)
    const datos = {
      ...actual,
      unidad: unidad?.nombre ?? '',
      total: Number(actual.total),
      lineas: (lineas ?? []).map((l) => ({ ...l, importe: Number(l.importe), importe_previo: l.importe_previo == null ? null : Number(l.importe_previo) })).sort((x, y) => y.importe - x.importe),
    } as AprobacionMail
    return avisarAprobacion(db, datos, { organizacionId: u.organizacionId, real: envioRealAprobacion(), enviador: enviadorConfigurado() })
  })
  if (!r) throw new ErrorHttp(409, 'El aviso de esta aprobación se está mandando')
  return json({ ok: true, ...r })
})

export const config: Config = { path: '/api/flujo/avisar-aprobacion' }

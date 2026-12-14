// Alertas del Flujo (VBI+ verificarAlertasFlujo, 0050): cada hora de lunes a viernes, de 9 a 19 h de Buenos Aires
// (12 a 22 UTC). Feriados no (la base lo controla con es_dia_habil). Avisa al Controller si el control del Flujo da F,
// si falta un extracto o si hay extractos atrasados, y no repite el mismo aviso en el día.
// En seco por defecto (ALERTAS_FLUJO_ENVIO_REAL=true para mandar) y sin proveedor de mail no manda nada: PENDIENTE DE FIRMA.

import type { Config } from '@netlify/functions'
import { organizacionesActivas, supabaseAdmin } from './lib/comun'
import { correrAlertasFlujo, envioRealAlertas } from './lib/alertas-flujo'
import { enviadorConfigurado } from './lib/control-diario'
import { conBloqueo } from './lib/xubio-ida-vuelta'

export default async () => {
  const db = supabaseAdmin()
  let organizaciones: string[]
  try {
    organizaciones = await organizacionesActivas(db)
  } catch (e) {
    return console.error('Alertas del Flujo: no se pudieron leer las organizaciones:', e)
  }
  const real = envioRealAlertas()
  const enviador = enviadorConfigurado()
  for (const organizacionId of organizaciones) {
    try {
      // Una corrida a la vez por organización (tomar_bloqueo): dos corridas juntas mandarían el mail dos veces.
      const r = await conBloqueo(db, `ALERTAS_FLUJO:${organizacionId}`, () => correrAlertasFlujo(db, { organizacionId, real, enviador }))
      if (!r) console.log('Alertas del Flujo:', organizacionId, 'otra corrida en curso: se omite')
      else console.log('Alertas del Flujo:', organizacionId, r.estado, r.detalle)
    } catch (e) {
      console.error('Alertas del Flujo:', organizacionId, e)
    }
  }
}

export const config: Config = { schedule: '0 12-22 * * 1-5' }

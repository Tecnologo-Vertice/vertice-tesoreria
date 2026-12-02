// Cierre del día (VBI+ cierreDelDia, 0044): lunes a viernes a las 7:00 de Buenos Aires (10:00 UTC). Feriados no (la base
// lo controla con es_dia_habil). Guarda el cierre en cierres_dia y manda el resumen al Controller.
// En seco por defecto (CIERRE_DIA_ENVIO_REAL=true para mandar) y sin proveedor de mail no manda nada: PENDIENTE DE FIRMA.

import type { Config } from '@netlify/functions'
import { organizacionesActivas, supabaseAdmin } from './lib/comun'
import { correrCierreDelDia, envioRealCierre } from './lib/cierre-dia'
import { enviadorConfigurado } from './lib/control-diario'
import { conBloqueo } from './lib/xubio-ida-vuelta'

export default async () => {
  const db = supabaseAdmin()
  let organizaciones: string[]
  try {
    organizaciones = await organizacionesActivas(db)
  } catch (e) {
    return console.error('Cierre del día: no se pudieron leer las organizaciones:', e)
  }
  const real = envioRealCierre()
  const enviador = enviadorConfigurado()
  for (const organizacionId of organizaciones) {
    try {
      // Una corrida a la vez por organización (tomar_bloqueo): dos corridas juntas mandarían el mail dos veces.
      const r = await conBloqueo(db, `CIERRE_DIA:${organizacionId}`, () => correrCierreDelDia(db, { organizacionId, real, enviador }))
      if (!r) console.log('Cierre del día:', organizacionId, 'otra corrida en curso: se omite')
      else console.log('Cierre del día:', organizacionId, r.estado, r.detalle)
    } catch (e) {
      console.error('Cierre del día:', organizacionId, e)
    }
  }
}

export const config: Config = { schedule: '0 10 * * 1-5' }

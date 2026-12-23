// Cartero de Gmail dentro de la app (reemplaza a gas/CarteroGmail.gs). Cada 10 minutos lee, solo en lectura, los mails
// de la etiqueta CARTERO_GMAIL_ETIQUETA (por defecto PROVEEDORES) y mete cada adjunto (PDF/JPG/PNG/WEBP de hasta 4 MB)
// por el mismo camino que /api/ingesta/adjunto. No etiqueta ni marca nada en Gmail: lo ya procesado se anota en la base
// (cartero_google_vistos, 0056). Apagado salvo CARTERO_GOOGLE_ACTIVO='true'; con CARTERO_GOOGLE_ENSAYO='true' solo lista
// qué encontraría y no guarda nada. Hasta 20 mails por corrida: lo que no entra sigue en la próxima.

import type { Config } from '@netlify/functions'
import { supabaseAdmin } from './lib/comun'
import { pasadaCartero } from './lib/cartero-google-base'

export default async () => {
  try {
    const r = await pasadaCartero(supabaseAdmin(), 'GMAIL', 20_000)
    if (r) console.log(r.resumen)
  } catch (e) {
    console.error('Cartero Gmail:', e instanceof Error ? e.message.slice(0, 200) : 'error')
  }
}

// Cada 10 minutos.
export const config: Config = { schedule: '*/10 * * * *' }

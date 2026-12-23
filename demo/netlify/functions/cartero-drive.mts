// Cartero de Drive dentro de la app (reemplaza a gas/CarteroDrive.gs). Cada 4 horas recorre, solo en lectura, las carpetas
// de Beratung dentro de CARTERO_DRIVE_CARPETA_ID (sin valor no hace nada) y mete cada archivo nuevo (PDF/JPG/PNG/WEBP de
// hasta 4 MB) por el mismo camino que /api/ingesta/adjunto, con origen DRIVE. Lo ya procesado se sabe por documentos
// (id del archivo) y cartero_google_vistos (0056). Apagado salvo CARTERO_GOOGLE_ACTIVO='true'; con CARTERO_GOOGLE_ENSAYO='true'
// solo lista qué encontraría. Hasta 25 archivos por corrida: lo que no entra sigue en la próxima.

import type { Config } from '@netlify/functions'
import { supabaseAdmin } from './lib/comun'
import { pasadaCartero } from './lib/cartero-google-base'

export default async () => {
  try {
    const r = await pasadaCartero(supabaseAdmin(), 'DRIVE', 22_000)
    if (r) console.log(r.resumen)
  } catch (e) {
    console.error('Cartero Drive:', e instanceof Error ? e.message.slice(0, 200) : 'error')
  }
}

// Cada 4 horas, en UTC (minuto 15 para no chocar con otras tareas a la hora en punto).
export const config: Config = { schedule: '15 */4 * * *' }

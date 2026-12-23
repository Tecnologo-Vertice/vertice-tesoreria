// Cartero de Drive dentro de la app (reemplaza a gas/CarteroDrive.gs y sigue las reglas de producción del 17/12/2026).
// Cada 4 horas lee, solo en lectura, hasta dos raíces (las dos opcionales; si faltan las dos no hace nada y queda OMITIDO):
//   · CARTERO_DRIVE_CARPETA_ID = BERATUNG: adentro, por nombre, FACTURAS PROFESIONALES INTERNACION DOMICILIARIA,
//     FACTURAS PRESTADORES MEDICOS y GASTOS MENSUALES 2026, recursivas y sin carpetas excluidas.
//   · CARTERO_DRIVE_CARPETA_TODO_ID = BERATUNG ID ER (unidad compartida): todo lo que cuelga de cada subcarpeta directa,
//     recursivo (lo suelto en la raíz no se lee). El origen queda como "BERATUNG ID ER / <subcarpeta>".
// Regla de colaboradores (las dos raíces): un archivo cuya carpeta inmediata dice "COLABORADORES" y que se creó en Drive antes
// del 01/11/2026 no se procesa: se anota LISTO y no se baja. Un archivo que aparece por las dos raíces entra una sola vez.
// Cada archivo nuevo (PDF/JPG/PNG/WEBP de hasta 4 MB) entra por el mismo camino que /api/ingesta/adjunto, con origen DRIVE.
// Lo ya procesado se sabe por documentos (id del archivo) y cartero_google_vistos (0056). Apagado salvo CARTERO_GOOGLE_ACTIVO='true';
// con CARTERO_GOOGLE_ENSAYO='true' solo lista qué encontraría (carpeta de origen y cuántos se saltean). Hasta 25 archivos por
// corrida y el tiempo de recorrido se reparte entre las raíces: lo que no entra sigue en la próxima.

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

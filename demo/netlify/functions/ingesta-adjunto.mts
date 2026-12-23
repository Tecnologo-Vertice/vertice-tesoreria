// POST /api/ingesta/adjunto   header: x-ingesta-token
// La llama el Apps Script como cartero (gas/CarteroGmail.gs) con cada adjunto de un mail etiquetado.
// Solo guarda el archivo y lo encola: la lectura con IA la hace leer-documentos, así esta función
// responde rápido y un corte de la IA no hace perder el mail. Idempotente por mail + nombre de adjunto.
// Body: { origen?: 'GMAIL' | 'DRIVE', gmailMessageId, nombre, mimeType, data (base64), remitente?, asunto? }
// La lógica está en lib/entrada.ts (ingresarAdjunto): la usa también el cartero de Google (cartero-gmail / cartero-drive).

import type { Config } from '@netlify/functions'
import { exigirTokenIntegracion, json, leerJson, manejar, supabaseAdmin } from './lib/comun'
import { ingresarAdjunto, type AdjuntoEntrante } from './lib/entrada'

export default manejar(async (req) => {
  // De qué organización es el buzón: la del token.
  const { organizacion } = await exigirTokenIntegracion(req, 'INGESTA')
  const b = await leerJson<AdjuntoEntrante>(req)
  const r = await ingresarAdjunto(supabaseAdmin(), organizacion, b, 'Apps Script')
  return json({ ok: true, id: r.id, nuevo: r.nuevo, estado: r.estado })
})

export const config: Config = { path: '/api/ingesta/adjunto' }

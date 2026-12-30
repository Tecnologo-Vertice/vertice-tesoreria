// POST /api/xubio/factura  { facturaId }
// Sube a Xubio una factura aprobada. La app la llama sola al aprobar; también sirve para reintentar.

import type { Config } from '@netlify/functions'
import { exigirEmpresa, exigirRol, json, leerJson, manejar, supabaseAdmin, usuarioDesde, ErrorHttp } from './lib/comun'
import { subirFacturaAXubio } from './lib/xubio-facturas'

export default manejar(async (req) => {
  // Netlify corta las funciones a los 60 s: cerca de esa hora no se empieza un envío que podría quedar a medias.
  const limite = Date.now() + 55_000
  const u = await usuarioDesde(req)
  exigirRol(u, 'APROBADOR', 'ADMINISTRACION', 'ADMIN')
  const { facturaId } = await leerJson<{ facturaId?: string }>(req)
  if (!facturaId) throw new ErrorHttp(400, 'Falta facturaId')
  const { data: f } = await supabaseAdmin().from('facturas').select('empresa_id, cuenta_origen_extracto_id').eq('id', facturaId).maybeSingle()
  if (!f) throw new ErrorHttp(404, 'Factura inexistente')
  await exigirEmpresa(u, f.empresa_id)
  // Los comprobantes del extracto van por Bancos (XUBIO_BANCOS_ENVIO_REAL y XUBIO_BANCOS_DESDE): por acá se saltearían esos frenos.
  if (f.cuenta_origen_extracto_id) throw new ErrorHttp(409, 'Este comprobante sale del extracto del banco: se envía desde Bancos, en Pendiente en Xubio')
  return json(await subirFacturaAXubio(supabaseAdmin(), facturaId, u.nombre, { limite }))
})

export const config: Config = { path: '/api/xubio/factura' }

// El proveedor de mail (Gmail con permiso de envío): arma el mensaje y lo manda, contra un Google simulado. Datos ficticios.
// Uso: node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/mail-google.prueba.mts
const { armarMensaje, direccionValida, enviadorDesdeEntorno, enviadorGmail } = await import('../functions/lib/mail-google.ts')

let ok = 0
let mal = 0
const check = (nombre: string, cond: boolean, extra = '') => {
  if (cond) ok++
  else mal++
  console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra ? ' · ' + extra : ''}`)
}

const m = armarMensaje({ para: ['Teso@Prueba.com', 'teso@prueba.com', 'otra@prueba.com'], asunto: 'Flujo aprobado · Unidad Ñandú', html: '<p>Aprobó José: $ 1.500,50</p>' })
check('destinatarios en minúscula y sin repetir', /^To: teso@prueba\.com, otra@prueba\.com\r\n/.test(m), m.split('\r\n')[0])
check('no manda From (lo pone Gmail)', !/^From:/m.test(m))
const asunto = (m.match(/^Subject: =\?UTF-8\?B\?(.+)\?=\r$/m) ?? [])[1]
check('asunto con tildes codificado (RFC 2047)', Buffer.from(asunto ?? '', 'base64').toString('utf8') === 'Flujo aprobado · Unidad Ñandú')
const cuerpo = m.split('\r\n\r\n')[1].replace(/\r\n/g, '')
check('cuerpo HTML en UTF-8 y base64', /Content-Type: text\/html; charset=UTF-8/.test(m) && Buffer.from(cuerpo, 'base64').toString('utf8') === '<p>Aprobó José: $ 1.500,50</p>')
check(
  'un asunto con salto de línea no agrega encabezados',
  armarMensaje({ para: ['a@prueba.com'], asunto: 'x\r\nBcc: malo@prueba.com', html: 'x' })
    .split('\r\n')
    .filter((l) => /^Bcc:/i.test(l)).length === 0,
)
check('direcciones raras se descartan', !direccionValida('a@b.com, c@d.com') && !direccionValida('a@b.com\r\nBcc: x@y.com') && !direccionValida('sin-arroba') && direccionValida('a.b@prueba.com.ar'))
let tiro = ''
try {
  armarMensaje({ para: ['malo'], asunto: 'x', html: 'x' })
} catch (e) {
  tiro = String(e instanceof Error ? e.message : e)
}
check('sin destinatarios válidos no arma nada', /ningún destinatario válido/.test(tiro))

const pedidos: { url: string; init?: RequestInit }[] = []
const google = (respuestaEnvio: () => Response) => async (url: string, init?: RequestInit) => {
  pedidos.push({ url, init })
  if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'acceso-de-prueba' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  return respuestaEnvio()
}
const variables = { MAIL_GOOGLE_REFRESH_TOKEN: 'r', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's' }
check('sin MAIL_GOOGLE_REFRESH_TOKEN no hay proveedor', enviadorDesdeEntorno({ GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's' }) === null)
check('sin cliente de OAuth no hay proveedor', enviadorDesdeEntorno({ MAIL_GOOGLE_REFRESH_TOKEN: 'r' }) === null)

const e1 = enviadorDesdeEntorno(variables, google(() => new Response(JSON.stringify({ id: 'msg-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })))!
const r1 = await e1.enviar({ para: ['teso@prueba.com'], asunto: 'Hola', html: '<p>x</p>' })
const envio = pedidos.find((p) => p.url.endsWith('/gmail/v1/users/me/messages/send'))
const raw = JSON.parse(String(envio?.init?.body ?? '{}')).raw as string
check('envía a Gmail con el token y devuelve el id', r1.id === 'msg-1' && (envio?.init?.headers as Record<string, string>)?.Authorization === 'Bearer acceso-de-prueba')
check(
  'el mensaje va en base64url (sin +, / ni =)',
  !!raw && !/[+/=]/.test(raw) && Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').startsWith('To: teso@prueba.com'),
)
check('pide el token con el refresh token del mail', pedidos.some((p) => p.url.includes('oauth2.googleapis.com/token') && String(p.init?.body).includes('refresh_token=r')))

const e2 = enviadorGmail(
  { clientId: 'c', clientSecret: 's', refreshToken: 'r' },
  google(() => new Response(JSON.stringify({ error: { message: 'Insufficient Permission' } }), { status: 403, headers: { 'Content-Type': 'application/json' } })),
)
let falla = ''
try {
  await e2.enviar({ para: ['teso@prueba.com'], asunto: 'Hola', html: 'x' })
} catch (e) {
  falla = String(e instanceof Error ? e.message : e)
}
check('si Gmail rechaza, el error dice el motivo corto y no el token', /Gmail no envió el mail \(403\): Insufficient Permission/.test(falla) && !falla.includes('acceso-de-prueba'), falla)

console.log(`\n${ok} OK · ${mal} MAL`)
process.exit(mal ? 1 : 0)

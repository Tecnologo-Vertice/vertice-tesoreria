// Pruebas del cartero de Google (Gmail y Drive en solo lectura): consulta, adjuntos anidados, base64url, carpetas de Drive,
// qué falta procesar, ensayo, reintentos y que nunca se escriba en Google. Respuestas de Google simuladas, sin red.
// Uso: npm run test:cartero   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/cartero-google.prueba.mts)
import {
  base64UrlABase64, buscarEtiquetaId, claveDocumento, consultaGmail, correrCarteroDrive, correrCarteroGmail, decodificarBase64Url, extraerAdjuntos,
  leerConfigCartero, MAX_INTENTOS, normalizar, obtenerTokenAcceso, pendientes, recorrerDrive, type Almacen, type Fetch, type MensajeGmail,
} from '../functions/lib/cartero-google.ts'

let ok = 0
let mal = 0
function check(nombre: string, cond: boolean, extra = '') {
  if (cond) ok++
  else mal++
  console.log(`${cond ? 'OK ' : 'MAL'} ${nombre}${!cond && extra ? ' · ' + extra : ''}`)
}

const cred = { clientId: 'id-falso', clientSecret: 'secreto-falso', refreshToken: 'refresco-falso' }
const PDF = Buffer.from('%PDF-1.4 falso').toString('base64')
const b64url = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// ---------------------------------------------------------------- Google de mentira
interface Mock {
  fetch: Fetch
  llamadas: { metodo: string; url: string }[]
}
function googleFalso(rutas: Record<string, (url: URL, init?: RequestInit) => unknown>): Mock {
  const llamadas: Mock['llamadas'] = []
  const f: Fetch = async (url, init) => {
    const u = new URL(url)
    llamadas.push({ metodo: init?.method ?? 'GET', url })
    const clave = Object.keys(rutas).find((k) => (u.origin + u.pathname).endsWith(k))
    if (!clave) return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 })
    const r = rutas[clave](u, init)
    if (r instanceof Response) return r
    return new Response(JSON.stringify(r), { status: 200 })
  }
  return { fetch: f, llamadas }
}
const soloLectura = (m: Mock) => m.llamadas.every((l) => l.metodo === 'GET' || l.url.startsWith('https://oauth2.googleapis.com/token'))

function almacenFalso(inicial: { vistos?: string[]; documentos?: { id: string; nombre: string }[] } = {}) {
  const vistos = new Set(inicial.vistos ?? [])
  const documentos = [...(inicial.documentos ?? [])]
  const marcas: { origen: string; clave: string; estado: string }[] = []
  const ingresados: { nombre: string; gmailMessageId: string; origen: string; asunto: string; remitente: string; data: string }[] = []
  let fallarEn: string | null = null
  const a: Almacen = {
    vistos: async (_o, claves) => new Set(claves.filter((c) => vistos.has(c))),
    documentos: async (ids) => documentos.filter((d) => ids.includes(d.id)),
    marcar: async (origen, clave, estado) => {
      marcas.push({ origen, clave, estado })
    },
    ingresar: async (x) => {
      if (fallarEn && x.nombre === fallarEn) throw new Error('se cayó Storage')
      ingresados.push(x)
      return { nuevo: true }
    },
  }
  return { a, marcas, ingresados, fallar: (n: string | null) => (fallarEn = n) }
}

// ---------------------------------------------------------------- Funciones puras
check('consulta de Gmail: solo adjuntos', consultaGmail() === 'has:attachment')
check('consulta de Gmail: con días', consultaGmail(30) === 'has:attachment newer_than:30d')
check('normalizar ignora mayúsculas y bordes', normalizar('  Facturas Prestadores Medicos ') === 'FACTURAS PRESTADORES MEDICOS')
check('base64url → base64 con relleno', base64UrlABase64(b64url(PDF)) === PDF)
check('decodificar base64url', Buffer.from(decodificarBase64Url(b64url(Buffer.from([0xfb, 0xff, 0xfe, 0x01]).toString('base64')))).equals(Buffer.from([0xfb, 0xff, 0xfe, 0x01])))
check('decodificar base64url: texto', new TextDecoder().decode(decodificarBase64Url('aG9sYSBtdW5kbw')) === 'hola mundo')

const msj = (id: string, partes: unknown[], cab: Record<string, string> = { From: 'Proveedor <p@x.com>', Subject: 'Factura 123' }): MensajeGmail => ({
  id,
  payload: { mimeType: 'multipart/mixed', headers: Object.entries(cab).map(([name, value]) => ({ name, value })), parts: partes as never },
})
const adj = (filename: string, mimeType: string, attachmentId: string, extra: Record<string, unknown> = {}) => ({ filename, mimeType, body: { attachmentId, size: 1000 }, ...extra })

const anidado = msj('m1', [
  { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', filename: '', body: { data: 'aG9sYQ' } }, { mimeType: 'text/html', filename: '', body: { data: 'PGI-' } }] },
  adj('factura.pdf', 'application/pdf', 'A1'),
  { mimeType: 'multipart/related', parts: [{ mimeType: 'multipart/mixed', parts: [adj('foto.JPG', 'image/jpeg', 'A2'), adj('planilla.xlsx', 'application/vnd.ms-excel', 'A3')] }] },
  adj('logo.png', 'image/png', 'A4', { headers: [{ name: 'Content-ID', value: '<logo>' }, { name: 'Content-Disposition', value: 'inline; filename="logo.png"' }] }),
  adj('factura.pdf', 'application/pdf', 'A5'),
  adj('scan.pdf', 'application/octet-stream', 'A6'),
  { filename: 'chico.png', mimeType: 'image/png', body: { data: b64url(PDF), size: 12 } },
])
const ex = extraerAdjuntos(anidado)
check('adjuntos anidados: encuentra PDF, JPG y los de multipart dentro de multipart', ex.map((x) => x.nombre).join('|') === 'factura.pdf|foto.JPG|2_factura.pdf|scan.pdf|chico.png', ex.map((x) => x.nombre).join('|'))
check('deja afuera lo que no es PDF/imagen (xlsx) y el logo incrustado', !ex.some((x) => x.nombre === 'planilla.xlsx' || x.nombre === 'logo.png'))
check('mismo nombre dos veces: el segundo lleva prefijo 2_ como el cartero del Apps Script', ex[2].nombre === '2_factura.pdf')
check('octet-stream con extensión .pdf se toma como PDF', ex.find((x) => x.nombre === 'scan.pdf')?.mimeType === 'application/pdf')
check('adjunto chico dentro del mensaje: trae dataInline y no attachmentId', !!ex[4].dataInline && !ex[4].attachmentId)
check('mensaje sin payload no rompe', extraerAdjuntos({ id: 'x' }).length === 0)
const conCid = extraerAdjuntos(msj('m2', [adj('firma.jpg', 'image/jpeg', 'B1', { headers: [{ name: 'Content-ID', value: '<f>' }] }), adj('recibo.jpg', 'image/jpeg', 'B2', { headers: [{ name: 'Content-Disposition', value: 'attachment; filename="recibo.jpg"' }, { name: 'Content-ID', value: '<r>' }] })]))
check('imagen con Content-ID sin "attachment" es firma; con "attachment" se queda', conCid.length === 1 && conCid[0].nombre === 'recibo.jpg')

check('pendientes: saca lo ya hecho y respeta el máximo', JSON.stringify(pendientes(['a', 'b', 'c', 'd', 'e'], (x) => x, new Set(['b', 'd']), 2)) === '["a","c"]')
const cfgApagada = leerConfigCartero({})
check('config: por defecto apagado, sin ensayo, etiqueta PROVEEDORES, sin carpeta', !cfgApagada.activo && !cfgApagada.ensayo && cfgApagada.etiqueta === 'PROVEEDORES' && cfgApagada.carpetaDrive === '' && cfgApagada.credenciales === null)
const cfgOn = leerConfigCartero({ CARTERO_GOOGLE_ACTIVO: 'true', CARTERO_GOOGLE_ENSAYO: 'true', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', GOOGLE_REFRESH_TOKEN: 'c', CARTERO_GMAIL_ETIQUETA: ' Proveedores ', CARTERO_DRIVE_CARPETA_ID: ' abc ' })
check('config: solo "true" prende; toma etiqueta y carpeta', cfgOn.activo && cfgOn.ensayo && !!cfgOn.credenciales && cfgOn.etiqueta === 'Proveedores' && cfgOn.carpetaDrive === 'abc')
check('config: "TRUE" o "1" no prenden', !leerConfigCartero({ CARTERO_GOOGLE_ACTIVO: '1' }).activo && !leerConfigCartero({ CARTERO_GOOGLE_ACTIVO: 'TRUE' }).activo)

// ---------------------------------------------------------------- Token y etiqueta
{
  const g = googleFalso({
    '/token': (_u, init) => {
      const cuerpo = String(init?.body)
      return cuerpo.includes('grant_type=refresh_token') && cuerpo.includes('refresh_token=refresco-falso') ? { access_token: 'tok' } : new Response('{}', { status: 400 })
    },
    '/users/me/labels': (_u, init) => (((init?.headers ?? {}) as Record<string, string>).Authorization === 'Bearer tok' ? { labels: [{ id: 'L1', name: 'Otra' }, { id: 'L2', name: 'Proveedores' }] } : new Response('{}', { status: 401 })),
  })
  const t = await obtenerTokenAcceso(g.fetch, cred)
  check('token: pide grant_type=refresh_token y devuelve el access token', t === 'tok')
  check('etiqueta: se busca sin distinguir mayúsculas', (await buscarEtiquetaId(g.fetch, t, 'PROVEEDORES')) === 'L2')
  check('etiqueta inexistente: null', (await buscarEtiquetaId(g.fetch, t, 'NO_EXISTE')) === null)
  const malo = googleFalso({ '/token': () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been revoked: secreto-falso' }), { status: 400 }) })
  const e = await obtenerTokenAcceso(malo.fetch, cred).then(() => '', (x: Error) => x.message)
  check('error de token: solo código y motivo corto, sin el detalle', e.includes('400') && e.includes('invalid_grant') && !e.includes('secreto-falso') && !e.includes('revoked'), e)
}

// ---------------------------------------------------------------- Gmail completo
const cuerpoAdj: Record<string, string> = { A1: PDF, A2: PDF, A5: PDF, A6: PDF }
function gmailFalso(mensajes: Record<string, MensajeGmail>, orden: string[]) {
  return googleFalso({
    '/token': () => ({ access_token: 'tok' }),
    '/users/me/labels': () => ({ labels: [{ id: 'L2', name: 'PROVEEDORES' }] }),
    '/users/me/messages': (u) => {
      const desde = Number(u.searchParams.get('pageToken') ?? 0)
      const pag = orden.slice(desde, desde + 3)
      return { messages: pag.map((id) => ({ id })), nextPageToken: desde + 3 < orden.length ? String(desde + 3) : undefined }
    },
    ...Object.fromEntries(
      orden.map((id) => [
        `/users/me/messages/${id}`,
        () => mensajes[id],
      ]),
    ),
    ...Object.fromEntries(Object.keys(cuerpoAdj).flatMap((a) => orden.map((id) => [`/users/me/messages/${id}/attachments/${a}`, () => ({ size: 10, data: b64url(cuerpoAdj[a]) })]))),
  })
}
const mensajes: Record<string, MensajeGmail> = {
  m1: anidado,
  m2: msj('m2', [adj('b.pdf', 'application/pdf', 'A1')]),
  m3: msj('m3', [adj('gigante.pdf', 'application/pdf', 'A1', { body: { attachmentId: 'A1', size: 9 * 1024 * 1024 } })]),
  m4: msj('m4', [adj('c.pdf', 'application/pdf', 'A1')]),
  m5: msj('m5', [adj('d.pdf', 'application/pdf', 'A1')]),
  m6: msj('m6', [adj('e.pdf', 'application/pdf', 'A1')]),
}
const orden = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']

{
  // Ya vistos: m2. Ya ingresado un adjunto de m1. Máximo 3 mails por pasada.
  const g = gmailFalso(mensajes, orden)
  const al = almacenFalso({ vistos: ['m2'], documentos: [{ id: 'm1', nombre: 'factura.pdf' }] })
  const r = await correrCarteroGmail({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, etiqueta: 'proveedores', maximo: 3 })
  check('Gmail: pasada real OK', r.estado === 'OK', r.resumen)
  check('Gmail: toma los 3 primeros no vistos (m1, m3, m4), pagina la lista', al.marcas.map((m) => m.clave).join(',') === 'm1,m3,m4', al.marcas.map((m) => m.clave).join(','))
  check('Gmail: no vuelve a mandar el adjunto que ya estaba', !al.ingresados.some((x) => x.gmailMessageId === 'm1' && x.nombre === 'factura.pdf'))
  const de1 = al.ingresados.filter((x) => x.gmailMessageId === 'm1').map((x) => x.nombre).join('|')
  check('Gmail: manda los adjuntos nuevos de m1 (anidados incluidos)', de1 === 'foto.JPG|2_factura.pdf|scan.pdf|chico.png', de1)
  check('Gmail: el adjunto llega en base64 común con remitente y asunto', al.ingresados[0].data === PDF && al.ingresados[0].remitente.includes('p@x.com') && al.ingresados[0].asunto === 'Factura 123' && al.ingresados[0].origen === 'GMAIL')
  check('Gmail: archivo de más de 4 MB no se baja; el mail queda LISTO igual', !al.ingresados.some((x) => x.nombre === 'gigante.pdf') && al.marcas.find((m) => m.clave === 'm3')?.estado === 'LISTO' && !g.llamadas.some((l) => l.url.includes('/m3/attachments/')))
  check('Gmail: todo LISTO', al.marcas.every((m) => m.estado === 'LISTO'))
  check('Gmail: solo lectura (nada de POST salvo el token, ni etiquetar/modificar)', soloLectura(g) && !g.llamadas.some((l) => /modify|batchModify|trash|send/.test(l.url)))
  check('Gmail: pide format=full y usa labelIds', g.llamadas.some((l) => l.url.includes('format=full')) && g.llamadas.some((l) => l.url.includes('labelIds=L2')))
}
{
  // Falla de un adjunto: el mail queda FALLO y no se marca LISTO; los demás siguen.
  const g = gmailFalso(mensajes, orden)
  const al = almacenFalso()
  al.fallar('b.pdf')
  const r = await correrCarteroGmail({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, etiqueta: 'PROVEEDORES', maximo: 2 })
  check('Gmail: si falla un adjunto, el mail queda FALLO (se reintenta) y la pasada avisa ERROR', al.marcas.find((m) => m.clave === 'm2')?.estado === 'FALLO' && r.estado === 'ERROR', JSON.stringify(al.marcas))
  check('Gmail: lo que no falló sigue y queda LISTO', al.marcas.find((m) => m.clave === 'm1')?.estado === 'LISTO')
  check('Gmail: el log no trae asuntos ni remitentes', !JSON.stringify(r).includes('p@x.com') && !JSON.stringify(r).includes('Factura 123'))
}
{
  // Ensayo: lista, no guarda, no marca, no baja adjuntos.
  const g = gmailFalso(mensajes, orden)
  const al = almacenFalso({ documentos: [{ id: 'm1', nombre: 'factura.pdf' }] })
  const r = await correrCarteroGmail({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: true, presupuestoMs: 10_000, etiqueta: 'PROVEEDORES', maximo: 20 })
  check('Gmail ensayo: estado PRUEBA_OK', r.estado === 'PRUEBA_OK', r.resumen)
  check('Gmail ensayo: no guarda ni marca nada', al.ingresados.length === 0 && al.marcas.length === 0)
  check('Gmail ensayo: no descarga ningún adjunto', !g.llamadas.some((l) => l.url.includes('/attachments/')))
  const arch = (r.datos.archivos as { archivo: string; nuevo: boolean }[]) ?? []
  check('Gmail ensayo: lista nombres y cuáles ya están', arch.some((x) => x.archivo === 'factura.pdf' && !x.nuevo) && arch.some((x) => x.archivo === 'foto.JPG' && x.nuevo) && r.datos.mailsRevisados === 6, JSON.stringify(r.datos).slice(0, 300))
}
{
  // Etiqueta inexistente y sin tiempo.
  const g = googleFalso({ '/token': () => ({ access_token: 'tok' }), '/users/me/labels': () => ({ labels: [] }) })
  const r = await correrCarteroGmail({ fetch: g.fetch, credenciales: cred, almacen: almacenFalso().a, ensayo: false, presupuestoMs: 10_000, etiqueta: 'PROVEEDORES' })
  check('Gmail: etiqueta inexistente → ERROR claro', r.estado === 'ERROR' && r.resumen.includes('no existe la etiqueta'))
  let reloj = 0
  const g2 = gmailFalso(mensajes, orden)
  const al = almacenFalso()
  const r2 = await correrCarteroGmail({ fetch: g2.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 5, ahora: () => (reloj += 10), etiqueta: 'PROVEEDORES', maximo: 20 })
  check('Gmail: sin tiempo no procesa y lo deja para la próxima (no marca nada)', al.marcas.length === 0 && al.ingresados.length === 0 && r2.estado !== undefined)
  const caido = await correrCarteroGmail({ fetch: async () => { throw new Error('sin red') }, credenciales: cred, almacen: almacenFalso().a, ensayo: false, presupuestoMs: 1000, etiqueta: 'X' })
  check('Gmail: sin conexión → ERROR sin tirar excepción', caido.estado === 'ERROR')
}

// ---------------------------------------------------------------- Drive
const CARPETA = 'application/vnd.google-apps.folder'
const arbol: Record<string, { id: string; name: string; mimeType: string; size?: string }[]> = {
  RAIZ: [
    { id: 'F1', name: 'facturas profesionales internacion domiciliaria ', mimeType: CARPETA },
    { id: 'F2', name: 'FACTURAS PRESTADORES MEDICOS', mimeType: CARPETA },
    { id: 'F3', name: 'Gastos mensuales 2026', mimeType: CARPETA },
    { id: 'F9', name: 'OTRA COSA', mimeType: CARPETA },
    { id: 'X0', name: 'suelto.pdf', mimeType: 'application/pdf', size: '10' },
  ],
  F1: [{ id: 'D1', name: 'prof1.pdf', mimeType: 'application/pdf', size: '100' }, { id: 'S1', name: 'sub', mimeType: CARPETA }, { id: 'D2', name: 'notas.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: '10' }],
  S1: [{ id: 'D3', name: 'prof2.jpg', mimeType: 'image/jpeg', size: '100' }, { id: 'S2', name: 'FACTURA COLABORADORES', mimeType: CARPETA }],
  S2: [{ id: 'D4', name: 'colab_en_todo.pdf', mimeType: 'application/pdf', size: '10' }],
  F2: [{ id: 'D5', name: 'medico.png', mimeType: 'image/png', size: '100' }],
  F3: [{ id: 'D6', name: 'gasto.pdf', mimeType: 'application/pdf', size: '100' }, { id: 'S3', name: ' Facturas colaboradores ', mimeType: CARPETA }, { id: 'S4', name: 'ENERO', mimeType: CARPETA }, { id: 'D7', name: 'enorme.pdf', mimeType: 'application/pdf', size: String(9 * 1024 * 1024) }],
  S3: [{ id: 'D8', name: 'colab.pdf', mimeType: 'application/pdf', size: '10' }],
  S4: [{ id: 'D9', name: 'luz.webp', mimeType: 'image/webp', size: '100' }],
}
function driveFalso() {
  return googleFalso({
    '/token': () => ({ access_token: 'tok' }),
    '/drive/v3/files': (u) => {
      const padre = /'([^']+)' in parents/.exec(u.searchParams.get('q') ?? '')?.[1] ?? ''
      const bien = u.searchParams.get('supportsAllDrives') === 'true' && u.searchParams.get('includeItemsFromAllDrives') === 'true'
      if (!bien || !arbol[padre]) return new Response('{}', { status: 404 })
      return { files: arbol[padre] }
    },
    ...Object.fromEntries(['D1', 'D3', 'D4', 'D5', 'D6', 'D9'].map((id) => [`/drive/v3/files/${id}`, (u: URL) => (u.searchParams.get('alt') === 'media' && u.searchParams.get('supportsAllDrives') === 'true' ? new Response(Buffer.from('%PDF-1.4 falso'), { status: 200 }) : new Response('{}', { status: 400 }))])),
  })
}
{
  const g = driveFalso()
  const rec = await recorrerDrive(g.fetch, 'tok', 'RAIZ')
  const ids = rec.archivos.map((a) => a.id).sort().join(',')
  check('Drive: junta PDF/imágenes de las 3 carpetas, recursivo (D4 entra: la exclusión es solo de Gastos), sin otros tipos ni carpetas ajenas', ids === 'D1,D3,D4,D5,D6,D7,D9', ids)
  check('Drive: nombres de carpeta sin distinguir mayúsculas ni espacios', rec.noEncontradas.length === 0)
  check('Drive: excluye FACTURA(S) COLABORADORES en Gastos (con espacios y minúsculas)', !ids.includes('D8'))
  check('Drive: la exclusión no aplica a las otras dos carpetas (D4 entra por la primera)', rec.archivos.some((a) => a.id === 'D4'))
  check('Drive: guarda la carpeta de la regla como "asunto"', rec.archivos.find((a) => a.id === 'D9')?.carpeta === 'GASTOS MENSUALES 2026' && rec.archivos.find((a) => a.id === 'D1')?.carpeta === 'FACTURAS PROFESIONALES INTERNACION DOMICILIARIA')
  check('Drive: no incluye archivos sueltos en la raíz', !ids.includes('X0'))
}
{
  const sinGastos = googleFalso({ '/drive/v3/files': (u) => ({ files: (u.searchParams.get('q') ?? '').includes("'RAIZ'") ? [{ id: 'F2', name: 'FACTURAS PRESTADORES MEDICOS', mimeType: CARPETA }] : [] }) })
  const rec = await recorrerDrive(sinGastos.fetch, 'tok', 'RAIZ')
  check('Drive: avisa las carpetas que no encontró', rec.noEncontradas.length === 2 && rec.noEncontradas.includes('GASTOS MENSUALES 2026'))
}
{
  // Pasada real: ya vistos D1 (documentos) y D3 (vistos); D7 pesa de más; máximo 2.
  const g = driveFalso()
  const al = almacenFalso({ vistos: ['D3'], documentos: [{ id: 'D1', nombre: 'prof1.pdf' }] })
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaId: 'RAIZ', maximo: 2 })
  check('Drive: pasada OK', r.estado === 'OK', r.resumen)
  const ing = al.ingresados.map((x) => x.gmailMessageId)
  check('Drive: manda solo archivos nuevos (no D1 ni D3), con el id del archivo como id de origen y origen DRIVE', ing.length === 2 && !ing.includes('D1') && !ing.includes('D3') && al.ingresados.every((x) => x.origen === 'DRIVE' && x.remitente === 'Drive'), ing.join(','))
  check('Drive: respeta el máximo por corrida', al.ingresados.length <= 2)
  check('Drive: lo enviado queda LISTO', al.marcas.filter((m) => m.estado === 'LISTO').length >= 2)
  check('Drive: solo lectura', soloLectura(g))
  check('Drive: el contenido llega en base64', al.ingresados[0].data === Buffer.from('%PDF-1.4 falso').toString('base64'))
}
{
  // Segunda pasada con todo lo anterior hecho: D7 (más de 4 MB) se anota y no se baja.
  const g = driveFalso()
  const al = almacenFalso({ vistos: ['D1', 'D3', 'D4', 'D5', 'D6', 'D9'] })
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaId: 'RAIZ' })
  check('Drive: archivo de más de 4 MB se anota LISTO sin bajarlo', al.marcas.some((m) => m.clave === 'D7' && m.estado === 'LISTO') && !g.llamadas.some((l) => l.url.includes('/files/D7?')) && al.ingresados.length === 0 && r.datos.masDe4MB === 1, r.resumen)
}
{
  const g = driveFalso()
  const al = almacenFalso({ documentos: [{ id: 'D1', nombre: 'prof1.pdf' }] })
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: true, presupuestoMs: 10_000, carpetaId: 'RAIZ' })
  const arch = (r.datos.archivos as { archivo: string }[]).map((x) => x.archivo)
  check('Drive ensayo: PRUEBA_OK, lista nombres, no guarda ni marca ni descarga', r.estado === 'PRUEBA_OK' && al.ingresados.length === 0 && al.marcas.length === 0 && !g.llamadas.some((l) => l.url.includes('alt=media')) && arch.includes('prof2.jpg') && !arch.includes('prof1.pdf'), r.resumen)
  check('Drive ensayo: cuenta cuántos hay y cuántos ya están', r.datos.archivosEnCarpetas === 7 && r.datos.yaEstaban === 1 && r.datos.nuevos === 6, JSON.stringify(r.datos).slice(0, 200))
}
{
  const g = driveFalso()
  const al = almacenFalso()
  al.fallar('prof1.pdf')
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaId: 'RAIZ', maximo: 25 })
  check('Drive: si falla un archivo queda FALLO y los demás siguen', al.marcas.some((m) => m.clave === 'D1' && m.estado === 'FALLO') && al.ingresados.length > 0 && r.estado === 'ERROR', JSON.stringify(al.marcas))
}
check('reintentos: el tope de intentos es 5', MAX_INTENTOS === 5)
check('claveDocumento separa id y nombre', claveDocumento('a', 'b') !== claveDocumento('ab', ''))

console.log(`\n${ok} OK · ${mal} MAL`)
if (mal) process.exit(1)

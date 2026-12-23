// Pruebas del cartero de Google (Gmail y Drive en solo lectura): consulta, adjuntos anidados, base64url, carpetas de Drive,
// qué falta procesar, ensayo, reintentos y que nunca se escriba en Google. Respuestas de Google simuladas, sin red.
// Uso: npm run test:cartero   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/cartero-google.prueba.mts)
import {
  base64UrlABase64, buscarEtiquetaId, claveDocumento, consultaGmail, pasaElTope, MAX_BYTES_ARCHIVO, correrCarteroDrive, correrCarteroGmail, decodificarBase64Url, extraerAdjuntos,
  COLABORADORES_DESDE, esColaboradorViejo, leerConfigCartero, MAX_INTENTOS, normalizar, obtenerTokenAcceso, pendientes, recorrerDrive, type Almacen, type Fetch, type MensajeGmail,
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
  const marcas: { origen: string; clave: string; estado: string; motivo: string }[] = []
  const ingresados: { nombre: string; gmailMessageId: string; origen: string; asunto: string; remitente: string; data: string }[] = []
  let fallarEn: string | null = null
  const a: Almacen = {
    vistos: async (_o, claves) => new Set(claves.filter((c) => vistos.has(c))),
    documentos: async (ids) => documentos.filter((d) => ids.includes(d.id)),
    marcar: async (origen, clave, estado, motivo) => {
      marcas.push({ origen, clave, estado, motivo })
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
check('tope real: un archivo bajado de más de 4 MB se frena aunque Google no informe el tamaño', pasaElTope('A'.repeat(Math.ceil(((MAX_BYTES_ARCHIVO + 10) * 4) / 3))) && !pasaElTope('A'.repeat(1000)))
check('consulta de Gmail: solo adjuntos', consultaGmail() === 'has:attachment')
check('consulta de Gmail: con días', consultaGmail(30) === 'has:attachment newer_than:30d')
check('consulta de Gmail: saltea lo que producción ya marcó', consultaGmail(undefined, 'Facturas_Procesadas') === 'has:attachment -label:"Facturas_Procesadas"')
check('configuración: por defecto excluye Facturas_Procesadas; NINGUNA lo apaga', leerConfigCartero({}).excluirEtiqueta === 'Facturas_Procesadas' && leerConfigCartero({ CARTERO_GMAIL_EXCLUIR_ETIQUETA: 'ninguna' }).excluirEtiqueta === '')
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
type Item = { id: string; name: string; mimeType: string; size?: string; createdTime?: string }
const pdf = (id: string, name: string, createdTime = '2026-12-01T12:00:00Z', size = '100'): Item => ({ id, name, mimeType: 'application/pdf', size, createdTime })
const carp = (id: string, name: string): Item => ({ id, name, mimeType: CARPETA })
const arbol: Record<string, Item[]> = {
  // Raíz a: BERATUNG
  RAIZ: [carp('F1', 'facturas profesionales internacion domiciliaria '), carp('F2', 'FACTURAS PRESTADORES MEDICOS'), carp('F3', 'Gastos mensuales 2026'), carp('F9', 'OTRA COSA'), pdf('X0', 'suelto.pdf')],
  F1: [pdf('D1', 'prof1.pdf'), carp('S1', 'sub'), { id: 'D2', name: 'notas.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: '10' }],
  S1: [{ id: 'D3', name: 'prof2.jpg', mimeType: 'image/jpeg', size: '100', createdTime: '2026-12-01T12:00:00Z' }, carp('S2', 'FACTURA COLABORADORES')],
  S2: [pdf('D4', 'colab_nuevo_en_prof.pdf', '2026-12-01T12:00:00Z')],
  F2: [{ id: 'D5', name: 'medico.png', mimeType: 'image/png', size: '100', createdTime: '2026-09-01T12:00:00Z' }],
  F3: [pdf('D6', 'gasto.pdf'), carp('S3', ' Facturas colaboradores '), carp('S4', 'ENERO'), pdf('D7', 'enorme.pdf', '2026-12-01T12:00:00Z', String(9 * 1024 * 1024))],
  S3: [pdf('D8', 'colab_viejo.pdf', '2026-10-15T12:00:00Z'), pdf('D10', 'colab_nuevo.pdf', '2026-11-05T12:00:00Z')],
  S4: [{ id: 'D9', name: 'luz.webp', mimeType: 'image/webp', size: '100', createdTime: '2026-12-01T12:00:00Z' }],
  // Raíz b: BERATUNG ID ER (unidad compartida)
  RAIZ2: [carp('G1', ' Proveedores X'), carp('G2', 'Otra'), pdf('Y0', 'suelto_raiz_b.pdf')],
  G1: [pdf('E1', 'e1.pdf'), carp('G3', 'sub'), pdf('D6', 'gasto.pdf')],
  G3: [pdf('E2', 'e2.pdf')],
  G2: [pdf('E3', 'e3.pdf'), carp('G4', 'Colaboradores 2026')],
  G4: [pdf('E4', 'e4_viejo.pdf', '2026-09-01T12:00:00Z'), pdf('E5', 'e5_nuevo.pdf', '2026-11-20T12:00:00Z')],
}
const idsA = 'D1,D10,D3,D4,D5,D6,D7,D8,D9'
const idsB = 'D6,E1,E2,E3,E4,E5'
function driveFalso() {
  const descargables = Object.values(arbol).flat().filter((x) => x.mimeType !== CARPETA).map((x) => x.id)
  return googleFalso({
    '/token': () => ({ access_token: 'tok' }),
    '/drive/v3/files': (u) => {
      const padre = /'([^']+)' in parents/.exec(u.searchParams.get('q') ?? '')?.[1] ?? ''
      const bien = u.searchParams.get('supportsAllDrives') === 'true' && u.searchParams.get('includeItemsFromAllDrives') === 'true' && (u.searchParams.get('fields') ?? '').includes('createdTime')
      if (!bien || !arbol[padre]) return new Response('{}', { status: 404 })
      return { files: arbol[padre] }
    },
    ...Object.fromEntries(descargables.map((id) => [`/drive/v3/files/${id}`, (u: URL) => (u.searchParams.get('alt') === 'media' && u.searchParams.get('supportsAllDrives') === 'true' ? new Response(Buffer.from('%PDF-1.4 falso'), { status: 200 }) : new Response('{}', { status: 400 }))])),
  })
}
const ordenado = (xs: { id: string }[]) => xs.map((a) => a.id).sort().join(',')

check('colaboradores: carpeta con "colaboradores" en cualquier caso y antes del corte → se saltea', esColaboradorViejo('Facturas Colaboradores', '2026-10-31T20:00:00Z') && esColaboradorViejo(' FACTURA COLABORADORES', '2026-11-01T02:59:59Z'))
check('colaboradores: desde el 01/11/2026 00:00 de Argentina (03:00 UTC) ya se procesa', !esColaboradorViejo('Colaboradores', COLABORADORES_DESDE) && !esColaboradorViejo('Colaboradores', '2026-12-01T00:00:00Z'))
check('colaboradores: carpeta sin la palabra, o sin fecha de creación, no se saltea', !esColaboradorViejo('Gastos', '2026-01-01T00:00:00Z') && !esColaboradorViejo('Colaboradores', undefined))
check('colaboradores: el corte es el 01/11/2026 00:00 de Argentina', COLABORADORES_DESDE === '2026-11-01T03:00:00Z')
{
  const g = driveFalso()
  const rec = await recorrerDrive(g.fetch, 'tok', { id: 'RAIZ', tipo: 'BERATUNG' })
  check('Drive raíz a: las 3 carpetas por nombre (sin mayúsculas ni bordes), recursivo, sin otros tipos ni carpetas ajenas ni sueltos', ordenado(rec.archivos) === idsA && rec.noEncontradas.length === 0, ordenado(rec.archivos))
  check('Drive raíz a: ya no hay carpetas excluidas (se leen las de colaboradores)', rec.archivos.some((a) => a.id === 'D4') && rec.archivos.some((a) => a.id === 'D8') && rec.archivos.some((a) => a.id === 'D10'))
  check('Drive raíz a: guarda la carpeta de la regla como origen', rec.archivos.find((a) => a.id === 'D9')?.carpeta === 'GASTOS MENSUALES 2026' && rec.archivos.find((a) => a.id === 'D1')?.carpeta === 'FACTURAS PROFESIONALES INTERNACION DOMICILIARIA')
  check('Drive colaboradores: viejo (D8) marcado; nuevo en la misma carpeta (D10) y el de la otra carpeta de colaboradores (D4) no', rec.archivos.filter((a) => a.colaboradorViejo).map((a) => a.id).join() === 'D8')
  check('Drive pide createdTime', g.llamadas.every((l) => !l.url.includes('/drive/v3/files?') || decodeURIComponent(l.url).includes('createdTime')))
}
{
  const g = driveFalso()
  const rec = await recorrerDrive(g.fetch, 'tok', { id: 'RAIZ2', tipo: 'TODO' })
  check('Drive raíz b: todo lo de cada subcarpeta directa, recursivo; el archivo suelto en la raíz no se lee', ordenado(rec.archivos) === idsB && !rec.archivos.some((a) => a.id === 'Y0'), ordenado(rec.archivos))
  check('Drive raíz b: origen "BERATUNG ID ER / <subcarpeta directa>" también en lo recursivo', rec.archivos.find((a) => a.id === 'E1')?.carpeta === 'BERATUNG ID ER / Proveedores X' && rec.archivos.find((a) => a.id === 'E2')?.carpeta === 'BERATUNG ID ER / Proveedores X' && rec.archivos.find((a) => a.id === 'E3')?.carpeta === 'BERATUNG ID ER / Otra')
  check('Drive raíz b: la regla de colaboradores también vale (E4 viejo sí, E5 nuevo no)', rec.archivos.filter((a) => a.colaboradorViejo).map((a) => a.id).join() === 'E4')
}
{
  const sinGastos = googleFalso({ '/drive/v3/files': (u) => ({ files: (u.searchParams.get('q') ?? '').includes("'RAIZ'") ? [carp('F2', 'FACTURAS PRESTADORES MEDICOS')] : [] }) })
  const rec = await recorrerDrive(sinGastos.fetch, 'tok', { id: 'RAIZ', tipo: 'BERATUNG' })
  check('Drive: avisa las carpetas que no encontró', rec.noEncontradas.length === 2 && rec.noEncontradas.includes('GASTOS MENSUALES 2026'))
}
{
  // Ninguna raíz: no hace nada, no llama a Google.
  const g = driveFalso()
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: almacenFalso().a, ensayo: false, presupuestoMs: 10_000 })
  check('Drive sin ninguna raíz: OMITIDO y sin llamadas a Google', r.estado === 'OMITIDO' && g.llamadas.length === 0, r.resumen)
}
{
  // Solo raíz a, pasada real: ya vistos D1 (documentos) y D3 (vistos); D7 pesa de más; D8 colaborador viejo; máximo 3.
  const g = driveFalso()
  const al = almacenFalso({ vistos: ['D3'], documentos: [{ id: 'D1', nombre: 'prof1.pdf' }] })
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaId: 'RAIZ', maximo: 50 })
  check('Drive solo raíz a: pasada OK', r.estado === 'OK', r.resumen)
  const ing = al.ingresados.map((x) => x.gmailMessageId)
  check('Drive solo raíz a: manda solo nuevos (no D1, D3, D8), origen DRIVE y con el id del archivo', [...ing].sort().join() === 'D10,D4,D5,D6,D9' && al.ingresados.every((x) => x.origen === 'DRIVE' && x.remitente === 'Drive'), ing.join(','))
  check('Drive solo raíz a: no toca la raíz b', !g.llamadas.some((l) => decodeURIComponent(l.url).includes("'RAIZ2'")))
  check('Drive: colaborador anterior al 01/11/2026 → LISTO con el motivo y sin bajarlo', al.marcas.some((m) => m.clave === 'D8' && m.estado === 'LISTO' && m.motivo === 'Colaboradores anterior al 01/11/2026') && !g.llamadas.some((l) => l.url.includes('/files/D8?')) && r.datos.saltadosColaboradores === 1)
  check('Drive: solo lectura', soloLectura(g))
  check('Drive: el contenido llega en base64', al.ingresados[0].data === Buffer.from('%PDF-1.4 falso').toString('base64'))
}
{
  // Solo raíz b.
  const g = driveFalso()
  const al = almacenFalso()
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaTodoId: 'RAIZ2' })
  const ing = al.ingresados.map((x) => x.gmailMessageId).sort().join()
  check('Drive solo raíz b: procesa lo suyo (sin Y0 ni el colaborador viejo E4) con el origen "BERATUNG ID ER / …"', r.estado === 'OK' && ing === 'D6,E1,E2,E3,E5' && al.ingresados.find((x) => x.gmailMessageId === 'E1')?.asunto === 'BERATUNG ID ER / Proveedores X' && al.marcas.some((m) => m.clave === 'E4' && m.estado === 'LISTO'), `${ing} · ${r.resumen}`)
  check('Drive solo raíz b: no toca la raíz a', !g.llamadas.some((l) => decodeURIComponent(l.url).includes("'RAIZ'")))
}
{
  // Las dos raíces: D6 aparece por las dos y se procesa una sola vez.
  const g = driveFalso()
  const al = almacenFalso({ vistos: ['D3'] })
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaId: 'RAIZ', carpetaTodoId: 'RAIZ2', maximo: 50 })
  const ing = al.ingresados.map((x) => x.gmailMessageId)
  check('Drive las dos raíces: D6 (duplicado entre raíces) se manda una sola vez', ing.filter((x) => x === 'D6').length === 1 && r.estado === 'OK', r.resumen)
  check('Drive las dos raíces: junta lo de las dos (10 enviados; quedan afuera D3 visto, D7 de más de 4 MB y los 2 colaboradores viejos)', ing.length === 10 && al.marcas.some((m) => m.clave === 'D7') && r.datos.archivosEnCarpetas === 14, `${ing.length} · ${JSON.stringify(r.datos).slice(0, 200)}`)
  check('Drive las dos raíces: salta los dos colaboradores viejos (D8 y E4)', r.datos.saltadosColaboradores === 2 && !ing.includes('D8') && !ing.includes('E4'))
}
{
  // Segunda pasada: D7 (más de 4 MB) se anota y no se baja.
  const g = driveFalso()
  const al = almacenFalso({ vistos: ['D1', 'D3', 'D4', 'D5', 'D6', 'D8', 'D9', 'D10'] })
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaId: 'RAIZ' })
  check('Drive: archivo de más de 4 MB se anota LISTO sin bajarlo', al.marcas.some((m) => m.clave === 'D7' && m.estado === 'LISTO') && !g.llamadas.some((l) => l.url.includes('/files/D7?')) && al.ingresados.length === 0 && r.datos.masDe4MB === 1, r.resumen)
}
{
  // Ensayo con las dos raíces.
  const g = driveFalso()
  const al = almacenFalso({ documentos: [{ id: 'D1', nombre: 'prof1.pdf' }] })
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: true, presupuestoMs: 10_000, carpetaId: 'RAIZ', carpetaTodoId: 'RAIZ2', maximo: 50 })
  const arch = r.datos.archivos as { archivo: string; carpeta: string }[]
  check('Drive ensayo: PRUEBA_OK, no guarda, no marca, no descarga', r.estado === 'PRUEBA_OK' && al.ingresados.length === 0 && al.marcas.length === 0 && !g.llamadas.some((l) => l.url.includes('alt=media')), r.resumen)
  check('Drive ensayo: lista nombre y carpeta de origen, sin lo ya cargado ni los colaboradores viejos', arch.some((x) => x.archivo === 'e1.pdf' && x.carpeta === 'BERATUNG ID ER / Proveedores X') && arch.some((x) => x.archivo === 'luz.webp' && x.carpeta === 'GASTOS MENSUALES 2026') && !arch.some((x) => x.archivo === 'prof1.pdf' || x.archivo === 'colab_viejo.pdf' || x.archivo === 'e4_viejo.pdf'))
  check('Drive ensayo: cuenta los archivos, los ya cargados y los salteados por colaboradores', r.datos.archivosEnCarpetas === 14 && r.datos.yaEstaban === 1 && r.datos.saltadosColaboradores === 2 && r.resumen.includes('2 se saltean por la regla de colaboradores'), JSON.stringify(r.datos).slice(0, 220))
}
{
  const g = driveFalso()
  const al = almacenFalso()
  al.fallar('prof1.pdf')
  const r = await correrCarteroDrive({ fetch: g.fetch, credenciales: cred, almacen: al.a, ensayo: false, presupuestoMs: 10_000, carpetaId: 'RAIZ', maximo: 25 })
  check('Drive: si falla un archivo queda FALLO y los demás siguen', al.marcas.some((m) => m.clave === 'D1' && m.estado === 'FALLO') && al.ingresados.length > 0 && r.estado === 'ERROR', JSON.stringify(al.marcas))
}
{
  const c = leerConfigCartero({ CARTERO_DRIVE_CARPETA_ID: ' a ', CARTERO_DRIVE_CARPETA_TODO_ID: ' b ' })
  check('config: las dos raíces de Drive son opcionales e independientes', c.carpetaDrive === 'a' && c.carpetaDriveTodo === 'b' && leerConfigCartero({}).carpetaDriveTodo === '')
}
check('reintentos: el tope de intentos es 5', MAX_INTENTOS === 5)
check('claveDocumento separa id y nombre', claveDocumento('a', 'b') !== claveDocumento('ab', ''))

console.log(`\n${ok} OK · ${mal} MAL`)
if (mal) process.exit(1)

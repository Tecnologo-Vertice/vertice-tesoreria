// Cartero de Google: reemplaza a gas/CarteroGmail.gs y gas/CarteroDrive.gs. Lee Gmail y Drive con la API REST
// (solo lectura: scopes gmail.readonly y drive.readonly) y entrega cada archivo por el mismo camino de
// /api/ingesta/adjunto (ingresarAdjunto). Nunca etiqueta, marca ni mueve nada en Google.
// Todo lo de acá se prueba sin red: recibe un `fetch` y un "almacén" (la base) por parámetro.
// Nunca se loguean tokens ni contenido de mails: en los errores, solo código de estado y un texto corto.

export const MIME_CARTERO = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp']
export const MAX_BYTES_ARCHIVO = 4 * 1024 * 1024
/** El tamaño real de lo bajado (en base64): Google a veces no informa el tamaño y el tope de arriba no lo frena. */
export const pasaElTope = (base64: string): boolean => Math.floor((base64.length * 3) / 4) > MAX_BYTES_ARCHIVO
export const MAX_INTENTOS = 5
const CARPETA_DRIVE = 'application/vnd.google-apps.folder'

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export interface CredencialesGoogle {
  clientId: string
  clientSecret: string
  refreshToken: string
}

export class ErrorGoogle extends Error {
  estado: number
  constructor(estado: number, mensaje: string) {
    super(mensaje)
    this.estado = estado
  }
}

/** Mayúsculas y sin espacios en los bordes: así se comparan los nombres de carpeta y de etiqueta. */
export const normalizar = (s: string | undefined | null) => (s ?? '').trim().toUpperCase()

// ---------------------------------------------------------------- Llamadas a Google

async function pedirJson<T>(f: Fetch, url: string, init: RequestInit | undefined, que: string): Promise<T> {
  let r: Response
  try {
    r = await f(url, init)
  } catch {
    throw new ErrorGoogle(0, `${que}: no hubo conexión con Google`)
  }
  if (!r.ok) {
    // Solo el código y el motivo corto que informa Google ("invalid_grant", "PERMISSION_DENIED"...); nunca el cuerpo entero.
    let motivo = ''
    try {
      const j = (await r.json()) as { error?: string | { status?: string }; error_description?: string }
      motivo = typeof j.error === 'string' ? j.error : (j.error?.status ?? '')
    } catch {
      /* sin cuerpo útil */
    }
    throw new ErrorGoogle(r.status, `${que}: Google respondió ${r.status}${motivo ? ' ' + String(motivo).slice(0, 60) : ''}`)
  }
  return (await r.json()) as T
}

/** Access token a partir del refresh token. */
export async function obtenerTokenAcceso(f: Fetch, c: CredencialesGoogle): Promise<string> {
  const cuerpo = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: 'refresh_token' })
  const j = await pedirJson<{ access_token?: string }>(f, 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: cuerpo.toString() }, 'Token de Google')
  if (!j.access_token) throw new ErrorGoogle(0, 'Token de Google: la respuesta no trajo access_token')
  return j.access_token
}

const conToken = (token: string): RequestInit => ({ headers: { Authorization: `Bearer ${token}` } })

// ---------------------------------------------------------------- Gmail

interface ParteGmail {
  partId?: string
  mimeType?: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { size?: number; attachmentId?: string; data?: string }
  parts?: ParteGmail[]
}
export interface MensajeGmail {
  id: string
  payload?: ParteGmail
}

export interface AdjuntoGmail {
  nombre: string
  mimeType: string
  tamano: number
  attachmentId?: string
  /** Si el adjunto vino dentro del propio mensaje (chico), sus datos en base64url. */
  dataInline?: string
}

/**
 * Consulta de Gmail: la etiqueta va aparte (labelIds), acá solo el filtro de texto. `dias` limita a lo reciente.
 * `excluir` saltea los mails que ya tienen esa etiqueta: el Apps Script de producción marca con "Facturas_Procesadas"
 * lo que ya leyó, así que al prender este cartero no se vuelve a leer el historial.
 */
export function consultaGmail(dias?: number, excluir?: string): string {
  const sin = (excluir ?? '').trim().replace(/["\\]/g, '')
  return 'has:attachment' + (sin ? ` -label:"${sin}"` : '') + (dias && dias > 0 ? ` newer_than:${Math.floor(dias)}d` : '')
}

/** base64url (el de Gmail) → base64 común, con relleno. */
export function base64UrlABase64(s: string): string {
  const b = s.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
  return b + '='.repeat((4 - (b.length % 4)) % 4)
}

/** base64url → bytes. */
export function decodificarBase64Url(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64UrlABase64(s), 'base64'))
}

const cabecera = (p: ParteGmail, nombre: string) => p.headers?.find((h) => h.name.toLowerCase() === nombre.toLowerCase())?.value ?? ''

const TIPO_POR_EXTENSION: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

/** Tipo de la parte; si vino genérico (application/octet-stream) se deduce de la extensión del nombre. */
export function tipoDeAdjunto(mimeType: string | undefined, nombre: string): string {
  const m = (mimeType ?? '').toLowerCase().split(';')[0].trim()
  if (m && m !== 'application/octet-stream') return m
  return TIPO_POR_EXTENSION[nombre.split('.').pop()?.toLowerCase() ?? ''] ?? m
}

/**
 * Adjuntos reales de un mensaje (de formato "full"), buscando en las partes anidadas (multipart dentro de multipart,
 * mails reenviados como adjunto no: solo se mira lo que está colgado del mensaje). Deja afuera las imágenes
 * incrustadas en el cuerpo (logos de firmas: Content-ID o disposición "inline") y los tipos que no son PDF/JPG/PNG/WEBP.
 * Dos adjuntos con el mismo nombre se distinguen con un prefijo "2_", igual que el cartero del Apps Script.
 */
export function extraerAdjuntos(m: MensajeGmail): AdjuntoGmail[] {
  const salida: AdjuntoGmail[] = []
  const vistos: Record<string, number> = {}
  const recorrer = (p: ParteGmail) => {
    const nombre = (p.filename ?? '').trim()
    const esArchivo = nombre && (p.body?.attachmentId || p.body?.data)
    if (esArchivo) {
      const mime = tipoDeAdjunto(p.mimeType, nombre)
      const disp = cabecera(p, 'Content-Disposition').toLowerCase()
      const incrustada = mime.startsWith('image/') && (disp.startsWith('inline') || (!!cabecera(p, 'Content-ID') && !disp.startsWith('attachment')))
      if (MIME_CARTERO.includes(mime) && !incrustada) {
        vistos[nombre] = (vistos[nombre] ?? 0) + 1
        const final = vistos[nombre] > 1 ? `${vistos[nombre]}_${nombre}` : nombre
        salida.push({ nombre: final, mimeType: mime, tamano: p.body?.size ?? 0, attachmentId: p.body?.attachmentId, dataInline: p.body?.attachmentId ? undefined : p.body?.data })
      }
    }
    for (const h of p.parts ?? []) recorrer(h)
  }
  if (m.payload) recorrer(m.payload)
  return salida
}

/** Todo lo que el mensaje trae como archivo (nombre y tipo), se pueda leer o no: para saber por qué un mail no dejó ninguna factura. */
export function archivosDelMensaje(m: MensajeGmail): { nombre: string; tipo: string }[] {
  const salida: { nombre: string; tipo: string }[] = []
  const recorrer = (p: ParteGmail) => {
    const nombre = (p.filename ?? '').trim()
    if (nombre) salida.push({ nombre: nombre.slice(0, 80), tipo: tipoDeAdjunto(p.mimeType, nombre).slice(0, 60) })
    for (const h of p.parts ?? []) recorrer(h)
  }
  if (m.payload) recorrer(m.payload)
  return salida.slice(0, 10)
}

export function cabecerasDelMensaje(m: MensajeGmail): { remitente: string; asunto: string } {
  return { remitente: m.payload ? cabecera(m.payload, 'From') : '', asunto: m.payload ? cabecera(m.payload, 'Subject') : '' }
}

/** Id de la etiqueta por su nombre (sin distinguir mayúsculas ni espacios de los bordes). */
export async function buscarEtiquetaId(f: Fetch, token: string, nombre: string): Promise<string | null> {
  const j = await pedirJson<{ labels?: { id: string; name: string }[] }>(f, 'https://gmail.googleapis.com/gmail/v1/users/me/labels', conToken(token), 'Etiquetas de Gmail')
  return (j.labels ?? []).find((l) => normalizar(l.name) === normalizar(nombre))?.id ?? null
}

/** Una página de mensajes de la etiqueta (los más nuevos primero). */
export async function listarMensajes(f: Fetch, token: string, etiquetaId: string, q: string, pageToken?: string, maxResults = 100) {
  const p = new URLSearchParams({ q, maxResults: String(maxResults) })
  p.append('labelIds', etiquetaId)
  if (pageToken) p.set('pageToken', pageToken)
  const j = await pedirJson<{ messages?: { id: string }[]; nextPageToken?: string }>(f, `https://gmail.googleapis.com/gmail/v1/users/me/messages?${p}`, conToken(token), 'Lista de mails')
  return { ids: (j.messages ?? []).map((x) => x.id), siguiente: j.nextPageToken }
}

export async function leerMensaje(f: Fetch, token: string, id: string): Promise<MensajeGmail> {
  return pedirJson<MensajeGmail>(f, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`, conToken(token), 'Lectura de un mail')
}

/** Datos del adjunto en base64 común (listo para ingresarAdjunto). */
export async function bajarAdjuntoGmail(f: Fetch, token: string, mensajeId: string, a: AdjuntoGmail): Promise<string> {
  if (a.dataInline) return base64UrlABase64(a.dataInline)
  const j = await pedirJson<{ data?: string }>(f, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(mensajeId)}/attachments/${encodeURIComponent(a.attachmentId ?? '')}`, conToken(token), 'Descarga de un adjunto')
  if (!j.data) throw new ErrorGoogle(0, 'Descarga de un adjunto: vino vacío')
  return base64UrlABase64(j.data)
}

// ---------------------------------------------------------------- Drive

export interface ArchivoDrive {
  id: string
  nombre: string
  mimeType: string
  tamano: number
  /** Carpeta de origen (se guarda como "asunto" del documento). */
  carpeta: string
  /** Fecha de creación en Drive (createdTime, ISO). */
  creado?: string
  /** Si es de una carpeta de colaboradores creado antes de COLABORADORES_DESDE: no se procesa. */
  colaboradorViejo: boolean
}

/**
 * Regla de colaboradores (producción, 17/12/2026): un archivo cuya carpeta contenedora inmediata tiene "COLABORADORES"
 * en el nombre y que se creó en Drive antes de esta fecha no se procesa. Es el 01/11/2026 00:00 de Argentina (UTC-3).
 */
export const COLABORADORES_DESDE = '2026-11-01T03:00:00Z'
export const MOTIVO_COLABORADORES = 'Colaboradores anterior al 01/11/2026'

/** ¿Hay que saltear el archivo por la regla de colaboradores? Sin fecha de creación no se saltea. */
export function esColaboradorViejo(nombreCarpeta: string, creado: string | undefined): boolean {
  if (!normalizar(nombreCarpeta).includes('COLABORADORES') || !creado) return false
  const t = Date.parse(creado)
  return Number.isFinite(t) && t < Date.parse(COLABORADORES_DESDE)
}

/** Subcarpetas de BERATUNG que se leen (todo lo que hay adentro, recursivo, sin carpetas excluidas). */
export const REGLAS_DRIVE = ['FACTURAS PROFESIONALES INTERNACION DOMICILIARIA', 'FACTURAS PRESTADORES MEDICOS', 'GASTOS MENSUALES 2026']
/** Prefijo de la carpeta de origen de lo que sale de la raíz "BERATUNG ID ER". */
export const ORIGEN_TODO = 'BERATUNG ID ER'

/** Una raíz: 'BERATUNG' (tres subcarpetas por nombre) o 'TODO' (cada subcarpeta directa, entera; lo suelto en la raíz no se lee). */
export interface RaizDrive {
  id: string
  tipo: 'BERATUNG' | 'TODO'
}

interface ItemDrive {
  id: string
  name: string
  mimeType: string
  size?: string
  createdTime?: string
}

/** Todo lo que cuelga directamente de una carpeta (con paginado). Soporta unidades compartidas. */
export async function listarHijosDrive(f: Fetch, token: string, carpetaId: string): Promise<ItemDrive[]> {
  const todos: ItemDrive[] = []
  let pagina: string | undefined
  do {
    const p = new URLSearchParams({
      q: `'${carpetaId.replace(/['\\]/g, '')}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType,size,createdTime)',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    })
    if (pagina) p.set('pageToken', pagina)
    const j = await pedirJson<{ files?: ItemDrive[]; nextPageToken?: string }>(f, `https://www.googleapis.com/drive/v3/files?${p}`, conToken(token), 'Lista de Drive')
    todos.push(...(j.files ?? []))
    pagina = j.nextPageToken
  } while (pagina)
  return todos
}

export interface RecorridoDrive {
  archivos: ArchivoDrive[]
  noEncontradas: string[]
  /** true si se cortó por tiempo: faltó recorrer carpetas (se completa en la próxima corrida). */
  incompleto: boolean
}

/**
 * Junta los archivos candidatos de una raíz, recursivo, sin bajarlos. En BERATUNG las tres subcarpetas se buscan por
 * nombre sin distinguir mayúsculas ni espacios de los bordes. En TODO se lee cada subcarpeta directa de la raíz.
 */
export async function recorrerDrive(f: Fetch, token: string, raiz: RaizDrive, opciones: { limiteMs?: number; ahora?: () => number; concurrencia?: number } = {}): Promise<RecorridoDrive> {
  const ahora = opciones.ahora ?? Date.now
  const tope = opciones.limiteMs ? ahora() + opciones.limiteMs : Infinity
  const hijosRaiz = await listarHijosDrive(f, token, raiz.id)
  const archivos: ArchivoDrive[] = []
  const noEncontradas: string[] = []
  const cola: { id: string; carpeta: string; nombre: string }[] = []
  if (raiz.tipo === 'TODO') {
    for (const c of hijosRaiz) if (c.mimeType === CARPETA_DRIVE) cola.push({ id: c.id, carpeta: `${ORIGEN_TODO} / ${c.name.trim()}`, nombre: c.name })
  } else {
    for (const regla of REGLAS_DRIVE) {
      const c = hijosRaiz.find((h) => h.mimeType === CARPETA_DRIVE && normalizar(h.name) === normalizar(regla))
      if (c) cola.push({ id: c.id, carpeta: regla.trim(), nombre: c.name })
      else noEncontradas.push(regla.trim())
    }
  }
  let incompleto = false
  const trabajador = async () => {
    for (;;) {
      if (ahora() > tope) {
        if (cola.length) incompleto = true
        return
      }
      const t = cola.shift()
      if (!t) return
      const hijos = await listarHijosDrive(f, token, t.id)
      for (const h of hijos) {
        if (h.mimeType === CARPETA_DRIVE) cola.push({ id: h.id, carpeta: t.carpeta, nombre: h.name })
        else if (MIME_CARTERO.includes(h.mimeType)) {
          archivos.push({ id: h.id, nombre: h.name, mimeType: h.mimeType, tamano: Number(h.size ?? 0), carpeta: t.carpeta, creado: h.createdTime, colaboradorViejo: esColaboradorViejo(t.nombre, h.createdTime) })
        }
      }
    }
  }
  // Varios trabajadores a la vez; uno que ve la cola vacía termina aunque otro todavía esté agregando: se repite hasta vaciarla.
  while (cola.length && !incompleto) await Promise.all(Array.from({ length: opciones.concurrencia ?? 5 }, trabajador))
  return { archivos, noEncontradas, incompleto }
}

/** Bytes del archivo en base64 común. */
export async function bajarArchivoDrive(f: Fetch, token: string, id: string): Promise<string> {
  let r: Response
  try {
    r = await f(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, conToken(token))
  } catch {
    throw new ErrorGoogle(0, 'Descarga de Drive: no hubo conexión con Google')
  }
  if (!r.ok) throw new ErrorGoogle(r.status, `Descarga de Drive: Google respondió ${r.status}`)
  return Buffer.from(await r.arrayBuffer()).toString('base64')
}

// ---------------------------------------------------------------- Qué falta procesar

/** De los candidatos, los que no están en `hechos` (ya vistos o ya ingresados), en el mismo orden y con un máximo. */
export function pendientes<T>(candidatos: T[], clave: (x: T) => string, hechos: Set<string>, maximo: number): T[] {
  const salida: T[] = []
  for (const c of candidatos) {
    if (salida.length >= maximo) break
    if (!hechos.has(clave(c))) salida.push(c)
  }
  return salida
}

export const claveDocumento = (id: string, nombre: string) => `${id}\u0000${nombre}`

// ---------------------------------------------------------------- Orquestación

/** Lo que el cartero necesita de la base (en producción lo arma cartero-google-base.ts; en las pruebas, un doble). */
export interface Almacen {
  /** Claves ya terminadas (LISTO o ABANDONADO) de entre las dadas. */
  vistos(origen: 'GMAIL' | 'DRIVE', claves: string[]): Promise<Set<string>>
  /** Documentos que ya existen con esos ids de mail/archivo. */
  documentos(ids: string[]): Promise<{ id: string; nombre: string }[]>
  /** Anota el resultado de un mail o archivo. 'FALLO' suma un intento y pasa a ABANDONADO al llegar a MAX_INTENTOS. */
  marcar(origen: 'GMAIL' | 'DRIVE', clave: string, estado: 'LISTO' | 'FALLO', motivo: string): Promise<void>
  ingresar(a: { origen: 'GMAIL' | 'DRIVE'; gmailMessageId: string; nombre: string; mimeType: string; data: string; remitente: string; asunto: string }): Promise<{ nuevo: boolean }>
}

export interface OpcionesCartero {
  fetch: Fetch
  credenciales: CredencialesGoogle
  almacen: Almacen
  ensayo: boolean
  /** Tiempo máximo de la corrida (ms) y reloj (para las pruebas). */
  presupuestoMs: number
  ahora?: () => number
  maximo?: number
}

export interface ResultadoCartero {
  estado: 'OK' | 'PRUEBA_OK' | 'ERROR' | 'OMITIDO'
  /** Línea para el log (sin datos de los mails). */
  resumen: string
  /** Contadores y nombres de archivo, para procesos_log.datos. */
  datos: Record<string, unknown>
}

const hechosDe = (docs: { id: string; nombre: string }[]) => new Set(docs.map((d) => claveDocumento(d.id, d.nombre)))
const idsDe = (docs: { id: string }[]) => new Set(docs.map((d) => d.id))
const textoDe = (e: unknown) => (e instanceof ErrorGoogle ? e.message : e instanceof Error ? e.message.slice(0, 160) : 'error desconocido')

/** Cartero de Gmail: hasta `maximo` mails (20) de la etiqueta que todavía no se procesaron. */
export async function correrCarteroGmail(o: OpcionesCartero & { etiqueta: string; dias?: number; excluirEtiqueta?: string }): Promise<ResultadoCartero> {
  const ahora = o.ahora ?? Date.now
  const fin = ahora() + o.presupuestoMs
  const maximo = o.maximo ?? 20
  const datos: Record<string, unknown> = { etiqueta: o.etiqueta, ensayo: o.ensayo }
  try {
    const token = await obtenerTokenAcceso(o.fetch, o.credenciales)
    const etiquetaId = await buscarEtiquetaId(o.fetch, token, o.etiqueta)
    if (!etiquetaId) return { estado: 'ERROR', resumen: `Cartero Gmail: no existe la etiqueta "${o.etiqueta}"`, datos }

    // Mails de la etiqueta, los más nuevos primero, salteando los ya terminados, hasta juntar `maximo`.
    const q = consultaGmail(o.dias, o.excluirEtiqueta)
    const candidatos: string[] = []
    let pagina: string | undefined
    let paginas = 0
    do {
      const l = await listarMensajes(o.fetch, token, etiquetaId, q, pagina)
      paginas++
      const vistos = await o.almacen.vistos('GMAIL', l.ids)
      candidatos.push(...pendientes(l.ids, (x) => x, vistos, maximo - candidatos.length))
      pagina = l.siguiente
    } while (pagina && candidatos.length < maximo && paginas < 10 && ahora() < fin)

    const conocidos = hechosDe(await o.almacen.documentos(candidatos))
    let enviados = 0
    let yaEstaban = 0
    let fallas = 0
    let grandes = 0
    let mailsListos = 0
    let mailsConFalla = 0
    let sinTiempo = 0
    const nombres: { archivo: string; nuevo: boolean }[] = []
    // Mails de la etiqueta que no traen ninguna factura que se pueda leer (viene como enlace, ZIP, XML, imagen pegada en el cuerpo…):
    // se anotan con remitente, asunto y lo que traían, para que alguien la cargue a mano. Antes quedaban dados por hechos sin rastro.
    const sinAdjuntos: { remitente: string; asunto: string; archivos: { nombre: string; tipo: string }[] }[] = []

    for (const id of candidatos) {
      if (ahora() > fin) {
        sinTiempo++
        continue
      }
      let falla = false
      let hayGrande = false
      let sinNada = false
      try {
        const m = await leerMensaje(o.fetch, token, id)
        const { remitente, asunto } = cabecerasDelMensaje(m)
        const adjuntos = extraerAdjuntos(m)
        if (!adjuntos.length) { sinNada = true; sinAdjuntos.push({ remitente: remitente.slice(0, 120), asunto: asunto.slice(0, 160), archivos: archivosDelMensaje(m) }) }
        for (const a of adjuntos) {
          const ya = conocidos.has(claveDocumento(id, a.nombre))
          if (a.tamano > MAX_BYTES_ARCHIVO) {
            grandes++
            hayGrande = true
            nombres.push({ archivo: a.nombre, nuevo: false })
            continue
          }
          nombres.push({ archivo: a.nombre, nuevo: !ya })
          if (ya) {
            yaEstaban++
            continue
          }
          if (o.ensayo) continue
          try {
            const data = await bajarAdjuntoGmail(o.fetch, token, id, a)
            if (pasaElTope(data)) {
              grandes++
              hayGrande = true
              continue
            }
            const r = await o.almacen.ingresar({ origen: 'GMAIL', gmailMessageId: id, nombre: a.nombre, mimeType: a.mimeType, data, remitente, asunto })
            if (r.nuevo) enviados++
            else yaEstaban++
          } catch (e) {
            fallas++
            falla = true
            console.error('Cartero Gmail: falló un adjunto:', textoDe(e))
          }
        }
      } catch (e) {
        fallas++
        falla = true
        console.error('Cartero Gmail: falló un mail:', textoDe(e))
      }
      if (o.ensayo) continue
      await o.almacen.marcar('GMAIL', id, falla ? 'FALLO' : 'LISTO', falla ? 'Falló; se reintenta' : hayGrande ? 'Con adjunto de más de 4 MB (carga manual)' : sinNada ? 'Sin adjuntos que se puedan leer (carga manual)' : 'Enviado')
      if (falla) mailsConFalla++
      else mailsListos++
    }
    Object.assign(datos, { mailsRevisados: candidatos.length, enviados, yaEstaban, fallas, masDe4MB: grandes, mailsListos, mailsConFalla, sinTiempo, archivos: nombres, mailsSinAdjuntos: sinAdjuntos.length, sinAdjuntos })
    const resumen = o.ensayo
      ? `Cartero Gmail (ENSAYO, no guarda nada): ${candidatos.length} mails por procesar · ${nombres.filter((n) => n.nuevo).length} adjuntos nuevos · ${nombres.filter((n) => !n.nuevo).length} ya estaban o pesan de más`
      : `Cartero Gmail: ${enviados} enviados · ${yaEstaban} ya estaban · ${fallas} fallaron (se reintentan) · ${grandes} de más de 4 MB · ${sinTiempo} mails para la próxima${sinAdjuntos.length ? ` · ${sinAdjuntos.length} mail(s) sin adjuntos que se puedan leer: cargar a mano` : ""}`
    return { estado: o.ensayo ? 'PRUEBA_OK' : fallas ? 'ERROR' : 'OK', resumen, datos }
  } catch (e) {
    return { estado: 'ERROR', resumen: `Cartero Gmail: ${textoDe(e)}`, datos }
  }
}

/**
 * Cartero de Drive: hasta `maximo` archivos (25) nuevos de las raíces configuradas (BERATUNG y/o BERATUNG ID ER).
 * Si falta una raíz se lee la otra; si faltan las dos no hace nada (OMITIDO). El tiempo de recorrido se reparte entre las raíces.
 */
export async function correrCarteroDrive(o: OpcionesCartero & { carpetaId?: string; carpetaTodoId?: string }): Promise<ResultadoCartero> {
  const ahora = o.ahora ?? Date.now
  const fin = ahora() + o.presupuestoMs
  const maximo = o.maximo ?? 25
  const datos: Record<string, unknown> = { ensayo: o.ensayo }
  const raices: RaizDrive[] = []
  if (o.carpetaId) raices.push({ id: o.carpetaId, tipo: 'BERATUNG' })
  if (o.carpetaTodoId) raices.push({ id: o.carpetaTodoId, tipo: 'TODO' })
  if (!raices.length) return { estado: 'OMITIDO', resumen: 'Cartero Drive: faltan CARTERO_DRIVE_CARPETA_ID y CARTERO_DRIVE_CARPETA_TODO_ID, no hace nada', datos }
  try {
    const token = await obtenerTokenAcceso(o.fetch, o.credenciales)
    // El recorrido usa hasta la mitad del tiempo (repartida entre las raíces); el resto es para bajar y guardar.
    const porRaiz = Math.floor(o.presupuestoMs / 2 / raices.length)
    const archivos: ArchivoDrive[] = []
    const vistosIds = new Set<string>()
    const noEncontradas: string[] = []
    let incompleto = false
    for (const raiz of raices) {
      const rec = await recorrerDrive(o.fetch, token, raiz, { limiteMs: porRaiz, ahora })
      // Un archivo que aparece por las dos raíces se procesa una sola vez.
      for (const a of rec.archivos) if (!vistosIds.has(a.id)) { vistosIds.add(a.id); archivos.push(a) }
      noEncontradas.push(...rec.noEncontradas)
      incompleto = incompleto || rec.incompleto
    }
    const ids = archivos.map((a) => a.id)
    const hechos = new Set<string>()
    for (let i = 0; i < ids.length; i += 200) {
      const tramo = ids.slice(i, i + 200)
      for (const v of await o.almacen.vistos('DRIVE', tramo)) hechos.add(v)
      for (const id of idsDe(await o.almacen.documentos(tramo))) hechos.add(id)
    }
    const nuevos = archivos.filter((a) => !hechos.has(a.id))
    // Colaboradores anteriores al corte: se anotan LISTO sin bajarlos (no cuentan para el máximo de la corrida).
    const viejos = nuevos.filter((a) => a.colaboradorViejo)
    const aProcesar = nuevos.filter((a) => !a.colaboradorViejo)
    const porProcesar = aProcesar.slice(0, maximo)
    let enviados = 0
    let yaEstaban = 0
    let fallas = 0
    let grandes = 0
    let sinTiempo = 0
    const nombres: { archivo: string; carpeta: string; nuevo: boolean }[] = []

    if (!o.ensayo) for (const a of viejos) await o.almacen.marcar('DRIVE', a.id, 'LISTO', MOTIVO_COLABORADORES)
    for (const a of porProcesar) {
      nombres.push({ archivo: a.nombre, carpeta: a.carpeta, nuevo: true })
      if (o.ensayo) continue
      if (ahora() > fin) {
        sinTiempo++
        continue
      }
      if (a.tamano > MAX_BYTES_ARCHIVO) {
        grandes++
        await o.almacen.marcar('DRIVE', a.id, 'LISTO', 'Más de 4 MB (carga manual)')
        continue
      }
      try {
        const data = await bajarArchivoDrive(o.fetch, token, a.id)
        if (pasaElTope(data)) {
          grandes++
          await o.almacen.marcar('DRIVE', a.id, 'LISTO', 'Más de 4 MB (carga manual)')
          continue
        }
        const r = await o.almacen.ingresar({ origen: 'DRIVE', gmailMessageId: a.id, nombre: a.nombre, mimeType: a.mimeType, data, remitente: 'Drive', asunto: a.carpeta })
        if (r.nuevo) enviados++
        else yaEstaban++
        await o.almacen.marcar('DRIVE', a.id, 'LISTO', 'Enviado')
      } catch (e) {
        fallas++
        console.error('Cartero Drive: falló un archivo:', textoDe(e))
        await o.almacen.marcar('DRIVE', a.id, 'FALLO', 'Falló; se reintenta')
      }
    }
    Object.assign(datos, {
      raices: raices.map((r) => r.tipo),
      archivosEnCarpetas: archivos.length,
      nuevos: nuevos.length,
      yaEstaban: archivos.length - nuevos.length,
      saltadosColaboradores: viejos.length,
      enviados,
      fallas,
      masDe4MB: grandes,
      sinTiempo,
      carpetasNoEncontradas: noEncontradas,
      recorridoIncompleto: incompleto,
      archivos: nombres,
    })
    const aviso = (noEncontradas.length ? ` · no se encontró: ${noEncontradas.join(', ')}` : '') + (incompleto ? ' · recorrido incompleto (sigue en la próxima)' : '')
    const resumen = o.ensayo
      ? `Cartero Drive (ENSAYO, no guarda nada): ${archivos.length} archivos en las carpetas · ${nuevos.length} nuevos (${viejos.length} se saltean por la regla de colaboradores) · ${archivos.length - nuevos.length} ya estaban${aviso}`
      : `Cartero Drive: ${enviados} enviados · ${yaEstaban} ya estaban · ${fallas} fallaron (se reintentan) · ${grandes} de más de 4 MB · ${viejos.length} de colaboradores viejos salteados · ${aProcesar.length - porProcesar.length + sinTiempo} para la próxima${aviso}`
    return { estado: o.ensayo ? 'PRUEBA_OK' : fallas ? 'ERROR' : 'OK', resumen, datos }
  } catch (e) {
    return { estado: 'ERROR', resumen: `Cartero Drive: ${textoDe(e)}`, datos }
  }
}

// ---------------------------------------------------------------- Configuración (variables de entorno)

export interface ConfigCartero {
  activo: boolean
  ensayo: boolean
  credenciales: CredencialesGoogle | null
  etiqueta: string
  /** Etiqueta de lo ya procesado por el Apps Script: esos mails se saltean. Vacía = no excluir nada. */
  excluirEtiqueta: string
  dias?: number
  carpetaDrive: string
  carpetaDriveTodo: string
}

export function leerConfigCartero(env: Record<string, string | undefined>): ConfigCartero {
  const c = { clientId: env.GOOGLE_CLIENT_ID ?? '', clientSecret: env.GOOGLE_CLIENT_SECRET ?? '', refreshToken: env.GOOGLE_REFRESH_TOKEN ?? '' }
  const dias = Number(env.CARTERO_GMAIL_DIAS)
  return {
    activo: env.CARTERO_GOOGLE_ACTIVO === 'true',
    ensayo: env.CARTERO_GOOGLE_ENSAYO === 'true',
    credenciales: c.clientId && c.clientSecret && c.refreshToken ? c : null,
    etiqueta: (env.CARTERO_GMAIL_ETIQUETA ?? '').trim() || 'PROVEEDORES',
    // Por defecto, la marca que pone producción. CARTERO_GMAIL_EXCLUIR_ETIQUETA=NINGUNA lee toda la etiqueta.
    excluirEtiqueta: ((v) => (v.toUpperCase() === 'NINGUNA' ? '' : v || 'Facturas_Procesadas'))((env.CARTERO_GMAIL_EXCLUIR_ETIQUETA ?? '').trim()),
    dias: dias > 0 ? dias : undefined,
    carpetaDrive: (env.CARTERO_DRIVE_CARPETA_ID ?? '').trim(),
    carpetaDriveTodo: (env.CARTERO_DRIVE_CARPETA_TODO_ID ?? '').trim(),
  }
}


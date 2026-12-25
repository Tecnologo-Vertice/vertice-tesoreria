import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

/** Null cuando faltan las variables: la app corre en modo demo. */
export const supabase: SupabaseClient | null = url && anon ? createClient(url, anon) : null

export const MODO_CONECTADO = supabase !== null

/** Token de sesión para llamar a las funciones de Netlify. */
export async function tokenSesion(): Promise<string> {
  if (!supabase) throw new Error('Sin Supabase')
  const { data } = await supabase.auth.getSession()
  const t = data.session?.access_token
  if (!t) throw new Error('Sesión vencida: volvé a entrar')
  return t
}

/** Error de una función de Netlify: además del mensaje trae el estado HTTP y el cuerpo (algunos llevan un código para que la pantalla actúe). */
export class ErrorFuncion extends Error {
  status: number
  cuerpo: unknown
  constructor(mensaje: string, status: number, cuerpo: unknown) {
    super(mensaje)
    this.status = status
    this.cuerpo = cuerpo
  }
}

export async function llamarFuncion<T>(ruta: string, body: unknown): Promise<T> {
  const token = await tokenSesion()
  const r = await fetch(`/api/${ruta}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const texto = await r.text()
  let json: unknown = null
  try {
    json = texto ? JSON.parse(texto) : null
  } catch {
    /* respuesta no JSON */
  }
  if (!r.ok) {
    const msg = (json as { error?: string } | null)?.error ?? texto ?? `HTTP ${r.status}`
    throw new ErrorFuncion(msg, r.status, json)
  }
  return json as T
}

export function archivoABase64(archivo: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result).split(',')[1] ?? '')
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(archivo)
  })
}

const TIPOS_POR_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
}

/**
 * Tipo para subir al bucket "comprobantes" (que desde 0051 solo acepta ciertos tipos): el del navegador y, si viene vacío
 * (pasa con algunos HEIC y con archivos arrastrados), el que corresponde a la extensión. Nunca application/octet-stream.
 */
export function tipoDeArchivo(archivo: File): string {
  const t = archivo.type === 'image/jpg' ? 'image/jpeg' : archivo.type
  if (t && t !== 'application/octet-stream') return t
  return TIPOS_POR_EXTENSION[archivo.name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/pdf'
}

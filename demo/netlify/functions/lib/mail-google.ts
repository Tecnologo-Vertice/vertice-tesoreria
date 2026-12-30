// Envío de mails con la API de Gmail, desde la casilla que autorizó el permiso "gmail.send" (la de Tecnología).
// Es el proveedor de mail de la app: lo usan los avisos internos (aprobación del día, cierre, control, alertas), cada uno
// detrás de su variable *_ENVIO_REAL. Solo envía: no lee ni toca nada del buzón.
//
// Variables: MAIL_GOOGLE_REFRESH_TOKEN (obligatoria para que haya proveedor) y, si la casilla usa otro cliente de OAuth que
// el del cartero, MAIL_GOOGLE_CLIENT_ID y MAIL_GOOGLE_CLIENT_SECRET (si no, GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET).
// No se manda encabezado From: Gmail pone la casilla que autorizó el permiso.

import { obtenerTokenAcceso, type CredencialesGoogle } from './cartero-google'
import type { EnviadorMail, Mail } from './control-diario'

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const b64url = (s: string) => b64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
/** Encabezado con tildes o eñes (RFC 2047). Sin saltos de línea: lo que venga de datos no puede agregar encabezados. */
const cabecera = (s: string) => `=?UTF-8?B?${b64(s.replace(/[\r\n]+/g, ' ').trim())}?=`
/** Solo direcciones con forma de mail y sin nada raro: una dirección no puede traer comas, espacios ni saltos de línea. */
export const direccionValida = (s: string) => /^[^\s,;<>"'()\\]+@[^\s,;<>"'()\\@]+\.[^\s,;<>"'()\\@]+$/.test(s)

/** El mensaje como lo pide Gmail: RFC 2822, HTML en UTF-8, cuerpo en base64 partido en líneas de 76. */
export function armarMensaje(m: Mail): string {
  const para = [...new Set(m.para.map((p) => p.trim().toLowerCase()))].filter(direccionValida)
  if (!para.length) throw new Error('El mail no tiene ningún destinatario válido')
  const cuerpo = (b64(m.html).match(/.{1,76}/g) ?? []).join('\r\n')
  return [`To: ${para.join(', ')}`, `Subject: ${cabecera(m.asunto)}`, 'MIME-Version: 1.0', 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', cuerpo].join('\r\n')
}

export function enviadorGmail(credenciales: CredencialesGoogle, f: Fetch = (u, i) => fetch(u, i)): EnviadorMail {
  return {
    nombre: 'Gmail',
    async enviar(m) {
      const token = await obtenerTokenAcceso(f, credenciales)
      const r = await f('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: b64url(armarMensaje(m)) }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!r.ok) {
        // Nunca se copia el cuerpo entero de la respuesta: solo el motivo corto que da Google.
        let motivo = ''
        try {
          motivo = String(((await r.json()) as { error?: { message?: string } })?.error?.message ?? '').slice(0, 160)
        } catch {
          /* sin detalle */
        }
        throw new Error(`Gmail no envió el mail (${r.status})${motivo ? `: ${motivo}` : ''}`)
      }
      const j = (await r.json().catch(() => ({}))) as { id?: string }
      return { id: j.id }
    },
  }
}

/** El proveedor según las variables del servidor; null si falta alguna (entonces la app no manda mails). */
export function enviadorDesdeEntorno(variables: Record<string, string | undefined>, f?: Fetch): EnviadorMail | null {
  const refreshToken = (variables.MAIL_GOOGLE_REFRESH_TOKEN ?? '').trim()
  const clientId = (variables.MAIL_GOOGLE_CLIENT_ID ?? variables.GOOGLE_CLIENT_ID ?? '').trim()
  const clientSecret = (variables.MAIL_GOOGLE_CLIENT_SECRET ?? variables.GOOGLE_CLIENT_SECRET ?? '').trim()
  if (!refreshToken || !clientId || !clientSecret) return null
  return enviadorGmail({ clientId, clientSecret, refreshToken }, f)
}

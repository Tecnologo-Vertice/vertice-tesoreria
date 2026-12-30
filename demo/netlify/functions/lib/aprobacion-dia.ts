// Aviso a Tesorería de una aprobación del día (0072). La aprobación ya quedó en la base (aprobar_dia_flujo); acá solo se
// arma el mail y se "manda". Mismo esquema que el cierre del día: en seco por defecto (APROBACION_DIA_ENVIO_REAL=true para
// mandar) y sin proveedor de mail no se manda nada. El resultado queda en la aprobación y en procesos_log.

import type { SupabaseClient } from '@supabase/supabase-js'
import { env } from './comun'
import type { EnviadorMail } from './control-diario'
import { registrarProceso } from './xubio-bancos'

export const envioRealAprobacion = () => env('APROBACION_DIA_ENVIO_REAL', false) === 'true'

export const ROLES_AVISO_APROBACION = ['TESORERIA']

export type EstadoMail = 'PENDIENTE' | 'ENVIADO' | 'EN_SECO' | 'SIN_PROVEEDOR' | 'ERROR'

export interface AprobacionMail {
  id: string
  empresa_id: string
  dia: string
  tipo: 'DIA' | 'COMPLEMENTO'
  aprobado_por: string
  aprobado_email: string
  aprobado_en: string
  total: number
  mail_estado: EstadoMail
  unidad: string
  /** importe_previo: si es un aumento, lo que ya estaba aprobado antes. */
  lineas: { contraparte: string | null; concepto: string | null; importe: number; importe_previo?: number | null }[]
}

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
const pesos = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(Number(n ?? 0))
const fecha = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
const hora = (ts: string) =>
  new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts))

export function armarMailAprobacion(a: AprobacionMail): { asunto: string; html: string } {
  const complemento = a.tipo === 'COMPLEMENTO'
  const asunto = `${complemento ? 'Flujo aprobado (complemento)' : 'Flujo aprobado'} · ${a.unidad} · ${fecha(a.dia)}`
  const td = 'style="border:1px solid #ccc;padding:4px 8px;font-size:13px"'
  const filas = a.lineas
    .map((l) => `<tr><td ${td}>${esc(l.contraparte || '—')}</td><td ${td}>${esc(
      l.importe_previo == null ? l.concepto : `Aumento de ${l.contraparte || l.concepto || '—'}: de ${pesos(l.importe_previo)} a ${pesos(Number(l.importe_previo) + l.importe)}`,
    )}</td><td ${td} align="right">${esc(pesos(l.importe))}</td></tr>`)
    .join('')
  const html = [
    `<div style="font-family:Arial,sans-serif">`,
    // Primera frase como la pidió el dueño.
    `<p>${esc(primeraFrase(a))}</p>`,
    `<table style="border-collapse:collapse"><tr><th ${td}>Proveedor / contraparte</th><th ${td}>Concepto o comprobante</th><th ${td}>Importe</th></tr>${filas}` +
      `<tr><td ${td} colspan="2"><b>Total (${a.lineas.length})</b></td><td ${td} align="right"><b>${esc(pesos(a.total))}</b></td></tr></table>`,
    `<p style="font-size:12px;color:#666">Aprobado el ${esc(fecha(a.dia))} a las ${esc(hora(a.aprobado_en))} por ${esc(a.aprobado_email)}.</p>`,
    `</div>`,
  ].join('\n')
  return { asunto, html }
}

function primeraFrase(a: AprobacionMail): string {
  if (a.tipo === 'DIA') return `${a.aprobado_por} aprobó el flujo del día de hoy de ${a.unidad} con el siguiente detalle:`
  const [l] = a.lineas
  const que =
    a.lineas.length !== 1
      ? `${a.lineas.length} egresos más`
      : l.importe_previo != null
        ? `el aumento de ${l.contraparte || l.concepto || 'un egreso'}`
        : 'un egreso más'
  return `${a.aprobado_por} aprobó ${que} del día de hoy de ${a.unidad}:`
}

export interface OpcionesAviso {
  organizacionId: string
  real: boolean
  enviador: EnviadorMail | null
}

export async function avisarAprobacion(db: SupabaseClient, a: AprobacionMail, o: OpcionesAviso): Promise<{ estado: EstadoMail; detalle: string }> {
  // Solo lo que falta o falló: si no, llamando en bucle se llenaría el registro.
  if (a.mail_estado !== 'PENDIENTE' && a.mail_estado !== 'ERROR') return { estado: a.mail_estado, detalle: 'El aviso de esta aprobación ya se había procesado' }
  const mail = armarMailAprobacion(a)
  const fin = async (estado: EstadoMail, detalle: string, datos?: unknown) => {
    const { error } = await db.from('flujo_aprobaciones').update({ mail_estado: estado, mail_detalle: detalle.slice(0, 1000), mail_en: new Date().toISOString() }).eq('id', a.id)
    if (error) console.error('flujo_aprobaciones:', error.message)
    await registrarProceso(db, {
      organizacionId: o.organizacionId,
      empresaId: a.empresa_id,
      proceso: 'APROBACION_DIA',
      real: o.real,
      entidad: 'FLUJO_APROBACION',
      entidadId: a.id,
      estado: estado === 'ENVIADO' ? 'OK' : estado === 'EN_SECO' ? 'PRUEBA_OK' : estado === 'ERROR' ? 'ERROR' : 'OMITIDO',
      detalle,
      datos,
    })
    return { estado, detalle }
  }
  const { data: us, error } = await db.from('usuarios').select('email').eq('organizacion_id', o.organizacionId).eq('activo', true).in('rol', ROLES_AVISO_APROBACION)
  if (error) return fin('ERROR', `No se pudieron leer los destinatarios: ${error.message}`)
  // Solo quienes ven la empresa de la aprobación (la misma regla que usa el servidor para todo).
  const para: string[] = []
  for (const email of [...new Set((us ?? []).map((u) => String(u.email).toLowerCase()).filter(Boolean))].sort()) {
    const { data: ve, error: eVe } = await db.rpc('usuario_ve_empresa', { p_email: email, p_empresa: a.empresa_id })
    if (eVe) return fin('ERROR', `No se pudieron leer los destinatarios: ${eVe.message}`)
    if (ve === true) para.push(email)
  }
  if (!para.length) return fin('ERROR', 'No hay nadie activo en Tesorería que vea esa empresa para recibir el aviso')
  // Al registro va un resumen, no el HTML.
  const resumen = { para, asunto: mail.asunto, cantidad: a.lineas.length, total: a.total }
  if (!o.real) return fin('EN_SECO', `En seco: se mandaría "${mail.asunto}" a ${para.length} destinatario(s)`, resumen)
  if (!o.enviador) return fin('SIN_PROVEEDOR', `Sin proveedor de mail: no se envió "${mail.asunto}"`, resumen)
  try {
    const r = await o.enviador.enviar({ para, asunto: mail.asunto, html: mail.html })
    return fin('ENVIADO', `Enviado por ${o.enviador.nombre} a ${para.length} destinatario(s): "${mail.asunto}"`, { ...resumen, mensaje_id: r.id ?? null })
  } catch (e) {
    return fin('ERROR', `${o.enviador.nombre} no lo envió: ${e instanceof Error ? e.message : String(e)}`)
  }
}

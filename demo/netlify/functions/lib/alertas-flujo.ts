// Alertas del Flujo (VBI+ verificarAlertasFlujo, 0050). El Apps Script corre cada hora, de lunes a viernes de 9 a 19 h, y manda un mail
// al controller si falta el extracto de un día o si hay extractos atrasados. No repite el mismo mail.
// Decisión de Santi (12/2026): el mail por hora NO avisa las F (FLUJO_F); las F las avisa solo el control diario de las 8. La función SQL
// alertas_flujo las sigue devolviendo (las muestra la Consulta diaria): acá se descartan antes de comparar, mandar o registrar el aviso.
// Acá la base arma la lista (alertas_flujo) y esta función decide si hay que avisar: compara contra el último aviso guardado en
// alertas_flujo_avisos (misma fecha y mismas alertas = no se manda otra vez) y manda el mail con el mismo enviador del control diario.
// En seco por defecto (ALERTAS_FLUJO_ENVIO_REAL=true para mandar) y sin proveedor de mail no manda nada: PENDIENTE DE FIRMA (docs/07).

import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { env } from './comun'
import { hoyBuenosAires, type EnviadorMail } from './control-diario'
import { registrarProceso } from './xubio-bancos'

export const envioRealAlertas = () => env('ALERTAS_FLUJO_ENVIO_REAL', false) === 'true'

/**
 * Quién recibe las alertas. En la base real el controller (Santi) figura como ADMIN, no como CONTROLLER, así que se toman los dos roles.
 * Si ALERTAS_FLUJO_PARA (mails separados por coma o punto y coma) está definida, van solo a esos mails. Sin valor por defecto.
 * En los dos casos cada destinatario recibe solo las alertas de las empresas que ve (empresas_visibles_de), como el control diario.
 */
export const ROLES_ALERTAS = ['CONTROLLER', 'ADMIN']
export const destinatariosFijos = (): string[] =>
  [...new Set(env('ALERTAS_FLUJO_PARA', false).split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter((x) => x.includes('@')))].sort()

/** Horario hábil de Buenos Aires en que corre (el Apps Script: de 9:00 a 19:59). */
export const HORA_DESDE = 9
export const HORA_HASTA = 19

/** Tipos que el mail por hora no avisa (ni cuentan para la huella ni para alertas_flujo_avisos). */
export const TIPOS_SIN_AVISO_POR_HORA: string[] = ['FLUJO_F']

export interface AlertaFlujo {
  empresa_id: string
  unidad_id: string | null
  tipo: 'FLUJO_F' | 'SIN_EXTRACTO' | 'EXTRACTO_ATRASADO' | string
  clave: string
  fecha: string | null
  sujeto: string | null
  detalle: string | null
  importe: number | null
  gravedad: number
}

/** Hora (0 a 23) en Buenos Aires. */
export function horaBuenosAires(ahora = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', hourCycle: 'h23' }).format(ahora))
}

/** Misma fecha y mismas alertas = misma huella (el orden no importa). */
export function huellaAlertas(fecha: string, alertas: Pick<AlertaFlujo, 'clave'>[]): string {
  return createHash('sha256')
    .update(`${fecha}|${alertas.map((a) => a.clave).sort().join('|')}`)
    .digest('hex')
}

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
const ddmm = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '')

const TITULO: Record<string, string> = {
  FLUJO_F: 'Control del Flujo en F (bancos contra caja)',
  SIN_EXTRACTO: 'Falta el extracto',
  EXTRACTO_ATRASADO: 'Extractos atrasados',
}

/** Mismo contenido que el mail del Apps Script ("Flujo de caja: N alerta(s)"), agrupado por tipo y con la empresa. */
export function armarMailAlertas(fecha: string, hora: number, empresas: Record<string, string>, alertas: AlertaFlujo[]): { asunto: string; html: string } {
  const asunto = `Flujo de caja: ${alertas.length} alerta(s)`
  const partes = [`<div style="font-family:Arial,sans-serif"><p>Revisión automática del Flujo de caja (${esc(ddmm(fecha))} ${String(hora).padStart(2, '0')}:00):</p>`]
  for (const tipo of ['SIN_EXTRACTO', 'EXTRACTO_ATRASADO', ...new Set(alertas.map((a) => a.tipo))].filter((t, i, v) => v.indexOf(t) === i)) {
    const lista = alertas.filter((a) => a.tipo === tipo).sort((a, b) => String(a.fecha ?? '').localeCompare(String(b.fecha ?? '')) || String(a.sujeto ?? '').localeCompare(String(b.sujeto ?? '')))
    if (!lista.length) continue
    partes.push(`<p style="margin-bottom:2px"><b>${esc(TITULO[tipo] ?? tipo)}</b></p><ul style="margin-top:2px">`)
    for (const a of lista)
      partes.push(
        `<li>${esc(empresas[a.empresa_id] ?? a.empresa_id)} · ${esc(a.sujeto)}${a.fecha && tipo !== 'EXTRACTO_ATRASADO' ? ` ${esc(ddmm(a.fecha))}` : ''}: ${esc(a.detalle)}.</li>`,
      )
    partes.push('</ul>')
  }
  partes.push('<p style="color:#666;font-size:12px">Generado por el sistema de Tesorería (alertas_flujo). Si no cambia nada, no se vuelve a mandar el mismo aviso en el día.</p></div>')
  return { asunto, html: partes.join('\n') }
}

export interface OpcionesAlertas {
  organizacionId: string
  real: boolean
  enviador: EnviadorMail | null
  ahora?: Date
}
export interface ResultadoAlertas {
  estado: 'OK' | 'PRUEBA_OK' | 'OMITIDO' | 'ERROR'
  detalle: string
  alertas?: number
  asunto?: string
}

export async function correrAlertasFlujo(db: SupabaseClient, o: OpcionesAlertas): Promise<ResultadoAlertas> {
  const ahora = o.ahora ?? new Date()
  const fecha = hoyBuenosAires(ahora)
  const hora = horaBuenosAires(ahora)
  // Fuera de horario o día no hábil no se revisa ni se deja registro (corre cada hora: el registro sería ruido).
  if (hora < HORA_DESDE || hora > HORA_HASTA) return { estado: 'OMITIDO', detalle: `Fuera del horario (${hora}:00 en Buenos Aires)` }
  const { data: habil, error: eHab } = await db.rpc('es_dia_habil', { p_fecha: fecha })
  if (eHab) return { estado: 'ERROR', detalle: `No se pudo saber si ${fecha} es hábil: ${eHab.message}` }
  if (habil !== true) return { estado: 'OMITIDO', detalle: `${fecha} no es día hábil` }

  const fin = async (r: ResultadoAlertas, datos?: unknown): Promise<ResultadoAlertas> => {
    await registrarProceso(db, { organizacionId: o.organizacionId, proceso: 'ALERTAS_FLUJO', real: o.real, entidad: 'ALERTAS_FLUJO', entidadId: fecha, estado: r.estado, detalle: r.detalle, datos })
    return r
  }
  const { data, error } = await db.rpc('alertas_flujo', { p_organizacion: o.organizacionId })
  if (error) return fin({ estado: 'ERROR', detalle: `No se pudieron leer las alertas: ${error.message}` })
  const alertas = ((data ?? []) as AlertaFlujo[]).filter((a) => !TIPOS_SIN_AVISO_POR_HORA.includes(a.tipo)).map((a) => ({ ...a, importe: a.importe == null ? null : Number(a.importe), gravedad: Number(a.gravedad) }))

  const { data: ultimo, error: eUlt } = await db.from('alertas_flujo_avisos').select('fecha, huella').eq('organizacion_id', o.organizacionId).maybeSingle()
  if (eUlt) return fin({ estado: 'ERROR', detalle: `No se pudo leer el último aviso: ${eUlt.message}`, alertas: alertas.length })

  // Sin alertas no se manda nada. Si el último aviso tenía alertas, se borra: si vuelven a aparecer, se avisa de nuevo.
  if (!alertas.length) {
    if (o.real && ultimo && ultimo.huella !== '') await db.from('alertas_flujo_avisos').upsert({ organizacion_id: o.organizacionId, fecha, huella: '', cantidad: 0, claves: [], avisado_en: ahora.toISOString() })
    return { estado: 'OMITIDO', detalle: 'Sin alertas', alertas: 0 }
  }
  const huella = huellaAlertas(fecha, alertas)
  if (ultimo && String(ultimo.fecha) === fecha && ultimo.huella === huella) return { estado: 'OMITIDO', detalle: 'Las mismas alertas ya se avisaron hoy', alertas: alertas.length }

  const { data: emps, error: eEmp } = await db.from('empresas').select('id, nombre').eq('organizacion_id', o.organizacionId)
  if (eEmp) return fin({ estado: 'ERROR', detalle: `No se pudieron leer las empresas: ${eEmp.message}`, alertas: alertas.length })
  const nombres = Object.fromEntries((emps ?? []).map((e) => [String(e.id), String(e.nombre)]))
  const fijos = destinatariosFijos()
  let para: string[] = fijos
  if (!fijos.length) {
    const { data: us, error: eUs } = await db.from('usuarios').select('email').eq('organizacion_id', o.organizacionId).eq('activo', true).in('rol', ROLES_ALERTAS)
    if (eUs) return fin({ estado: 'ERROR', detalle: `No se pudieron leer los destinatarios: ${eUs.message}`, alertas: alertas.length })
    para = [...new Set((us ?? []).map((u) => String(u.email).toLowerCase()).filter(Boolean))].sort()
  }
  if (!para.length) return fin({ estado: 'OMITIDO', detalle: 'No hay destinatarios (Controller o Admin activos, o ALERTAS_FLUJO_PARA)', alertas: alertas.length })

  // Cada persona recibe solo las empresas que ve: un mail por cada conjunto distinto de empresas visibles.
  const grupos = new Map<string, { para: string[]; empresas: string[] }>()
  const sinEmpresas: string[] = []
  for (const email of para) {
    const { data, error } = await db.rpc('empresas_visibles_de', { p_email: email })
    if (error) return fin({ estado: 'ERROR', detalle: `No se pudo saber qué empresas ve ${email}: ${error.message}`, alertas: alertas.length })
    const visibles = (Array.isArray(data) ? (data as unknown[]).map(String) : []).filter((id) => alertas.some((a) => a.empresa_id === id)).sort()
    if (!visibles.length) {
      sinEmpresas.push(email)
      continue
    }
    const clave = visibles.join('|')
    const g = grupos.get(clave) ?? { para: [], empresas: visibles }
    g.para.push(email)
    grupos.set(clave, g)
  }
  const mails = [...grupos.values()].map((g) => ({ para: g.para, empresas: g.empresas, ...armarMailAlertas(fecha, hora, nombres, alertas.filter((a) => g.empresas.includes(a.empresa_id))) }))
  const destinatarios = mails.flatMap((m) => m.para).sort()
  const resumen = { alertas: alertas.length, asunto: [...mails].sort((x, y) => y.empresas.length - x.empresas.length)[0]?.asunto ?? armarMailAlertas(fecha, hora, nombres, alertas).asunto }
  if (!mails.length) return fin({ estado: 'OMITIDO', detalle: 'Ningún destinatario ve las empresas de las alertas', ...resumen }, { sin_empresas: sinEmpresas })
  const nota = sinEmpresas.length ? ` · ${sinEmpresas.length} sin esas empresas no recibe(n)` : ''

  if (!o.real) return fin({ estado: 'PRUEBA_OK', detalle: `En seco: se mandaría "${resumen.asunto}" a ${destinatarios.length} destinatario(s) en ${mails.length} mail(s)${nota}`, ...resumen }, { para: destinatarios, claves: alertas.map((a) => a.clave), mails: mails.map((m) => ({ para: m.para, empresas: m.empresas, asunto: m.asunto, html: m.html })) })
  if (!o.enviador) return fin({ estado: 'OMITIDO', detalle: 'Sin proveedor de mail (decisión PENDIENTE DE FIRMA): no se envió', ...resumen }, { para: destinatarios })
  const enviados: { para: string[]; mensaje_id: string | null }[] = []
  const fallidos: string[] = []
  for (const m of mails) {
    try {
      const r = await o.enviador.enviar({ para: m.para, asunto: m.asunto, html: m.html })
      enviados.push({ para: m.para, mensaje_id: r.id ?? null })
    } catch (e) {
      fallidos.push(`${m.para.join(', ')}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  // Recién con todos los mails enviados se anota el aviso: si alguno falla, la próxima hora reintenta.
  if (fallidos.length) return fin({ estado: 'ERROR', detalle: `${o.enviador.nombre} no envió ${fallidos.length} de ${mails.length} mail(s): ${fallidos.join(' | ')}`, ...resumen }, { enviados, fallidos })
  const { error: eGuardar } = await db.from('alertas_flujo_avisos').upsert({ organizacion_id: o.organizacionId, fecha, huella, cantidad: alertas.length, claves: alertas.map((a) => a.clave).sort(), avisado_en: ahora.toISOString() })
  const aviso = eGuardar ? ` (ojo: no se pudo anotar el aviso, puede repetirse: ${eGuardar.message})` : ''
  return fin({ estado: 'OK', detalle: `Enviado por ${o.enviador.nombre} a ${destinatarios.length} destinatario(s) en ${mails.length} mail(s)${nota}${aviso}`, ...resumen }, { enviados })
}

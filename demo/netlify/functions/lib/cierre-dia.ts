// Cierre del día (VBI+ cierreDelDia, 0044). Cada día hábil a las 7 de Buenos Aires: la base arma el cierre (cierre_del_dia),
// lo guarda en cierres_dia y esta función manda el resumen al Controller: facturas no pagadas que pasan a hoy, por empresa,
// y proyecciones de la última semana sin factura ni pago.
// Mismo esquema que el control diario: en seco por defecto (CIERRE_DIA_ENVIO_REAL=true para mandar) y sin proveedor de
// mail no se manda nada (PENDIENTE DE FIRMA, docs/07).

import type { SupabaseClient } from '@supabase/supabase-js'
import { env } from './comun'
import { hoyBuenosAires, type EnviadorMail } from './control-diario'
import { registrarProceso } from './xubio-bancos'

export const envioRealCierre = () => env('CIERRE_DIA_ENVIO_REAL', false) === 'true'

/** Como en el Apps Script (CIERRE_MAIL_): el mail va al Controller. */
export const ROLES_CIERRE = ['CONTROLLER']

export interface FacturaCierre {
  factura_id: string
  proveedor: string | null
  comprobante: string | null
  fecha_original: string | null
  saldo: number
}
export interface ProyeccionCierre {
  proyeccion_id: string
  fila: string | null
  concepto: string | null
  fecha: string
  importe: number
}
export interface EmpresaCierre {
  empresa_id: string
  empresa: string
  facturas: number
  importe: number
  detalle: FacturaCierre[]
  proyecciones: ProyeccionCierre[]
}
export interface Cierre {
  fecha: string
  pasan_a?: string
  simulado: boolean
  saltado?: string
  empresas: EmpresaCierre[]
}

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
const pesos = (n: number | null | undefined) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(Number(n ?? 0))
const ddmm = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '')

/** Mismo contenido que el mail del Apps Script: tabla por empresa, proyecciones de la semana (hasta 30) y la aclaración final. */
export function armarMailCierre(c: Cierre): { asunto: string; html: string; facturas: number; proyecciones: number } {
  const facturas = c.empresas.reduce((a, e) => a + Number(e.facturas), 0)
  const proys = c.empresas.flatMap((e) => e.proyecciones.map((p) => ({ ...p, empresa: e.empresa })))
  const pasan = c.pasan_a ?? c.fecha
  const asunto = `Cierre del día ${ddmm(c.fecha)} · ${facturas} factura(s) pasan a ${pasan === c.fecha ? 'hoy' : ddmm(pasan)}`
  const td = 'style="border:1px solid #ccc;padding:4px 8px;font-size:13px"'
  const filas = c.empresas
    .filter((e) => Number(e.facturas) > 0)
    .map((e) => `<tr><td ${td}>${esc(e.empresa)}</td><td ${td} align="right">${e.facturas}</td><td ${td} align="right">${esc(pesos(e.importe))}</td></tr>`)
  const total = c.empresas.reduce((a, e) => a + Number(e.importe), 0)
  const partes = [
    `<div style="font-family:Arial,sans-serif"><p>Cierre del día del <b>${esc(ddmm(c.fecha))}</b>${c.simulado ? ' (SIMULACIÓN: no se guardó nada)' : ''}.</p>`,
    `<p><b>Facturas no pagadas que pasan al ${esc(ddmm(pasan))}:</b> ${facturas}</p>`,
  ]
  if (filas.length)
    partes.push(
      `<table style="border-collapse:collapse"><tr><th ${td}>Empresa</th><th ${td}>Facturas</th><th ${td}>Importe</th></tr>${filas.join('')}` +
        `<tr><td ${td}><b>Total</b></td><td ${td} align="right"><b>${facturas}</b></td><td ${td} align="right"><b>${esc(pesos(total))}</b></td></tr></table>`,
    )
  partes.push(
    `<p><b>Proyecciones vencidas de la última semana sin factura ni pago:</b> ${proys.length ? `${proys.length} (el Flujo las muestra hoy: revisá si se pagaron o reprogramalas)` : 'ninguna'}</p>`,
  )
  if (proys.length)
    partes.push(
      '<ul>' +
        proys
          .slice(0, 30)
          .map((p) => `<li>${esc(p.empresa)} · ${esc(p.fila ?? '')} · ${esc(p.concepto ?? '')} · ${esc(ddmm(p.fecha))} · ${esc(pesos(p.importe))}</li>`)
          .join('') +
        '</ul>',
    )
  partes.push('<p>El vencimiento de cada factura no se modifica; solo la fecha en que se proyecta el pago.</p></div>')
  return { asunto, html: partes.join('\n'), facturas, proyecciones: proys.length }
}

export interface OpcionesCierre {
  organizacionId: string
  real: boolean
  enviador: EnviadorMail | null
  simular?: boolean
  ahora?: Date
}
export interface ResultadoCierre {
  estado: 'OK' | 'PRUEBA_OK' | 'OMITIDO' | 'ERROR'
  detalle: string
  facturas?: number
  proyecciones?: number
  asunto?: string
}

export async function correrCierreDelDia(db: SupabaseClient, o: OpcionesCierre): Promise<ResultadoCierre> {
  const fecha = hoyBuenosAires(o.ahora)
  const fin = async (r: ResultadoCierre, datos?: unknown): Promise<ResultadoCierre> => {
    await registrarProceso(db, { organizacionId: o.organizacionId, proceso: 'CIERRE_DIA', real: o.real, entidad: 'CIERRE_DIA', entidadId: fecha, estado: r.estado, detalle: r.detalle, datos })
    return r
  }
  const { data, error } = await db.rpc('cierre_del_dia', { p_organizacion: o.organizacionId, p_simular: o.simular === true })
  if (error) return fin({ estado: 'ERROR', detalle: `No se pudo armar el cierre: ${error.message}` })
  const c = data as Cierre
  if (c.saltado) return fin({ estado: 'OMITIDO', detalle: `${fecha}: ${c.saltado}` })
  const mail = armarMailCierre(c)
  const resumen = { facturas: mail.facturas, proyecciones: mail.proyecciones, asunto: mail.asunto }
  // Como el Apps Script: si no hay nada que avisar, no se manda mail.
  if (!mail.facturas && !mail.proyecciones) return fin({ estado: 'OMITIDO', detalle: 'Sin facturas vencidas ni proyecciones de la semana', ...resumen })

  const { data: us, error: eUs } = await db.from('usuarios').select('email').eq('organizacion_id', o.organizacionId).eq('activo', true).in('rol', ROLES_CIERRE)
  if (eUs) return fin({ estado: 'ERROR', detalle: `No se pudieron leer los destinatarios: ${eUs.message}`, ...resumen })
  const para = [...new Set((us ?? []).map((u) => String(u.email).toLowerCase()).filter(Boolean))].sort()
  if (!para.length) return fin({ estado: 'OMITIDO', detalle: 'No hay un Controller activo para recibir el cierre', ...resumen })

  if (!o.real || o.simular) return fin({ estado: 'PRUEBA_OK', detalle: `En seco: se mandaría "${mail.asunto}" a ${para.length} destinatario(s)`, ...resumen }, { para, html: mail.html })
  if (!o.enviador) return fin({ estado: 'OMITIDO', detalle: 'Sin proveedor de mail (decisión PENDIENTE DE FIRMA): no se envió', ...resumen }, { para })
  try {
    const r = await o.enviador.enviar({ para, asunto: mail.asunto, html: mail.html })
    return fin({ estado: 'OK', detalle: `Enviado por ${o.enviador.nombre} a ${para.length} destinatario(s)`, ...resumen }, { para, mensaje_id: r.id ?? null })
  } catch (e) {
    return fin({ estado: 'ERROR', detalle: `${o.enviador.nombre} no lo envió: ${e instanceof Error ? e.message : String(e)}`, ...resumen })
  }
}

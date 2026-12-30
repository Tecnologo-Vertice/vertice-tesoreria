// Lado base de datos del cartero de Google: arma el "almacén" que usa lib/cartero-google.ts y corre una pasada completa
// (con llave de apagado, modo ensayo, bloqueo y registro en procesos_log). Lo usan cartero-gmail.mts y cartero-drive.mts.

import type { SupabaseClient } from '@supabase/supabase-js'
import { organizacionProveedora } from './comun'
import { ingresarAdjunto } from './entrada'
import { conBloqueo } from './xubio-ida-vuelta'
import { correrCarteroDrive, correrCarteroGmail, leerConfigCartero, MAX_INTENTOS, type Almacen, type ResultadoCartero } from './cartero-google'

export function almacenDeBase(db: SupabaseClient, organizacion: string): Almacen {
  return {
    async vistos(origen, claves) {
      if (!claves.length) return new Set()
      const { data, error } = await db.from('cartero_google_vistos').select('clave').eq('organizacion_id', organizacion).eq('origen', origen).in('clave', claves).in('estado', ['LISTO', 'ABANDONADO'])
      if (error) throw new Error(`No se pudo leer lo ya visto: ${error.message}`)
      return new Set((data ?? []).map((d) => String(d.clave)))
    },
    async documentos(ids) {
      if (!ids.length) return []
      const { data, error } = await db.from('documentos').select('gmail_message_id, nombre_archivo').eq('organizacion_id', organizacion).in('gmail_message_id', ids)
      if (error) throw new Error(`No se pudo leer los documentos: ${error.message}`)
      return (data ?? []).map((d) => ({ id: String(d.gmail_message_id), nombre: String(d.nombre_archivo) }))
    },
    async marcar(origen, clave, estado, motivo) {
      let intentos = 0
      if (estado === 'FALLO') {
        const { data } = await db.from('cartero_google_vistos').select('intentos').eq('organizacion_id', organizacion).eq('origen', origen).eq('clave', clave).maybeSingle()
        intentos = Number(data?.intentos ?? 0) + 1
      }
      const final = estado === 'FALLO' && intentos >= MAX_INTENTOS ? 'ABANDONADO' : estado
      const { error } = await db.from('cartero_google_vistos').upsert({ organizacion_id: organizacion, origen, clave, estado: final, intentos, motivo, actualizado_en: new Date().toISOString() }, { onConflict: 'organizacion_id,origen,clave' })
      if (error) throw new Error(`No se pudo anotar lo visto: ${error.message}`)
    },
    async ingresar(a) {
      const r = await ingresarAdjunto(db, organizacion, a, 'Cartero Google')
      return { nuevo: r.nuevo }
    },
  }
}

/** Una corrida de un cartero. Devuelve null si la llave está apagada (no se llama a Google). */
export async function pasadaCartero(db: SupabaseClient, que: 'GMAIL' | 'DRIVE', presupuestoMs: number): Promise<ResultadoCartero | null> {
  const cfg = leerConfigCartero(process.env)
  if (!cfg.activo) return null
  if (!cfg.credenciales) return { estado: 'ERROR', resumen: `Cartero ${que}: faltan GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET o GOOGLE_REFRESH_TOKEN`, datos: {} }
  if (que === 'DRIVE' && !cfg.carpetaDrive && !cfg.carpetaDriveTodo) return { estado: 'OMITIDO', resumen: 'Cartero Drive: faltan CARTERO_DRIVE_CARPETA_ID y CARTERO_DRIVE_CARPETA_TODO_ID, no hace nada', datos: {} }
  const organizacion = await organizacionProveedora()
  const credenciales = cfg.credenciales
  const r = await conBloqueo(db, `CARTERO_${que}:${organizacion}`, async () => {
    const base = { fetch: (u: string, i?: RequestInit) => fetch(u, i), credenciales, almacen: almacenDeBase(db, organizacion), ensayo: cfg.ensayo, presupuestoMs }
    const res = que === 'GMAIL' ? await correrCarteroGmail({ ...base, etiqueta: cfg.etiqueta, dias: cfg.dias, excluirEtiqueta: cfg.excluirEtiqueta }) : await correrCarteroDrive({ ...base, carpetaId: cfg.carpetaDrive, carpetaTodoId: cfg.carpetaDriveTodo })
    // Una pasada sin novedades no ensucia el registro: solo se anota si hizo algo, falló o fue ensayo.
    const hizoAlgo = res.estado !== 'OK' || Number(res.datos.enviados ?? 0) > 0 || Number(res.datos.fallas ?? 0) > 0 || Number(res.datos.masDe4MB ?? 0) > 0 || Number(res.datos.mailsSinAdjuntos ?? 0) > 0
    if (hizoAlgo) {
      const { error } = await db.from('procesos_log').insert({
        organizacion_id: organizacion,
        proceso: que === 'GMAIL' ? 'CARTERO_GMAIL' : 'CARTERO_DRIVE',
        modo: cfg.ensayo ? 'PRUEBA' : 'REAL',
        estado: res.estado,
        detalle: res.resumen.slice(0, 500),
        datos: res.datos,
      })
      if (error) console.error(`Cartero ${que}: no se pudo anotar en procesos_log:`, error.message)
    }
    return res
  })
  return r ?? { estado: 'OMITIDO', resumen: `Cartero ${que}: hay otra corrida en curso`, datos: {} }
}

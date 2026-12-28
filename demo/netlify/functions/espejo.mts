// POST /api/espejo   header: x-ingesta-token
// La llama gas/PuenteHojas.gs cada 10 minutos con las filas de la hoja real "Facturas automatizadas"
// (solo lectura). Traduce las filas (lib/espejo.ts) y las copia a la base (espejar_* en SQL).
//   { tipo: 'facturas', hoja: 'Facturas' | 'Facturas_Aprobadas', filas: [{ _fila, ...columnas }] }
//   { tipo: 'pagos', hoja: 'Pagos', filas: [...] }
//   { tipo: 'catalogos', catalogos: { cuentas, origen, porEmpresa, emails, productos } }
// Las pestañas grandes llegan en lotes; el primero de cada corrida trae el header x-espejo-lote: 1.

import type { Config } from '@netlify/functions'
import { exigirTokenIntegracion, json, leerJson, manejar, supabaseAdmin, ErrorHttp } from './lib/comun'
import { catalogosDesdeHoja, facturaDesdeFila, pagoDesdeFila, type CatalogosHoja, type FilaHoja, type HojaFacturas } from './lib/espejo'
import type { EmpresaRef } from './lib/factura'

interface Body {
  tipo: 'facturas' | 'pagos' | 'catalogos'
  hoja?: string
  filas?: FilaHoja[]
  catalogos?: CatalogosHoja
}

interface Conteo {
  nuevas: number
  actualizadas: number
  sin_cambios: number
  omitidas: { fila?: unknown; id?: unknown; motivo: string }[]
}

export default manejar(async (req) => {
  // De qué organización es la hoja: la del token (INGESTA_TOKEN es la de Vértice, ver exigirTokenIntegracion).
  const { organizacion } = await exigirTokenIntegracion(req, 'COPIA_HOJA')
  const b = await leerJson<Body>(req)
  const db = supabaseAdmin()
  // Las empresas de esa organización, con sus alias: contra ellas (y ninguna más) se reconoce el RECEPTOR de cada fila.
  const { data: lista, error: errorEmpresas } = await db.from('empresas').select('id, nombre, cuit, erp, alias, alias_emisor, alias_orden').eq('organizacion_id', organizacion)
  if (errorEmpresas) throw new ErrorHttp(500, errorEmpresas.message)
  const empresas = (lista ?? []) as EmpresaRef[]

  if (b.tipo === 'catalogos') {
    const c = catalogosDesdeHoja(b.catalogos ?? {}, empresas)
    const { data, error } = await db.rpc('espejar_catalogos', { p: c, p_organizacion: organizacion })
    if (error) throw falloDeLaCopia(error)
    await anotar(db, organizacion, 'Catalogos', { filas: Object.values(data as Record<string, number>).reduce((a, n) => a + n, 0), nuevas: 0, actualizadas: 0, sin_cambios: 0, omitidas: c.omitidas.map((m) => ({ motivo: m })) })
    return json({ ok: true, ...(data as object), omitidas: c.omitidas })
  }

  const filas = b.filas ?? []
  if (filas.length > 500) throw new ErrorHttp(413, 'Mandar de a 500 filas como máximo')
  const omitidasLocal: Conteo['omitidas'] = []
  const traducidas: Record<string, unknown>[] = []

  if (b.tipo === 'facturas') {
    if (b.hoja !== 'Facturas' && b.hoja !== 'Facturas_Aprobadas') throw new ErrorHttp(400, 'hoja tiene que ser Facturas o Facturas_Aprobadas')
    for (const f of filas) {
      const r = facturaDesdeFila(f, b.hoja as HojaFacturas, Number(f._fila) || 0, empresas)
      if (r.ok) traducidas.push(r.dato)
      else omitidasLocal.push({ fila: f._fila, motivo: r.motivo })
    }
  } else if (b.tipo === 'pagos') {
    const anulados: Record<string, unknown>[] = []
    for (const f of filas) {
      const r = pagoDesdeFila(f, Number(f._fila) || 0, empresas)
      if (!r.ok) omitidasLocal.push({ fila: f._fila, motivo: r.motivo })
      else if (r.anulado) anulados.push(r.dato)
      else traducidas.push(r.dato)
    }
    // Anulados en la hoja: solo se mandan los que ya estaban copiados y siguen vivos acá, para anularlos.
    // Los que nunca se copiaron se siguen salteando.
    if (anulados.length) {
      const aAnular = new Set<string>()
      const ids = anulados.map((a) => String(a.hoja_id))
      // De a 100: una lista larga de ids no entra en la dirección del pedido.
      for (let i = 0; i < ids.length; i += 100) {
        const { data: vivos, error: errVivos } = await db.from('pagos').select('hoja_id').in('hoja_id', ids.slice(i, i + 100)).in('empresa_id', empresas.map((e) => e.id)).eq('gestion', 'HOJA').neq('estado', 'ANULADO')
        if (errVivos) throw new ErrorHttp(422, errVivos.message)
        for (const v of vivos ?? []) aAnular.add(String((v as { hoja_id: unknown }).hoja_id))
      }
      for (const a of anulados) {
        if (aAnular.has(String(a.hoja_id))) traducidas.push(a)
        else omitidasLocal.push({ fila: a.sheets_fila_origen, motivo: 'Pago anulado' })
      }
    }
  } else {
    throw new ErrorHttp(400, 'tipo tiene que ser facturas, pagos o catalogos')
  }

  const { data, error } = await db.rpc(b.tipo === 'facturas' ? 'espejar_facturas' : 'espejar_pagos', { p_filas: traducidas, p_organizacion: organizacion })
  if (error) throw falloDeLaCopia(error)
  const r = data as Conteo
  const conteo: Conteo = { ...r, omitidas: [...omitidasLocal, ...r.omitidas] }
  // Pagos nuevos o cambiados: vincularlos con sus débitos del banco una vez por empresa, al final del lote (0033).
  // Si falla, la copia ya quedó guardada: solo se avisa.
  if (b.tipo === 'pagos' && r.nuevas + r.actualizadas > 0) {
    for (const empresa of new Set(traducidas.map((t) => String((t as { empresa_id?: unknown }).empresa_id ?? '')).filter(Boolean))) {
      const { error: e2 } = await db.rpc('conciliar_movimientos', { p_empresa: empresa })
      if (e2 && e2.code !== 'PGRST202') console.error('Espejo: no se pudo conciliar', empresa, e2.message)
    }
  }
  await anotar(db, organizacion, b.hoja ?? b.tipo, { filas: filas.length, ...conteo }, req.headers.get('x-espejo-lote') === '1')
  return json({ ok: true, recibidas: filas.length, ...conteo })
})

/**
 * Fin de la convivencia con la hoja (0067): la base rechaza la copia con el código VH409. Se contesta 409 con un mensaje claro, para que quien
 * dejó el puente prendido lo vea; no se pisó nada. Cualquier otro error de la copia sigue siendo 422.
 */
function falloDeLaCopia(error: { code?: string; message: string }): ErrorHttp {
  if (error.code === 'VH409') return new ErrorHttp(409, 'La app ya tomó el control: la copia de la hoja ya no se acepta. Apagá el puente del Apps Script (no se copió nada).')
  return new ErrorHttp(422, error.message)
}

/** Acumula el resultado del lote en espejo_estado. El primer lote de cada corrida (x-espejo-lote: 1) reinicia los contadores. */
async function anotar(db: ReturnType<typeof supabaseAdmin>, organizacion: string, hoja: string, c: Conteo & { filas: number }, primero = true) {
  const { data: previo } = primero ? { data: null } : await db.from('espejo_estado').select('*').eq('organizacion_id', organizacion).eq('hoja', hoja).maybeSingle()
  const suma = (k: 'filas' | 'nuevas' | 'actualizadas' | 'sin_cambios') => (previo ? Number(previo[k]) || 0 : 0) + c[k]
  const detalle = [...((previo?.detalle as unknown[]) ?? []), ...c.omitidas].slice(0, 200)
  await db.from('espejo_estado').upsert({
    organizacion_id: organizacion,
    hoja,
    ultima_en: new Date().toISOString(),
    filas: suma('filas'),
    nuevas: suma('nuevas'),
    actualizadas: suma('actualizadas'),
    sin_cambios: suma('sin_cambios'),
    omitidas: detalle.length,
    detalle,
  })
}

export const config: Config = { path: '/api/espejo' }

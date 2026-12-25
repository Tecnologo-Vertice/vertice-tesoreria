// Extracto "Excel" que en realidad es una página web (<table>): varios bancos bajan así el .xls. Se lee la tabla como si fuera
// una hoja. Portado de cbLeerHtmlTabla_ / cbDesescapar_ del Apps Script (ConciliacionBancaria.js).

import type { FilaPlanilla } from './tipos'

const ENTIDADES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ' }

/** Saca las etiquetas y las entidades de una celda; espacios simples. */
export function desescapar(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(+d))
    .replace(/&([A-Za-z]+);/g, (m, n: string) => ENTIDADES[n] ?? m)
    .replace(/\s+/g, ' ')
    .trim()
}

const MAX_FILAS = 20000
const MAX_CELDAS = 200

function celdasDe(tr: string, bajo: string): string[] {
  const celdas: string[] = []
  let i = 0
  while (celdas.length < MAX_CELDAS) {
    const td = bajo.indexOf('<td', i)
    const th = bajo.indexOf('<th', i)
    const ini = td < 0 ? th : th < 0 ? td : Math.min(td, th)
    if (ini < 0) break
    const abre = bajo.indexOf('>', ini)
    if (abre < 0) break
    const cierre = bajo.slice(ini, ini + 3) === '<td' ? '</td>' : '</th>'
    const fin = bajo.indexOf(cierre, abre)
    if (fin < 0) break
    celdas.push(desescapar(tr.slice(abre + 1, fin)))
    i = fin + 5
  }
  return celdas
}

/** Filas de las tablas del HTML (todas las <tr> con <td> o <th>). */
export function leerTablaHtml(html: string): FilaPlanilla[] {
  // Se recorre con indexOf (no con expresiones perezosas): un archivo con miles de <tr sin cerrar no puede colgar la lectura.
  const filas: FilaPlanilla[] = []
  const bajo = html.toLowerCase()
  let i = 0
  while (filas.length < MAX_FILAS) {
    const ini = bajo.indexOf('<tr', i)
    if (ini < 0) break
    const fin = bajo.indexOf('</tr>', ini)
    if (fin < 0) break
    const celdas = celdasDe(html.slice(ini, fin), bajo.slice(ini, fin))
    if (celdas.length) filas.push(celdas)
    i = fin + 5
  }
  return filas
}

/** ¿El texto parece una página con tabla? */
export const esHtml = (inicio: string) => {
  const t = inicio.trimStart().toLowerCase()
  return t.startsWith('<html') || t.startsWith('<!doctype html') || t.startsWith('<table') || (t.startsWith('<?xml') && /<table/i.test(inicio))
}

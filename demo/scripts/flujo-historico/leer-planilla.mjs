// Lee las pestañas de unidad de la planilla del Flujo (un .xlsx ya descomprimido en una carpeta) y deja un JSON por pestaña.
// Solo lectura de la carpeta de entrada. Los JSON de salida tienen datos reales: la carpeta de salida va FUERA del repositorio.
//
// Uso: node scripts/flujo-historico/leer-planilla.mjs <carpeta del xlsx descomprimido> <carpeta de salida> [pestaña...]
// Sin pestañas: todas las que tienen la columna "Concepto" y el renglón "VARIACIÓN DE CAJA".
//
// Cada JSON: { tab, fechas[], filas: [{ r, cuenta, concepto, vals: { fecha: importe }, suma?: { terminos: [{ r, s }], rango } }] }
// "suma" está en los renglones que la planilla calcula sumando o restando otros renglones de la misma columna (subtotales,
// secciones, VARIACIÓN DE CAJA): de ahí armar-carga.mjs saca qué se carga y con qué signo. Es la fórmula más repetida del
// renglón; los días en que la planilla suma otra cosa quedan en "otras": { fecha: suma }.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const colN = (letras) => { let n = 0; for (const ch of letras) n = n * 26 + ch.charCodeAt(0) - 64; return n }
const letrasDe = (n) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s }
const des = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** Corre las referencias de una fórmula compartida (las que no tienen $) las columnas y filas pedidas. */
export const correrFormula = (f, dc, dr) =>
  f.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(!])/g, (_, ac, c, ar, r) => `${ac}${ac ? c : letrasDe(colN(c) + dc)}${ar}${ar ? r : Number(r) + dr}`)

/**
 * Si la fórmula solo suma y resta celdas de la columna `col` de la misma pestaña (con paréntesis, SUM y rangos), devuelve
 * { terminos: [{ r, s }], rango: usa SUM o varios términos }. Cualquier otra cosa (números, otras pestañas, productos,
 * condiciones, otras columnas) devuelve null: ese renglón es un dato, no un subtotal.
 */
export function leerSuma(formula, col) {
  const t = String(formula).replace(/\s+/g, '').toUpperCase().match(/SUM\(|\$?[A-Z]{1,3}\$?\d+|[()+\-:,]|./g) ?? []
  let i = 0, conSum = false
  const REF = /^\$?([A-Z]{1,3})\$?(\d+)$/
  const mirar = () => t[i]
  const ref = () => { const m = REF.exec(t[i] ?? ''); if (!m || m[1] !== col) return null; i++; return Number(m[2]) }
  const expr = () => {
    let r = termino()
    while (r && (mirar() === '+' || mirar() === '-')) {
      const s = t[i++] === '+' ? 1 : -1
      const b = termino()
      r = b && r.concat(b.map((x) => ({ r: x.r, s: x.s * s })))
    }
    return r
  }
  const termino = () => {
    if (mirar() === '+') { i++; return termino() }
    if (mirar() === '-') { i++; const x = termino(); return x && x.map((y) => ({ r: y.r, s: -y.s })) }
    if (mirar() === '(') { i++; const x = expr(); if (t[i++] !== ')') return null; return x }
    if (mirar() === 'SUM(') {
      i++; conSum = true
      let todos = []
      for (;;) {
        if (t[i + 1] === ':') {
          const a = ref(); i++; const b = ref()
          if (a === null || b === null || b < a) return null
          for (let r = a; r <= b; r++) todos.push({ r, s: 1 })
        } else { const x = expr(); if (!x) return null; todos = todos.concat(x) }
        const sig = t[i++]
        if (sig === ')') return todos
        if (sig !== ',') return null
      }
    }
    const r = ref()
    return r === null ? null : [{ r, s: 1 }]
  }
  const terminos = expr()
  if (!terminos || i !== t.length) return null
  return { terminos, rango: conSum || terminos.length > 1 }
}

/** Devuelve { nombres, hoja(nombre) } a partir de la carpeta del .xlsx descomprimido. */
export function abrirLibro(carpeta) {
  const leer = (p) => readFileSync(join(carpeta, 'xl', p), 'utf8')
  const ss = [...leer('sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => des([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')))
  const wb = leer('workbook.xml'), rels = leer('_rels/workbook.xml.rels')
  const rutas = Object.fromEntries([...wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)].map((m) =>
    [des(m[1]), (rels.match(new RegExp(`Id="${m[2]}"[^>]*Target="([^"]+)"`)) || rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${m[2]}"`)))[1]]))
  return { nombres: Object.keys(rutas), hoja: (nombre) => leerHoja(nombre, leer(rutas[nombre]), ss) }
}

const aFecha = (serial) => new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000).toISOString().slice(0, 10)

/** Lee una pestaña. Devuelve null si no tiene el encabezado "Concepto". */
export function leerHoja(nombre, xml, ss) {
  const filas = new Map(), compartidas = new Map()
  for (const fr of xml.matchAll(/<row [^>]*r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(fr[1]); if (r > 400) break
    const celdas = new Map()
    for (const c of (fr[2] ?? '').matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const col = colN(c[1]), dentro = c[3] ?? ''
      const t = (c[2].match(/ t="([^"]+)"/) || [])[1]
      const v = (dentro.match(/<v>([\s\S]*?)<\/v>/) || [])[1]
      const is = (dentro.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/) || [])[1]
      let val
      if (t === 's') val = ss[Number(v)]
      else if (t === 'str' || t === 'inlineStr') val = des(v ?? is ?? '')
      else if (t === 'e') val = '#ERROR'
      else if (v !== undefined) val = Number(v)
      let formula
      const f = dentro.match(/<f([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/)
      if (f) {
        const si = (f[1].match(/ si="(\d+)"/) || [])[1]
        if (f[2]) { formula = des(f[2]); if (si !== undefined) compartidas.set(si, { formula, col, r }) }
        else if (compartidas.has(si)) { const m = compartidas.get(si); formula = correrFormula(m.formula, col - m.col, r - m.r) }
      }
      celdas.set(col, { val: val === '' ? undefined : val, formula })
    }
    filas.set(r, celdas)
  }
  // Encabezado: la fila con "Cuenta" y "Concepto"
  let enc = 0, cCuenta = 0, cConcepto = 0
  for (const [r, cs] of filas) {
    for (const [c, x] of cs) { if (x.val === 'Concepto') { enc = r; cConcepto = c } if (x.val === 'Cuenta') cCuenta = c }
    if (enc) break
  }
  if (!enc) return null
  const fechas = []
  for (const [c, x] of [...filas.get(enc)].sort((a, b) => a[0] - b[0])) {
    if (c <= cConcepto) continue
    if (typeof x.val === 'number' && x.val > 40000 && x.val < 60000) fechas.push({ c, fecha: aFecha(x.val) })
    else if (typeof x.val === 'string' && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(x.val)) { const [d, m, a] = x.val.split('/'); fechas.push({ c, fecha: `${a}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` }) }
  }
  const out = []
  for (const [r, cs] of filas) {
    if (r <= enc) continue
    const concepto = cs.get(cConcepto)?.val, cuenta = cs.get(cCuenta)?.val
    if (concepto === undefined && cuenta === undefined) continue
    const vals = {}, sumas = new Map(), porFecha = {}
    let conAlgo = 0
    for (const f of fechas) {
      const x = cs.get(f.c)
      if (!x || (x.val === undefined && !x.formula)) continue
      conAlgo++
      if (typeof x.val === 'number' && Math.abs(x.val) >= 0.005) vals[f.fecha] = Math.round(x.val * 100) / 100
      const s = x.formula ? leerSuma(x.formula, letrasDe(f.c)) : null
      if (s && !s.terminos.some((y) => y.r === r)) {
        const k = JSON.stringify(s)
        porFecha[f.fecha] = k
        sumas.set(k, (sumas.get(k) ?? 0) + 1)
      }
    }
    // Es un subtotal si la misma suma está en al menos la mitad de los días que tienen algo.
    const [mejor] = [...sumas].sort((a, b) => b[1] - a[1])
    const esSuma = mejor && mejor[1] * 2 >= conAlgo
    const otras = esSuma ? Object.fromEntries(Object.entries(porFecha).filter(([, k]) => k !== mejor[0]).map(([d, k]) => [d, JSON.parse(k)])) : {}
    out.push({
      r, cuenta: cuenta === undefined ? '' : String(cuenta).trim(), concepto: concepto === undefined ? '' : String(concepto).trim(), vals,
      ...(esSuma ? { suma: JSON.parse(mejor[0]) } : {}),
      ...(Object.keys(otras).length ? { otras } : {}),
    })
  }
  return { tab: nombre, fechas: fechas.map((f) => f.fecha), filas: out }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [entrada, salida, ...pedidas] = process.argv.slice(2)
  if (!entrada || !salida) {
    console.error('Uso: node leer-planilla.mjs <carpeta del xlsx descomprimido> <carpeta de salida> [pestaña...]')
    process.exit(1)
  }
  const libro = abrirLibro(entrada)
  mkdirSync(salida, { recursive: true })
  for (const t of pedidas.length ? pedidas : libro.nombres) {
    const h = libro.hoja(t)
    if (!h || (!pedidas.length && !h.filas.some((f) => /^VARIACI[OÓ]N DE CAJA/i.test(f.concepto)))) continue
    writeFileSync(join(salida, `${t.replace(/\W+/g, '_')}.json`), JSON.stringify(h))
    console.log(t.padEnd(20), 'renglones', String(h.filas.length).padStart(4), '· días', h.fechas.length, h.fechas[0], '→', h.fechas.at(-1))
  }
}

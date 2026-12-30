// Arma la carga del historial del Flujo de una unidad (para cargar_flujo_historico, 0068). Función pura: no lee ni escribe nada.
//
// QUÉ SE CARGA Y CON QUÉ SIGNO sale de las fórmulas de la propia pestaña. Se parte de "VARIACIÓN DE CAJA" y se baja por lo que
// suma y resta cada renglón hasta llegar a los renglones con datos: el signo de cada uno es el producto de los signos del camino.
// Así, lo que la planilla tiene en positivo dentro de una sección que resta (costos, gastos, impuestos, CAPEX, devolución de
// deuda) sale negativo; lo que suma (ingresos operativos y financieros, toma de deuda) queda como está. En "9. SOCIOS" y
// "10. INTERCOMPANY" no hay una regla de la sección: cada pestaña resta unos renglones y suma otros, y se respeta eso.
// Se mira día por día: si en una columna la planilla suma un renglón y en otra no, se carga solo donde lo suma.
//
// No se cargan: títulos, subtotales (se cargan sus renglones), "FLUJO DE CAJA…", "VARIACIÓN DE CAJA" y todo lo que está debajo
// (cajas, saldos de bancos, conciliación), ni los renglones que la planilla no suma en la variación de caja.

const SECCIONES = {
  1: 'INGRESOS_OPERATIVOS', 2: 'COSTOS', 3: 'GASTOS_OPERATIVOS', 4: 'IMPUESTOS', 5: 'CAPEX', 6: 'INGRESOS_FINANCIEROS',
  7: 'TOMA_DEUDA', 8: 'DEVOLUCION_DEUDA', 9: 'SOCIOS', 10: 'INTERCOMPANY',
}

export const normalizar = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
const redondo = (n) => Math.round(n * 100) / 100

/**
 * @param hoja    Una pestaña como la deja leer-planilla.mjs.
 * @param filasApp Las flujo_filas de la unidad: [{ id, etiqueta, tipo, seccion }], en el orden de la grilla.
 * @param opciones { hasta: 'aaaa-mm-dd' (obligatorio), desde?, equivalencias?: { "texto del renglón de la planilla": "etiqueta de la app" } }
 */
export function armarCarga(hoja, filasApp, { hasta, desde = '', equivalencias = {} } = {}) {
  if (!hasta) throw new Error('Falta hasta qué día se carga')
  const variacion = hoja.filas.find((f) => /^VARIACI[OÓ]N DE CAJA/i.test(f.concepto))
  if (!variacion?.suma) throw new Error(`${hoja.tab}: no encuentro la fórmula de "VARIACIÓN DE CAJA"`)
  const fechas = hoja.fechas.filter((d) => d >= desde && d <= hasta)
  const arriba = hoja.filas.filter((f) => f.r < variacion.r)
  const porR = new Map(hoja.filas.map((f) => [f.r, f]))

  // Sección de cada renglón, según el último título numerado de arriba
  const seccion = new Map(), esTitulo = new Set()
  let actual = null
  for (const f of arriba) {
    const m = /^(\d{1,2})\s*\.\s/.exec(f.concepto)
    if (m && SECCIONES[m[1]]) { actual = SECCIONES[m[1]]; esTitulo.add(f.r) }
    else if (/^(FLUJO |Subtotal)/i.test(f.concepto)) actual = null
    seccion.set(f.r, actual)
  }

  // Un renglón es subtotal si suma varios. Una sola referencia cuenta solo si apunta a un renglón de abajo de su mismo bloque:
  // si apunta a otra parte, es un dato que repite a otro (se carga como cualquier dato).
  const esSubtotal = (f) => {
    if (!f.suma) return false
    if (f.suma.rango) return true
    const hijo = f.suma.terminos[0].r
    return hijo > f.r && ![...esTitulo].some((t) => t > f.r && t <= hijo)
  }

  const terminos = (f, d) => (f.otras?.[d] ?? f.suma).terminos
  // Con qué signo entra cada renglón de datos en la variación de caja de un día
  const signosDe = (d) => {
    const signo = new Map()
    const bajar = (f, s, camino) => {
      if (camino.has(f.r)) throw new Error(`${hoja.tab}: las fórmulas dan vueltas en el renglón ${f.r}`)
      camino.add(f.r)
      for (const t of terminos(f, d)) {
        const h = porR.get(t.r)
        if (!h) continue
        if (esSubtotal(h)) bajar(h, s * t.s, camino)
        else signo.set(h.r, (signo.get(h.r) ?? 0) + s * t.s)
      }
      camino.delete(f.r)
    }
    bajar(variacion, 1, new Set())
    return signo
  }
  const signos = new Map(fechas.map((d) => [d, signosDe(d)]))
  const general = signosDe('')
  const signoEn = (r, d) => { const s = signos.get(d).get(r); return s === 1 || s === -1 ? s : 0 }
  // El signo habitual del renglón (para informar)
  const habitual = (r) => general.get(r) ?? fechas.map((d) => signoEn(r, d)).find((s) => s) ?? 0

  const resumen = (f) => {
    const ds = fechas.filter((d) => f.vals[d] !== undefined)
    return { r: f.r, cuenta: f.cuenta, concepto: f.concepto, dias: ds.length, total: redondo(ds.reduce((a, d) => a + f.vals[d], 0)) }
  }

  const noSeCargan = [], avisos = [], datos = []
  for (const f of arriba) {
    if (esSubtotal(f)) {
      noSeCargan.push({ ...resumen(f), motivo: esTitulo.has(f.r) ? 'título de sección' : 'subtotal o saldo' })
      // Lo que tiene el subtotal tiene que salir de sus renglones: si un día no da, tiene un importe propio que no se carga.
      for (const d of fechas) {
        const hijos = terminos(f, d).reduce((a, t) => a + t.s * (porR.get(t.r)?.vals[d] ?? 0), 0)
        if (Math.abs((f.vals[d] ?? 0) - hijos) > 1) avisos.push({ r: f.r, concepto: f.concepto, fecha: d, motivo: 'el subtotal tiene un importe que sus renglones no explican', importe: redondo((f.vals[d] ?? 0) - hijos) })
      }
    } else {
      const entra = general.has(f.r) || fechas.some((d) => signoEn(f.r, d))
      const fuera = fechas.filter((d) => f.vals[d] !== undefined && !signoEn(f.r, d))
      const motivo = fechas.some((d) => Math.abs(signos.get(d).get(f.r) ?? 0) > 1) ? 'la planilla lo cuenta más de una vez'
        : esTitulo.has(f.r) ? 'título de sección' : 'la planilla no lo suma en la variación de caja'
      if (entra) datos.push(f)
      else noSeCargan.push({ ...resumen(f), motivo })
      for (const d of fuera) avisos.push({ r: f.r, concepto: f.concepto, fecha: d, motivo: `tiene un importe y no se carga: ${motivo}`, importe: f.vals[d] })
    }
  }

  // Emparejamiento renglón de la planilla ↔ fila de la app, por texto
  const destinos = filasApp.filter((f) => f.tipo !== 'SECCION' && f.tipo !== 'INTERNO')
  const libres = datos.map((h) => ({ h, k1: normalizar(`${h.cuenta} ${h.concepto}`), k2: normalizar(h.concepto), sec: seccion.get(h.r), fila: null, otraSeccion: false }))
  const usadas = new Set()
  const unir = (x, f) => { x.fila = f; usadas.add(f.id) }

  const manual = new Map(Object.entries(equivalencias).map(([a, b]) => [normalizar(a), normalizar(b)]))
  for (const x of libres) {
    const k = manual.get(x.k1) ?? manual.get(x.k2)
    if (k === undefined) continue
    const f = filasApp.find((a) => a.tipo !== 'SECCION' && normalizar(a.etiqueta) === k)
    if (f) unir(x, f)
    else avisos.push({ r: x.h.r, concepto: x.h.concepto, motivo: 'la equivalencia apunta a una fila que la app no tiene' })
  }
  const mismaSeccion = (x, f) => x.sec === null || f.seccion === x.sec || (x.sec === 'INTERCOMPANY' && f.seccion === 'ENTRE_CUENTAS')
  const exacto = (x, f) => { const k = normalizar(f.etiqueta); return x.k1 === k || x.k2 === k }
  const porFinal = (x, f) => x.k2.length > 6 && normalizar(f.etiqueta).endsWith(x.k2)
  for (const coincide of [exacto, porFinal]) {
    for (const f of destinos) {
      if (usadas.has(f.id)) continue
      const x = libres.find((y) => !y.fila && mismaSeccion(y, f) && coincide(y, f))
      if (x) unir(x, f)
    }
  }
  // Mismo texto en otra sección: solo si no hay duda (uno de cada lado), y queda anotado para mirarlo.
  for (const x of libres) {
    if (x.fila) continue
    const fs = destinos.filter((f) => !usadas.has(f.id) && exacto(x, f))
    if (fs.length !== 1 || libres.filter((y) => !y.fila && y.k2 === x.k2).length !== 1) continue
    unir(x, fs[0]); x.otraSeccion = true
    avisos.push({ r: x.h.r, concepto: x.h.concepto, motivo: `emparejado con una fila de otra sección (${fs[0].seccion})` })
  }

  const suma = new Map()
  for (const x of libres) {
    if (!x.fila) continue
    for (const d of fechas) {
      if (x.h.vals[d] === undefined || !signoEn(x.h.r, d)) continue
      const k = `${x.fila.id}|${d}`
      suma.set(k, { fila_id: x.fila.id, fecha: d, importe: redondo((suma.get(k)?.importe ?? 0) + signoEn(x.h.r, d) * x.h.vals[d]) })
    }
  }
  const celdas = [...suma.values()].filter((c) => c.importe !== 0)

  // Control: día por día, lo que se carga contra la VARIACIÓN DE CAJA de la planilla
  const control = []
  for (const d of fechas) {
    const planilla = variacion.vals[d] ?? 0
    const renglones = redondo(datos.reduce((a, f) => a + signoEn(f.r, d) * (f.vals[d] ?? 0), 0))
    const cargado = redondo(celdas.filter((c) => c.fecha === d).reduce((a, c) => a + c.importe, 0))
    if (Math.abs(planilla - cargado) > 1 || Math.abs(planilla - renglones) > 1) control.push({ fecha: d, planilla, renglones, cargado, diferencia: redondo(planilla - cargado) })
  }

  return {
    celdas,
    emparejadas: libres.filter((x) => x.fila).map((x) => ({ r: x.h.r, concepto: x.h.concepto, fila_id: x.fila.id, fila: x.fila.etiqueta, signo: habitual(x.h.r), otraSeccion: x.otraSeccion })),
    /** Renglones de la planilla con importes que no tienen fila en la app (no se cargan). */
    sinFilaEnApp: libres.filter((x) => !x.fila).map((x) => ({ ...resumen(x.h), seccion: x.sec, signo: habitual(x.h.r) })).filter((x) => x.dias > 0),
    filasAppSinPlanilla: destinos.filter((f) => !usadas.has(f.id)).map((f) => ({ id: f.id, etiqueta: f.etiqueta, seccion: f.seccion })),
    noSeCargan,
    avisos,
    control,
  }
}

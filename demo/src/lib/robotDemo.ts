import type { Panel } from '../screens/Robot'

// Robot de e-cheqs en la demo con datos ficticios: no hay PC ni Xubio, así que el panel y las corridas se simulan en memoria.
// Sirve para mostrar la pantalla y capacitar; nada de esto corre cuando la app está conectada a la base.

const dos = (n: number) => String(n).padStart(2, '0')
const marca = (d: Date) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}`
const haceMin = (min: number) => marca(new Date(Date.now() - min * 60_000))
const haceDias = (dias: number, hora: string) => `${marca(new Date(Date.now() - dias * 86_400_000)).slice(0, 10)} ${hora}`

const PARA_SUBIR = [
  { empresa: 'Beratung', cheque: '70000418', proveedor: 'Insumos Médicos del Sur S.R.L.', importe: 1840000 },
  { empresa: 'Dax', cheque: '70000419', proveedor: 'Laboratorio Modelo S.A.', importe: 652300 },
]
const PARA_DEBITAR = [
  { empresa: 'Beratung', cheque: '70000402', banco: 'Galicia CC $', acreedor: 'Seguros Prueba S.A.', importe: 480000 },
]

export function panelRobotDemo(): Panel {
  return {
    habilitado: true,
    pendientes: PARA_SUBIR.length,
    bloqueados: [{ empresa: 'Vértice', cheque: '70000420', proveedor: 'Estudio Contable Ejemplo', motivo: 'El proveedor no tiene el nombre de Xubio cargado' }],
    pendientesDebitos: PARA_DEBITAR.length,
    bloqueadosDebitos: [],
    solicitada: false,
    corrida: {
      estado: 'terminada', tipo: 'ambos', modo: 'real', modoEntregado: 'real', origen: 'AUTOMATICA', pedidoPor: '',
      pedida: haceDias(1, '17:00'), desde: haceDias(1, '17:01'), hasta: haceDias(1, '17:06'), aviso: '', detalle: '',
      op: { SUBIDO: 2, SUBIDO_SIN_APLICAR: 1 }, debito: { DEBITADO: 1 }, avisos: [],
    },
    ultimoLatido: haceMin(3),
    ultimoAviso: '',
    ultimoAvisoDetalle: '',
    ultimoAvisoEn: '',
    ultimosOP: [
      { fecha: haceDias(1, '17:03'), modo: 'real', empresa: 'Beratung', cheque: '70000411', proveedor: 'Farmacéutica Ficticia S.A.', importe: 2336100, estado: 'SUBIDO', numeroOP: 'OP-7751', detalle: '' },
      { fecha: haceDias(1, '17:04'), modo: 'real', empresa: 'Dax', cheque: '70000412', proveedor: 'Telefonía Demo S.A.', importe: 496100, estado: 'SUBIDO', numeroOP: 'OP-7752', detalle: '' },
      { fecha: haceDias(1, '17:05'), modo: 'real', empresa: 'Beratung', cheque: '70000413', proveedor: 'Nubecar S.A.', importe: 318400, estado: 'SUBIDO_SIN_APLICAR', numeroOP: 'OP-7753', detalle: 'La orden de pago se guardó, pero no encontró la factura para aplicarla' },
    ],
    ultimosDebitos: [
      { fecha: haceDias(1, '17:06'), modo: 'real', empresa: 'Beratung', cheque: '70000398', banco: 'Galicia CC $', acreedor: 'Inmobiliaria Ejemplo S.A.', importe: 1149500, fechaCobro: haceDias(2, '').trim(), estado: 'DEBITADO', movimiento: 'MB-20418', detalle: '' },
    ],
    atencion: [
      { id: 'demo-70000413', tipo: 'op', empresa: 'Beratung', cheque: '70000413', importe: 318400, estado: 'SUBIDO_SIN_APLICAR', detalle: 'La orden de pago se guardó, pero no encontró la factura para aplicarla', puedeReintentar: false, puedeCerrar: true },
    ],
  }
}

// Aplica un pedido sobre el panel. `avanzar` recibe los cambios que el robot haría más tarde (lo toma, termina).
export function simularRobotDemo(
  panel: Panel,
  fn: string,
  args: Record<string, unknown> | undefined,
  quien: string,
  avanzar: (cambio: (p: Panel) => Panel, enMs: number) => void,
): { panel: Panel; mensaje: string } {
  if (fn === 'robot_cancelar_corrida') {
    return { panel: { ...panel, solicitada: false, corrida: panel.corrida ? { ...panel.corrida, estado: 'cancelada' } : null }, mensaje: 'Pedido cancelado' }
  }
  if (fn === 'robot_cerrar_sin_aplicar' || fn === 'robot_reintentar_cheque') {
    const id = String(args?.p_cheque ?? '')
    return { panel: { ...panel, atencion: panel.atencion.filter((a) => a.id !== id) }, mensaje: '' }
  }
  if (fn !== 'robot_pedir_corrida') return { panel, mensaje: '' }

  const modo = String(args?.p_modo ?? 'prueba')
  const tipo = String(args?.p_tipo ?? 'op')
  const real = modo === 'real'
  const base = { tipo, modo, modoEntregado: modo, origen: 'MANUAL', pedidoPor: quien, pedida: marca(new Date()), aviso: '', detalle: '', avisos: [] as [string, string, string][] }
  const hayOP = tipo !== 'debito'
  const hayDebito = tipo !== 'op'

  avanzar((p) => ({ ...p, solicitada: false, ultimoLatido: marca(new Date()), corrida: { ...base, estado: 'corriendo', desde: marca(new Date()), hasta: '', op: {}, debito: {} } }), 2500)
  avanzar((p) => {
    const ahora = marca(new Date())
    const nuevosOP = hayOP && p.pendientes > 0
      ? PARA_SUBIR.map((c, i) => ({ fecha: ahora, modo, ...c, estado: real ? 'SUBIDO' : 'PRUEBA_OK', numeroOP: real ? `OP-776${i + 1}` : '', detalle: real ? '' : 'Completó el formulario y lo descartó' }))
      : []
    const nuevosDeb = hayDebito && p.pendientesDebitos > 0
      ? PARA_DEBITAR.map((c) => ({ fecha: ahora, modo, ...c, fechaCobro: ahora.slice(0, 10), estado: real ? 'DEBITADO' : 'PRUEBA_OK', movimiento: real ? 'MB-20431' : '', detalle: real ? '' : 'Completó el formulario y lo descartó' }))
      : []
    const clave = real ? (k: string) => k : () => 'PRUEBA_OK'
    return {
      ...p,
      ultimoLatido: ahora,
      pendientes: real && hayOP ? 0 : p.pendientes,
      pendientesDebitos: real && hayDebito ? 0 : p.pendientesDebitos,
      ultimosOP: [...nuevosOP, ...p.ultimosOP],
      ultimosDebitos: [...nuevosDeb, ...p.ultimosDebitos],
      corrida: {
        ...base, estado: 'terminada', desde: p.corrida?.desde || ahora, hasta: ahora,
        op: nuevosOP.length ? { [clave('SUBIDO')]: nuevosOP.length } : {},
        debito: nuevosDeb.length ? { [clave('DEBITADO')]: nuevosDeb.length } : {},
      },
    }
  }, 7000)

  return {
    panel: { ...panel, solicitada: true, corrida: { ...base, estado: 'pedida', desde: '', hasta: '', op: {}, debito: {} } },
    mensaje: `Pedido tomado: ${real ? 'corrida real' : 'corrida de prueba'}. En la demo el robot está simulado.`,
  }
}

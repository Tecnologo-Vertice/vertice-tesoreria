import { useMemo, useState } from 'react'
import { useStore } from '../store'
import { Badge, Btn, Desplegable, Empty, Kpi, Modal, Table, Tabs, inputCls, type Tone } from '../components/ui'
import { Avatar } from '../components/Usuario'
import { PaseSistemaNuevo } from '../components/PaseSistemaNuevo'
import { fecha, fechaHora, money, nroComprobante } from '../lib/format'
import { norm } from '../lib/cuentas'
import type { Auditoria as Evento, Factura, Pago } from '../types'

/** Nombre y tono de cada acción. Las que no están acá se muestran con su nombre en minúsculas. */
const ACCIONES: Record<string, { label: string; tone: Tone }> = {
  INGRESO: { label: 'Ingreso por IA', tone: 'neutro' },
  APROBACION: { label: 'Aprobación', tone: 'dorado' },
  APROBADA_YA_PAGADA: { label: 'Aprobada como ya pagada', tone: 'dorado' },
  MARCADA_YA_PAGADA: { label: 'Marcada como pagada', tone: 'dorado' },
  CATEGORIA_VERTICE: { label: 'Categoría Vértice', tone: 'naranja' },
  CORRECCION_XUBIO: { label: 'Corregida para Xubio', tone: 'naranja' },
  RECHAZO: { label: 'Rechazo', tone: 'rojo' },
  CORRECCION: { label: 'Corrección', tone: 'naranja' },
  EDICION: { label: 'Edición', tone: 'naranja' },
  FORMA_PAGO: { label: 'Cambio de forma de pago', tone: 'naranja' },
  PAGO_CARGADO: { label: 'Pago cargado', tone: 'azul' },
  PAGO_VINCULADO: { label: 'Pago vinculado a factura', tone: 'azul' },
  PAGO_ANULADO: { label: 'Pago anulado', tone: 'rojo' },
  PAGO_PROVEEDOR_CORREGIDO: { label: 'Proveedor del pago corregido', tone: 'naranja' },
  COMPROBANTE_ADJUNTADO: { label: 'Comprobante adjuntado', tone: 'azul' },
  COMPROBANTE_QUITADO: { label: 'Comprobante quitado', tone: 'rojo' },
  NC_APLICADA: { label: 'Nota de crédito aplicada', tone: 'azul' },
  PAGO_CONCILIADO: { label: 'Conciliado con el banco', tone: 'verde' },
  ASIENTO_BANCARIO: { label: 'Asiento bancario', tone: 'azul' },
  COMPROBANTE_GASTOS: { label: 'Comprobante de gastos del banco', tone: 'azul' },
  CONTABILIZADO: { label: 'Contabilizado', tone: 'verde' },
  NUMERO_OP_MANUAL: { label: 'N° de OP cargado a mano', tone: 'naranja' },
  CARGADO_RALPHARMA: { label: 'Cargado en Ralpharma', tone: 'verde' },
  FACTURA_RALPHARMA: { label: 'Factura cargada en Ralpharma', tone: 'verde' },
  XUBIO_FACTURA: { label: 'Factura enviada a Xubio', tone: 'verde' },
  MAIL_PROVEEDOR: { label: 'Mail a proveedor', tone: 'azul' },
  MAIL_PENDIENTE: { label: 'Mail pendiente', tone: 'naranja' },
  EMITIR_CHEQUE: { label: 'Cheque emitido', tone: 'azul' },
  CHEQUE_DEBITADO: { label: 'Cheque debitado', tone: 'verde' },
  IMPORTAR_EXTRACTO: { label: 'Extracto importado', tone: 'azul' },
  REVISADO_EN_SECO: { label: 'Revisado en seco', tone: 'dorado' },
  CONVIVENCIA_HOJA_TERMINADA: { label: 'La app tomó el control (fin de la hoja)', tone: 'dorado' },
  CONVIVENCIA_HOJA_REANUDADA: { label: 'Se reanudó la convivencia con la hoja', tone: 'naranja' },
}
const nombreAccion = (a: string) => ACCIONES[a]?.label ?? a.charAt(0) + a.slice(1).toLowerCase().replace(/_/g, ' ')

const PERIODOS = [
  { id: 'hoy', label: 'Hoy', dias: 1 },
  { id: '7', label: '7 días', dias: 7 },
  { id: '30', label: '30 días', dias: 30 },
  { id: 'todo', label: 'Todo', dias: 0 },
] as const
type Periodo = (typeof PERIODOS)[number]['id']

const ESTADO_FACTURA: Record<string, string> = {
  PENDIENTE_APROBACION: 'Pendiente de aprobación',
  ERROR: 'Con error',
  PARA_PAGAR: 'Para pagar',
  PAGADA_PARCIAL: 'Pagada en parte',
  PAGADA: 'Pagada',
  RECHAZADA: 'Rechazada',
}

/**
 * Movimientos: quién hizo qué, sobre qué factura o pago, y la historia completa de cada uno.
 * Sirve para responder "¿quién aprobó esto?", "¿de dónde salió este pago?" sin ir a preguntar.
 */
export function Auditoria() {
  const { auditoria: todos, facturas, pagos, proveedor, empresa, empresaActiva } = useStore()
  const [texto, setTexto] = useState('')
  const [usuario, setUsuario] = useState('TODOS')
  const [accion, setAccion] = useState('TODAS')
  const [periodo, setPeriodo] = useState<Periodo>('todo')
  const [abierto, setAbierto] = useState<Evento | null>(null)

  const porFactura = useMemo(() => new Map(facturas.map((f) => [f.id, f])), [facturas])
  const porPago = useMemo(() => new Map(pagos.map((p) => [p.id, p])), [pagos])

  /**
   * Con una empresa elegida arriba quedan sus facturas y pagos (el store ya los trae filtrados),
   * lo que la base marca de esa empresa y lo general, que no es de ninguna.
   */
  const auditoria = useMemo(() => {
    if (!empresaActiva) return todos
    return todos.filter((a) => {
      if (a.empresaId) return a.empresaId === empresaActiva
      if (a.entidad === 'FACTURA') return porFactura.has(a.entidadId)
      if (a.entidad === 'PAGO') return porPago.has(a.entidadId)
      return true
    })
  }, [todos, empresaActiva, porFactura, porPago])

  const usuarios = useMemo(() => Array.from(new Set(auditoria.map((a) => a.usuario))).sort(), [auditoria])
  const acciones = useMemo(() => Array.from(new Set(auditoria.map((a) => a.accion))).sort((x, y) => nombreAccion(x).localeCompare(nombreAccion(y))), [auditoria])

  /** Cada movimiento con, en palabras, sobre qué factura o pago fue. */
  const filas = useMemo(() => {
    const sobreQue = (a: Evento): { titulo: string; sub: string; importe?: number } => {
      if (a.entidad === 'FACTURA') {
        const f = porFactura.get(a.entidadId)
        if (f) return { titulo: proveedor(f.proveedorId)?.nombre ?? 'Proveedor sin nombre', sub: `${f.tipo} ${nroComprobante(f.puntoVenta, f.numero)} · ${empresa(f.empresaId).corto}`, importe: f.total }
        return { titulo: 'Factura', sub: a.entidadId }
      }
      if (a.entidad === 'PAGO') {
        const p = porPago.get(a.entidadId)
        if (p) return { titulo: proveedor(p.proveedorId)?.nombre ?? (p.descripcion || 'Pago'), sub: `Pago del ${fecha(p.fecha)} · ${p.medio} · ${empresa(p.empresaId).corto}`, importe: p.importe }
        return { titulo: 'Pago', sub: a.entidadId }
      }
      const nombre = { SISTEMA: 'Sistema', CHEQUE: 'Cheque', MOVIMIENTO: 'Movimiento bancario', CUENTA: 'Cuenta', PROYECCION: 'Proyección', FLUJO: 'Flujo de caja' }[a.entidad] ?? a.entidad
      return { titulo: nombre, sub: a.entidadId }
    }
    return [...auditoria].reverse().map((a) => {
      const s = sobreQue(a)
      return { a, s, t: new Date(a.fecha).getTime(), busca: norm(`${a.usuario} ${nombreAccion(a.accion)} ${a.detalle} ${s.titulo} ${s.sub} ${s.importe ?? ''} ${s.importe ? money(s.importe) : ''}`) }
    })
  }, [auditoria, porFactura, porPago, proveedor, empresa])

  const lista = useMemo(() => {
    const dias = PERIODOS.find((p) => p.id === periodo)!.dias
    const desde = periodo === 'hoy' ? new Date().setHours(0, 0, 0, 0) : dias ? Date.now() - dias * 86400000 : 0
    const q = norm(texto.trim())
    return filas.filter((f) => (usuario === 'TODOS' || f.a.usuario === usuario) && (accion === 'TODAS' || f.a.accion === accion) && f.t >= desde && (!q || f.busca.includes(q)))
  }, [filas, usuario, accion, periodo, texto])

  const resumen = useMemo(() => {
    const hoy0 = new Date().setHours(0, 0, 0, 0)
    const sem = Date.now() - 7 * 86400000
    const deHoy = filas.filter((f) => f.t >= hoy0)
    const semana = filas.filter((f) => f.t >= sem)
    const cuenta = (acc: string[]) => semana.filter((f) => acc.includes(f.a.accion)).length
    return {
      hoy: deHoy.length,
      personasHoy: new Set(deHoy.map((f) => f.a.usuario)).size,
      aprobaciones: cuenta(['APROBACION', 'APROBADA_YA_PAGADA']),
      pagos: cuenta(['PAGO_CARGADO']),
      anulaciones: cuenta(['PAGO_ANULADO', 'RECHAZO', 'COMPROBANTE_QUITADO']),
    }
  }, [filas])

  return (
    <div className="space-y-5">
      <PaseSistemaNuevo />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Kpi label="Movimientos de hoy" value={String(resumen.hoy)} sub={`${resumen.personasHoy} persona(s)`} tone="dorado" />
        <Kpi label="Aprobaciones · 7 días" value={String(resumen.aprobaciones)} tone="verde" />
        <Kpi label="Pagos cargados · 7 días" value={String(resumen.pagos)} />
        <Kpi label="Anulaciones y rechazos · 7 días" value={String(resumen.anulaciones)} tone="rojo" />
      </div>

      <div className="rounded-tarjeta bg-pino shadow-tarjeta border border-borde/70 p-3 flex flex-wrap items-center gap-3">
        <input value={texto} onChange={(e) => setTexto(e.target.value)} className={`${inputCls} flex-1 min-w-[16rem]`} placeholder="Buscar por proveedor, N° de factura, importe, persona…" aria-label="Buscar movimientos" />
        <Desplegable compacto value={usuario} onChange={setUsuario} opciones={[{ value: 'TODOS', label: 'Todas las personas' }, ...usuarios.map((u) => ({ value: u, label: u }))]} />
        <Desplegable compacto value={accion} onChange={setAccion} opciones={[{ value: 'TODAS', label: 'Todas las acciones' }, ...acciones.map((k) => ({ value: k, label: nombreAccion(k) }))]} />
        <Tabs compacto value={periodo} onChange={setPeriodo} tabs={PERIODOS.map((p) => ({ id: p.id, label: p.label }))} />
        <span className="text-xs text-seco whitespace-nowrap">{lista.length} movimiento(s){empresaActiva ? ` · ${empresa(empresaActiva).corto}` : ''}</span>
      </div>

      {lista.length === 0 ? (
        <Empty texto="No hay movimientos con ese filtro." />
      ) : (
        <Table head={['Cuándo', 'Quién', 'Qué hizo', 'Sobre qué', 'Importe', 'Detalle', '']} derecha={['Importe']}>
          {lista.slice(0, 200).map(({ a, s }) => {
            const conHistoria = a.entidad === 'FACTURA' || a.entidad === 'PAGO'
            return (
              <tr key={a.id} className="hover:bg-suave/60">
                <td className="px-4 py-3 text-xs text-seco whitespace-nowrap">{fechaHora(a.fecha)}</td>
                <td className="px-4 py-3">
                  <span className="inline-flex items-center gap-2 font-bold whitespace-nowrap">
                    <Avatar nombre={a.usuario} tam="h-7 w-7 text-[0.625rem]" />
                    {a.usuario}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <Badge tone={ACCIONES[a.accion]?.tone ?? 'neutro'}>{nombreAccion(a.accion)}</Badge>
                </td>
                <td className="px-4 py-3">
                  <p className="font-semibold leading-tight">{s.titulo}</p>
                  <p className="text-xs text-seco">{s.sub}</p>
                </td>
                <td className="px-4 py-3 text-right cifra">{s.importe !== undefined ? money(s.importe) : ''}</td>
                <td className="px-4 py-3 text-xs max-w-[22rem]">{a.detalle}</td>
                <td className="px-4 py-3 text-right">
                  {conHistoria && (
                    <Btn chico variant="discreto" onClick={() => setAbierto(a)}>
                      Ver historia
                    </Btn>
                  )}
                </td>
              </tr>
            )
          })}
        </Table>
      )}
      {lista.length > 200 && <p className="text-xs text-seco">Se muestran los 200 más recientes. Afiná la búsqueda para ver otros.</p>}

      {abierto && <Historia evento={abierto} onClose={() => setAbierto(null)} facturas={porFactura} pagos={porPago} />}
    </div>
  )
}

/**
 * Historia completa de una factura o de un pago: junta los movimientos de la factura y de todos sus pagos
 * (o del pago y de las facturas que cubre), en orden, con quién hizo cada paso.
 */
function Historia({ evento, onClose, facturas, pagos }: { evento: Evento; onClose: () => void; facturas: Map<string, Factura>; pagos: Map<string, Pago> }) {
  const { auditoria, proveedor, empresa } = useStore()

  const { fs, ps, pasos } = useMemo(() => {
    const fIds = new Set<string>()
    const pIds = new Set<string>()
    if (evento.entidad === 'FACTURA') fIds.add(evento.entidadId)
    else pIds.add(evento.entidadId)
    // Dos vueltas alcanzan: factura -> sus pagos -> las otras facturas de esos pagos.
    for (let i = 0; i < 2; i++) {
      for (const p of pagos.values()) if (p.facturaIds.some((id) => fIds.has(id))) pIds.add(p.id)
      for (const id of pIds) for (const f of pagos.get(id)?.facturaIds ?? []) fIds.add(f)
    }
    return {
      fs: [...fIds].map((id) => facturas.get(id)).filter((f): f is Factura => !!f),
      ps: [...pIds].map((id) => pagos.get(id)).filter((p): p is Pago => !!p),
      pasos: auditoria.filter((a) => (a.entidad === 'FACTURA' && fIds.has(a.entidadId)) || (a.entidad === 'PAGO' && pIds.has(a.entidadId))).sort((a, b) => a.fecha.localeCompare(b.fecha)),
    }
  }, [evento, facturas, pagos, auditoria])

  return (
    <Modal titulo="Historia del movimiento" onClose={onClose} ancho="max-w-3xl">
      <div className="space-y-5">
        <div className="grid sm:grid-cols-2 gap-3">
          {fs.map((f) => (
            <div key={f.id} className="rounded-control bg-suave/70 p-4">
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.08em] text-seco">Factura · {empresa(f.empresaId).corto}</p>
              <p className="font-bold mt-1">{proveedor(f.proveedorId)?.nombre ?? 'Proveedor sin nombre'}</p>
              <p className="text-xs text-seco">
                {f.tipo} {nroComprobante(f.puntoVenta, f.numero)} · vence {fecha(f.vencimiento)}
              </p>
              <p className="cifra text-xl mt-2">{money(f.total)}</p>
              <p className="text-xs mt-1">
                <Badge tone={f.estado === 'PAGADA' ? 'verde' : f.estado === 'RECHAZADA' || f.estado === 'ERROR' ? 'rojo' : 'naranja'}>{ESTADO_FACTURA[f.estado] ?? f.estado}</Badge>
                {f.aprobadoPor && <span className="text-seco ml-2">Aprobó {f.aprobadoPor}</span>}
              </p>
            </div>
          ))}
          {ps.map((p) => (
            <div key={p.id} className="rounded-control bg-suave/70 p-4">
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.08em] text-seco">Pago · {empresa(p.empresaId).corto}</p>
              <p className="font-bold mt-1">{proveedor(p.proveedorId)?.nombre ?? (p.descripcion || 'Sin proveedor')}</p>
              <p className="text-xs text-seco">
                {fecha(p.fecha)} · {p.medio} · {p.cuentaOrigen}
              </p>
              <p className="cifra text-xl mt-2">{money(p.importe)}</p>
              <p className="text-xs mt-1">
                <Badge tone={p.facturaIds.length ? 'verde' : 'naranja'}>{p.facturaIds.length ? `Con ${p.facturaIds.length} factura(s)` : 'Sin factura'}</Badge>
                <span className="text-seco ml-2">Cargó {p.cargadoPor}</span>
              </p>
            </div>
          ))}
        </div>

        <div>
          <p className="text-[0.8125rem] font-bold mb-3">Paso a paso</p>
          {pasos.length === 0 ? (
            <p className="text-sm text-seco">No hay movimientos registrados para este caso.</p>
          ) : (
            <ol className="relative ml-3.5 border-l-2 border-borde space-y-4">
              {pasos.map((a) => (
                <li key={a.id} className="relative pl-7">
                  <span className="absolute -left-[0.9375rem] top-0">
                    <Avatar nombre={a.usuario} tam="h-7 w-7 text-[0.625rem]" />
                  </span>
                  <div className={`rounded-control p-3 ${a.id === evento.id ? 'bg-dorado/15' : 'bg-suave/50'}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm">{a.usuario}</span>
                      <Badge tone={ACCIONES[a.accion]?.tone ?? 'neutro'}>{nombreAccion(a.accion)}</Badge>
                      <span className="text-xs text-seco">{a.entidad === 'FACTURA' ? 'en la factura' : 'en el pago'}</span>
                      <span className="text-xs text-seco ml-auto whitespace-nowrap">{fechaHora(a.fecha)}</span>
                    </div>
                    {a.detalle && <p className="text-[0.8125rem] mt-1">{a.detalle}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Modal>
  )
}

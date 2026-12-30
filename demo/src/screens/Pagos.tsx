import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { Aviso, Badge, BadgeVencimiento, Btn, Combo, Desplegable, Empty, Field, inputCls, Modal, SelectorCuenta, claseBtn } from '../components/ui'
import { cuentasFactura, cuentasImpuestos, cuentasOrigenDe, cuentasPara, enLista, esVep } from '../lib/cuentas'
import { SelectorEmpresa, useFiltro } from '../components/Filtros'
import { ModalFormaPago, etiquetaFormaPago } from '../components/Tesoreria'
import { TIPOS } from '../components/FormFactura'
import { SelectorCategoria } from '../components/SelectorCategoria'
import { addDays, diasHasta, fecha, fmtCuit, hoy, iso, money, nroComprobante, parseIso, pendiente } from '../lib/format'
import { CATEGORIAS } from '../data/demo'
import { formaDeCarga, sugerirCuenta, type Sugerencia } from '../lib/ia'
import { puede } from '../lib/permisos'
import { cuitConfirmable } from '../lib/controlCuit'
import { ModalMetodosPago, VistaMetodosPago } from '../components/MetodosPago'
import { armarMails, linkGmail, type MailProveedor } from '../lib/mails'
import { esperaFactura, faltaComprobante } from '../lib/pagos'
import { cuentaDeLectura, empresaDeLectura, proveedorDeLectura } from '../lib/lecturaPago'
import type { ProyeccionParaPago } from '../data/fuente'
import type { CategoriaVertice, ComprobanteEjemplo, EstadoXubio, Factura, LecturaComprobante, MetodoPago, Pago } from '../types'

const ESTADO_XUBIO: Record<EstadoXubio, { label: string; tone: 'verde' | 'rojo' | 'naranja' | 'neutro' }> = {
  SUBIDA: { label: 'En Xubio', tone: 'verde' },
  ERROR: { label: 'Error Xubio', tone: 'rojo' },
  PENDIENTE: { label: 'Falta subir a Xubio', tone: 'naranja' },
  SIN_ERP: { label: 'Sin ERP', tone: 'neutro' },
  PENDIENTE_RALPHARMA: { label: 'Pend. Ralpharma', tone: 'naranja' },
  CARGADA_RALPHARMA: { label: 'En Ralpharma', tone: 'verde' },
}


/** Pestaña de Facturas de compra que muestra esta pantalla (la elige la barra de pestañas de Layout). */
export type TabPagos = 'PARA_PAGAR' | 'PAGADAS' | 'NOTAS_CREDITO' | 'SIN_FACTURA' | 'FALTA_COMPROBANTE'

export function Pagos({ tab }: { tab: TabPagos }) {
  const { modo, facturas, pagos, proveedor, empresa, usuario, subirFacturaXubio, definirCategoriaFactura, hojaActiva } = useStore()
  const puedePagar = puede(usuario.rol, 'PAGAR')
  const puedeEditarMetodos = puede(usuario.rol, 'EDITAR_METODOS_PAGO')
  const [metodosModal, setMetodosModal] = useState<Factura | null>(null)
  const puedeXubio = puede(usuario.rol, 'APROBAR')
  const puedeCorregirXubio = puede(usuario.rol, 'CORREGIR_FACTURA_XUBIO')
  const puedeCambiarCategoria = puede(usuario.rol, 'CAMBIAR_CATEGORIA')
  const puedeMarcarPagada = puede(usuario.rol, 'MARCAR_YA_PAGADA')
  const [marcarPagadas, setMarcarPagadas] = useState<string[] | null>(null)
  const [corregirXubio, setCorregirXubio] = useState<Factura | null>(null)
  const botonCorregirXubio = (f: Factura, clase: string) =>
    puedeCorregirXubio && empresa(f.empresaId).erp === 'XUBIO' && f.estadoXubio === 'ERROR' && !f.xubioId && (
      <button
        onClick={(ev) => {
          ev.stopPropagation()
          setCorregirXubio(f)
        }}
        className={`${claseBtn('discreto', true)} ${clase}`}
      >
        Corregir y reintentar
      </button>
    )
  const { quitarComprobantePago } = useStore()
  // Selector de empresa de las dos pestañas que no usan la barra de filtros (Pagos sin factura y Falta comprobante).
  const [empresaLista, setEmpresaLista] = useState('')
  const [vincular, setVincular] = useState<null | { pagoId?: string; facturaId?: string }>(null)
  const [corregir, setCorregir] = useState<Pago | null>(null)
  const [adjuntar, setAdjuntar] = useState<Pago | null>(null)
  const [sel, setSel] = useState<string[]>([])
  const [modal, setModal] = useState<null | { facturaIds: string[] }>(null)
  const [ncModal, setNcModal] = useState<string | null>(null)
  const [selPagadas, setSelPagadas] = useState<string[]>([])
  const [mailsModal, setMailsModal] = useState<string[] | null>(null)
  const [formaPago, setFormaPago] = useState<Factura | null>(null)
  const [confirmarCuit, setConfirmarCuit] = useState<Factura | null>(null)
  const puedeConfirmarCuit = puede(usuario.rol, 'CONFIRMAR_CUIT')

  // Igual que el Apps Script: Para pagar no lleva las notas de crédito (esas van en su pestaña).
  const paraPagar = useMemo(
    () => facturas.filter((f) => (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL') && !esNotaCredito(f)).sort((a, b) => diasHasta(a.vencimiento) - diasHasta(b.vencimiento)),
    [facturas],
  )
  const pagadas = useMemo(() => facturas.filter((f) => f.estado === 'PAGADA'), [facturas])
  // Notas de crédito aprobadas (con saldo para aplicar o ya aplicadas del todo), las de menos saldo al final.
  const notasCredito = useMemo(
    () => facturas.filter((f) => esNotaCredito(f) && (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL' || f.estado === 'PAGADA')).sort((a, b) => (b.saldoNc ?? b.total) - (a.saldoNc ?? a.total)),
    [facturas],
  )
  // Pagos que esperan su factura (ESPERA_FC), del más viejo al más nuevo.
  const sinFactura = useMemo(() => pagos.filter(esperaFactura).sort((a, b) => a.cargadoEn.localeCompare(b.cargadoEn)), [pagos])
  // "Ya pagada, falta comprobante": facturas marcadas sin pago todavía, y pagos que Administración registró al aprobar sin comprobante.
  const yaPagadasSinPago = useMemo(() => facturas.filter((f) => f.estado === 'PARA_PAGAR' && f.yaPagadaSegunAdmin), [facturas])
  const pagosFaltaComprobante = useMemo(() => pagos.filter(faltaComprobante), [pagos])

  const configFactura = {
    texto: (f: Factura) => {
      const p = proveedor(f.proveedorId)
      return [p?.nombre, p?.cuit, f.tipo, nroComprobante(f.puntoVenta, f.numero), f.cae, f.cuentaContable, f.metodoPago, empresa(f.empresaId).nombre, f.total.toFixed(2)].join(' ')
    },
    empresa: (f: Factura) => f.empresaId,
    proveedor: (f: Factura) => proveedor(f.proveedorId)?.nombre ?? '',
    cuenta: (f: Factura) => f.cuentaContable,
    // Para Tesorería, "nueva" es la que se aprobó desde la última visita.
    alta: (f: Factura) => f.aprobadoEn ?? f.creadoEn ?? f.fecha,
    vencimiento: (f: Factura) => f.vencimiento,
    importe: (f: Factura) => pendiente(f),
    ordenInicial: 'VENCIMIENTO' as const,
  }
  // Sub-filtros del Apps Script. Para pagar: categoría y "Vencidas". Pagadas: estado, "cargadas en" y tipo de pago.
  const [cat, setCat] = useState<'TODAS' | 'VENCIDAS' | CategoriaVertice>('TODAS')
  const [pagEstado, setPagEstado] = useState<'TODAS' | 'PENDIENTE' | 'CONTABILIZADA' | 'NO_CONTABILIZADA'>('TODAS')
  const [pagTipo, setPagTipo] = useState<'TODOS' | 'CUENTA_CORRIENTE' | 'ANTICIPADO'>('TODOS')
  const [pagDias, setPagDias] = useState<'0' | '1' | '7' | '30' | 'custom'>('0')
  const [pagDesde, setPagDesde] = useState('')
  const [pagHasta, setPagHasta] = useState('')
  const [pagRango, setPagRango] = useState<null | { desde: string; hasta: string }>(null)
  const esVencida = (f: Factura) => !f.yaPagadaSegunAdmin && !esNotaCredito(f) && diasHasta(f.vencimiento) < 0
  const nVencidas = paraPagar.filter(esVencida).length
  const paraPagarVista = useMemo(
    () => (cat === 'TODAS' ? paraPagar : cat === 'VENCIDAS' ? paraPagar.filter(esVencida) : paraPagar.filter((f) => (f.categoriaVertice || 'PROVEEDOR') === cat)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paraPagar, cat],
  )
  const pagadasVista = useMemo(() => {
    const vivo = (f: Factura) => pagos.find((x) => x.facturaIds.includes(f.id) && x.estado !== 'ANULADO')
    const estadoReal = (f: Factura) => {
      // La factura que Xubio rechazó no está contabilizada, aunque su pago sí lo esté (por ejemplo, aprobada como ya pagada).
      if (f.estadoXubio === 'ERROR' && empresa(f.empresaId).erp === 'XUBIO') return 'NO_CONTABILIZADA'
      const pg = vivo(f)
      if (!pg) return 'CONTABILIZADA' // tarjeta de crédito: no pasa por Xubio como pago
      if (pg.estado === 'CONTABILIZADO' || pg.estado === 'CONCILIADO') return 'CONTABILIZADA'
      return f.estadoXubio === 'ERROR' ? 'NO_CONTABILIZADA' : 'PENDIENTE'
    }
    let desde = ''
    let hasta = ''
    if (pagRango) {
      desde = pagRango.desde
      hasta = pagRango.hasta
    } else if (pagDias !== '0' && pagDias !== 'custom') {
      hasta = iso(hoy())
      desde = iso(addDays(hoy(), -Number(pagDias) + 1))
    }
    return pagadas.filter((f) => {
      if (pagEstado !== 'TODAS' && estadoReal(f) !== pagEstado) return false
      if (pagTipo !== 'TODOS' && (f.tipoPago ?? 'CUENTA_CORRIENTE') !== pagTipo) return false
      if (desde && hasta) {
        const d = (vivo(f)?.fecha ?? f.fechaPago ?? '').slice(0, 10)
        if (!d || d < desde || d > hasta) return false
      }
      return true
    })
  }, [pagadas, pagos, pagEstado, pagTipo, pagDias, pagRango])
  const filtro = useFiltro(tab === 'PAGADAS' ? pagadasVista : paraPagarVista, { clave: 'pagos', ...configFactura, activo: tab === 'PARA_PAGAR' || tab === 'PAGADAS' })

  // Notas de crédito sin aplicar por proveedor (obtenerNCsPendientesPorProveedor, T-124 del Apps Script): se agrupan por CUIT.
  const ncPendientes = useMemo(() => {
    const out = new Map<string, { total: number; items: { num: string; empresaId: string }[] }>()
    for (const n of facturas) {
      if (!esNotaCredito(n) || n.estado === 'PAGADA' || n.estado === 'RECHAZADA') continue
      const saldo = n.saldoNc ?? n.total
      if (saldo < 1) continue
      const k = (proveedor(n.proveedorId)?.cuit ?? n.proveedorId).replace(/\D/g, '') || n.proveedorId
      const o = out.get(k) ?? { total: 0, items: [] }
      o.total += saldo
      o.items.push({ num: nroComprobante(n.puntoVenta, n.numero), empresaId: n.empresaId })
      out.set(k, o)
    }
    return out
  }, [facturas, proveedor])
  // Notas de crédito: filtro propio (se llama siempre, en el mismo orden, aunque la pestaña no se vea).
  const filtroNc = useFiltro(notasCredito, { clave: 'notas-credito', ...configFactura, importe: (f: Factura) => f.saldoNc ?? f.total, activo: tab === 'NOTAS_CREDITO' })

  // Pagos sin factura y Falta comprobante: filtro de empresa simple.
  const deLaEmpresa = (id: string) => !empresaLista || id === empresaLista
  const sinFacturaVista = sinFactura.filter((p) => deLaEmpresa(p.empresaId))
  const yaPagadasVista = yaPagadasSinPago.filter((f) => deLaEmpresa(f.empresaId))
  const faltaComprobanteVista = pagosFaltaComprobante.filter((p) => deLaEmpresa(p.empresaId))
  const nFaltaComprobante = yaPagadasVista.length + faltaComprobanteVista.length

  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const empresaSel = sel.length ? facturas.find((f) => f.id === sel[0])?.empresaId : undefined

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <p className="text-sm text-seco">Se sube el comprobante, la IA lo lee y el pago queda vinculado a su factura.</p>
        {puedePagar ? (
          <div className="flex gap-2">
            {/* Cargar un pago suelto (sin factura todavía): a la vista en todas las pestañas, como el botón del sistema anterior. */}
            <Btn variant={tab === 'PARA_PAGAR' ? 'secundario' : undefined} onClick={() => setModal({ facturaIds: [] })} data-testid="cargar-pago">
              Cargar pago
            </Btn>
            {tab === 'PARA_PAGAR' && (
              <Btn disabled={sel.length === 0} onClick={() => setModal({ facturaIds: sel })}>
                Pagar {sel.length > 1 ? `${sel.length} seleccionadas` : 'seleccionada'}
              </Btn>
            )}
            {tab === 'PARA_PAGAR' && puedeMarcarPagada && (
              <Btn variant="secundario" disabled={sel.length === 0} onClick={() => setMarcarPagadas(sel)}>
                Marcar como pagadas
              </Btn>
            )}
          </div>
        ) : (
          <p className="text-xs text-seco">Solo consulta: los pagos los carga Tesorería.</p>
        )}
      </div>

      {tab === 'PARA_PAGAR' && (
        <div className="space-y-2">
          {paraPagar.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-seco mr-1">Categoría:</span>
              <Chips
                valor={cat}
                onChange={(v) => setCat(v as typeof cat)}
                opciones={[
                  { value: 'TODAS', label: 'Todas' },
                  { value: 'VENCIDAS', label: `⏰ Vencidas${nVencidas ? ` (${nVencidas})` : ''}` },
                  { value: 'PROVEEDOR', label: 'Proveedores' },
                  { value: 'PRESTADOR_MEDICO', label: 'Prestadores médicos' },
                  { value: 'FINANCIERA', label: 'Financieras' },
                  { value: 'IMPUESTOS_SERVICIOS', label: 'Impuesto/Servicios' },
                  { value: 'INSUMOS_MEDICOS', label: CATEGORIAS.INSUMOS_MEDICOS },
                ]}
              />
            </div>
          )}
          {paraPagar.length > 0 && filtro.barra}
          {paraPagar.length === 0 && <Empty texto="No hay facturas para pagar." />}
          {paraPagar.length > 0 && filtro.visibles.length === 0 && <Empty texto="Nada coincide con la búsqueda o los filtros." />}
          {filtro.visibles.map((f) => {
            const p = proveedor(f.proveedorId)
            const e = empresa(f.empresaId)
            const marcada = sel.includes(f.id)
            const esNc = esNotaCredito(f)
            const otraEmpresa = esNc || (empresaSel !== undefined && empresaSel !== f.empresaId)
            // Control de CUIT (0053): si no pasa, no se puede pagar ni vincular; se avisa acá, antes de intentarlo.
            const ctl = esNc ? undefined : f.controlCuit
            const frenada = !!ctl?.bloquea
            const xubio = ESTADO_XUBIO[f.estadoXubio] ?? { label: f.estadoXubio, tone: 'neutro' as const }
            return (
              <div
                key={f.id}
                onClick={() => puedePagar && !otraEmpresa && !frenada && toggle(f.id)}
                className={`flex items-center gap-4 px-4 py-3 rounded-tarjeta border transition-colors ${puedePagar && !esNc ? 'cursor-pointer' : ''} ${marcada ? 'border-dorado bg-dorado/10' : 'border-borde bg-pino hover:bg-suave/60'} ${otraEmpresa && !esNc ? 'opacity-40 cursor-not-allowed' : ''} ${frenada ? 'border-red-400/50 cursor-not-allowed' : ''}`}
                title={esNc ? 'Una nota de crédito no se paga: se aplica a una factura' : otraEmpresa ? 'Un pago agrupa facturas de una sola empresa' : frenada ? 'No se puede pagar: el CUIT del proveedor no pasa el control' : ''}
              >
                {puedePagar && !esNc && <input type="checkbox" readOnly disabled={frenada} checked={marcada} className="accent-dorado w-4 h-4" />}
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-0.5">
                    {ctl && !ctl.pasa && (
                      <Badge tone="rojo" title={ctl.motivo}>
                        {ctl.bloquea ? 'CUIT no pasa el control' : 'CUIT con aviso'}
                      </Badge>
                    )}
                    {filtro.esNueva(f) && <Badge tone="azul">Nueva</Badge>}
                    <Badge tone="dorado">{e.corto}</Badge>
                    <BadgeVencimiento vencimiento={f.vencimiento} />
                    <Badge tone={xubio.tone}>{xubio.label}</Badge>
                    {!esNc && sinFactura.some((x) => x.empresaId === f.empresaId && x.proveedorId === f.proveedorId) && (
                      <Badge tone="naranja" title="Puede ser el pago de esta factura: antes de pagarla, revisalo con «Vincular pago sin factura»">
                        Hay un pago sin factura de este proveedor
                      </Badge>
                    )}
                    {f.pagadoPct > 0 && !esNc && <Badge tone="azul">{f.pagadoPct}% pagado</Badge>}
                    {esNc && <Badge tone="verde">Nota de crédito · saldo {money(f.saldoNc ?? f.total)}</Badge>}
                    {f.yaPagadaSegunAdmin && <Badge tone="naranja" title={f.yaPagadaSegunAdmin}>Ya pagada: falta el comprobante</Badge>}
                    {etiquetaFormaPago(f) && <Badge tone="azul">{etiquetaFormaPago(f)}</Badge>}
                  </div>
                  <p className="font-semibold truncate">{p?.nombre ?? f.proveedorId}</p>
                  <p className="text-xs text-seco">
                    {f.tipo} {nroComprobante(f.puntoVenta, f.numero)} · {f.cuentaContable}
                  </p>
                  {!esNc &&
                    (puedeCambiarCategoria ? (
                      <div>
                        <SelectorCategoria valor={f.categoriaVertice} onChange={(v) => void definirCategoriaFactura(f.id, v)} />
                      </div>
                    ) : (
                      <p className="text-xs text-seco">Categoría: {CATEGORIAS[f.categoriaVertice || 'PROVEEDOR'] ?? f.categoriaVertice}</p>
                    ))}
                  {!esNc && (
                    <VistaMetodosPago
                      f={f}
                      enRenglon
                      accion={
                        puedeEditarMetodos && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation()
                              setMetodosModal(f)
                            }}
                            className="enlace text-[0.75rem]"
                            aria-label="Cambiar con qué se paga"
                          >
                            Cambiar
                          </button>
                        )
                      }
                    />
                  )}
                  {f.xubioError && <p className="text-[0.6875rem] text-error mt-0.5">Xubio: {f.xubioError}</p>}
                  {ctl && !ctl.pasa && (
                    <p className="text-[0.6875rem] text-error mt-0.5">
                      {ctl.bloquea ? 'No se puede pagar ni vincular. ' : 'Aviso: '}
                      {ctl.motivo}
                    </p>
                  )}
                  {cuitConfirmable(ctl) &&
                    (puedeConfirmarCuit ? (
                      <button
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setConfirmarCuit(f)
                        }}
                        className={`${claseBtn('discreto', true)} mt-2 mr-2`}
                      >
                        Confirmar CUIT
                      </button>
                    ) : (
                      <p className="text-[0.6875rem] text-seco mt-0.5">Lo tiene que confirmar un Controller.</p>
                    ))}
                  {ctl?.aviso && <p className="text-[0.6875rem] text-aviso mt-0.5">{ctl.aviso}</p>}
                  {!esNc && !!f.ncAplicadas?.length && (
                    <Aviso tipo="exito" compacto className="mt-2">
                      <span>
                        <b>NC aplicadas:</b>{' '}
                        {f.ncAplicadas.map((n) => `${nroComprobante(...numeroNc(facturas, n.ncId))} ${money(n.importe)}`).join(' · ')}
                        {' | '}
                        <b>Neto a pagar: {money(f.total - f.ncAplicadas.reduce((s, n) => s + n.importe, 0))}</b>
                      </span>
                    </Aviso>
                  )}
                  {!esNc && ncPendientes.get((p?.cuit ?? f.proveedorId).replace(/\D/g, '') || f.proveedorId) && (
                    <NcSinAplicar info={ncPendientes.get((p?.cuit ?? f.proveedorId).replace(/\D/g, '') || f.proveedorId)!} empresaNombre={(id) => empresa(id).corto} />
                  )}
                  {esNc && puedePagar && (
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation()
                        setNcModal(f.id)
                      }}
                      className={`${claseBtn('discreto', true)} mt-2 mr-2`}
                    >
                      Aplicar a una factura
                    </button>
                  )}
                  {!esNc && puedePagar && !frenada && sinFactura.some((x) => x.empresaId === f.empresaId && x.proveedorId === f.proveedorId) && (
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation()
                        setVincular({ facturaId: f.id })
                      }}
                      className={`${claseBtn('discreto', true)} mt-2 mr-2`}
                    >
                      Vincular pago sin factura
                    </button>
                  )}
                  {!esNc && puedeMarcarPagada && !frenada && (
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation()
                        setMarcarPagadas([f.id])
                      }}
                      className={`${claseBtn('discreto', true)} mt-2 mr-2`}
                    >
                      Marcar como pagada
                    </button>
                  )}
                  {!esNc && puedePagar && (
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation()
                        setFormaPago(f)
                      }}
                      className={`${claseBtn('discreto', true)} mt-2 mr-2`}
                    >
                      Forma de pago
                    </button>
                  )}
                  {puedeXubio && e.erp === 'XUBIO' && (f.estadoXubio === 'PENDIENTE' || f.estadoXubio === 'ERROR') && (
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation()
                        void subirFacturaXubio(f.id)
                      }}
                      className={`${claseBtn('discreto', true)} mt-2`}
                    >
                      {f.estadoXubio === 'ERROR' ? 'Reintentar subida a Xubio' : modo === 'demo' ? 'Subir a Xubio (simulado)' : 'Subir a Xubio'}
                    </button>
                  )}
                  {botonCorregirXubio(f, 'mt-2 ml-2')}
                </div>
                <div className="text-right">
                  {!esNc && <BotonVerFactura factura={f} />}
                  <p className="cifra text-xl">{money(esNc ? (f.saldoNc ?? f.total) : pendiente(f))}</p>
                  {!esNc && f.pagadoPct > 0 && <p className="text-[0.625rem] text-seco">saldo · de {money(f.total)}</p>}
                  <p className="text-[0.625rem] text-seco">vence {fecha(f.vencimiento)}</p>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {tab === 'PAGADAS' && (
        <div className="space-y-2">
          {pagadas.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Chips
                valor={pagEstado}
                onChange={(v) => setPagEstado(v as typeof pagEstado)}
                opciones={[
                  { value: 'TODAS', label: 'Todas' },
                  { value: 'PENDIENTE', label: '🕓 Pendientes' },
                  { value: 'CONTABILIZADA', label: '✅ Contabilizadas' },
                  { value: 'NO_CONTABILIZADA', label: '⚠️ No contabilizadas' },
                ]}
              />
              <span className="text-seco mx-1">|</span>
              <span className="text-xs text-seco">Cargadas en:</span>
              <Desplegable
                compacto
                value={pagDias}
                onChange={(v) => {
                  setPagDias(v as typeof pagDias)
                  if (v !== 'custom') setPagRango(null)
                }}
                title="Cargadas en"
                opciones={[
                  { value: '0', label: 'Cualquier fecha' },
                  { value: '1', label: 'Hoy' },
                  { value: '7', label: 'Últimos 7 días' },
                  { value: '30', label: 'Últimos 30 días' },
                  { value: 'custom', label: 'Período personalizado…' },
                ]}
              />
              {pagDias === 'custom' && (
                <>
                  <input type="date" value={pagDesde} onChange={(e) => setPagDesde(e.target.value)} className={`${inputCls} w-auto`} aria-label="Desde" />
                  <span className="text-xs text-seco">-</span>
                  <input type="date" value={pagHasta} onChange={(e) => setPagHasta(e.target.value)} className={`${inputCls} w-auto`} aria-label="Hasta" />
                  <Btn variant="secundario" chico disabled={!pagDesde || !pagHasta} onClick={() => setPagRango({ desde: pagDesde, hasta: pagHasta })}>
                    Buscar
                  </Btn>
                </>
              )}
              <span className="text-seco mx-1">|</span>
              <span className="text-xs text-seco">Tipo de pago:</span>
              <Chips
                valor={pagTipo}
                onChange={(v) => setPagTipo(v as typeof pagTipo)}
                opciones={[
                  { value: 'TODOS', label: 'Todos' },
                  { value: 'CUENTA_CORRIENTE', label: 'Cta. Cte.' },
                  { value: 'ANTICIPADO', label: 'Anticipado' },
                ]}
              />
            </div>
          )}
          {pagadas.length > 0 && filtro.barra}
          {puedePagar && pagadas.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-seco">Marcá las facturas pagadas para armar los mails a los proveedores. El sistema no los envía: se abren en tu Gmail.</p>
              <Btn disabled={selPagadas.length === 0} onClick={() => setMailsModal(selPagadas)}>
                Preparar mails{selPagadas.length ? ` (${selPagadas.length})` : ''}
              </Btn>
            </div>
          )}
          {pagadas.length === 0 && <Empty texto="Todavía no hay facturas pagadas." />}
          {pagadas.length > 0 && filtro.visibles.length === 0 && <Empty texto="Nada coincide con la búsqueda o los filtros." />}
          {filtro.visibles.map((f) => {
            const p = proveedor(f.proveedorId)
            const pg = pagos.find((x) => x.facturaIds.includes(f.id) && x.estado !== 'ANULADO')
            const marcadaMail = selPagadas.includes(f.id)
            return (
              <div
                key={f.id}
                onClick={() => puedePagar && setSelPagadas((s) => (s.includes(f.id) ? s.filter((x) => x !== f.id) : [...s, f.id]))}
                className={`flex items-center gap-4 px-4 py-3 rounded-tarjeta border ${puedePagar ? 'cursor-pointer' : ''} ${marcadaMail ? 'border-dorado bg-dorado/10' : 'border-borde bg-pino'}`}
              >
                {puedePagar && <input type="checkbox" readOnly checked={marcadaMail} className="accent-dorado w-4 h-4" aria-label="Elegir para el mail" />}
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-0.5">
                    <Badge tone="dorado">{empresa(f.empresaId).corto}</Badge>
                    <Badge tone="verde">Pagada</Badge>
                    {!pg ? <Badge tone="azul">Tarjeta de crédito</Badge> : pg.estado === 'CONTABILIZADO' ? <Badge tone="verde">{pg.xubioId === 'CARGADO_A_MANO' ? 'Pago cargado a mano en Xubio' : `Pago contabilizado ${pg.xubioId ?? ''}`}</Badge> : <Badge tone="naranja">Para contabilizar</Badge>}
                    {f.estadoXubio === 'ERROR' && empresa(f.empresaId).erp === 'XUBIO' && <Badge tone="rojo">La factura no subió a Xubio</Badge>}
                    {f.mailEnviado ? <Badge tone="azul" title={f.mailEnviado}>Mail preparado</Badge> : pg?.mailProveedorEnviado && <Badge tone="azul">Mail al proveedor</Badge>}
                  </div>
                  <p className="font-semibold truncate">{p?.nombre ?? f.proveedorId}</p>
                  <p className="text-xs text-seco">
                    {f.tipo} {nroComprobante(f.puntoVenta, f.numero)} ·{' '}
                    {pg ? `pagada el ${fecha(pg.fecha)} por ${pg.cargadoPor} · ${pg.medio}` : `Tarjeta de crédito · pagada el ${fecha(f.fechaPago)}`}
                  </p>
                  {f.estadoXubio === 'ERROR' && empresa(f.empresaId).erp === 'XUBIO' && (
                    <>
                      {f.xubioError && <p className="text-[0.6875rem] text-error mt-0.5">Xubio: {f.xubioError}</p>}
                      {puedeXubio && (
                        <button
                          onClick={(ev) => {
                            ev.stopPropagation()
                            void subirFacturaXubio(f.id)
                          }}
                          className={`${claseBtn('discreto', true)} mt-1 mb-1`}
                        >
                          Reintentar subida a Xubio
                        </button>
                      )}
                      {botonCorregirXubio(f, 'mt-1 mb-1 ml-2')}
                    </>
                  )}
                  {puedePagar && (
                    <div className="flex flex-wrap gap-3 mt-0.5 text-[0.6875rem]">
                      <button
                        className={claseBtn('discreto', true)}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setMailsModal([f.id])
                        }}
                      >
                        ✉️ Preparar en Gmail
                      </button>
                    </div>
                  )}
                  {puedePagar && pg && (
                    <div className="flex flex-wrap gap-3 mt-0.5 text-[0.6875rem]">
                      <button
                        className={`${claseBtn('discreto', true)}`}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setAdjuntar(pg)
                        }}
                      >
                        {pg.comprobante || pg.comprobanteUrl ? 'Cambiar comprobante' : 'Adjuntar comprobante'}
                      </button>
                      {pg.comprobante && (
                        <button
                          className={`${claseBtn('peligro', true)}`}
                          onClick={(ev) => {
                            ev.stopPropagation()
                            if (window.confirm('¿Quitar el comprobante de este pago? El archivo no se borra, pero el pago queda sin comprobante.')) void quitarComprobantePago(pg.id)
                          }}
                        >
                          Quitar comprobante
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="text-right">
                  <BotonVerFactura factura={f} />
                  <p className="cifra text-xl">{money(f.total)}</p>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {tab === 'NOTAS_CREDITO' && (
        <div className="space-y-2">
          <p className="text-xs text-seco">Una nota de crédito no se paga: se aplica a una factura del mismo proveedor y de la misma empresa, y la factura baja por ese importe.</p>
          {notasCredito.length > 0 && filtroNc.barra}
          {notasCredito.length === 0 && <Empty texto="No hay notas de crédito aprobadas." />}
          {notasCredito.length > 0 && filtroNc.visibles.length === 0 && <Empty texto="Nada coincide con la búsqueda o los filtros." />}
          {filtroNc.visibles.map((f) => {
            const saldo = f.saldoNc ?? f.total
            const aplicada = saldo <= 0.009
            const e = empresa(f.empresaId)
            const xubio = ESTADO_XUBIO[f.estadoXubio] ?? { label: f.estadoXubio, tone: 'neutro' as const }
            return (
              <div key={f.id} className="flex items-center gap-4 px-4 py-3 rounded-tarjeta border border-borde bg-pino">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-0.5">
                    {filtroNc.esNueva(f) && <Badge tone="azul">Nueva</Badge>}
                    <Badge tone="dorado">{e.corto}</Badge>
                    <Badge tone={aplicada ? 'neutro' : 'verde'}>{aplicada ? 'Aplicada del todo' : `Saldo ${money(saldo)}`}</Badge>
                    <Badge tone={xubio.tone}>{xubio.label}</Badge>
                    {f.ncAplicadas && f.ncAplicadas.length > 0 && <Badge tone="azul">{f.ncAplicadas.length} aplicación(es)</Badge>}
                  </div>
                  <p className="font-semibold truncate">{proveedor(f.proveedorId)?.nombre ?? f.proveedorId}</p>
                  <p className="text-xs text-seco">
                    {f.tipo} {nroComprobante(f.puntoVenta, f.numero)} · emitida {fecha(f.fecha)} · {f.cuentaContable}
                  </p>
                  {f.xubioError && <p className="text-[0.6875rem] text-error mt-0.5">Xubio: {f.xubioError}</p>}
                  {puedePagar && !aplicada && (
                    <button onClick={() => setNcModal(f.id)} className={`${claseBtn('discreto', true)} mt-2 mr-2`}>
                      Aplicar a una factura
                    </button>
                  )}
                  {puedeXubio && e.erp === 'XUBIO' && (f.estadoXubio === 'PENDIENTE' || f.estadoXubio === 'ERROR') && (
                    <button onClick={() => void subirFacturaXubio(f.id)} className={`${claseBtn('discreto', true)} mt-2`}>
                      {f.estadoXubio === 'ERROR' ? 'Reintentar subida a Xubio' : modo === 'demo' ? 'Subir a Xubio (simulado)' : 'Subir a Xubio'}
                    </button>
                  )}
                  {botonCorregirXubio(f, 'mt-2 ml-2')}
                </div>
                <div className="text-right">
                  <p className="cifra text-xl">{money(saldo)}</p>
                  <p className="text-[0.625rem] text-seco">de {money(f.total)}</p>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {tab === 'SIN_FACTURA' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-seco max-w-3xl">
              Pagos que Tesorería cargó sabiendo que la factura va a llegar. Cuando la factura llega y se aprueba, se vinculan a mano (desde acá o desde la factura en «2. Para pagar»): la factura baja por lo pagado.
            </p>
            <SelectorEmpresa value={empresaLista} onChange={setEmpresaLista} ids={sinFactura.map((p) => p.empresaId)} />
          </div>
          {sinFactura.length === 0 && <Empty texto="No hay pagos esperando factura." />}
          {sinFactura.length > 0 && sinFacturaVista.length === 0 && <Empty texto="No hay pagos esperando factura de esta empresa." />}
          {sinFacturaVista.map((p) => {
            const prov = proveedor(p.proveedorId)
            const dias = Math.max(0, Math.floor((Date.now() - new Date(p.cargadoEn).getTime()) / 86400000))
            return (
              <div key={p.id} className="flex items-center gap-4 px-4 py-3 rounded-tarjeta border border-borde bg-pino">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-0.5">
                    <Badge tone="dorado">{empresa(p.empresaId).corto}</Badge>
                    <Badge tone="naranja">
                      Espera factura · {dias} día{dias === 1 ? '' : 's'}
                    </Badge>
                    <Badge>{p.medio}</Badge>
                    {p.gestion === 'HOJA' && (hojaActiva ? <Badge title="Viene de la hoja del Apps Script: se vincula y se corrige allá.">De la hoja</Badge> : <Badge title="Venía del sistema anterior (la hoja del Apps Script). Acá se trabaja como cualquier otro pago.">Venía del sistema anterior</Badge>)}
                    {p.posibleDuplicado && (
                      <Badge tone="rojo" title={p.posibleDuplicado}>
                        Posible duplicado
                      </Badge>
                    )}
                  </div>
                  <p className="font-semibold truncate">{prov?.nombre ?? p.proveedorDestino ?? 'Sin proveedor'}</p>
                  <p className="text-xs text-seco">
                    {fecha(p.fecha)} · {p.cuentaOrigen || 'sin cuenta de origen'}
                    {p.numeroCheque ? ` · cheque ${p.numeroCheque}` : ''}
                    {p.estado === 'CONTABILIZADO' ? ' · ya en Xubio' : ''}
                  </p>
                  {puedePagar && (p.gestion !== 'HOJA' || !hojaActiva) && (
                    <div className="flex flex-wrap gap-3 mt-0.5 text-[0.6875rem]">
                      <button className={`${claseBtn('discreto', true)}`} onClick={() => setVincular({ pagoId: p.id })}>
                        Vincular a una factura
                      </button>
                      <button className={`${claseBtn('discreto', true)}`} onClick={() => setCorregir(p)}>
                        Corregir proveedor
                      </button>
                    </div>
                  )}
                </div>
                <p className="cifra text-xl">{money(p.importe)}</p>
              </div>
            )
          })}
        </div>
      )}

      {tab === 'FALTA_COMPROBANTE' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-seco max-w-3xl">Facturas que Administración aprobó diciendo que ya estaban pagadas y a las que todavía les falta el comprobante del pago. Se completan sin crear otro pago.</p>
            <SelectorEmpresa value={empresaLista} onChange={setEmpresaLista} ids={[...yaPagadasSinPago.map((f) => f.empresaId), ...pagosFaltaComprobante.map((p) => p.empresaId)]} />
          </div>
          {nFaltaComprobante === 0 && <Empty texto={empresaLista ? 'No hay pagos esperando comprobante de esta empresa.' : 'No hay pagos esperando comprobante.'} />}
          {yaPagadasVista.map((fa) => (
            <div key={fa.id} className="flex items-center gap-4 px-4 py-3 rounded-tarjeta border border-borde bg-pino">
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-0.5">
                  <Badge tone="dorado">{empresa(fa.empresaId).corto}</Badge>
                  <Badge tone="naranja">Falta el banco y el comprobante</Badge>
                </div>
                <p className="font-semibold truncate">{proveedor(fa.proveedorId)?.nombre ?? fa.proveedorId}</p>
                <p className="text-xs text-seco">
                  {fa.tipo} {nroComprobante(fa.puntoVenta, fa.numero)} · {fa.yaPagadaSegunAdmin}
                </p>
                {puedePagar && (
                  <button className={`${claseBtn('discreto', true)} mt-2`} onClick={() => setModal({ facturaIds: [fa.id] })}>
                    Cargar el pago con su comprobante
                  </button>
                )}
              </div>
              <p className="cifra text-xl">{money(pendiente(fa))}</p>
            </div>
          ))}
          {faltaComprobanteVista.map((p) => (
            <div key={p.id} className="flex items-center gap-4 px-4 py-3 rounded-tarjeta border border-borde bg-pino">
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-0.5">
                  <Badge tone="dorado">{empresa(p.empresaId).corto}</Badge>
                  <Badge tone="naranja">{p.cuentaOrigen ? 'Falta el comprobante' : 'Falta el banco y el comprobante'}</Badge>
                  <Badge>{p.medio}</Badge>
                  {p.estado === 'CONTABILIZADO' && <Badge tone="verde">Pago ya cargado en Xubio</Badge>}
                  {facturas.some((f) => p.facturaIds.includes(f.id) && f.estadoXubio === 'ERROR' && empresa(f.empresaId).erp === 'XUBIO') && <Badge tone="rojo">La factura no subió a Xubio: reintentala en «3. Pagadas»</Badge>}
                </div>
                <p className="font-semibold truncate">{proveedor(p.proveedorId)?.nombre ?? p.proveedorDestino ?? 'Sin proveedor'}</p>
                <p className="text-xs text-seco">
                  {p.descripcion} · pagado el {fecha(p.fecha)}
                  {p.cuentaOrigen ? ` · ${p.cuentaOrigen}` : ''}
                </p>
                {puedePagar && (
                  <button className={`${claseBtn('discreto', true)} mt-2`} onClick={() => setAdjuntar(p)}>
                    Adjuntar el comprobante
                  </button>
                )}
              </div>
              <p className="cifra text-xl">{money(p.importe)}</p>
            </div>
          ))}
        </div>
      )}

      {confirmarCuit && <ModalConfirmarCuit factura={confirmarCuit} onClose={() => setConfirmarCuit(null)} />}
      {marcarPagadas && (
        <ModalMarcarPagadas
          facturaIds={marcarPagadas}
          onClose={() => setMarcarPagadas(null)}
          onHecho={(ids) => setSel((s) => s.filter((x) => !ids.includes(x)))}
        />
      )}
      {corregirXubio && <ModalCorregirXubio factura={corregirXubio} onClose={() => setCorregirXubio(null)} />}
      {vincular && <ModalVincular pagoId={vincular.pagoId} facturaId={vincular.facturaId} onClose={() => setVincular(null)} />}
      {corregir && <ModalCorregirProveedor pago={corregir} onClose={() => setCorregir(null)} />}
      {adjuntar && <ModalAdjuntarComprobante pago={adjuntar} onClose={() => setAdjuntar(null)} />}
      {metodosModal && <ModalMetodosPago factura={metodosModal} onClose={() => setMetodosModal(null)} />}
      {formaPago && <ModalFormaPago factura={formaPago} onClose={() => setFormaPago(null)} />}
      {ncModal && <ModalAplicarNc ncId={ncModal} onClose={() => setNcModal(null)} />}
      {mailsModal && (
        <ModalMails
          facturaIds={mailsModal}
          onClose={() => {
            setMailsModal(null)
            setSelPagadas([])
          }}
        />
      )}

      {modal && (
        <ModalCargarPago
          facturaIds={modal.facturaIds}
          onClose={() => {
            setModal(null)
            setSel([])
          }}
        />
      )}
    </div>
  )
}

const esNotaCredito = (f: Factura) => f.tipo.startsWith('Nota de Cr')

/** Abre el comprobante de la factura: el archivo guardado o, en las copiadas de la planilla, su enlace de Drive. Sin ninguno, no hay botón. */
function BotonVerFactura({ factura }: { factura: Factura }) {
  const { abrirArchivo } = useStore()
  const clase = `${claseBtn('discreto', true)} mb-1`
  if (factura.pdfPath)
    return (
      <button
        type="button"
        onClick={(ev) => {
          ev.stopPropagation()
          void abrirArchivo('facturas', factura.pdfPath!)
        }}
        className={clase}
      >
        Ver factura
      </button>
    )
  if (!factura.driveUrl?.startsWith('https://')) return null
  return (
    <a href={factura.driveUrl} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()} className={clase}>
      Ver factura
    </a>
  )
}

/** [punto de venta, número] de una NC por su id (para mostrar su N°). */
function numeroNc(facturas: Factura[], ncId: string): [number, number] {
  const nc = facturas.find((x) => x.id === ncId)
  return nc ? [nc.puntoVenta, nc.numero] : [0, 0]
}

/** Aviso de T-124 del Apps Script: el proveedor tiene notas de crédito sin aplicar (para no pagar de más). */
function NcSinAplicar({ info, empresaNombre }: { info: { total: number; items: { num: string; empresaId: string }[] }; empresaNombre: (id: string) => string }) {
  return (
    <Aviso tipo="advertencia" compacto className="mt-2">
      <span>
        <b>
          Este proveedor tiene {info.items.length} NC sin aplicar por {money(info.total)}
        </b>{' '}
        ({info.items.map((x) => `${x.num} · ${empresaNombre(x.empresaId)}`).join('; ')}). Aplicala desde la pestaña Notas de crédito antes de pagar.
      </span>
    </Aviso>
  )
}

/** Botones redondos de filtro (los sub-filtros de Para pagar y Pagadas del Apps Script). */
function Chips({ valor, onChange, opciones }: { valor: string; onChange: (v: string) => void; opciones: { value: string; label: string }[] }) {
  return (
    <>
      {opciones.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`px-3 py-1 rounded-full text-xs font-semibold border ${valor === o.value ? 'bg-dorado text-botella border-dorado' : 'border-borde text-crema hover:border-dorado'}`}
        >
          {o.label}
        </button>
      ))}
    </>
  )
}

/** Mails a proveedores (MailsProveedores.gs): uno por proveedor, se abren en el Gmail de Tesorería. */
function ModalMails({ facturaIds, onClose }: { facturaIds: string[]; onClose: () => void }) {
  const { facturas, pagos, catalogos, linksComprobantes, guardarEmailProveedor, marcarMailPreparado } = useStore()
  const [mails, setMails] = useState<MailProveedor[] | null>(null)
  const [para, setPara] = useState<Record<string, string>>({})
  const [asuntos, setAsuntos] = useState<Record<string, string>>({})
  const [textos, setTextos] = useState<Record<string, string>>({})
  const [abiertos, setAbiertos] = useState<string[]>([])
  useEffect(() => {
    let vivo = true
    const elegidas = facturas.filter((f) => facturaIds.includes(f.id))
    const directos = pagos.filter((p) => p.estado !== 'ANULADO' && p.facturaIds.some((id) => facturaIds.includes(id)))
    const cheques = new Set(directos.map((p) => p.numeroCheque).filter(Boolean))
    const involucrados = pagos.filter((p) => p.estado !== 'ANULADO' && (directos.includes(p) || (p.numeroCheque && cheques.has(p.numeroCheque))))
    void linksComprobantes(involucrados).then((links) => {
      if (!vivo) return
      const ncAplicadas = Object.fromEntries(facturas.filter((f) => f.ncAplicadas?.length).map((f) => [f.id, f.ncAplicadas!]))
      const m = armarMails({ facturas: elegidas, todas: facturas, pagos, proveedores: catalogos.proveedores, empresas: catalogos.empresas, ncAplicadas, links })
      setMails(m)
      setPara(Object.fromEntries(m.map((x) => [x.clave, x.to])))
      setAsuntos(Object.fromEntries(m.map((x) => [x.clave, x.subject])))
      setTextos(Object.fromEntries(m.map((x) => [x.clave, x.body])))
    })
    return () => {
      vivo = false
    }
    // Se arma una vez al abrir: si se recargan los datos (al guardar un mail), no se pierde lo escrito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <Modal titulo="Mails a proveedores" onClose={onClose} ancho="max-w-3xl">
      {!mails ? (
        <p className="text-sm text-seco">Armando los mails…</p>
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-seco">
            {mails.length} mail{mails.length === 1 ? '' : 's'}. Revisá los datos y tocá "Abrir en Gmail": se abre tu Gmail con el mail armado y lo enviás vos desde ahí. Los comprobantes van como link en el texto. Si escribís un mail nuevo de proveedor, queda guardado.
          </p>
          {mails.map((m) => {
            const to = para[m.clave] ?? ''
            const cambio = to.trim() !== m.to
            const valido = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to.trim())
            const hecho = abiertos.includes(m.clave)
            const asunto = asuntos[m.clave] ?? m.subject
            const texto = textos[m.clave] ?? m.body
            const editado = { ...m, subject: asunto, body: texto }
            return (
              <div key={m.clave} className={`rounded-tarjeta border p-4 space-y-3 ${hecho ? 'border-dorado/60' : 'border-borde'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">{m.proveedor || 'Proveedor sin nombre'}</p>
                  <Badge tone="dorado">{m.empresa}</Badge>
                  {m.sinComprobante && <Badge tone="naranja">Sin comprobante adjunto</Badge>}
                  {hecho && <Badge tone="verde">Abierto en Gmail</Badge>}
                </div>
                <Aviso tipo="info" compacto>
                  Se tiene que enviar desde <b>{m.from}</b>. Cuando se abra Gmail, mirá arriba a la derecha (o el campo "De") que sea esa cuenta. Si es otra, no lo envíes: abrí esa cuenta en Chrome y volvé a tocar "Abrir en Gmail".
                </Aviso>
                {!m.to && (
                  <Aviso tipo="advertencia" compacto>
                    Este proveedor no tiene mail cargado. Escribilo y queda guardado para la próxima.
                  </Aviso>
                )}
                {m.sinComprobante && (
                  <Aviso tipo="advertencia" compacto>
                    No encontré comprobante de pago cargado: adjuntalo en Gmail o cargalo antes en el sistema.
                  </Aviso>
                )}
                <div className="grid sm:grid-cols-2 gap-3">
                  <Field label="Para" marcado={valido ? undefined : 'falta'} hint={m.to ? undefined : 'No hay mail de este proveedor: escribilo y queda guardado'}>
                    <div className="flex gap-2">
                      <input id={`para-${m.clave}`} value={to} onChange={(ev) => setPara((p) => ({ ...p, [m.clave]: ev.target.value }))} className={inputCls} placeholder="mail@proveedor.com" />
                      {cambio && valido && (
                        <Btn variant="secundario" onClick={() => void guardarEmailProveedor(m.proveedorId, to.trim())}>
                          Guardar
                        </Btn>
                      )}
                    </div>
                  </Field>
                  <Field label="De">
                    <p className="text-sm py-2">{m.from}</p>
                  </Field>
                </div>
                <Field label="Asunto">
                  <input value={asunto} onChange={(ev) => setAsuntos((a) => ({ ...a, [m.clave]: ev.target.value }))} className={inputCls} />
                </Field>
                <Field label="Texto">
                  <textarea value={texto} rows={8} onChange={(ev) => setTextos((a) => ({ ...a, [m.clave]: ev.target.value }))} className={`${inputCls} font-sans`} />
                </Field>
                <div className="flex justify-end">
                  {valido ? (
                    <a
                      href={linkGmail(editado, to.trim())}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => {
                        setAbiertos((a) => (a.includes(m.clave) ? a : [...a, m.clave]))
                        // Igual que el Apps Script: si se escribió un mail nuevo, queda guardado para la próxima.
                        if (cambio && m.proveedorId) void guardarEmailProveedor(m.proveedorId, to.trim())
                        void marcarMailPreparado(m.facturaIds)
                      }}
                      className={claseBtn('primario')}
                    >
                      Abrir en Gmail
                    </a>
                  ) : (
                    <Aviso tipo="error" compacto>Falta el mail del proveedor</Aviso>
                  )}
                </div>
              </div>
            )
          })}
          <div className="flex justify-end">
            <Btn variant="secundario" onClick={onClose}>
              Cerrar
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** Aplicar una nota de crédito (aplicarNotaCreditoAFactura del Apps Script): mismo proveedor y empresa. */
function ModalAplicarNc({ ncId, onClose }: { ncId: string; onClose: () => void }) {
  const { facturas, proveedor, aplicarNotaCredito } = useStore()
  const nc = facturas.find((f) => f.id === ncId)
  const candidatas = facturas.filter(
    (f) => nc && f.id !== nc.id && !esNotaCredito(f) && f.empresaId === nc.empresaId && f.proveedorId === nc.proveedorId && (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL'),
  )
  const [facturaId, setFacturaId] = useState(candidatas[0]?.id ?? '')
  const saldo = nc ? (nc.saldoNc ?? nc.total) : 0
  const destino = candidatas.find((f) => f.id === facturaId)
  const tope = destino ? Math.min(saldo, pendiente(destino)) : saldo
  const [importe, setImporte] = useState(tope)
  const [guardando, setGuardando] = useState(false)
  if (!nc) return null
  const excede = importe > tope + 0.001
  return (
    <Modal titulo="Aplicar nota de crédito" onClose={onClose} ancho="max-w-lg">
      <div className="space-y-4">
        <p className="text-sm text-seco">
          {proveedor(nc.proveedorId)?.nombre} · NC {nroComprobante(nc.puntoVenta, nc.numero)} · saldo {money(saldo)}
        </p>
        {candidatas.length === 0 ? (
          <Empty texto="No hay facturas para pagar de este proveedor en esta empresa." />
        ) : (
          <>
            <Field label="Factura">
              <Desplegable
                value={facturaId}
                onChange={(v) => {
                  setFacturaId(v)
                  const f = candidatas.find((x) => x.id === v)
                  if (f) setImporte(Math.min(saldo, pendiente(f)))
                }}
                opciones={candidatas.map((f) => ({ value: f.id, label: `${f.tipo} ${nroComprobante(f.puntoVenta, f.numero)} · pendiente ${money(pendiente(f))}` }))}
              />
            </Field>
            <Field label="Importe a aplicar" hint={`Hasta ${money(tope)}`} marcado={excede ? 'falta' : undefined}>
              <input id="nc-importe" type="number" step="0.01" value={importe} onChange={(ev) => setImporte(Number(ev.target.value))} className={inputCls} />
            </Field>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            disabled={!destino || !(importe > 0) || excede || guardando}
            onClick={async () => {
              setGuardando(true)
              const ok = await aplicarNotaCredito(nc.id, facturaId, importe)
              setGuardando(false)
              if (ok) onClose()
            }}
          >
            Aplicar
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

/** Registrar como pagadas, sin comprobante, facturas ya aprobadas que se pagaron y nadie cargó (0074). */
function ModalMarcarPagadas({ facturaIds, onClose, onHecho }: { facturaIds: string[]; onClose: () => void; onHecho: (ids: string[]) => void }) {
  const { facturas, pagos, proveedor, empresa, catalogos, marcarFacturasYaPagadas } = useStore()
  // La lista se fija al abrir: las que quedan pagadas salen de "Para pagar", pero acá se sigue sabiendo cuáles eran.
  const [elegidas] = useState(() => facturas.filter((f) => facturaIds.includes(f.id)))
  const [pendientes, setPendientes] = useState(() => elegidas.map((f) => f.id))
  const [errores, setErrores] = useState<{ id: string; error: string }[]>([])
  // Vacía a propósito: con la fecha real el pago se une solo al débito del extracto.
  const [fechaPago, setFechaPago] = useState('')
  const [medio, setMedio] = useState<MetodoPago>('TRANSFERENCIA')
  const [cuentaOrigen, setCuentaOrigen] = useState('')
  const [yaEnXubio, setYaEnXubio] = useState(false)
  const [obs, setObs] = useState('')
  const [enviando, setEnviando] = useState(false)
  const lista = elegidas.filter((f) => pendientes.includes(f.id))
  const empresas = [...new Set(lista.map((f) => f.empresaId))]
  const esXubio = lista.length > 0 && lista.every((f) => empresa(f.empresaId).erp === 'XUBIO')
  // Los cheques no se marcan desde acá (0074).
  const medios = MEDIOS.filter((m) => m !== 'CHEQUE' && m !== 'ECHEQ')
  // Contra el pago doble: las que tienen un pago sin factura del mismo proveedor solo se mandan si se confirma que es otro.
  const [confirmadas, setConfirmadas] = useState<string[]>([])
  const sinFacturaDe = (f: Factura) => pagos.filter((p) => esperaFactura(p) && p.empresaId === f.empresaId && p.proveedorId === f.proveedorId)
  const aMandar = lista.filter((f) => confirmadas.includes(f.id) || !sinFacturaDe(f).length)
  const fechaMala = !fechaPago || fechaPago > iso(new Date())
  const numeroDe = (id: string) => {
    const f = elegidas.find((x) => x.id === id)
    return f ? nroComprobante(f.puntoVenta, f.numero) : id
  }
  async function confirmar() {
    setEnviando(true)
    const mandadas = aMandar.map((f) => f.id)
    const r = await marcarFacturasYaPagadas(mandadas, {
      medio,
      fecha: fechaPago,
      yaEnXubio: esXubio && yaEnXubio,
      cuentaOrigen: empresas.length === 1 ? cuentaOrigen.trim() || undefined : undefined,
      observaciones: obs.trim() || undefined,
    }, confirmadas)
    setEnviando(false)
    const fallaron = r.errores.map((e) => e.id)
    const hechas = mandadas.filter((id) => !fallaron.includes(id))
    onHecho(hechas)
    const quedan = pendientes.filter((id) => !hechas.includes(id))
    if (!quedan.length) return onClose()
    setErrores(r.errores)
    setPendientes(quedan)
  }
  return (
    <Modal titulo="Marcar como pagadas" onClose={onClose} ancho="max-w-xl">
      <div className="space-y-4">
        <p className="text-xs text-seco">Para pagos que ya se hicieron y no se registraron. Quedan en «Falta comprobante» por si después se adjunta.</p>
        <div className="max-h-64 overflow-y-auto rounded-control border border-borde divide-y divide-borde/60">
          {lista.map((f) => {
            const otros = sinFacturaDe(f)
            const confirmada = confirmadas.includes(f.id)
            return (
              <div key={f.id} className="px-3 py-2 text-xs space-y-1.5">
                <div className="flex items-center gap-3">
                  <span className="flex-1 truncate">
                    {proveedor(f.proveedorId)?.nombre ?? f.proveedorId} · {nroComprobante(f.puntoVenta, f.numero)} · {empresa(f.empresaId).corto}
                  </span>
                  <span className="font-semibold">{money(pendiente(f))}</span>
                </div>
                {otros.length > 0 && (
                  <>
                    <p className="text-aviso">
                      Hay un pago cargado sin factura de este proveedor ({otros.slice(0, 3).map((p) => `${money(p.importe)} del ${fecha(p.fecha)}`).join('; ')}). Si es el de esta factura, usá «Vincular pago sin factura».
                      {!confirmada && <b> No marcada: tiene un pago sin factura.</b>}
                    </p>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={confirmada} onChange={(ev) => setConfirmadas((c) => (ev.target.checked ? [...c, f.id] : c.filter((x) => x !== f.id)))} />
                      Es otro pago: marcarla igual
                    </label>
                  </>
                )}
              </div>
            )
          })}
        </div>
        <p className="text-sm text-right">
          Total a marcar: <b>{money(aMandar.reduce((a, f) => a + pendiente(f), 0))}</b>
        </p>
        {errores.length > 0 && (
          <Aviso tipo="error" compacto>
            No se pudieron marcar: {errores.map((e) => `${numeroDe(e.id)}: ${e.error}`).join(' · ')}
          </Aviso>
        )}
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Fecha de pago" marcado={fechaMala ? 'falta' : undefined} hint="La fecha en que salió la plata. Si el débito ya está en el extracto, con la fecha real el pago se une solo a ese movimiento.">
            <input type="date" max={iso(new Date())} value={fechaPago} onChange={(ev) => setFechaPago(ev.target.value)} className={inputCls} />
          </Field>
          <Field label="Medio" comoDiv>
            <Desplegable value={medio} onChange={(v) => setMedio(v as MetodoPago)} opciones={medios.map((m) => ({ value: m, label: m }))} />
          </Field>
        </div>
        {empresas.length === 1 && (
          <Field label="Cuenta de origen" comoDiv hint="Opcional: vacía si no lo sabés.">
            <Combo value={cuentaOrigen} onChange={setCuentaOrigen} opciones={cuentasOrigenDe(catalogos.cuentasOrigen, empresas[0]).map((c) => c.nombre)} />
          </Field>
        )}
        {esXubio && (
          <div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={yaEnXubio} onChange={(ev) => setYaEnXubio(ev.target.checked)} />
              El pago ya está cargado a mano en Xubio (queda contabilizado, no se envía nada)
            </label>
            <p className="text-[0.75rem] text-seco mt-1">Si no la tildás, el pago queda para contabilizar y el Flujo lo sigue contando como egreso pendiente hasta que se contabilice.</p>
          </div>
        )}
        <Field label="Observación">
          <input value={obs} onChange={(ev) => setObs(ev.target.value)} className={inputCls} />
        </Field>
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            {errores.length ? 'Cerrar' : 'Cancelar'}
          </Btn>
          <Btn cargando={enviando} disabled={enviando || fechaMala || aMandar.length === 0} onClick={() => void confirmar()}>
            Marcar como {aMandar.length > 1 ? `pagadas (${aMandar.length})` : 'pagada'}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

/** Corregir una factura aprobada que Xubio rechazó y volver a subirla (0073). La fecha y los importes no se tocan. */
function ModalCorregirXubio({ factura, onClose }: { factura: Factura; onClose: () => void }) {
  const { proveedor, empresa, catalogos, corregirFacturaXubio } = useStore()
  const [cuenta, setCuenta] = useState(factura.cuentaContable ?? '')
  const [tipo, setTipo] = useState<string>(factura.tipo)
  const letraInicial = factura.letra ?? (/ ([A-EM])$/.exec(factura.tipo)?.[1] ?? '')
  const [letra, setLetra] = useState(letraInicial)
  const [puntoVenta, setPuntoVenta] = useState(String(factura.puntoVenta))
  const [numero, setNumero] = useState(String(factura.numero))
  const [fechaContable, setFechaContable] = useState(factura.fechaContable ?? '')
  const [enviando, setEnviando] = useState(false)
  // Una factura no pasa a nota de crédito ni al revés.
  const esNc = esNotaCredito(factura)
  const tipos = [...new Set([factura.tipo, ...TIPOS])].filter((t) => /^nota de cr/i.test(t) === esNc)
  const fueraDeRango = fechaContable !== '' && (fechaContable < factura.fecha.slice(0, 10) || fechaContable > iso(new Date()))
  return (
    <Modal titulo="Corregir y reintentar" onClose={onClose} ancho="max-w-xl">
      <div className="space-y-4">
        <p className="text-sm">
          {proveedor(factura.proveedorId)?.nombre} · {empresa(factura.empresaId).nombre} · del {fecha(factura.fecha)} · {money(factura.total)}
        </p>
        <Aviso tipo="error" compacto>
          Xubio: {factura.xubioError ?? 'no la aceptó (sin detalle)'}
        </Aviso>
        <Field label="Cuenta contable" comoDiv marcado={!cuenta ? 'falta' : undefined}>
          <SelectorCuenta value={cuenta} onChange={setCuenta} opciones={cuentasFactura(catalogos, factura.empresaId)} placeholder="Buscar la cuenta…" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tipo" comoDiv>
            <Desplegable
              value={tipo}
              onChange={(t) => {
                setTipo(t)
                // Al cambiar el tipo, la letra acompaña si el tipo termina en una letra suelta.
                const l = / ([A-EM])$/.exec(t)?.[1]
                if (l) setLetra(l)
              }}
              opciones={tipos.map((t) => ({ value: t, label: t }))}
            />
          </Field>
          <Field label="Letra">
            <input value={letra} maxLength={1} onChange={(ev) => setLetra(ev.target.value.toUpperCase())} className={inputCls} />
          </Field>
          <Field label="Punto de venta">
            <input inputMode="numeric" value={puntoVenta} onChange={(ev) => setPuntoVenta(ev.target.value.replace(/\D/g, ''))} className={inputCls} />
          </Field>
          <Field label="Número" marcado={!(Number(numero) > 0) ? 'falta' : undefined}>
            <input inputMode="numeric" value={numero} onChange={(ev) => setNumero(ev.target.value.replace(/\D/g, ''))} className={inputCls} />
          </Field>
        </div>
        <Field label="Fecha contable" hint="Solo si Xubio la rechazó por el cierre contable. La fecha del comprobante no cambia.">
          <input type="date" value={fechaContable} min={factura.fecha.slice(0, 10)} max={iso(new Date())} onChange={(ev) => setFechaContable(ev.target.value)} className={inputCls} />
        </Field>
        {fueraDeRango && (
          <Aviso tipo="error" compacto>
            La fecha contable tiene que estar entre la fecha del comprobante y hoy.
          </Aviso>
        )}
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            cargando={enviando}
            disabled={!cuenta || !(Number(numero) > 0) || fueraDeRango || enviando}
            onClick={async () => {
              setEnviando(true)
              // Solo lo que cambió: sin cambios, igual se reintenta.
              const ok = await corregirFacturaXubio(factura.id, {
                ...(cuenta !== (factura.cuentaContable ?? '') && { cuentaContable: cuenta }),
                ...(tipo !== factura.tipo && { tipo }),
                ...(letra !== letraInicial && { letra }),
                ...(puntoVenta !== '' && Number(puntoVenta) !== factura.puntoVenta && { puntoVenta: Number(puntoVenta) }),
                ...(Number(numero) !== factura.numero && { numero: Number(numero) }),
                ...(fechaContable !== (factura.fechaContable ?? '') && { fechaContable }),
              })
              setEnviando(false)
              if (ok) onClose()
            }}
          >
            Guardar y reintentar
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

/** Un controller confirma que el CUIT del proveedor es el correcto para esa empresa (otra empresa del grupo u homónimo). */
function ModalConfirmarCuit({ factura, onClose }: { factura: Factura; onClose: () => void }) {
  const { proveedor, empresa, confirmarCuitProveedor } = useStore()
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const p = proveedor(factura.proveedorId)
  return (
    <Modal titulo="Confirmar CUIT del proveedor" onClose={onClose} ancho="max-w-lg">
      <div className="space-y-4">
        <p className="text-sm">
          {p?.nombre} · CUIT {p?.cuit ? fmtCuit(p.cuit) : ''} · {empresa(factura.empresaId).nombre}
        </p>
        <Aviso tipo="error" compacto>{factura.controlCuit?.motivo}</Aviso>
        <p className="text-xs text-seco">Confirmá solo si este CUIT es el correcto para esta empresa. Vale para todas las facturas de este proveedor en esta empresa y queda en la auditoría.</p>
        <Field label="Por qué es el correcto" marcado={!motivo.trim() ? 'falta' : undefined}>
          <input value={motivo} onChange={(ev) => setMotivo(ev.target.value)} className={inputCls} placeholder="Ej.: servicios que Vértice le factura a Beratung" aria-label="Motivo" />
        </Field>
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            disabled={!motivo.trim() || enviando}
            onClick={async () => {
              setEnviando(true)
              const ok = await confirmarCuitProveedor(factura.empresaId, factura.proveedorId, motivo.trim())
              setEnviando(false)
              if (ok) onClose()
            }}
          >
            Confirmar CUIT
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

/** Vincular un pago sin factura a su factura: se elige la factura (desde el pago) o el pago (desde la factura). */
function ModalVincular({ pagoId, facturaId, onClose }: { pagoId?: string; facturaId?: string; onClose: () => void }) {
  const { facturas, pagos, proveedor, empresa, vincularPagoSinFactura, hojaActiva } = useStore()
  const pago = pagos.find((p) => p.id === pagoId)
  const factura = facturas.find((x) => x.id === facturaId)
  const [elegido, setElegido] = useState('')
  const [enviando, setEnviando] = useState(false)
  // Desde el pago: facturas de la misma empresa y proveedor, aprobadas y con saldo. Desde la factura: pagos sin factura del mismo proveedor.
  const facturasPosibles = pago
    ? facturas.filter((f) => f.empresaId === pago.empresaId && (!pago.proveedorId || f.proveedorId === pago.proveedorId) && (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL') && !esNotaCredito(f) && pendiente(f) > 0.009)
    : []
  const pagosPosibles = factura ? pagos.filter((p) => esperaFactura(p) && (p.gestion !== 'HOJA' || !hojaActiva) && p.empresaId === factura.empresaId && p.proveedorId === factura.proveedorId) : []
  const facturaElegida = pago ? facturasPosibles.find((f) => f.id === elegido) : factura
  const pagoElegido = pago ?? pagosPosibles.find((p) => p.id === elegido)
  const frenadaVinculo = !!facturaElegida?.controlCuit?.bloquea
  const sobra = facturaElegida && pagoElegido ? Math.round((pagoElegido.importe - pendiente(facturaElegida)) * 100) / 100 : 0
  const queda = facturaElegida && pagoElegido ? Math.round((pendiente(facturaElegida) - pagoElegido.importe) * 100) / 100 : 0
  async function confirmar() {
    if (!facturaElegida || !pagoElegido) return
    setEnviando(true)
    const ok = await vincularPagoSinFactura(pagoElegido.id, facturaElegida.id)
    setEnviando(false)
    if (ok) onClose()
  }
  return (
    <Modal titulo="Vincular pago sin factura" onClose={onClose} ancho="max-w-xl">
      <div className="space-y-4">
        <div className="rounded-tarjeta border border-borde px-4 py-3 text-sm">
          {pago ? (
            <>
              <p className="font-semibold">
                Pago de {money(pago.importe)} · {fecha(pago.fecha)}
              </p>
              <p className="text-xs text-seco">
                {proveedor(pago.proveedorId)?.nombre ?? pago.proveedorDestino ?? 'Sin proveedor'} · {empresa(pago.empresaId).nombre}
              </p>
            </>
          ) : factura ? (
            <>
              <p className="font-semibold">
                {factura.tipo} {nroComprobante(factura.puntoVenta, factura.numero)} · pendiente {money(pendiente(factura))}
              </p>
              <p className="text-xs text-seco">
                {proveedor(factura.proveedorId)?.nombre} · {empresa(factura.empresaId).nombre}
              </p>
            </>
          ) : null}
        </div>
        <p className="text-xs text-seco">
          {pago ? 'Elegí la factura a la que corresponde.' : 'Elegí el pago que corresponde a esta factura.'} La factura baja por lo pagado y el pago pasa a ser el pago de esa factura; no se crea otro pago ni otro envío a Xubio.
        </p>
        <div className="max-h-64 overflow-y-auto rounded-control border border-borde divide-y divide-borde/60">
          {pago && facturasPosibles.length === 0 && <p className="p-3 text-xs text-seco">No hay facturas aprobadas de este proveedor con saldo. Cuando llegue y se apruebe, se puede vincular desde acá.</p>}
          {!pago && pagosPosibles.length === 0 && <p className="p-3 text-xs text-seco">No hay pagos sin factura de este proveedor.</p>}
          {pago &&
            facturasPosibles.map((f) => (
              <label key={f.id} className={`flex items-center gap-3 px-3 py-2 text-xs cursor-pointer ${elegido === f.id ? 'bg-dorado/10' : 'hover:bg-suave/60'}`}>
                <input type="radio" name="vinculo" checked={elegido === f.id} onChange={() => setElegido(f.id)} className="accent-dorado" />
                <span className="flex-1 truncate">
                  {f.tipo} {nroComprobante(f.puntoVenta, f.numero)} · vence {fecha(f.vencimiento)}
                </span>
                <span className="font-semibold">{money(pendiente(f))}</span>
              </label>
            ))}
          {!pago &&
            pagosPosibles.map((p) => (
              <label key={p.id} className={`flex items-center gap-3 px-3 py-2 text-xs cursor-pointer ${elegido === p.id ? 'bg-dorado/10' : 'hover:bg-suave/60'}`}>
                <input type="radio" name="vinculo" checked={elegido === p.id} onChange={() => setElegido(p.id)} className="accent-dorado" />
                <span className="flex-1 truncate">
                  {fecha(p.fecha)} · {p.medio} · {p.cuentaOrigen || 'sin cuenta'}
                </span>
                <span className="font-semibold">{money(p.importe)}</span>
              </label>
            ))}
        </div>
        {frenadaVinculo && <Aviso tipo="error" compacto>No se puede vincular: {facturaElegida?.controlCuit?.motivo}</Aviso>}
        {elegido && sobra >= 1 && <Aviso tipo="advertencia" compacto>El pago es {money(sobra)} mayor que el saldo de la factura: se aplica el saldo y la diferencia queda anotada en el pago.</Aviso>}
        {elegido && queda >= 1 && <p className="text-xs text-seco">Queda un saldo de {money(queda)} por pagar en la factura.</p>}
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn disabled={!facturaElegida || !pagoElegido || enviando || frenadaVinculo} onClick={() => void confirmar()} title={frenadaVinculo ? 'El CUIT del proveedor no pasa el control' : ''}>
            {enviando ? 'Vinculando…' : 'Vincular'}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

/** Corregir el proveedor de un pago sin factura que todavía no está en Xubio. */
function ModalCorregirProveedor({ pago, onClose }: { pago: Pago; onClose: () => void }) {
  const { catalogos, proveedor, corregirProveedorPago } = useStore()
  const [provId, setProvId] = useState(pago.proveedorId ?? '')
  const [enviando, setEnviando] = useState(false)
  const yaEnXubio = !['CARGADO', 'REVISADO', 'PENDIENTE_RALPHARMA'].includes(pago.estado) || !!pago.envioXubioEn
  return (
    <Modal titulo="Corregir proveedor del pago" onClose={onClose} ancho="max-w-lg">
      <div className="space-y-4">
        <p className="text-sm">
          Pago de {money(pago.importe)} del {fecha(pago.fecha)} · hoy figura a nombre de <span className="font-semibold">{proveedor(pago.proveedorId)?.nombre ?? pago.proveedorDestino ?? 'nadie'}</span>.
        </p>
        {yaEnXubio && <Aviso tipo="error" compacto>Este pago ya está registrado en Xubio. Si quedó con otro proveedor, primero hay que anular esa orden de pago en Xubio.</Aviso>}
        <Field label="Proveedor correcto">
          <Desplegable
            value={provId}
            onChange={setProvId}
            anchoMenu={320}
            opciones={[{ value: '', label: 'Elegí un proveedor' }, ...catalogos.proveedores.map((p) => ({ value: p.id, label: p.nombre, detalle: p.cuit ? fmtCuit(p.cuit) : undefined }))]}
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            disabled={!provId || provId === pago.proveedorId || yaEnXubio || enviando}
            onClick={async () => {
              setEnviando(true)
              const ok = await corregirProveedorPago(pago.id, provId)
              setEnviando(false)
              if (ok) onClose()
            }}
          >
            Guardar proveedor
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

/** Adjuntar (o cambiar) el comprobante de un pago ya cargado. Si el pago no tenía banco, se completa acá. */
function ModalAdjuntarComprobante({ pago, onClose }: { pago: Pago; onClose: () => void }) {
  const { catalogos, adjuntarComprobantePago } = useStore()
  const [archivo, setArchivo] = useState<File | null>(null)
  const [cuenta, setCuenta] = useState('')
  const [enviando, setEnviando] = useState(false)
  const pideBanco = !!pago.faltaComprobante && !pago.cuentaOrigen
  return (
    <Modal titulo={pago.comprobante || pago.comprobanteUrl ? 'Cambiar el comprobante' : 'Adjuntar el comprobante'} onClose={onClose} ancho="max-w-lg">
      <div className="space-y-4">
        <p className="text-sm">
          Pago de {money(pago.importe)} del {fecha(pago.fecha)} · {pago.medio}. No se crea otro pago ni otra orden en Xubio.
        </p>
        <Field label="Comprobante (PDF o captura)" hint="Hasta 4 MB. Si ya tenía uno, se reemplaza.">
          <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" onChange={(e) => setArchivo(e.target.files?.[0] ?? null)} className={inputCls} aria-label="Comprobante" />
        </Field>
        {pideBanco && (
          <Field label="Banco o cuenta desde la que se pagó" marcado={!cuenta ? 'falta' : undefined}>
            <Desplegable value={cuenta} onChange={setCuenta} anchoMenu={300} opciones={cuentasOrigenDe(catalogos.cuentasOrigen, pago.empresaId).map((c) => ({ value: c.nombre, label: c.nombre }))} />
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            disabled={!archivo || (pideBanco && !cuenta) || enviando}
            onClick={async () => {
              setEnviando(true)
              const ok = await adjuntarComprobantePago(pago.id, archivo!, pideBanco ? cuenta : undefined)
              setEnviando(false)
              if (ok) onClose()
            }}
          >
            {enviando ? 'Subiendo…' : 'Adjuntar'}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

const MEDIOS: MetodoPago[] = ['TRANSFERENCIA', 'CHEQUE', 'ECHEQ', 'DEBITO', 'TARJETA', 'CAJA']

/** "Cargar pago" suelto (sin factura todavía), para ponerlo en cualquier pantalla: lo ve quien puede pagar. */
export function BotonCargarPago({ variant, className }: { variant?: 'primario' | 'secundario'; className?: string }) {
  const { usuario } = useStore()
  const [abierto, setAbierto] = useState(false)
  if (!puede(usuario.rol, 'PAGAR')) return null
  return (
    <>
      <Btn variant={variant} className={className} onClick={() => setAbierto(true)} data-testid="cargar-pago">
        Cargar pago
      </Btn>
      {abierto && <ModalCargarPago facturaIds={[]} onClose={() => setAbierto(false)} />}
    </>
  )
}

function ModalCargarPago({ facturaIds, onClose }: { facturaIds: string[]; onClose: () => void }) {
  const { modo, facturas, pagos, catalogos, proveedor, registrarPago, proyeccionesParaPago, leerComprobante, comprobantesEjemplo, subirComprobante, toast } = useStore()
  const ejemplos = useMemo(() => comprobantesEjemplo(), [comprobantesEjemplo])
  const facts = facturas.filter((f) => facturaIds.includes(f.id))
  const [empresaId, setEmpresaId] = useState(facts[0]?.empresaId ?? catalogos.empresas[0]?.id ?? '')
  const [proveedorId, setProveedorId] = useState(facts[0]?.proveedorId ?? '')
  const [archivo, setArchivo] = useState<{ nombre: string } | null>(null)
  const [leyendo, setLeyendo] = useState(false)
  const [lectura, setLectura] = useState<LecturaComprobante | null>(null)
  const [importe, setImporte] = useState<number>(facts.reduce((a, f) => a + pendiente(f), 0))
  const [fechaPago, setFechaPago] = useState(iso(new Date()))
  const [medio, setMedio] = useState<MetodoPago>(facts[0]?.metodoPago ?? 'TRANSFERENCIA')
  const [cuentaOrigen, setCuentaOrigen] = useState('')
  const [bancoLeido, setBancoLeido] = useState('')
  const [bancoDestino, setBancoDestino] = useState('')
  const [nroCheque, setNroCheque] = useState('')
  const [vtoCheque, setVtoCheque] = useState('')
  const [obs, setObs] = useState('')
  const [cuenta, setCuenta] = useState(facts[0]?.cuentaContable ?? '')
  const [sug, setSug] = useState<Sugerencia | null>(null)
  const [editados, setEditados] = useState<Set<string>>(new Set())
  // Empresa y proveedor que se completaron solos desde el comprobante (para marcarlos como leídos por la IA).
  const [iaPuso, setIaPuso] = useState<Set<string>>(new Set())
  // Facturas que se vincularon solas por el comprobante: si se cambia el comprobante, se desvinculan (las que tildó la persona, no).
  const vinculoIA = useRef<string[]>([])
  // El proveedor salió de la factura del mismo importe y no del nombre leído: se avisa para que lo revisen.
  const [provPorImporte, setProvPorImporte] = useState(false)
  // La empresa que estaba antes de que el comprobante la cambiara: vuelve si se cambia el comprobante.
  const empresaAntesIA = useRef<string | null>(null)
  const [guardando, setGuardando] = useState(false)
  // Proyección del Flujo que cubre este pago (solo pagos sin factura): egresos de la empresa, de hoy a 30 días.
  const [proyecciones, setProyecciones] = useState<ProyeccionParaPago[]>([])
  const [proyElegida, setProyElegida] = useState('')
  // Transferencia entre cuentas propias (0062): asiento manual banco destino / banco origen, sin proveedor ni factura.
  const [entreCuentas, setEntreCuentas] = useState(false)
  const [cuentaDestino, setCuentaDestino] = useState('')
  const inputArchivo = useRef<HTMLInputElement>(null)
  // El comprobante se guarda en la carpeta de la empresa elegida al subirlo. Se recuerda el archivo por si
  // después se cambia la empresa: al confirmar se guarda de nuevo en la carpeta de la empresa del pago.
  const subido = useRef<{ archivo: File; empresaId: string } | null>(null)

  const cuentasEmpresa = cuentasOrigenDe(catalogos.cuentasOrigen, empresaId)
  const esCheque = medio === 'CHEQUE' || medio === 'ECHEQ'
  const facturasEmpresa = facturas.filter((f) => f.empresaId === empresaId && (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL'))
  const [vinculadas, setVinculadas] = useState<string[]>(facturaIds)
  const totalVinculado = facturasEmpresa.filter((f) => vinculadas.includes(f.id)).reduce((a, f) => a + pendiente(f), 0)
  const excede = vinculadas.length > 0 && importe > totalVinculado + 1
  // Contra el pago doble: el proveedor de lo que se está pagando ya tiene un pago cargado que espera factura (0073: no se vincula solo).
  const yaCargados = pagos.filter((p) => esperaFactura(p) && facturasEmpresa.some((f) => vinculadas.includes(f.id) && f.empresaId === p.empresaId && f.proveedorId === p.proveedorId))

  const marcar = (campo: string) => setEditados((s) => new Set(s).add(campo))
  // VEP de ARCA (VBI+ v163 y v164): la carga ofrece las cuentas de impuestos de la empresa para elegir con un toque.
  const textoPago = `${obs} ${lectura?.beneficiario ?? ''} ${lectura?.referencia ?? ''} ${proveedor(proveedorId)?.nombre ?? ''}`
  const vep = vinculadas.length === 0 && esVep(textoPago)
  const impuestosEmpresa = vep ? cuentasImpuestos(catalogos, empresaId) : []

  /**
   * Completa el formulario con lo que la IA leyó y devuelve la empresa del pago (la del comprobante si se reconoció; si no,
   * la que estaba). Empresa, proveedor y cuenta de origen se completan solo con una coincidencia única (lib/lecturaPago):
   * la IA lee "Banco Galicia" y Xubio necesita el nombre exacto de la cuenta; si hay dos posibles, elige la persona.
   */
  function aplicarLectura(r: LecturaComprobante): string {
    setLectura(r)
    if (r.simulada) return empresaId
    if (!editados.has('importe') && r.importe) setImporte(r.importe)
    if (!editados.has('fecha') && r.fecha) setFechaPago(r.fecha)
    if (!editados.has('medio') && r.medio) setMedio(r.medio)
    const puso = new Set<string>()
    let porImporte = false
    // Empresa: la que hizo el pago. Si el pago sale de facturas elegidas o la persona ya la cambió, no se toca.
    const leida = facts.length === 0 && !editados.has('empresa') ? empresaDeLectura(catalogos.empresas, r) : null
    const emp = leida?.id ?? empresaId
    if (leida) puso.add('empresa')
    let vinc = vinculadas
    const cambioEmpresa = emp !== empresaId
    if (cambioEmpresa) {
      empresaAntesIA.current = empresaId
      setEmpresaId(emp)
      setVinculadas([])
      vinc = []
      // Las cuentas son de cada empresa: las que estaban elegidas ya no valen.
      setCuentaDestino('')
    }
    setBancoLeido(r.banco)
    if (cambioEmpresa || (!editados.has('cuentaOrigen') && r.banco)) setCuentaOrigen(cuentaDeLectura(cuentasOrigenDe(catalogos.cuentasOrigen, emp), r))
    if (r.bancoDestino && !editados.has('bancoDestino')) setBancoDestino(r.bancoDestino)
    if (r.numeroCheque) setNroCheque(r.numeroCheque)
    if (r.referencia && !obs) setObs(r.referencia)
    if (vinc.length === 0 && !editados.has('proveedor')) {
      const abiertas = facturas.filter((f) => f.empresaId === emp && (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL'))
      const delImporte = r.importe ? abiertas.filter((f) => Math.abs(pendiente(f) - r.importe) < 1) : []
      const prov = proveedorDeLectura(catalogos.proveedores, r)
      if (prov) {
        // Proveedor reconocido: se vincula su factura de ese importe solo si es una sola. Nunca la de otro proveedor.
        setProveedorId(prov.id)
        puso.add('proveedor')
        const suyas = delImporte.filter((f) => f.proveedorId === prov.id)
        if (suyas.length === 1) {
          setVinculadas([suyas[0].id])
          vinculoIA.current = [suyas[0].id]
        }
      } else if (delImporte.length === 1) {
        // No se reconoció a quién se le pagó, pero hay una sola factura abierta de ese importe: se propone esa, avisando.
        setVinculadas([delImporte[0].id])
        vinculoIA.current = [delImporte[0].id]
        setProveedorId(delImporte[0].proveedorId)
        porImporte = true
      }
    }
    setProvPorImporte(porImporte)
    setIaPuso(puso)
    return emp
  }

  async function elegir(origen: File | ComprobanteEjemplo) {
    if (origen instanceof File && origen.size > 4 * 1024 * 1024) {
      toast('El archivo pesa más de 4 MB. Mandá una captura o un PDF más liviano.', 'error')
      return
    }
    setArchivo({ nombre: origen instanceof File ? origen.name : origen.nombre })
    setLeyendo(true)
    setLectura(null)
    setIaPuso(new Set())
    subido.current = null
    let emp = empresaId
    try {
      emp = aplicarLectura(await leerComprobante(origen))
    } catch (e) {
      toast(`La IA no pudo leer el comprobante: ${e instanceof Error ? e.message : e}. Completá los datos a mano.`, 'error')
    }
    // Se guarda después de leer: así va directo a la carpeta de la empresa que pagó y no a la que estaba elegida.
    if (origen instanceof File) {
      try {
        const path = await subirComprobante(origen, emp)
        subido.current = { archivo: origen, empresaId: emp }
        setArchivo({ nombre: path })
      } catch (e) {
        toast(`No se pudo guardar el comprobante: ${e instanceof Error ? e.message : e}. Probá de nuevo.`, 'error')
        setArchivo(null)
        setLectura(null)
      }
    }
    setLeyendo(false)
  }

  useEffect(() => {
    const s = sugerirCuenta({
      proveedor: proveedor(proveedorId),
      facturas: facturasEmpresa.filter((f) => vinculadas.includes(f.id)),
      descripcion: textoPago,
      pagosPrevios: pagos,
    })
    setSug(s)
    // Una sugerencia que no está en el plan no se pone sola en un pago sin factura: quedaría trabando la carga. Vacía, la define Guido.
    if (!editados.has('cuenta') && s.cuenta) setCuenta(vinculadas.length > 0 || enLista(cuentasPara(catalogos, empresaId), s.cuenta) ? s.cuenta : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proveedorId, vinculadas, obs, lectura])

  // Vencimiento del cheque: por defecto, fecha de pago + los días que se aprobaron en la factura.
  const vtoChequeFinal = vtoCheque || iso(addDays(parseIso(fechaPago), facts[0]?.diasCheque ?? 30))
  // Se vuelve a pedir la lista solo cuando cambia la empresa. La función del store se recrea con cada recarga o aviso: se lee por ref
  // para que eso no borre la proyección elegida ni vuelva a pedir la lista.
  const pedirProyecciones = useRef(proyeccionesParaPago)
  pedirProyecciones.current = proyeccionesParaPago
  useEffect(() => {
    let vigente = true
    setProyElegida('')
    if (!empresaId) return
    pedirProyecciones.current(empresaId).then((l) => vigente && setProyecciones(l)).catch(() => vigente && setProyecciones([]))
    return () => {
      vigente = false
    }
  }, [empresaId])
  const proyDelPago = proyecciones.find((x) => `${x.proyeccionId}|${x.ocurrencia}` === proyElegida)

  // Control de CUIT (0053): una factura vinculada que no pasa frena el pago.
  const frenadasCuit = facturasEmpresa.filter((f) => vinculadas.includes(f.id) && f.controlCuit?.bloquea)
  // Cuentas contables que valen para este pago: el plan de la empresa y, además, la cuenta con la que Administración aprobó cada factura
  // vinculada (es el producto de compra de Xubio, que muchas veces no figura con ese nombre en el plan): no se le pide a Tesorería que la cambie.
  const planEmpresa = cuentasPara(catalogos, empresaId)
  const cuentasValidas = [...planEmpresa, ...new Set(facturasEmpresa.filter((f) => vinculadas.includes(f.id) && f.cuentaContable && !enLista(planEmpresa, f.cuentaContable)).map((f) => f.cuentaContable as string))]
  const entreActivo = entreCuentas && vinculadas.length === 0
  const cuentaFuera = !entreActivo && !!cuenta && !enLista(cuentasValidas, cuenta)
  const proveedoresVinculados = new Set(facturasEmpresa.filter((f) => vinculadas.includes(f.id)).map((f) => f.proveedorId))
  // La cuenta de origen escrita no está entre las cargadas de la empresa: se deja pasar con un aviso (Tesorería puede escribir una que falta).
  const cuentaAjena = !!cuentaOrigen && !cuentasEmpresa.some((c) => c.nombre === cuentaOrigen)
  const falta = !archivo || !importe || !cuentaOrigen || (entreActivo && cuentaAjena) || (esCheque && !nroCheque) || cuentaFuera || (entreActivo && (!cuentaDestino || cuentaDestino === cuentaOrigen))
  const motivoFalta = !archivo ? 'Falta el comprobante' : !importe ? 'Falta el importe' : !cuentaOrigen ? 'Falta la cuenta de origen' : entreActivo && cuentaAjena ? 'Entre cuentas propias: la cuenta de origen tiene que ser una de la lista' : esCheque && !nroCheque ? 'Falta el número de cheque' : cuentaFuera ? 'La cuenta contable no está en el plan de la empresa' : entreActivo && !cuentaDestino ? 'Falta la cuenta de destino' : entreActivo && cuentaDestino === cuentaOrigen ? 'El origen y el destino no pueden ser la misma cuenta' : ''
  const marcado = (campo: string, valorIA: unknown) => (lectura && valorIA && !editados.has(campo) ? 'ia' : undefined)

  async function confirmar() {
    const p = proveedor(proveedorId)
    setGuardando(true)
    let comprobante = archivo!.nombre
    if (subido.current && subido.current.empresaId !== empresaId) {
      // Se cambió la empresa después de subir el comprobante: va a la carpeta de la empresa del pago.
      try {
        comprobante = await subirComprobante(subido.current.archivo, empresaId)
        subido.current = { archivo: subido.current.archivo, empresaId }
        setArchivo({ nombre: comprobante })
      } catch (e) {
        toast(`No se pudo guardar el comprobante en la empresa elegida: ${e instanceof Error ? e.message : e}`, 'error')
        setGuardando(false)
        return
      }
    }
    if (entreActivo && !window.confirm(`Transferencia entre cuentas propias.\n\nSe va a contabilizar como asiento:\nDebe ${cuentaDestino}\nHaber ${cuentaOrigen}\nImporte ${money(importe)}\n\n¿Seguimos?`)) {
      setGuardando(false)
      return
    }
    const r = await registrarPago({
      empresaId,
      entreCuentas: entreActivo || undefined,
      proveedorId: entreActivo ? undefined : proveedorId || undefined,
      fecha: fechaPago,
      importe,
      medio,
      cuentaOrigen,
      bancoDestino: bancoDestino || undefined,
      numeroCheque: esCheque ? nroCheque : undefined,
      fechaAcreditacion: esCheque ? vtoChequeFinal : undefined,
      facturaIds: vinculadas,
      descripcion: entreActivo ? `Transferencia entre cuentas propias · ${cuentaOrigen} → ${cuentaDestino}` : vinculadas.length ? `Pago a ${p?.nombre ?? 'proveedor'}` : obs || 'Pago sin factura',
      observaciones: obs || undefined,
      cuentaContable: entreActivo ? cuentaDestino : cuenta || undefined,
      sugerenciaOrigen: editados.has('cuenta') ? 'MANUAL' : sug?.origen,
      sugerenciaConfianza: editados.has('cuenta') ? 1 : sug?.confianza,
      formaCargaXubio: entreActivo ? 'ASIENTO_MANUAL' : formaDeCarga(facturasEmpresa.filter((f) => vinculadas.includes(f.id)), textoPago, { esperaFactura: vinculadas.length === 0 && !!proveedorId }),
      comprobante,
      proyeccionId: vinculadas.length === 0 ? proyDelPago?.proyeccionId : undefined,
      proyeccionOcurrencia: vinculadas.length === 0 ? proyDelPago?.ocurrencia : undefined,
    })
    setGuardando(false)
    if (r) onClose()
  }

  return (
    <Modal titulo={facturaIds.length ? 'Confirmar pago' : 'Cargar pago sin factura'} onClose={onClose} ancho="max-w-4xl">
      {yaCargados.length > 0 && (
        <div className="mb-4">
          <Aviso tipo="advertencia">
            Este proveedor ya tiene un pago cargado sin factura ({yaCargados.slice(0, 3).map((p) => `${money(p.importe)} del ${fecha(p.fecha)}`).join('; ')}
            {yaCargados.length > 3 && ` y ${yaCargados.length - 3} más`}). Si es el pago de esta factura, no la pagues de nuevo: cerrá y usá «Vincular pago sin factura».
          </Aviso>
        </div>
      )}
      <div className="grid md:grid-cols-5 gap-6">
        <div className="md:col-span-2 space-y-3">
          <p className="text-[0.625rem] uppercase tracking-widest text-seco">1 · Comprobante</p>
          {!archivo && (
            <div className="border border-dashed border-borde rounded-tarjeta p-4 text-center space-y-3">
              <input
                ref={inputArchivo}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void elegir(f)
                }}
              />
              <Btn variant="secundario" className="w-full justify-center" onClick={() => inputArchivo.current?.click()}>
                Elegir PDF o captura del homebanking
              </Btn>
              {modo === 'demo' && ejemplos.length > 0 && (
                <>
                  <p className="text-xs text-seco">O probá con uno de ejemplo:</p>
                  {ejemplos.map((c) => (
                    <button key={c.id} onClick={() => void elegir(c)} className="w-full text-left p-3 rounded-control border border-borde hover:border-dorado transition-colors">
                      <p className="text-sm font-semibold text-crema">{c.nombre}</p>
                      <p className="text-xs text-seco">{c.descripcion}</p>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
          {archivo && (
            <div className="rounded-tarjeta border border-borde p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold truncate">{archivo.nombre}</p>
                <button
                  className={claseBtn('discreto', true)}
                  disabled={leyendo}
                  onClick={() => {
                    setArchivo(null)
                    setLectura(null)
                    setIaPuso(new Set())
                    setProvPorImporte(false)
                    // La empresa que había puesto el comprobante anterior vuelve a la que estaba.
                    if (empresaAntesIA.current && !editados.has('empresa') && facts.length === 0) {
                      setEmpresaId(empresaAntesIA.current)
                      setCuentaOrigen('')
                      setCuentaDestino('')
                    }
                    empresaAntesIA.current = null
                    // Lo que había salido del comprobante anterior se limpia, para que el nuevo se lea de cero.
                    if (facts.length === 0) {
                      if (vinculoIA.current.length && vinculoIA.current.join() === vinculadas.join()) setVinculadas([])
                      if (!editados.has('proveedor')) setProveedorId('')
                      if (!editados.has('cuentaOrigen')) setCuentaOrigen('')
                    }
                    vinculoIA.current = []
                    setBancoLeido('')
                    if (lectura?.referencia && obs === lectura.referencia) setObs('')
                    if (lectura?.numeroCheque && nroCheque === lectura.numeroCheque) setNroCheque('')
                  }}
                >
                  cambiar
                </button>
              </div>
              <div className="h-36 rounded-control bg-botella border border-borde flex items-center justify-center text-seco text-xs">vista previa del comprobante</div>
              {leyendo && (
                <div className="space-y-2">
                  <div className="h-3 rounded-control shimmer" />
                  <div className="h-3 rounded-control shimmer w-3/4" />
                  <p className="text-xs text-acento">✦ La IA está leyendo el comprobante…</p>
                </div>
              )}
              {lectura?.simulada && (
                <p className="text-xs text-seco">
                  Demo sin IA conectada: el comprobante quedó adjunto y los datos vienen de la factura. Con el sistema conectado, la IA lee importe, fecha y banco del archivo.
                </p>
              )}
              {lectura && !lectura.simulada && (
                <div className="text-xs space-y-1">
                  <p className="text-acento">✦ Leído · confianza {Math.round(lectura.confianza * 100)}%</p>
                  {lectura.confianza < 0.7 && <Aviso tipo="advertencia" compacto>Imagen poco legible: revisá importe y fecha antes de confirmar.</Aviso>}
                  {lectura.beneficiario && (
                    <p className="text-seco">
                      Beneficiario: <span className="text-crema">{lectura.beneficiario}</span>
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="md:col-span-3 space-y-3">
          <p className="text-[0.625rem] uppercase tracking-widest text-seco">2 · Datos del pago</p>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Empresa"
              marcado={iaPuso.has('empresa') && !editados.has('empresa') ? 'ia' : undefined}
              hint={lectura && !lectura.simulada && lectura.pagador && facts.length === 0 && !iaPuso.has('empresa') && !editados.has('empresa') ? `La IA leyó que paga "${lectura.pagador}" y no la reconoció: elegí la empresa` : undefined}
            >
              <Desplegable
                value={empresaId}
                disabled={facts.length > 0 || leyendo}
                onChange={(v) => {
                  if (v !== empresaId) {
                    setCuentaOrigen('')
                    setCuentaDestino('')
                  }
                  setEmpresaId(v)
                  setVinculadas([])
                  marcar('empresa')
                }}
                opciones={catalogos.empresas.map((e) => ({ value: e.id, label: e.nombre }))}
              />
            </Field>
            <Field
              label="Proveedor / destinatario"
              marcado={iaPuso.has('proveedor') && !editados.has('proveedor') ? 'ia' : undefined}
              hint={
                provPorImporte && !editados.has('proveedor')
                  ? `Tomado de la única factura abierta de ese importe${lectura?.beneficiario ? `. La IA leyó "${lectura.beneficiario}"` : ''}: revisá que sea a quien se le pagó`
                  : lectura && !lectura.simulada && lectura.beneficiario && !proveedorId && vinculadas.length === 0
                    ? `La IA leyó "${lectura.beneficiario}" y no está entre los proveedores: elegilo o dejalo sin proveedor`
                    : undefined
              }
            >
              <Desplegable
                value={proveedorId}
                disabled={leyendo}
                onChange={(v) => {
                  setProveedorId(v)
                  marcar('proveedor')
                }}
                anchoMenu={320}
                opciones={[{ value: '', label: 'Sin proveedor (banco, impuestos)' }, ...catalogos.proveedores.map((p) => ({ value: p.id, label: p.nombre, detalle: p.cuit ? fmtCuit(p.cuit) : undefined }))]}
              />
            </Field>
            <Field label="Importe" marcado={marcado('importe', lectura?.importe) ?? (!importe ? 'falta' : undefined)}>
              <input
                type="number"
                value={importe || ''}
                onChange={(e) => {
                  setImporte(Number(e.target.value))
                  marcar('importe')
                }}
                disabled={leyendo}
                className={inputCls}
              />
              {importe > 0 && <span className="text-xs text-seco mt-1 block tabular">{money(importe)}</span>}
            </Field>
            <Field label="Fecha" marcado={marcado('fecha', lectura?.fecha)}>
              <input
                type="date"
                value={fechaPago}
                onChange={(e) => {
                  setFechaPago(e.target.value)
                  marcar('fecha')
                }}
                disabled={leyendo}
                className={inputCls}
              />
            </Field>
            <Field label="Medio" marcado={marcado('medio', lectura?.medio)}>
              <Desplegable
                value={medio}
                onChange={(v) => {
                  setMedio(v as MetodoPago)
                  marcar('medio')
                }}
                disabled={leyendo}
                opciones={MEDIOS.map((m) => ({ value: m, label: m }))}
              />
            </Field>
            <Field
              label="Cuenta de origen"
              hint={
                cuentaAjena
                  ? `No está entre las cuentas cargadas de esta empresa: se guarda como la escribiste${catalogos.empresas.find((e) => e.id === empresaId)?.erp === 'XUBIO' ? ' y Guido elige la de Xubio al contabilizar' : ''}`
                  : bancoLeido && !cuentaOrigen
                    ? `La IA leyó "${bancoLeido}"${lectura?.cuentaOrigenNumero ? ` (cuenta ${lectura.cuentaOrigenNumero})` : ''}: elegí la cuenta o escribila`
                    : 'Elegí la cuenta de la lista o, si no está, escribila.'
              }
              marcado={!cuentaOrigen ? 'falta' : marcado('cuentaOrigen', lectura?.banco)}
            >
              <Combo
                value={cuentaOrigen}
                onChange={(v) => {
                  setCuentaOrigen(v)
                  marcar('cuentaOrigen')
                }}
                disabled={leyendo}
                placeholder="Elegí o escribí la cuenta…"
                opciones={cuentasEmpresa.map((c) => c.nombre)}
              />
            </Field>
            {esCheque ? (
              <>
                <Field label="N° de cheque" marcado={!nroCheque ? 'falta' : marcado('nroCheque', lectura?.numeroCheque)}>
                  <input value={nroCheque} onChange={(e) => setNroCheque(e.target.value)} className={inputCls} />
                </Field>
                <Field label="Vence el cheque" hint="Fecha en que se acredita; va a Xubio y al flujo">
                  <input type="date" value={vtoChequeFinal} onChange={(e) => setVtoCheque(e.target.value)} className={inputCls} />
                </Field>
              </>
            ) : (
              <Field label="Banco destino" marcado={marcado('bancoDestino', lectura?.bancoDestino)}>
                <input
                  value={bancoDestino}
                  onChange={(e) => {
                    setBancoDestino(e.target.value)
                    marcar('bancoDestino')
                  }}
                  className={inputCls}
                />
              </Field>
            )}
            {vinculadas.length === 0 && (
              <div className="col-span-2 rounded-control border border-borde p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={entreCuentas} onChange={(e) => setEntreCuentas(e.target.checked)} className="accent-dorado" />
                  Transferencia entre cuentas propias (se contabiliza como asiento manual)
                </label>
                {entreCuentas && (
                  <Field label="Cuenta de destino" hint="La cuenta del banco a la que entra la plata. La de origen es la de arriba.">
                    <Desplegable
                      value={cuentaDestino}
                      onChange={setCuentaDestino}
                      opciones={[{ value: '', label: 'Elegí la cuenta…' }, ...cuentasEmpresa.filter((c) => c.nombre !== cuentaOrigen).map((c) => ({ value: c.nombre, label: c.nombre }))]}
                    />
                  </Field>
                )}
              </div>
            )}
            <Field label="Observación para Guido" hint="¿Qué se pagó? Con esto la IA afina la cuenta.">
              <input value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Ej.: comisión del banco, anticipo, IIBB…" className={inputCls} />
            </Field>
          </div>

          <p className="text-[0.625rem] uppercase tracking-widest text-seco pt-2">3 · Facturas que cancela</p>
          <div className="max-h-40 overflow-y-auto rounded-control border border-borde divide-y divide-borde/60">
            {facturasEmpresa.length === 0 && <p className="p-3 text-xs text-seco">Esta empresa no tiene facturas para pagar.</p>}
            {facturasEmpresa.map((f) => {
              const on = vinculadas.includes(f.id)
              return (
                <label key={f.id} className={`flex items-center gap-3 px-3 py-2 text-xs cursor-pointer ${on ? 'bg-dorado/10' : 'hover:bg-suave/60'}`}>
                  <input type="checkbox" checked={on} disabled={leyendo} onChange={() => setVinculadas((v) => (on ? v.filter((x) => x !== f.id) : [...v, f.id]))} className="accent-dorado" />
                  <span className="flex-1 truncate">
                    {proveedor(f.proveedorId)?.nombre} · {f.tipo} {nroComprobante(f.puntoVenta, f.numero)}
                  </span>
                  <BadgeVencimiento vencimiento={f.vencimiento} />
                  <span className="font-semibold">{money(pendiente(f))}</span>
                </label>
              )
            })}
          </div>
          {proveedoresVinculados.size > 1 && (
            <Aviso tipo="info" compacto>Son facturas de {proveedoresVinculados.size} proveedores: se cargan {proveedoresVinculados.size} pagos, uno por proveedor, con este mismo comprobante. El importe se reparte en el orden de la lista.</Aviso>
          )}
          {vinculadas.length > 0 && (
            <p className="text-xs text-seco">
              Vinculado {money(totalVinculado)} · pago {money(importe)} ·{' '}
              {Math.abs(totalVinculado - importe) < 1 ? (
                <span className="text-ok">cancela el 100 %</span>
              ) : importe < totalVinculado ? (
                <span className="text-aviso">pago parcial ({Math.round((importe / totalVinculado) * 100)} %)</span>
              ) : (
                <span className="text-error">el pago supera lo vinculado: cargá el excedente como un pago aparte</span>
              )}
            </p>
          )}

          {vinculadas.length === 0 && proyecciones.length > 0 && (
            <>
              <p className="text-[0.625rem] uppercase tracking-widest text-seco pt-2">Proyección del Flujo que cubre este pago (opcional)</p>
              <div className="max-h-40 overflow-y-auto rounded-control border border-borde divide-y divide-borde/60">
                <label className={`flex items-center gap-3 px-3 py-2 text-xs cursor-pointer ${proyElegida === '' ? 'bg-dorado/10' : 'hover:bg-suave/60'}`}>
                  <input type="radio" name="proyeccion" checked={proyElegida === ''} onChange={() => setProyElegida('')} className="accent-dorado" />
                  <span className="flex-1">Ninguna</span>
                </label>
                {proyecciones.map((x) => {
                  const clave = `${x.proyeccionId}|${x.ocurrencia}`
                  return (
                    <label key={clave} className={`flex items-center gap-3 px-3 py-2 text-xs cursor-pointer ${proyElegida === clave ? 'bg-dorado/10' : 'hover:bg-suave/60'}`}>
                      <input type="radio" name="proyeccion" checked={proyElegida === clave} onChange={() => setProyElegida(clave)} className="accent-dorado" />
                      <span className="flex-1 truncate">
                        {fecha(x.fecha)} · {x.concepto}
                        {x.proveedor ? ` · ${x.proveedor}` : ''} · {x.fila}
                      </span>
                      <span className="font-semibold">{money(x.importe)}</span>
                    </label>
                  )
                })}
              </div>
              {proyDelPago && (
                <p className="text-xs text-seco">
                  {importe >= proyDelPago.importe
                    ? 'El pago cubre toda la proyección: se da de baja del Flujo.'
                    : `Se descuentan ${money(importe)} de la proyección y en el Flujo quedan ${money(proyDelPago.importe - importe)}.`}{' '}
                  Si anulás el pago, el importe vuelve a la proyección.
                </p>
              )}
            </>
          )}

          <p className="text-[0.625rem] uppercase tracking-widest text-seco pt-2">4 · Cuenta contable (regla de oro)</p>
          <Field
            label="Cuenta del plan de Xubio"
            marcado={cuenta && !editados.has('cuenta') && sug?.cuenta ? 'ia' : !cuenta ? 'falta' : undefined}
            hint={sug ? `${sug.origen === 'REGLA' ? 'Regla aprendida' : sug.origen === 'IA' ? 'Sugerencia de la IA' : 'Manual'} · ${sug.motivo} · confianza ${Math.round(sug.confianza * 100)}%` : undefined}
          >
            <SelectorCuenta
              value={cuenta}
              onChange={(v) => {
                setCuenta(v)
                marcar('cuenta')
              }}
              opciones={cuentasValidas}
              placeholder="Vacío: Guido la define al contabilizar"
            />
          </Field>
          {vep && (
            <div className="rounded-control border border-borde-fuerte p-3 text-xs text-crema">
              <p className="text-acento font-semibold mb-1">Es un VEP de ARCA: ¿a qué cuenta de impuestos de la empresa va?</p>
              {impuestosEmpresa.length === 0 && <p className="text-seco">No hay cuentas de impuestos en el plan de esta empresa. Elegila en la lista.</p>}
              {impuestosEmpresa.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setCuenta(c)
                    marcar('cuenta')
                  }}
                  aria-pressed={c === cuenta}
                  className={`m-0.5 px-3 min-h-8 rounded-pastilla border text-xs transition-colors ${c === cuenta ? 'bg-dorado text-sobre-oro border-oro-borde font-bold' : 'border-borde-fuerte text-crema hover:border-acento hover:text-acento'}`}
                >
                  {c}
                </button>
              ))}
            </div>
          )}
          <p className="text-xs text-seco">
            Forma de carga en Xubio: <span className="text-crema">{formaDeCarga(facturasEmpresa.filter((f) => vinculadas.includes(f.id)), textoPago, { esperaFactura: vinculadas.length === 0 && !!proveedorId }).replace('_', ' ')}</span>
            {esCheque && (
              <>
                {' '}
                · se registra en <span className="text-crema">Cheques</span> con acreditación estimada
              </>
            )}
          </p>

          {frenadasCuit.length > 0 && (
            <Aviso tipo="error" compacto>
              <p className="font-semibold">No se puede pagar: el CUIT del proveedor no pasa el control.</p>
              {frenadasCuit.map((f) => (
                <p key={f.id}>
                  {nroComprobante(f.puntoVenta, f.numero)}: {f.controlCuit?.motivo}
                </p>
              ))}
              <p>Sacala de este pago o corregí el proveedor de la factura.</p>
            </Aviso>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-borde">
            {(motivoFalta || excede) && !guardando && (
              <p className="text-xs text-seco mr-auto" data-testid="motivo-subir-deshabilitado">
                {motivoFalta || 'El pago supera lo que tiene vinculado.'}
              </p>
            )}
            <Btn variant="secundario" onClick={onClose}>
              Cancelar
            </Btn>
            <Btn disabled={falta || excede || leyendo || guardando || frenadasCuit.length > 0} onClick={() => void confirmar()} title={frenadasCuit.length ? 'El CUIT del proveedor no pasa el control' : motivoFalta || (excede ? 'El pago supera lo vinculado' : '')}>
              {guardando ? 'Guardando…' : 'Subir y pasar a Guido'}
            </Btn>
          </div>
        </div>
      </div>
    </Modal>
  )
}

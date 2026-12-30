import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import type { AlertaFlujo, AprobacionDia, EgresoHoy, LineaFlujo } from '../types'
import { HistorialAprobaciones, MarcaAprobacion, PanelAprobacionHoy, claveEgreso } from '../components/AprobacionDia'
import { Badge, Btn, Card, Desplegable, Kpi, claseBtn } from '../components/ui'
import { AvisoTesoreria } from '../components/Tesoreria'
import { faltaAprobar, pedirBusqueda, type FaltaAprobar } from '../lib/faltaAprobar'
import { nroComprobante } from '../lib/format'
import { puede } from '../lib/permisos'
import { alDiaHabil, armarGrilla, diaCorto, diaHabilAnterior, diaHabilDesde, diasHabiles, num, saldoAl, sumarHabiles } from '../lib/tesoreria'

/**
 * Consulta diaria del Flujo (la primera vista del "Flujo en bloques" del Apps Script): caja de hoy, mínimo del período,
 * egresos de la semana y vencido sin pagar; saldo de cada banco al día hábil anterior; los pagos de cada día con la caja
 * al cierre; y la evolución de la caja hasta fin del mes que viene. Solo consulta: lo que se mueve, se mueve en el Detalle.
 */

const CLAVE_UNIDAD = 'vertice.flujo.unidad'
const leerUnidad = () => {
  try {
    return localStorage.getItem(CLAVE_UNIDAD) ?? ''
  } catch {
    return ''
  }
}

/** $ 131,7 M · $ 950 mil · $ 1.234 */
export function montoCorto(n: number): string {
  const a = Math.abs(n)
  const s = n < 0 && Math.round(a) > 0 ? '-' : ''
  if (a >= 1e6) return `${s}$ ${(a / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 })} M`
  return `${s}$ ${Math.round(a).toLocaleString('es-AR')}`
}
// `|| 0` evita el "-0" de los días sin pagos.
const pesos = (n: number) => `$ ${(Math.round(n) || 0).toLocaleString('es-AR')}`

const TEXTO_ALERTA: Record<AlertaFlujo['tipo'], string> = { FLUJO_F: 'Control en F', SIN_EXTRACTO: 'Falta extracto', EXTRACTO_ATRASADO: 'Extracto atrasado' }

const ORIGEN: Record<LineaFlujo['origenTipo'], string> = {
  PAGO: 'Pago',
  CHEQUE: 'Cheque',
  COBRO: 'Cobro',
  MOVIMIENTO: 'Banco',
  RENDIMIENTO: 'Rendimiento',
  FACTURA: 'Factura aprobada',
  PROYECCION: 'Carga del Flujo',
  HISTORICO: 'Historial de la planilla',
}
const origenTexto = (l: LineaFlujo) => `${ORIGEN[l.origenTipo]} · ${l.naturaleza === 'REAL' ? 'real' : 'proyectado'}`

/** Último día del mes siguiente a d (AAAA-MM-DD). */
function finDelMesQueViene(d: string): string {
  const [y, m] = d.split('-').map(Number)
  const x = new Date(Date.UTC(y, m + 1, 0))
  return x.toISOString().slice(0, 10)
}

interface Bloque {
  clave: string
  titulo: string
  esHoy: boolean
  dias: string[]
  aPagar: number
  ingresos: number
  pagos: LineaFlujo[]
  /** Pagos ya hechos (reales) en el bloque: la proyección que cubrían ya no está en "a pagar". */
  pagado: number
  cajaCierre: number
}

export function FlujoDiario() {
  const { tesoreria, empresa, recargar, facturas, proveedor, usuario, aprobacionDelDia, aprobarDiaFlujo, toast } = useStore()
  const [unidadSel, setUnidadSel] = useState(leerUnidad)
  const [vista, setVista] = useState<'dia' | 'semana'>('dia')
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set())
  const [actualizando, setActualizando] = useState(false)
  const bloqueRef = useRef<HTMLDivElement>(null)

  const fer = useMemo(() => new Set(tesoreria?.feriados ?? []), [tesoreria])
  const unidades = tesoreria?.unidades ?? []
  const unidadId = unidades.some((u) => u.id === unidadSel) ? unidadSel : (unidades.find((u) => u.porDefecto) ?? unidades[0])?.id ?? ''

  // Aprobación del día (0072): los egresos de hoy de la unidad con su marca, y el historial.
  const [aprobacion, setAprobacion] = useState<{ unidadId: string; datos: AprobacionDia } | null>(null)
  const [verHistorial, setVerHistorial] = useState(false)
  const pedido = useRef(0)
  const traerAprobacion = useCallback(async () => {
    const mio = ++pedido.current
    if (!unidadId) return null
    try {
      const datos = await aprobacionDelDia(unidadId)
      if (mio === pedido.current) setAprobacion({ unidadId, datos })
      return datos
    } catch (e) {
      toast(`No se pudieron traer las aprobaciones: ${e instanceof Error ? e.message : String(e)}`, 'error')
      return null
    }
  }, [unidadId, aprobacionDelDia, toast])
  useEffect(() => {
    void traerAprobacion()
  }, [traerAprobacion, tesoreria])

  // Período: dos días hábiles atrás hasta fin del mes que viene (como la foto del Apps Script).
  const periodo = useMemo(() => {
    if (!tesoreria) return []
    const desde = sumarHabiles(tesoreria.hoy, -2, fer)
    const hasta = finDelMesQueViene(tesoreria.hoy)
    const n = diasHabiles(desde, 80, fer).filter((d) => d <= hasta).length
    return diasHabiles(desde, n, fer)
  }, [tesoreria, fer])

  const grilla = useMemo(
    () =>
      tesoreria && unidadId
        ? armarGrilla({ unidadId, dias: periodo, filas: tesoreria.filas, lineas: tesoreria.lineas, cuentas: tesoreria.cuentas, saldos: tesoreria.saldos, control: tesoreria.control, saldoActual: tesoreria.saldoActual, feriados: fer })
        : null,
    [tesoreria, unidadId, periodo, fer],
  )

  if (!tesoreria || !tesoreria.disponible || !grilla) return <AvisoTesoreria />
  const t = tesoreria
  const hoy = t.hoy
  const hoyHabil = diaHabilDesde(hoy, fer)
  const unidad = unidades.find((u) => u.id === unidadId)
  const nombreUnidad = (u: (typeof unidades)[number]) => (unidades.filter((x) => x.nombre === u.nombre).length > 1 ? `${empresa(u.empresaId).corto} · ${u.nombre}` : u.nombre)

  // Facturas sin aprobar y ya vencidas de la empresa de la unidad: no están en el Flujo, se avisan aparte en la tarjeta de hoy.
  const sinAprobar = faltaAprobar(facturas, hoy, unidad ? [unidad.empresaId] : [])

  const alertasUnidad = t.alertasFlujo.filter((a) => a.unidadId === unidadId)
  const internas = new Set(t.filas.filter((f) => f.unidadId === unidadId && f.tipo === 'INTERNO').map((f) => f.id))
  const lineasU = alDiaHabil(t.lineas.filter((l) => l.unidadId === unidadId), fer)
  // Lo que se ve en las tarjetas: sin los traspasos entre cuentas propias.
  const deCaja = lineasU.filter((l) => !internas.has(l.filaId))

  // KPIs
  const futuras = periodo.filter((d) => d >= hoyHabil)
  const cajaHoy = grilla.cajaFinal[hoyHabil] ?? 0
  // Saldo actual (0042): lo que queda hoy en los bancos antes del extracto. Puede no estar si la base no tiene 0042.
  const saldoActualHoy = tesoreria?.saldoActual?.find((x) => x.unidadId === unidadId && x.fecha === hoyHabil)
  const minimo = futuras.reduce<{ d: string; v: number } | null>((m, d) => (!m || grilla.cajaFinal[d] < m.v ? { d, v: grilla.cajaFinal[d] } : m), null)
  const en7 = new Date(`${hoy}T00:00:00Z`)
  en7.setUTCDate(en7.getUTCDate() + 6)
  const hasta7 = en7.toISOString().slice(0, 10)
  const egresos7 = -deCaja.filter((l) => l.naturaleza !== 'REAL' && l.importe < 0 && l.fecha >= hoy && l.fecha <= hasta7).reduce((a, l) => a + l.importe, 0)
  const vencidas = deCaja.filter((l) => l.naturaleza !== 'REAL' && l.importe < 0 && (l.vencido || l.fecha < hoy))
  const vencido = -vencidas.reduce((a, l) => a + l.importe, 0)
  const bloquesVencidos = new Set(vencidas.map((l) => `${l.filaId}|${l.fechaCalculada}`)).size

  // Caja y bancos al día hábil anterior
  const diaBancos = diaHabilAnterior(hoyHabil, fer)
  const cuentas = t.cuentas.filter((c) => c.unidadId === unidadId && c.requiereExtracto).sort((a, b) => a.orden - b.orden)
  const bancos = cuentas.map((c) => ({ cuenta: c, saldo: saldoAl(t.saldos, c.id, diaBancos) }))
  const totalBancos = bancos.reduce((a, b) => a + (b.saldo?.saldo ?? 0), 0)
  const control = t.control.find((c) => c.unidadId === unidadId && c.fecha === diaBancos)

  // Bloques: un día hábil (desde hoy, diez) o una semana (hasta el fin del período).
  const armarBloque = (clave: string, titulo: string, dias: string[]): Bloque => {
    const set = new Set(dias)
    const ls = deCaja.filter((l) => set.has(l.fecha))
    const pagos = ls.filter((l) => l.importe < 0 && l.naturaleza !== 'REAL').sort((a, b) => a.importe - b.importe)
    return {
      clave,
      titulo,
      esHoy: set.has(hoyHabil) && vista === 'dia',
      dias,
      aPagar: -pagos.reduce((a, l) => a + l.importe, 0),
      ingresos: ls.filter((l) => l.importe > 0).reduce((a, l) => a + l.importe, 0),
      pagos,
      pagado: -ls.filter((l) => l.importe < 0 && l.naturaleza === 'REAL' && (l.origenTipo === 'PAGO' || l.origenTipo === 'CHEQUE')).reduce((a, l) => a + l.importe, 0),
      cajaCierre: grilla.cajaFinal[dias[dias.length - 1]] ?? 0,
    }
  }
  const bloques: Bloque[] =
    vista === 'dia'
      ? futuras.slice(0, 10).map((d) => armarBloque(d, `${d === hoyHabil ? 'Hoy · ' : ''}${diaCorto(d)}`, [d]))
      : Object.entries(
          futuras.reduce<Record<string, string[]>>((acc, d) => {
            const x = new Date(`${d}T00:00:00Z`)
            x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7))
            const k = x.toISOString().slice(0, 10)
            ;(acc[k] ??= []).push(d)
            return acc
          }, {}),
        ).map(([k, ds]) => armarBloque(k, `Semana del ${ds[0].slice(8, 10)}/${ds[0].slice(5, 7)} al ${ds[ds.length - 1].slice(8, 10)}/${ds[ds.length - 1].slice(5, 7)}`, ds))

  const apro = aprobacion && aprobacion.unidadId === unidadId && aprobacion.datos.disponible ? aprobacion.datos : null
  const egresoDe = new Map((apro?.egresos ?? []).map((e) => [claveEgreso(e), e]))
  const puedeAprobarDia = puede(usuario.rol, 'APROBAR_DIA_FLUJO')
  async function aprobarEgresos(lineas: EgresoHoy[]) {
    await aprobarDiaFlujo(unidadId, lineas)
    await traerAprobacion()
  }

  const ultimo = periodo[periodo.length - 1]
  const minPeriodo = periodo.reduce<{ d: string; v: number } | null>((m, d) => (!m || grilla.cajaFinal[d] < m.v ? { d, v: grilla.cajaFinal[d] } : m), null)
  const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

  async function actualizar() {
    setActualizando(true)
    try {
      await recargar()
    } finally {
      setActualizando(false)
    }
  }
  function pantallaCompleta() {
    const el = bloqueRef.current
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
    else if (el?.requestFullscreen) void el.requestFullscreen().catch(() => undefined)
  }
  const elegirUnidad = (v: string) => {
    setUnidadSel(v)
    try {
      localStorage.setItem(CLAVE_UNIDAD, v)
    } catch {
      /* sin almacenamiento: no se recuerda */
    }
  }

  return (
    <div ref={bloqueRef} className="space-y-6 bg-botella [&:fullscreen]:p-6 [&:fullscreen]:overflow-auto">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Kpi label="Caja hoy" value={montoCorto(cajaHoy)} tone={cajaHoy < 0 ? 'rojo' : 'dorado'} sub={unidad ? nombreUnidad(unidad) : undefined} />
        <Kpi
          label="Saldo actual"
          value={saldoActualHoy?.saldoActual !== undefined ? montoCorto(saldoActualHoy.saldoActual) : '—'}
          tone={saldoActualHoy?.saldoActual !== undefined && saldoActualHoy.saldoActual < 0 ? 'rojo' : 'crema'}
          sub={saldoActualHoy ? (saldoActualHoy.completo ? 'bancos de ayer − cheques y pagos de hoy' : 'falta el extracto de ayer') : 'sin datos'}
        />
        <Kpi label="Caja mínima del período" value={minimo ? montoCorto(minimo.v) : '—'} tone={minimo && minimo.v < 0 ? 'rojo' : 'crema'} sub={minimo ? diaCorto(minimo.d) : undefined} />
        <Kpi label="Egresos próximos 7 días" value={montoCorto(egresos7)} sub="programado + proyectado" />
        <Kpi label="Vencido sin pagar" value={montoCorto(vencido)} tone={vencido > 0 ? 'rojo' : 'crema'} sub={`${bloquesVencidos} bloque${bloquesVencidos === 1 ? '' : 's'} en el período`} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Desplegable compacto title="Unidad" value={unidadId} onChange={elegirUnidad} opciones={unidades.map((u) => ({ value: u.id, label: nombreUnidad(u) }))} />
          <Desplegable
            compacto
            title="Agrupar"
            value={vista}
            onChange={(v) => setVista(v as 'dia' | 'semana')}
            opciones={[
              { value: 'dia', label: 'Por día' },
              { value: 'semana', label: 'Por semana' },
            ]}
          />
        </div>
        <div className="flex items-center gap-2">
          {apro && (
            <Btn variant="secundario" chico onClick={() => setVerHistorial(true)}>
              Historial de aprobaciones
            </Btn>
          )}
          <Btn variant="secundario" chico onClick={() => void actualizar()} disabled={actualizando} title="Volver a traer los datos">
            {actualizando ? 'Actualizando…' : '↻ Actualizar'}
          </Btn>
          <Btn variant="secundario" chico onClick={pantallaCompleta} title="Pantalla completa (Esc para salir)">
            ⛶
          </Btn>
        </div>
      </div>

      {alertasUnidad.length > 0 && (
        <Card className="p-4 border-error/60" >
          <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-error mb-2" data-testid="alertas-flujo">
            Alertas del Flujo · {alertasUnidad.length}
          </p>
          <ul className="space-y-1 text-[0.8125rem]">
            {alertasUnidad.map((a) => (
              <li key={a.clave} className="flex flex-wrap items-center gap-2">
                <Badge tone={a.gravedad === 1 ? 'rojo' : 'naranja'}>{TEXTO_ALERTA[a.tipo]}</Badge>
                <span>
                  {a.sujeto}
                  {a.fecha && a.tipo !== 'EXTRACTO_ATRASADO' ? ` ${diaCorto(a.fecha)}` : ''}: {a.detalle}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-seco mt-2">Falta de extracto y extractos atrasados también le llegan por mail al Controller (revisión cada hora, de 9 a 19 h, en días hábiles). Las F las avisa solo el control diario de las 8.</p>
        </Card>
      )}

      <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5" data-testid="consulta-diaria">
        <Card className="p-4">
          <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-acento mb-3">Caja y bancos al {diaCorto(diaBancos)}</p>
          {bancos.length === 0 && <p className="text-sm text-seco italic">La unidad no tiene cuentas con extracto.</p>}
          <ul className="space-y-1.5 text-[0.8125rem]">
            {bancos.map((b) => (
              <li key={b.cuenta.id} className="flex justify-between gap-3">
                <span className="truncate">{b.cuenta.nombre}</span>
                <span className="tabular whitespace-nowrap" title={b.saldo && b.saldo.fecha !== diaBancos ? `Último saldo: ${dm(b.saldo.fecha)}` : undefined}>
                  {b.saldo ? pesos(b.saldo.saldo) : <span className="text-seco">sin saldo</span>}
                  {b.saldo && b.saldo.fecha !== diaBancos && <sup className="text-seco ml-0.5">{dm(b.saldo.fecha)}</sup>}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex justify-between gap-3 mt-2 pt-2 border-t border-dorado/60 text-[0.8125rem] font-bold">
            <span>Total bancos</span>
            <span className="tabular">{pesos(totalBancos)}</span>
          </div>
          <p className="mt-3 text-xs text-seco flex items-center gap-1.5">
            Conciliación:
            {control?.estado === 'OK' ? (
              <Badge tone="verde">Ok</Badge>
            ) : control?.estado === 'F' ? (
              <Badge tone="rojo" title={`Diferencia ${pesos(control.diferencia)}`}>
                F {num(control.diferencia)}
              </Badge>
            ) : (
              <Badge tone="naranja">Sin extracto</Badge>
            )}
          </p>
        </Card>

        {bloques.map((b) => {
          const abierto = abiertos.has(b.clave)
          const lista = abierto ? b.pagos : b.pagos.slice(0, 5)
          return (
            <Card key={b.clave} className={`p-4 flex flex-col ${b.esHoy ? 'border-dorado/70' : ''}`}>
              <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-acento">{b.titulo}</p>
              <p className="mt-2">
                <span className="cifra text-2xl tabular">{pesos(b.aPagar)}</span> <span className="text-xs text-seco">a pagar</span>
              </p>
              {b.ingresos > 0 && <p className="text-xs text-ok mt-1">+ {pesos(b.ingresos)} de ingresos</p>}
              {b.pagado > 0 && <p className="text-xs text-seco mt-1">✓ {pesos(b.pagado)} ya pagado</p>}
              <div className="mt-3 flex-1">
                {b.pagos.length === 0 ? (
                  <p className="text-[0.8125rem] font-semibold">Sin pagos</p>
                ) : (
                  <ul className="space-y-2">
                    {lista.map((l) => (
                      <li key={`${l.origenTipo}|${l.origenId}|${l.ocurrencia}`} className="text-[0.8125rem]">
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold leading-snug break-words min-w-0">{l.contraparte || l.concepto || '—'}</span>
                          <span className="tabular whitespace-nowrap">{pesos(-l.importe)}</span>
                        </div>
                        <p className="text-[0.6875rem] text-seco">
                          {origenTexto(l)}
                          {vista === 'semana' && ` · ${dm(l.fecha)}`}
                          {l.vencido && <span className="text-error"> · vencida el {dm(l.fechaCalculada)}</span>}
                        </p>
                        {b.esHoy && egresoDe.has(claveEgreso(l)) && <MarcaAprobacion egreso={egresoDe.get(claveEgreso(l))!} />}
                      </li>
                    ))}
                  </ul>
                )}
                {b.pagos.length > 5 && (
                  <button type="button" className={`${claseBtn('discreto', true)}`} onClick={() => setAbiertos((s) => { const n = new Set(s); if (n.has(b.clave)) n.delete(b.clave); else n.add(b.clave); return n })}>
                    {abierto ? 'Ver menos' : `Ver ${b.pagos.length - 5} más`}
                  </button>
                )}
              </div>
              {b.esHoy && apro && (
                <PanelAprobacionHoy
                  key={unidadId}
                  datos={apro}
                  hoy={hoy}
                  enLista={new Set(b.pagos.map(claveEgreso))}
                  puedeAprobar={puedeAprobarDia}
                  onRevisar={traerAprobacion}
                  onAprobar={aprobarEgresos}
                />
              )}
              {b.esHoy && usuario.rol !== 'RESPONSABLE_UNIDAD' && sinAprobar.items.length > 0 && (
                <FaltaAprobarBloque datos={sinAprobar} puedeAprobar={puede(usuario.rol, 'APROBAR')} nombreProveedor={(id) => proveedor(id)?.nombre ?? '—'} />
              )}
              <p className="mt-3 pt-2 border-t border-borde/60 text-xs text-seco flex flex-wrap items-center gap-1.5">
                Caja al cierre <span className="tabular text-crema">{pesos(b.cajaCierre)}</span>
                {b.cajaCierre >= 0 ? <Badge tone="verde">Alcanza</Badge> : <Badge tone="rojo">No alcanza</Badge>}
              </p>
            </Card>
          )
        })}
      </div>

      {verHistorial && apro && <HistorialAprobaciones historial={apro.historial} onClose={() => setVerHistorial(false)} />}

      <Card className="p-5">
        <h3 className="font-serif text-2xl text-acento">
          La caja cierra el {dm(ultimo)} en {montoCorto(grilla.cajaFinal[ultimo] ?? 0)}
          {minPeriodo && <> · mínimo {montoCorto(minPeriodo.v)} el {dm(minPeriodo.d)}</>}
        </h3>
        <p className="text-xs text-seco mt-1 mb-4">Cada vela es un día: abre con la caja inicial y cierra con la caja final; la mecha sube con los ingresos y baja con los egresos. Pasá el mouse para ver el detalle.</p>
        <Velas
          dias={periodo}
          hoy={hoyHabil}
          inicial={grilla.cajaInicial}
          final={grilla.cajaFinal}
          ingresos={Object.fromEntries(periodo.map((d) => [d, lineasU.filter((l) => l.fecha === d && l.importe > 0).reduce((a, l) => a + l.importe, 0)]))}
          egresos={Object.fromEntries(periodo.map((d) => [d, -lineasU.filter((l) => l.fecha === d && l.importe < 0).reduce((a, l) => a + l.importe, 0)]))}
        />
      </Card>
    </div>
  )
}

/** Facturas por aprobar que ya vencieron: Tesorería no las puede pagar hasta que Administración las apruebe. */
function FaltaAprobarBloque({ datos, puedeAprobar, nombreProveedor }: { datos: { items: FaltaAprobar[]; total: number }; puedeAprobar: boolean; nombreProveedor: (id: string) => string }) {
  const { items, total } = datos
  const irABandeja = (f?: FaltaAprobar['factura']) => {
    if (f) pedirBusqueda('aprobacion', nroComprobante(f.puntoVenta, f.numero))
    location.hash = '#facturas/pendientes'
  }
  return (
    <div className="mt-3 rounded-control border border-dorado/40 bg-dorado/10 p-3" data-testid="falta-aprobar">
      <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-acento">Falta aprobar</p>
      <p className="mt-1 text-[0.8125rem] font-semibold">
        {items.length} factura{items.length === 1 ? '' : 's'} · <span className="tabular">{pesos(total)}</span>
      </p>
      <p className="text-[0.6875rem] text-seco">No están sumadas en "a pagar" porque todavía no se aprobaron.{!puedeAprobar && ' Las aprueba Administración.'}</p>
      <ul className="mt-2 space-y-2">
        {items.slice(0, 5).map(({ factura: f, diasVencida }) => (
          <li key={f.id} className="text-[0.8125rem]">
            <div className="flex justify-between gap-2">
              <span className="font-semibold leading-snug break-words min-w-0">{nombreProveedor(f.proveedorId)}</span>
              <span className="tabular whitespace-nowrap">{pesos(f.total)}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[0.6875rem] text-seco">
                {nroComprobante(f.puntoVenta, f.numero)} · {diasVencida === 0 ? 'vence hoy' : `vencida hace ${diasVencida} d`}
              </p>
              {puedeAprobar && (
                <Btn variant="secundario" chico onClick={() => irABandeja(f)} title="Abre la bandeja de pendientes con esta factura buscada">
                  Aprobar
                </Btn>
              )}
            </div>
          </li>
        ))}
      </ul>
      {items.length > 5 && (
        <button type="button" className={claseBtn('discreto', true)} onClick={() => irABandeja()}>
          Ver {items.length - 5} más
        </button>
      )}
    </div>
  )
}

/** Gráfico de velas de la caja diaria (SVG propio, sin librerías). */
function Velas({ dias, hoy, inicial, final, ingresos, egresos }: { dias: string[]; hoy: string; inicial: Record<string, number>; final: Record<string, number>; ingresos: Record<string, number>; egresos: Record<string, number> }) {
  const [sel, setSel] = useState<string | null>(null)
  if (!dias.length) return null
  const W = 1000
  const H = 260
  const padL = 64
  const padB = 28
  const padT = 10
  const alto = (d: string) => Math.max(inicial[d] + ingresos[d], inicial[d], final[d])
  const bajo = (d: string) => Math.min(inicial[d] - egresos[d], inicial[d], final[d])
  let max = Math.max(...dias.map(alto))
  let min = Math.min(...dias.map(bajo))
  if (min > 0) min = Math.min(min, max * 0.6)
  if (max === min) max = min + 1
  const margen = (max - min) * 0.05
  max += margen
  min -= margen
  const y = (v: number) => padT + ((max - v) / (max - min)) * (H - padT - padB)
  const paso = (W - padL - 8) / dias.length
  const x = (i: number) => padL + paso * i + paso / 2
  const ancho = Math.max(3, Math.min(18, paso * 0.55))
  const marcas = Array.from({ length: 5 }, (_, i) => min + ((max - min) * i) / 4)
  const cada = Math.ceil(dias.length / 12)
  const d = sel ?? null

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Caja diaria del período" onMouseLeave={() => setSel(null)}>
        {marcas.map((v) => (
          <g key={v}>
            <line x1={padL} x2={W - 4} y1={y(v)} y2={y(v)} className="stroke-borde" strokeWidth={0.6} strokeDasharray="3 4" />
            <text x={padL - 8} y={y(v) + 4} textAnchor="end" className="fill-seco" fontSize={11}>
              {montoCorto(v)}
            </text>
          </g>
        ))}
        {min < 0 && max > 0 && <line x1={padL} x2={W - 4} y1={y(0)} y2={y(0)} className="stroke-red-400/70" strokeWidth={1} />}
        {dias.map((dia, i) => {
          const o = inicial[dia]
          const c = final[dia]
          const sube = c >= o
          const color = sube ? 'stroke-emerald-400 fill-emerald-400/70' : 'stroke-red-400 fill-red-400/70'
          return (
            <g key={dia} onMouseEnter={() => setSel(dia)} className="cursor-default">
              <rect x={x(i) - paso / 2} y={padT} width={paso} height={H - padT - padB} className={dia === hoy ? 'fill-dorado/10' : dia === sel ? 'fill-crema/5' : 'fill-transparent'} />
              <line x1={x(i)} x2={x(i)} y1={y(alto(dia))} y2={y(bajo(dia))} className={sube ? 'stroke-emerald-400' : 'stroke-red-400'} strokeWidth={1.2} />
              <rect x={x(i) - ancho / 2} y={y(Math.max(o, c))} width={ancho} height={Math.max(1.5, Math.abs(y(o) - y(c)))} className={color} rx={1.5} />
              {(i % cada === 0 || dia === hoy) && (
                <text x={x(i)} y={H - 8} textAnchor="middle" fontSize={10.5} className={dia === hoy ? 'fill-acento font-bold' : 'fill-seco'}>
                  {dia === hoy ? 'Hoy' : `${dia.slice(8, 10)}/${dia.slice(5, 7)}`}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {d && (
        <div className="absolute top-2 right-2 bg-pino border border-borde rounded-tarjeta px-4 py-3 text-xs shadow-lg pointer-events-none min-w-[210px]" data-testid="vela-detalle">
          <p className="font-bold text-acento mb-1.5">{diaCorto(d)}{d === hoy ? ' · hoy' : d < hoy ? ' · real' : ' · proyectado'}</p>
          <p className="flex justify-between gap-4"><span className="text-seco">Caja inicial</span><span className="tabular">{pesos(inicial[d])}</span></p>
          <p className="flex justify-between gap-4"><span className="text-seco">Ingresos</span><span className="tabular text-ok">+ {pesos(ingresos[d])}</span></p>
          <p className="flex justify-between gap-4"><span className="text-seco">Egresos</span><span className="tabular text-error">- {pesos(egresos[d])}</span></p>
          <p className="flex justify-between gap-4 font-bold border-t border-borde/60 mt-1 pt-1"><span>Caja final</span><span className="tabular">{pesos(final[d])}</span></p>
        </div>
      )}
    </div>
  )
}

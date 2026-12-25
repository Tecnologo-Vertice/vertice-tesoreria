import { useMemo, useState } from 'react'
import { useStore, useEmpresaLocal } from '../store'
import type { Cheque, TipoCheque } from '../types'
import { Badge, Btn, Desplegable, Empty, Field, inputCls, Kpi, Modal, Tabs, claseBtn } from '../components/ui'
import { AvisoTesoreria, CampoMonto, ModalAnulacionManual, ModalMotivo, PUEDE_ANULAR_XUBIO_A_MANO } from '../components/Tesoreria'
import { addDays, fecha, iso, money, parseIso } from '../lib/format'
import { ESTADO_CHEQUE, parseMonto, sumarHabiles } from '../lib/tesoreria'

type Vista = 'A_DEBITAR' | 'COBRADOS' | 'ANULADOS' | 'OTROS' | 'TODOS'
type TipoFecha = 'COBRO' | 'EMISION'
const PUEDE = ['TESORERIA', 'ADMINISTRACION', 'ADMIN']
const TIPOS: Record<TipoCheque, string> = { FISICO: 'Cheque', ECHEQ: 'E-cheq', PAGARE: 'Pagaré' }

const esAbierto = (c: Cheque) => c.estado === 'EMITIDO' || c.estado === 'ENTREGADO'
/** Devolución, Vencido o Roll: etiquetas del Apps Script (0064). El cheque ya no se va a debitar y se puede volver a abrir. */
const esOtro = (c: Cheque) => c.estado === 'DEVOLUCION' || c.estado === 'VENCIDO' || c.estado === 'ROLL'
/** Fecha de cobro: si ya se debitó, el día del débito; si no, la fecha de cobro o depósito del cheque. */
const fechaCobro = (c: Cheque) => (c.estado === 'DEBITADO' ? (c.debitadoEn ?? c.fechaPago) : c.fechaPago)

/** Primer y último día de un mes (AAAA-MM) como texto AAAA-MM-DD. */
function rangoMes(ym: string): [string, string] {
  const [y, m] = ym.split('-').map(Number)
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return [`${ym}-01`, `${ym}-${String(ultimo).padStart(2, '0')}`]
}
function mesAnterior(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

export function Cheques() {
  const { tesoreria, empresa, usuario, proveedor } = useStore()
  const [vista, setVista] = useState<Vista>('A_DEBITAR')
  const [empresaId, setEmpresaId] = useEmpresaLocal('TODAS')
  const [cuentaFiltro, setCuentaFiltro] = useState('TODAS')
  const [acreedorFiltro, setAcreedorFiltro] = useState('TODOS')
  const [tipoFecha, setTipoFecha] = useState<TipoFecha>('COBRO')
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')
  const [emitir, setEmitir] = useState(false)
  const [debitar, setDebitar] = useState<Cheque | null>(null)
  const [anular, setAnular] = useState<Cheque | null>(null)
  const [cambiar, setCambiar] = useState<Cheque | null>(null)
  const [reabrir, setReabrir] = useState<Cheque | null>(null)
  const [aMano, setAMano] = useState<Cheque | null>(null)
  const [q, setQ] = useState('')
  const puede = PUEDE.includes(usuario.rol)
  const puedeXubio = PUEDE_ANULAR_XUBIO_A_MANO.includes(usuario.rol)

  const lista = useMemo(() => {
    if (!tesoreria) return []
    const t = q.trim().toLowerCase()
    const fechaDe = (c: Cheque) => (tipoFecha === 'COBRO' ? fechaCobro(c) : c.fechaEmision)
    return tesoreria.cheques
      .filter((c) => empresaId === 'TODAS' || c.empresaId === empresaId)
      .filter((c) => cuentaFiltro === 'TODAS' || c.cuentaId === cuentaFiltro)
      .filter((c) => acreedorFiltro === 'TODOS' || (c.acreedor ?? c.beneficiario) === acreedorFiltro)
      .filter((c) => !desde || fechaDe(c) >= desde)
      .filter((c) => !hasta || fechaDe(c) <= hasta)
      .filter((c) =>
        vista === 'A_DEBITAR' ? esAbierto(c) : vista === 'COBRADOS' ? c.estado === 'DEBITADO' : vista === 'ANULADOS' ? c.estado === 'ANULADO' || c.estado === 'RECHAZADO' : vista === 'OTROS' ? esOtro(c) : true,
      )
      .filter((c) => !t || [c.numero, c.beneficiario, c.acreedor, c.importe.toFixed(2)].join(' ').toLowerCase().includes(t) || c.numero.toLowerCase().endsWith(t))
      .sort((a, b) => (vista === 'COBRADOS' ? fechaCobro(b).localeCompare(fechaCobro(a)) : fechaCobro(a).localeCompare(fechaCobro(b))))
  }, [tesoreria, empresaId, cuentaFiltro, acreedorFiltro, tipoFecha, desde, hasta, vista, q])

  if (!tesoreria || !tesoreria.disponible) return <AvisoTesoreria />
  const t = tesoreria
  const fer = new Set(t.feriados)
  const cuenta = (id: string) => t.cuentas.find((c) => c.id === id)
  const base = t.cheques.filter((c) => empresaId === 'TODAS' || c.empresaId === empresaId)
  const abiertos = base.filter(esAbierto)
  const en7 = sumarHabiles(t.hoy, 5, fer)
  const vencidos = abiertos.filter((c) => c.fechaPago < t.hoy)
  const proximos = abiertos.filter((c) => c.fechaPago >= t.hoy && c.fechaPago <= en7)
  const mes = t.hoy.slice(0, 7)
  const debitadosMes = base.filter((c) => c.estado === 'DEBITADO' && (c.debitadoEn ?? '').startsWith(mes))
  const suma = (xs: Cheque[]) => xs.reduce((a, c) => a + c.importe, 0)
  const empresas = [...new Set(t.cuentas.map((c) => c.empresaId))]
  const cuentasOpc = t.cuentas.filter((c) => empresaId === 'TODAS' || c.empresaId === empresaId)
  const acreedores = [...new Set(t.cheques.map((c) => c.acreedor ?? c.beneficiario))].sort((a, b) => a.localeCompare(b, 'es'))
  const hayFiltros = cuentaFiltro !== 'TODAS' || acreedorFiltro !== 'TODOS' || !!desde || !!hasta || tipoFecha !== 'COBRO' || !!q
  const limpiar = () => {
    setCuentaFiltro('TODAS')
    setAcreedorFiltro('TODOS')
    setTipoFecha('COBRO')
    setDesde('')
    setHasta('')
    setQ('')
  }
  const rango = (d: string, h: string) => {
    setDesde(d)
    setHasta(h)
  }

  return (
    <div className="space-y-6 min-w-0 max-w-full">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <p className="text-sm text-seco">El Flujo proyecta cada cheque en su fecha de pago y lo pasa a real cuando se marca debitado.</p>
        <div className="flex gap-2">
          <Desplegable
            compacto
            value={empresaId}
            onChange={(v) => {
              setEmpresaId(v)
              setCuentaFiltro('TODAS')
            }}
            opciones={[{ value: 'TODAS', label: 'Todas las empresas' }, ...empresas.map((e) => ({ value: e, label: empresa(e).nombre }))]}
          />
          {puede && <Btn onClick={() => setEmitir(true)}>Emitir cheque</Btn>}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Kpi label="Emitidos sin debitar" value={money(suma(abiertos))} sub={`${abiertos.length} cheque(s)`} tone="dorado" />
        <Kpi label="Se debitan en 5 días hábiles" value={money(suma(proximos))} sub={`${proximos.length} hasta el ${fecha(en7)}`} />
        <Kpi label="Vencidos sin marcar" value={String(vencidos.length)} sub={vencidos.length ? `${money(suma(vencidos))} · ¿se debitaron?` : 'al día'} tone={vencidos.length ? 'rojo' : 'verde'} />
        <Kpi label="Debitados este mes" value={money(suma(debitadosMes))} sub={`${debitadosMes.length} cheque(s)`} tone="verde" />
      </div>

      <div className="space-y-3">
        <Tabs
          value={vista}
          onChange={setVista}
          tabs={[
            { id: 'A_DEBITAR', label: 'A debitar', n: abiertos.length },
            { id: 'COBRADOS', label: 'Cobrados', n: base.filter((c) => c.estado === 'DEBITADO').length },
            { id: 'ANULADOS', label: 'Anulados', n: base.filter((c) => c.estado === 'ANULADO' || c.estado === 'RECHAZADO').length },
            { id: 'OTROS', label: 'Devolución, vencido, roll', n: base.filter(esOtro).length },
            { id: 'TODOS', label: 'Todos' },
          ]}
        />

        <div className="flex flex-wrap items-end gap-2">
          <div className="w-full sm:w-52 min-w-0">
            <Desplegable
              compacto
              value={cuentaFiltro}
              onChange={setCuentaFiltro}
              opciones={[{ value: 'TODAS', label: 'Todos los bancos' }, ...cuentasOpc.map((c) => ({ value: c.id, label: c.nombre }))]}
            />
          </div>
          <div className="w-full sm:w-52 min-w-0">
            <Desplegable compacto buscar value={acreedorFiltro} onChange={setAcreedorFiltro} opciones={[{ value: 'TODOS', label: 'Todos los acreedores' }, ...acreedores.map((a) => ({ value: a, label: a }))]} />
          </div>
          <div className="w-full sm:w-32 min-w-0">
            <Desplegable
              compacto
              value={tipoFecha}
              onChange={(v) => setTipoFecha(v as TipoFecha)}
              opciones={[
                { value: 'COBRO', label: 'Fecha de cobro' },
                { value: 'EMISION', label: 'Fecha de emisión' },
              ]}
            />
          </div>
          <input type="date" className={`${inputCls} h-9 w-[calc(50%-0.25rem)] sm:w-36`} value={desde} max={hasta || undefined} onChange={(e) => setDesde(e.target.value)} aria-label="Desde" title="Desde" />
          <input type="date" className={`${inputCls} h-9 w-[calc(50%-0.25rem)] sm:w-36`} value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} aria-label="Hasta" title="Hasta" />
          <input className={`${inputCls} h-9 w-full sm:w-56`} placeholder="Buscar N.º, acreedor o importe" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-seco">Atajos:</span>
          <Btn variant="secundario" chico onClick={() => rango('', t.hoy)}>
            Hasta hoy
          </Btn>
          <Btn variant="secundario" chico onClick={() => rango(...rangoMes(mes))}>
            Este mes
          </Btn>
          <Btn variant="secundario" chico onClick={() => rango(...rangoMes(mesAnterior(mes)))}>
            Mes pasado
          </Btn>
          <Btn variant="discreto" chico disabled={!hayFiltros} onClick={limpiar}>
            Limpiar
          </Btn>
        </div>

        <p className="text-sm">
          <span className="font-semibold tabular">{lista.length}</span> <span className="text-seco">cheque(s) · total</span> <span className="font-semibold tabular">{money(suma(lista))}</span>
        </p>
        {vista === 'COBRADOS' && (
          <p className="text-[0.6875rem] text-seco">Desde la planilla se cargaron los cheques cobrados a partir del inicio de la carga (2/11/2026). Los anteriores siguen en la planilla.</p>
        )}
      </div>

      {lista.length === 0 && <Empty texto="No hay cheques para esta selección." />}
      {lista.length > 0 && (
        <div className="overflow-auto max-h-[70vh] max-w-full rounded-tarjeta border border-borde">
          <table className="w-full text-sm">
            <thead className="text-[0.625rem] uppercase tracking-[0.14em] text-seco">
              <tr>
                {['Cobro', 'N.º', 'Tipo', 'Empresa', 'Cuenta', 'Acreedor', 'Importe', 'Estado', 'Acciones'].map((h) => (
                  <th key={h} className={`sticky top-0 z-10 bg-suave px-3 py-3 font-bold whitespace-nowrap ${h === 'Importe' ? 'text-right' : 'text-left'}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-borde/60">
              {lista.map((c) => {
                const est = ESTADO_CHEQUE[c.estado]
                const abierto = esAbierto(c)
                const vencido = abierto && c.fechaPago < t.hoy
                const cobro = fechaCobro(c)
                const prov = c.proveedorId && !c.acreedor ? proveedor(c.proveedorId) : undefined
                const xubioPend = c.anulacionXubio === 'PENDIENTE' || c.anulacionXubio === 'ERROR'
                return (
                  <tr key={c.id} data-cheque={c.numero} className={`align-top ${vencido ? 'bg-error/10' : ''}`}>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className={`tabular ${vencido ? 'text-error font-semibold' : cobro === t.hoy ? 'text-acento font-semibold' : ''} ${c.estado === 'DEBITADO' ? '' : 'italic'}`} title={c.estado === 'DEBITADO' ? 'Fecha en que se debitó' : 'Fecha de cobro prevista'}>
                        {fecha(cobro)}
                      </span>
                      <div className="flex flex-wrap gap-1 mt-0.5">
                        {cobro === t.hoy && <span className="text-[0.625rem] text-acento">hoy</span>}
                        {vencido && <span className="text-[0.625rem] text-error">vencido sin marcar</span>}
                        {c.estado === 'DEBITADO' && cobro > t.hoy && <Badge tone="naranja" title="Está debitado pero con fecha de cobro futura">Fecha futura</Badge>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap font-mono">{c.numero}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <Badge>{TIPOS[c.tipo]}</Badge>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <Badge tone="dorado">{empresa(c.empresaId).corto}</Badge>
                    </td>
                    <td className="px-3 py-2.5 text-seco min-w-[8rem]">{cuenta(c.cuentaId)?.nombre}</td>
                    <td className="px-3 py-2.5 min-w-[12rem] max-w-[22rem]">
                      <p className="font-semibold">
                        {c.acreedor ?? c.beneficiario}
                        {c.acreedor && c.acreedor !== c.beneficiario && <span className="text-seco font-normal"> · {c.beneficiario}</span>}
                      </p>
                      <p className="text-[0.6875rem] text-seco">
                        emitido {fecha(c.fechaEmision)}
                        {c.debitadoEn && ` · debitado ${fecha(c.debitadoEn)}${c.marcadoPor ? ` por ${c.marcadoPor}` : ''}`}
                        {prov && c.beneficiario !== prov.nombre ? ` · ${prov.nombre}` : ''}
                      </p>
                      <div className="flex flex-wrap gap-1 empty:hidden">
                        {c.origen !== 'PAGO' && <Badge tone="azul">{c.origen === 'FINANCIERA' ? 'Financiera' : 'Manual'}</Badge>}
                        {c.pagos.length > 1 && <Badge tone="azul">Lote de {c.pagos.length} pagos</Badge>}
                      </div>
                      {c.motivoAnulacion && (
                        <p className="text-[0.6875rem] text-seco">
                          Anulado por {c.anuladoPor}: {c.motivoAnulacion}
                        </p>
                      )}
                      {c.anulacionManualPor && (
                        <p className="text-[0.6875rem] text-seco">
                          Anulado a mano en Xubio por {c.anulacionManualPor}: {c.anulacionManualNota}
                        </p>
                      )}
                      {c.observaciones && !c.motivoAnulacion && <p className="text-[0.6875rem] text-seco">{c.observaciones}</p>}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap cifra text-base tabular">{money(c.importe)}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-col items-start gap-1">
                        <Badge tone={est.tone}>{est.label}</Badge>
                        {c.estado === 'DEBITADO' && <BadgeDebitoXubio c={c} />}
                        {xubioPend && (
                          <Badge tone={c.anulacionXubio === 'ERROR' ? 'rojo' : 'naranja'} title="La emisión es una orden de pago: Xubio no la borra por API">
                            Falta anular en Xubio
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-[0.75rem]">
                      <div className="flex flex-col items-start gap-1">
                        {puede && abierto && (
                          <>
                            <button className={`${claseBtn('discreto', true)}`} onClick={() => setDebitar(c)}>
                              Marcar debitado
                            </button>
                            <button className={`${claseBtn('discreto', true)}`} onClick={() => setCambiar(c)}>
                              Devolución, vencido o roll
                            </button>
                            <button className={`${claseBtn('peligro', true)}`} onClick={() => setAnular(c)}>
                              Anular
                            </button>
                          </>
                        )}
                        {puede && esOtro(c) && (
                          <>
                            <button className={`${claseBtn('discreto', true)}`} onClick={() => setReabrir(c)}>
                              Volver a abrir
                            </button>
                            <button className={`${claseBtn('peligro', true)}`} onClick={() => setAnular(c)}>
                              Anular
                            </button>
                          </>
                        )}
                        {puedeXubio && xubioPend && (
                          <button className={`${claseBtn('discreto', true)}`} onClick={() => setAMano(c)}>
                            Ya la anulé en Xubio
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {emitir && <ModalEmitir onClose={() => setEmitir(false)} />}
      {debitar && <ModalDebitado cheque={debitar} onClose={() => setDebitar(null)} />}
      {anular && <ModalAnular cheque={anular} onClose={() => setAnular(null)} />}
      {cambiar && <ModalCambiarEstado cheque={cambiar} onClose={() => setCambiar(null)} />}
      {reabrir && <ModalReabrir cheque={reabrir} onClose={() => setReabrir(null)} />}
      {aMano && (
        <ModalAnulacionManual
          tipo="CHEQUE"
          id={aMano.id}
          titulo="Anulación del cheque en Xubio"
          detalle={
            <>
              N.º <span className="font-mono">{aMano.numero}</span> a {aMano.beneficiario} por {money(aMano.importe)}. La emisión está en Xubio como orden de pago y Xubio no la deja borrar por API.
            </>
          }
          onClose={() => setAMano(null)}
        />
      )}
    </div>
  )
}

/** Si el débito del cheque ya está registrado en Xubio (VBI+ v158). Lo registra el robot (0039) o se carga a mano en Xubio. */
function BadgeDebitoXubio({ c }: { c: Cheque }) {
  if (c.xubioDebitoId) return <Badge tone="verde" title={`Movimiento de Xubio ${c.xubioDebitoId}`}>Débito en Xubio</Badge>
  const real = c.robotDebitoModo === 'real'
  if (real && (c.robotDebitoEstado === 'REVISAR' || c.robotDebitoEstado === 'ERROR_DEBITO' || c.robotDebitoEstado === 'SIN_OP'))
    return (
      <Badge tone={c.robotDebitoEstado === 'ERROR_DEBITO' ? 'rojo' : 'naranja'} title={c.robotDebitoDetalle ?? 'El robot no pudo registrar el débito en Xubio'}>
        Débito en Xubio: revisar
      </Badge>
    )
  if (c.robotDebitoModo === 'prueba') return <Badge title={c.robotDebitoDetalle ?? 'El robot lo procesó en modo prueba: no se registró en Xubio'}>Débito en Xubio: en prueba</Badge>
  return <Badge title="No hay un débito registrado en Xubio para este cheque. Si se cargó a mano en Xubio, no se ve acá.">Sin débito en Xubio</Badge>
}

function ModalDebitado({ cheque, onClose }: { cheque: Cheque; onClose: () => void }) {
  const { tesoreria, marcarChequeDebitado } = useStore()
  const hoy = tesoreria!.hoy
  const [numero, setNumero] = useState('')
  const [f, setF] = useState(cheque.fechaPago < hoy ? cheque.fechaPago : hoy)
  const [enviando, setEnviando] = useState(false)
  const coincide = numero.trim() === cheque.numero
  return (
    <Modal titulo="Marcar cheque debitado" onClose={onClose} ancho="max-w-lg">
      <div className="space-y-4">
        <div className="rounded-tarjeta border border-borde px-4 py-3 text-sm">
          <p className="font-semibold">{cheque.acreedor ?? cheque.beneficiario}</p>
          <p className="text-seco text-xs">
            {money(cheque.importe)} · pago {fecha(cheque.fechaPago)}
          </p>
        </div>
        <Field label="Número del cheque" hint="Escribilo para confirmar que es el que se debitó. Si no coincide, no se marca." marcado={numero && !coincide ? 'falta' : undefined}>
          <input className={`${inputCls} font-mono`} value={numero} onChange={(e) => setNumero(e.target.value)} autoFocus aria-label="Número del cheque" placeholder="N.º del cheque" />
        </Field>
        <Field label="Fecha de débito" hint="El Flujo lo pasa a real en esta fecha.">
          <input type="date" className={inputCls} value={f} max={hoy} onChange={(e) => setF(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            disabled={!numero.trim() || !f || enviando}
            onClick={async () => {
              setEnviando(true)
              const ok = await marcarChequeDebitado(cheque.id, numero.trim(), f)
              setEnviando(false)
              if (ok) onClose()
            }}
          >
            Marcar debitado
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

function ModalAnular({ cheque, onClose }: { cheque: Cheque; onClose: () => void }) {
  const { anularCheque } = useStore()
  return (
    <ModalMotivo
      titulo="Anular cheque"
      texto={
        <>
          N.º <span className="font-mono">{cheque.numero}</span> a {cheque.beneficiario} por {money(cheque.importe)}. Sale del Flujo; si ya estaba en Xubio, queda pendiente de anular allá.
        </>
      }
      confirmar="Anular cheque"
      peligro
      onConfirmar={(m) => anularCheque(cheque.id, m)}
      onClose={onClose}
    />
  )
}

function ModalCambiarEstado({ cheque, onClose }: { cheque: Cheque; onClose: () => void }) {
  const { cambiarEstadoCheque } = useStore()
  const [estado, setEstado] = useState<'DEVOLUCION' | 'VENCIDO' | 'ROLL'>('DEVOLUCION')
  return (
    <ModalMotivo
      titulo="Devolución, vencido o roll"
      texto={
        <>
          N.º <span className="font-mono">{cheque.numero}</span> a {cheque.beneficiario} por {money(cheque.importe)}. El cheque sale de lo que se va a debitar (y del Flujo). El pago y la factura no cambian. Se puede volver a abrir.
        </>
      }
      confirmar="Cambiar estado"
      onConfirmar={(m) => cambiarEstadoCheque(cheque.id, estado, m)}
      onClose={onClose}
    >
      <Field label="Nuevo estado">
        <Desplegable
          value={estado}
          onChange={(v) => setEstado(v as 'DEVOLUCION' | 'VENCIDO' | 'ROLL')}
          opciones={[
            { value: 'DEVOLUCION', label: 'Devolución' },
            { value: 'VENCIDO', label: 'Vencido' },
            { value: 'ROLL', label: 'Roll' },
          ]}
        />
      </Field>
    </ModalMotivo>
  )
}

function ModalReabrir({ cheque, onClose }: { cheque: Cheque; onClose: () => void }) {
  const { cambiarEstadoCheque } = useStore()
  return (
    <ModalMotivo
      titulo="Volver a abrir el cheque"
      texto={
        <>
          N.º <span className="font-mono">{cheque.numero}</span> a {cheque.beneficiario} por {money(cheque.importe)}. Vuelve a Emitido y entra de nuevo al Flujo en su fecha de pago.
        </>
      }
      confirmar="Volver a abrir"
      onConfirmar={(m) => cambiarEstadoCheque(cheque.id, 'EMITIDO', m)}
      onClose={onClose}
    />
  )
}

function ModalEmitir({ onClose }: { onClose: () => void }) {
  const { tesoreria, pagos, proveedor, empresa, emitirCheque } = useStore()
  const t = tesoreria!
  const empresas = [...new Set(t.cuentas.map((c) => c.empresaId))]
  const [empresaId, setEmpresaId] = useState(empresas[0] ?? '')
  const chequeras = t.cuentas.filter((c) => c.empresaId === empresaId && (c.clase === 'CC' || c.clase === 'ECHEQ'))
  const [cuentaId, setCuentaId] = useState(chequeras[0]?.id ?? '')
  const [tipo, setTipo] = useState<TipoCheque>('ECHEQ')
  const [numero, setNumero] = useState('')
  const [origen, setOrigen] = useState<Cheque['origen']>('PAGO')
  const [sel, setSel] = useState<string[]>([])
  const [beneficiario, setBeneficiario] = useState('')
  const [importe, setImporte] = useState('')
  const [emision, setEmision] = useState(t.hoy)
  const [pago, setPago] = useState(iso(addDays(parseIso(t.hoy), 30)))
  const [obs, setObs] = useState('')
  const [enviando, setEnviando] = useState(false)

  // Pagos con cheque de la empresa que todavía no tienen su cheque cargado.
  const usados = new Set(t.cheques.flatMap((c) => (c.estado === 'ANULADO' ? [] : c.pagos.map((p) => p.pagoId))))
  const candidatos = pagos.filter((p) => p.empresaId === empresaId && (p.medio === 'CHEQUE' || p.medio === 'ECHEQ') && p.estado !== 'ANULADO' && !usados.has(p.id))
  const elegidos = candidatos.filter((p) => sel.includes(p.id))
  const sumaLote = Math.round(elegidos.reduce((a, p) => a + p.importe, 0) * 100) / 100
  const imp = elegidos.length ? sumaLote : parseMonto(importe)
  const benef = beneficiario || (elegidos.length ? (proveedor(elegidos[0].proveedorId)?.nombre ?? elegidos[0].proveedorDestino ?? '') : '')
  const listo = !!cuentaId && numero.trim() !== '' && benef.trim() !== '' && imp !== null && imp > 0 && pago >= emision

  return (
    <Modal titulo="Emitir cheque" onClose={onClose} ancho="max-w-3xl">
      <div className="space-y-5">
        <div className="grid md:grid-cols-3 gap-3">
          <Field label="Empresa">
            <Desplegable
              value={empresaId}
              onChange={(v) => {
                setEmpresaId(v)
                setSel([])
                setCuentaId(t.cuentas.find((c) => c.empresaId === v && (c.clase === 'CC' || c.clase === 'ECHEQ'))?.id ?? '')
              }}
              opciones={empresas.map((e) => ({ value: e, label: empresa(e).nombre }))}
            />
          </Field>
          <Field label="Chequera (banco que debita)">
            <Desplegable value={cuentaId} onChange={setCuentaId} opciones={chequeras.map((c) => ({ value: c.id, label: c.nombre }))} />
          </Field>
          <Field label="Tipo">
            <Desplegable value={tipo} onChange={(v) => setTipo(v as TipoCheque)} opciones={(Object.keys(TIPOS) as TipoCheque[]).map((k) => ({ value: k, label: TIPOS[k] }))} />
          </Field>
          <Field label="Número">
            <input className={`${inputCls} font-mono`} value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="00000000" aria-label="Número" />
          </Field>
          <Field label="Origen">
            <Desplegable
              value={origen}
              onChange={(v) => setOrigen(v as Cheque['origen'])}
              opciones={[
                { value: 'PAGO', label: 'Pago a proveedor' },
                { value: 'FINANCIERA', label: 'Financiera' },
                { value: 'MANUAL', label: 'Manual' },
              ]}
            />
          </Field>
          <Field label="Beneficiario">
            <input className={inputCls} value={benef} onChange={(e) => setBeneficiario(e.target.value)} placeholder="Como figura en el cheque" aria-label="Beneficiario" />
          </Field>
          <Field label="Fecha de emisión">
            <input type="date" className={inputCls} value={emision} onChange={(e) => setEmision(e.target.value)} />
          </Field>
          <Field label="Fecha de pago" hint={pago < emision ? 'No puede ser anterior a la emisión' : 'El Flujo lo proyecta este día.'} marcado={pago < emision ? 'falta' : undefined}>
            <input type="date" className={inputCls} value={pago} onChange={(e) => setPago(e.target.value)} />
          </Field>
          <Field label="Importe" hint={elegidos.length ? `Suma de ${elegidos.length} pago(s) del lote` : undefined}>
            {elegidos.length ? <input className={`${inputCls} text-right tabular`} value={money(sumaLote)} readOnly aria-label="Importe" /> : <CampoMonto value={importe} onChange={setImporte} />}
          </Field>
        </div>

        <div>
          <p className="text-[0.625rem] uppercase tracking-[0.14em] font-bold text-seco mb-2">Pagos que cubre (opcional: uno o un lote)</p>
          {candidatos.length === 0 ? (
            <p className="text-sm text-seco italic">No hay pagos con cheque de esta empresa sin su cheque cargado.</p>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto">
              {candidatos.map((p) => {
                const m = sel.includes(p.id)
                return (
                  <label key={p.id} className={`flex items-center gap-3 px-3 py-2 rounded-control border cursor-pointer text-sm ${m ? 'border-dorado bg-dorado/10' : 'border-borde'}`}>
                    <input type="checkbox" className="accent-dorado w-4 h-4" checked={m} onChange={() => setSel((s) => (m ? s.filter((x) => x !== p.id) : [...s, p.id]))} />
                    <span className="flex-1 truncate">
                      {proveedor(p.proveedorId)?.nombre ?? p.proveedorDestino ?? p.descripcion} <span className="text-seco">· {fecha(p.fecha)}</span>
                    </span>
                    <span className="tabular">{money(p.importe)}</span>
                  </label>
                )
              })}
            </div>
          )}
        </div>

        <Field label="Observaciones">
          <input className={inputCls} value={obs} onChange={(e) => setObs(e.target.value)} />
        </Field>

        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            disabled={!listo || enviando}
            onClick={async () => {
              setEnviando(true)
              const ok = await emitirCheque({
                empresaId,
                cuentaId,
                tipo,
                numero: numero.trim(),
                beneficiario: benef.trim(),
                proveedorId: elegidos[0]?.proveedorId,
                importe: imp!,
                fechaEmision: emision,
                fechaPago: pago,
                origen,
                observaciones: obs.trim() || undefined,
                pagos: elegidos.map((p) => ({ pagoId: p.id, importe: p.importe })),
              })
              setEnviando(false)
              if (ok) onClose()
            }}
          >
            Emitir {imp ? money(imp) : ''}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

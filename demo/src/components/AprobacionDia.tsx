import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { AprobacionDia, AprobacionFlujo, EgresoHoy } from '../types'
import { Badge, Btn, Modal, claseBtn } from './ui'

/** Aprobación del día en Consulta diaria (0072): el bloque de hoy y el historial. */

const pesos = (n: number) => `$ ${(Math.round(n) || 0).toLocaleString('es-AR')}`
const hora = (ts: string) => new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires' })
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const egresosTexto = (n: number) => `${n} egreso${n === 1 ? '' : 's'}`

export const claveEgreso = (e: { origenTipo: string; origenId: string; ocurrencia: string }) => `${e.origenTipo}|${e.origenId}|${e.ocurrencia}`

const ESTADO_AVISO: Record<AprobacionFlujo['mailEstado'], string> = {
  PENDIENTE: 'Sin mandar',
  ENVIADO: 'Enviado',
  EN_SECO: 'No se mandó (modo prueba)',
  SIN_PROVEEDOR: 'No se mandó (falta el servicio de mail)',
  ERROR: 'Falló el envío',
}

export function MarcaAprobacion({ egreso }: { egreso: EgresoHoy }) {
  const aprobado = egreso.importeAprobado
  const subio = egreso.pendiente > 0 && aprobado !== undefined
  const bajo = !egreso.cubierta && egreso.pendiente === 0 && aprobado !== undefined && aprobado - egreso.importe >= 1
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
      {egreso.pendiente > 0 ? <Badge tone="naranja">Pendiente de aprobación</Badge> : <Badge tone="verde">Aprobado</Badge>}
      {subio && (
        <span className="text-[0.6875rem] text-aviso">
          Aprobado por {pesos(aprobado)} · subió a {pesos(egreso.importe)}: falta aprobar {pesos(egreso.pendiente)}
        </span>
      )}
      {bajo && <span className="text-[0.6875rem] text-aviso">se aprobó por {pesos(aprobado)}</span>}
    </span>
  )
}

export function PanelAprobacionHoy({
  datos,
  hoy,
  enLista,
  puedeAprobar,
  onRevisar,
  onAprobar,
}: {
  datos: AprobacionDia
  hoy: string
  /** Claves de los egresos que ya se ven en la lista del bloque (los demás, "Sin clasificar", se muestran acá). */
  enLista: Set<string>
  puedeAprobar: boolean
  /** Vuelve a traer los egresos antes de pedir la confirmación. */
  onRevisar: () => Promise<AprobacionDia | null>
  onAprobar: (lineas: EgresoHoy[]) => Promise<void>
}) {
  const [confirmar, setConfirmar] = useState<EgresoHoy[] | null>(null)
  const [ocupado, setOcupado] = useState('')
  const deHoy = datos.historial.filter((a) => a.dia === hoy).sort((a, b) => a.aprobadoEn.localeCompare(b.aprobadoEn))
  const pendientes = datos.egresos.filter((e) => e.pendiente > 0)
  const fuera = datos.egresos.filter((e) => !enLista.has(claveEgreso(e)))
  const listados = deHoy.length > 0 ? [...pendientes, ...fuera.filter((e) => e.pendiente === 0)] : fuera
  // Lo que se aprueba es lo que falta (en un aumento, la diferencia).
  const total = (l: EgresoHoy[]) => l.reduce((a, e) => a + e.pendiente, 0)
  if (!deHoy.length && !datos.egresos.length) return null

  async function revisar() {
    setOcupado('dia')
    try {
      const d = await onRevisar()
      const p = d?.egresos.filter((e) => e.pendiente > 0) ?? []
      if (p.length) setConfirmar(p)
    } finally {
      setOcupado('')
    }
  }
  async function aprobar(lineas: EgresoHoy[], clave: string) {
    setOcupado(clave)
    try {
      await onAprobar(lineas)
      setConfirmar(null)
    } finally {
      setOcupado('')
    }
  }

  return (
    <div className="mt-3 rounded-control border border-dorado/50 bg-dorado/5 p-3 space-y-2" data-testid="aprobacion-dia">
      {deHoy.map((a) => (
        <p key={a.id} className="text-[0.8125rem] font-semibold">
          <span className="text-ok">✓</span> {a.tipo === 'DIA' ? 'Aprobado' : 'Complemento aprobado'} por {a.aprobadoPor} a las {hora(a.aprobadoEn)} · {egresosTexto(a.cantidad)} ·{' '}
          <span className="tabular">{pesos(a.total)}</span>
        </p>
      ))}
      {listados.length > 0 && (
        <div>
          <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-acento">{deHoy.length > 0 ? 'Entraron o subieron después de la aprobación' : 'Además, sin clasificar'}</p>
          <ul className="mt-1 space-y-2">
            {listados.map((e) => (
              <li key={claveEgreso(e)} className="text-[0.8125rem]">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold leading-snug break-words min-w-0">{e.contraparte || e.concepto || '—'}</span>
                  <span className="tabular whitespace-nowrap">{pesos(e.importe)}</span>
                </div>
                <p className="text-[0.6875rem] text-seco break-words">{e.concepto}</p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <MarcaAprobacion egreso={e} />
                  {puedeAprobar && deHoy.length > 0 && e.pendiente > 0 && (
                    <Btn variant="secundario" chico disabled={!!ocupado} onClick={() => void aprobar([e], claveEgreso(e))}>
                      {ocupado === claveEgreso(e) ? 'Aprobando…' : 'Aprobar'}
                    </Btn>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {deHoy.length === 0 && pendientes.length > 0 && (
        <>
          <p className="text-[0.6875rem] text-seco">
            Para aprobar: {egresosTexto(pendientes.length)} · <span className="tabular">{pesos(total(pendientes))}</span>
          </p>
          {puedeAprobar && (
            <Btn className="w-full justify-center" disabled={!!ocupado} onClick={() => void revisar()}>
              {ocupado === 'dia' && !confirmar ? 'Revisando…' : 'Aprobar el día'}
            </Btn>
          )}
        </>
      )}
      {puedeAprobar && deHoy.some((a) => a.mailEstado !== 'ENVIADO') && (
        <p className="text-[0.6875rem] text-aviso">El aviso a Tesorería todavía no se manda por mail: avisale vos.</p>
      )}

      {/* En un portal: dentro de la tarjeta el modal quedaba recortado. En pantalla completa va al elemento que la ocupa. */}
      {confirmar && createPortal(
        <Modal titulo="Aprobar el día" onClose={() => setConfirmar(null)} ancho="max-w-md">
          <p className="text-sm">
            Vas a aprobar <b>{egresosTexto(confirmar.length)}</b> de hoy por <b className="tabular">{pesos(total(confirmar))}</b>.
          </p>
          <ul className="mt-3 max-h-60 overflow-y-auto space-y-1 text-[0.8125rem]">
            {confirmar.map((e) => (
              <li key={claveEgreso(e)} className="flex justify-between gap-3">
                <span className="break-words min-w-0">{e.contraparte || e.concepto || '—'}</span>
                <span className="tabular whitespace-nowrap">{pesos(e.pendiente)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex justify-end gap-2">
            <Btn variant="secundario" onClick={() => setConfirmar(null)}>
              Cancelar
            </Btn>
            <Btn disabled={!!ocupado} onClick={() => void aprobar(confirmar, 'dia')}>
              {ocupado ? 'Aprobando…' : 'Aprobar'}
            </Btn>
          </div>
        </Modal>,
        (document.fullscreenElement as HTMLElement | null) ?? document.body,
      )}
    </div>
  )
}

export function HistorialAprobaciones({ historial, onClose }: { historial: AprobacionFlujo[]; onClose: () => void }) {
  const [abierta, setAbierta] = useState('')
  return (
    <Modal titulo="Historial de aprobaciones" onClose={onClose} ancho="max-w-3xl">
      {historial.length === 0 && <p className="text-sm text-seco italic">Todavía no hay aprobaciones de esta unidad.</p>}
      <ul className="space-y-2">
        {historial.map((a) => (
          <li key={a.id} className="rounded-control border border-borde p-3 text-[0.8125rem]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">
                {dmy(a.dia)} · {a.tipo === 'DIA' ? 'Día' : 'Complemento'} · {a.aprobadoPor} a las {hora(a.aprobadoEn)}
              </p>
              <p>
                {egresosTexto(a.cantidad)} · <span className="tabular font-bold">{pesos(a.total)}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-seco">Aviso a Tesorería: {ESTADO_AVISO[a.mailEstado]}</p>
              <button type="button" className={claseBtn('discreto', true)} onClick={() => setAbierta(abierta === a.id ? '' : a.id)}>
                {abierta === a.id ? 'Ocultar detalle' : 'Ver detalle'}
              </button>
            </div>
            {abierta === a.id && (
              <ul className="mt-2 space-y-1 border-t border-borde/60 pt-2">
                {a.lineas.map((l) => (
                  <li key={claveEgreso(l)} className="flex justify-between gap-3">
                    <span className="min-w-0 break-words">
                      {l.importePrevio !== undefined ? (
                        `Aumento de ${l.contraparte || l.concepto || '—'}: de ${pesos(l.importePrevio)} a ${pesos(l.importePrevio + l.importe)}`
                      ) : (
                        <>
                          {l.contraparte || '—'}
                          {l.concepto && l.concepto !== l.contraparte && <span className="text-seco"> · {l.concepto}</span>}
                        </>
                      )}
                    </span>
                    <span className="tabular whitespace-nowrap">{pesos(l.importe)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  )
}

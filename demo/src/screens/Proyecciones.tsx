import { useMemo, useState } from 'react'
import { useStore, useEmpresaLocal } from '../store'
import type { Proyeccion } from '../types'
import { Badge, Btn, Desplegable, Empty, Field, inputCls, Kpi, Modal, Table, type Tone } from '../components/ui'
import { AvisoTesoreria, ModalMotivo } from '../components/Tesoreria'
import { ModalProyeccion } from './Flujo'
import { fecha, money } from '../lib/format'
import { puede } from '../lib/permisos'
import { importePorMes, proximaFecha, resumir, textoRecurrencia, type Montos } from '../lib/proyecciones'

/**
 * Proyecciones (prListar del Apps Script, 06/12/2026): todas las proyecciones del Flujo en un tablero. Cuánto suman por mes (las activas
 * y las pausadas), qué entra al Flujo en los próximos 30 días y cuántas se dieron de baja. Quien edita el Flujo puede pausar, volver a
 * activar y dar de baja; el resto mira. Las pausadas no entran al Flujo (flujo_lineas_entre solo toma las activas, 0057).
 */

const ESTADOS: Record<Proyeccion['estado'], { texto: string; tone: Tone }> = {
  ACTIVA: { texto: 'Activa', tone: 'verde' },
  PAUSADA: { texto: 'Pausada', tone: 'dorado' },
  CANCELADA: { texto: 'Dada de baja', tone: 'neutro' },
}
const ORDEN_ESTADO: Record<Proyeccion['estado'], number> = { ACTIVA: 0, PAUSADA: 1, CANCELADA: 2 }

const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toLocaleString('es-AR', { maximumFractionDigits: 2 })} %`

/** Egresos e ingresos de un total, uno abajo del otro. Lo que no hay no se muestra; sin nada, un guion. */
function CifrasMontos({ m }: { m: Montos }) {
  if (!m.egresos && !m.ingresos) return <span className="text-seco">—</span>
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      {m.egresos > 0 && <span className="text-error">− {money(m.egresos)}</span>}
      {m.ingresos > 0 && <span className="text-ok">+ {money(m.ingresos)}</span>}
    </span>
  )
}

/** El valor de una tarjeta con egresos e ingresos: el egreso arriba y el ingreso en la línea de abajo. */
const valorKpi = (m: Montos) => (m.egresos || !m.ingresos ? money(m.egresos) : money(m.ingresos))
const subKpi = (m: Montos, resto: string) => [m.egresos && m.ingresos ? `ingresos ${money(m.ingresos)}` : m.egresos ? 'egresos' : 'ingresos', resto].filter(Boolean).join(' · ')

export function Proyecciones() {
  const { tesoreria, usuario, empresa, recargar, cambiarEstadoProyeccion, cancelarProyeccion } = useStore()
  const [empresaSel, setEmpresaSel] = useEmpresaLocal('')
  const [estado, setEstado] = useState<'' | Proyeccion['estado']>('')
  const [texto, setTexto] = useState('')
  const [baja, setBaja] = useState<Proyeccion | null>(null)
  const [eligiendo, setEligiendo] = useState(false)
  const [nueva, setNueva] = useState<string | null>(null)
  const [unidadNueva, setUnidadNueva] = useState('')
  const [trabajando, setTrabajando] = useState<string | null>(null)
  const [actualizando, setActualizando] = useState(false)

  const t = tesoreria
  const fer = useMemo(() => new Set(t?.feriados ?? []), [t])
  const todas = useMemo(() => {
    const m = new Map<string, Proyeccion>()
    for (const p of [...(t?.proyecciones ?? []), ...(t?.proyeccionesBaja ?? [])]) m.set(p.id, p)
    return [...m.values()]
  }, [t])

  if (!t || !t.disponible) return <AvisoTesoreria />
  const puedeEditar = puede(usuario.rol, 'EDITAR_FLUJO')
  const unidades = t.unidades
  const nombreUnidad = (id: string) => {
    const u = unidades.find((x) => x.id === id)
    if (!u) return '—'
    return unidades.filter((x) => x.nombre === u.nombre).length > 1 ? `${empresa(u.empresaId).corto} · ${u.nombre}` : u.nombre
  }
  const fila = (id: string) => t.filas.find((f) => f.id === id)?.etiqueta ?? '—'
  const empresasConProyecciones = [...new Set(todas.map((p) => p.empresaId))]
  const unidadesElegibles = empresaSel ? unidades.filter((u) => u.empresaId === empresaSel) : unidades

  const q = texto.trim().toLowerCase()
  const visibles = todas
    .filter((p) => (!empresaSel || p.empresaId === empresaSel) && (!estado || p.estado === estado))
    .filter((p) => !q || `${p.concepto} ${fila(p.filaId)} ${p.nota ?? ''}`.toLowerCase().includes(q))
    .sort((a, b) => ORDEN_ESTADO[a.estado] - ORDEN_ESTADO[b.estado] || nombreUnidad(a.unidadId).localeCompare(nombreUnidad(b.unidadId)) || a.concepto.localeCompare(b.concepto))
  const r = resumir(visibles, t.hoy, fer)
  const hasta30 = new Date(`${t.hoy}T12:00:00`)
  hasta30.setDate(hasta30.getDate() + 30)
  const lim = `${hasta30.getFullYear()}-${String(hasta30.getMonth() + 1).padStart(2, '0')}-${String(hasta30.getDate()).padStart(2, '0')}`

  const frase =
    r.activas.egresos || r.activas.ingresos
      ? `Hoy se proyectan ${[r.activas.egresos && `${money(r.activas.egresos)} de egresos`, r.activas.ingresos && `${money(r.activas.ingresos)} de ingresos`].filter(Boolean).join(' y ')} por mes en el Flujo (${r.cantidad.ACTIVA} activas). ${r.pausadas.egresos || r.pausadas.ingresos ? 'Quedan pausadas para revisar las que no entran.' : ''}`
      : `Ninguna proyección está activa: el Flujo no recibe nada de acá.${r.cantidad.PAUSADA ? ` Hay ${r.cantidad.PAUSADA} pausadas para revisar.` : ''}`

  const cambiar = async (p: Proyeccion) => {
    setTrabajando(p.id)
    await cambiarEstadoProyeccion(p.id, p.estado === 'ACTIVA' ? 'PAUSADA' : 'ACTIVA')
    setTrabajando(null)
  }
  const actualizar = async () => {
    setActualizando(true)
    await recargar()
    setActualizando(false)
  }
  const nuevaProyeccion = () => {
    if (unidadesElegibles.length === 1) setNueva(unidadesElegibles[0].id)
    else {
      setUnidadNueva(unidadesElegibles.find((u) => u.porDefecto)?.id ?? unidadesElegibles[0]?.id ?? '')
      setEligiendo(true)
    }
  }

  return (
    <div className="space-y-6" data-testid="proyecciones">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-serif text-2xl text-crema">Proyecciones</h2>
          <p className="text-sm text-seco max-w-3xl" data-testid="proyecciones-frase">{frase}</p>
        </div>
        <div className="flex items-center gap-2">
          {puedeEditar ? <Btn onClick={nuevaProyeccion} disabled={unidadesElegibles.length === 0}>+ Nueva proyección</Btn> : <Badge title="Las proyecciones las edita Administración o el Controller">Solo consulta</Badge>}
          <Btn variant="secundario" onClick={actualizar} cargando={actualizando}>Actualizar</Btn>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi label="Activas · $ por mes" value={valorKpi(r.activas)} tone="verde" sub={subKpi(r.activas, `${r.cantidad.ACTIVA} proyecciones`)} />
        <Kpi label="Pausadas · $ por mes" value={valorKpi(r.pausadas)} tone="dorado" sub={subKpi(r.pausadas, `${r.cantidad.PAUSADA} proyecciones`)} />
        <Kpi label="Activas · próximos 30 días" value={valorKpi(r.proximos30)} sub={subKpi(r.proximos30, `hasta el ${fecha(lim)}`)} />
        <Kpi label="Dadas de baja" value={String(r.cantidad.CANCELADA)} sub="no se proyectan" />
      </div>

      {r.porUnidad.length > 0 && (
        <div className="space-y-2">
          <Table
            head={['Por unidad · $ por mes', 'Activas', 'Pausadas']}
            derecha={['Activas', 'Pausadas']}
            pie={
              <tr className="font-bold">
                <td className="px-4 py-2.5">Total</td>
                <td className="px-4 py-2.5 text-right tabular"><CifrasMontos m={r.activas} /></td>
                <td className="px-4 py-2.5 text-right tabular"><CifrasMontos m={r.pausadas} /></td>
              </tr>
            }
          >
            {[...r.porUnidad].sort((a, b) => nombreUnidad(a.unidadId).localeCompare(nombreUnidad(b.unidadId))).map((u) => (
              <tr key={u.unidadId}>
                <td className="px-4 py-2.5">{nombreUnidad(u.unidadId)}</td>
                <td className="px-4 py-2.5 text-right tabular"><CifrasMontos m={u.activas} /></td>
                <td className="px-4 py-2.5 text-right tabular"><CifrasMontos m={u.pausadas} /></td>
              </tr>
            ))}
          </Table>
          <p className="text-xs text-seco">Quincenal ×2, semanal ×52/12; las únicas no suman. Sin bajas. Egresos en rojo (−) e ingresos en verde (+): no se mezclan en una sola suma.</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Desplegable
          compacto
          title="Empresa"
          value={empresaSel}
          onChange={setEmpresaSel}
          opciones={[{ value: '', label: 'Todas las empresas' }, ...empresasConProyecciones.map((id) => ({ value: id, label: empresa(id).corto }))]}
        />
        <Desplegable
          compacto
          title="Estado"
          value={estado}
          onChange={(v) => setEstado(v as typeof estado)}
          opciones={[{ value: '', label: 'Todos los estados' }, { value: 'ACTIVA', label: 'Activas' }, { value: 'PAUSADA', label: 'Pausadas' }, { value: 'CANCELADA', label: 'Dadas de baja' }]}
        />
        <input className={`${inputCls} h-9 w-full sm:w-72`} placeholder="Buscar concepto, fila o nota" value={texto} onChange={(e) => setTexto(e.target.value)} aria-label="Buscar proyecciones" />
        <span className="text-xs text-seco" data-testid="proyecciones-contador">{visibles.length} de {todas.length} proyecciones</span>
      </div>

      {visibles.length === 0 ? (
        <Empty texto={todas.length === 0 ? 'Todavía no hay proyecciones.' : 'Ninguna proyección coincide con los filtros.'} />
      ) : (
        <Table
          derecha={['Importe']}
          head={['Unidad', 'Fila del Flujo', 'Concepto', 'Importe', 'Próxima fecha', 'Recurrencia', 'Hasta', 'Veces', 'Ajuste', 'Estado', 'Nota', ...(puedeEditar ? ['Acciones'] : [])]}
        >
          {visibles.map((p) => {
            const e = ESTADOS[p.estado]
            const prox = proximaFecha(p, t.hoy, fer)
            const baja_ = p.estado === 'CANCELADA'
            return (
              <tr key={p.id} data-estado={p.estado} className={baja_ ? 'opacity-60' : ''}>
                <td className="px-4 py-2.5 whitespace-nowrap">{nombreUnidad(p.unidadId)}</td>
                <td className="px-4 py-2.5">{fila(p.filaId)}</td>
                <td className="px-4 py-2.5 font-semibold">{p.concepto}</td>
                <td className="px-4 py-2.5 text-right tabular whitespace-nowrap" title={importePorMes(p) ? `Por mes: ${money(Math.abs(importePorMes(p)))}` : 'Se cobra o paga una sola vez'}>
                  <span className={p.importe < 0 ? 'text-error' : 'text-ok'}>{money(Math.abs(p.importe))}</span>
                  <span className="ml-2"><Badge tone={p.importe < 0 ? 'rojo' : 'verde'}>{p.importe < 0 ? 'Egreso' : 'Ingreso'}</Badge></span>
                </td>
                <td className="px-4 py-2.5 whitespace-nowrap">{prox ? fecha(prox) : '—'}</td>
                <td className="px-4 py-2.5 whitespace-nowrap">{textoRecurrencia(p)}</td>
                <td className="px-4 py-2.5 whitespace-nowrap">{p.hasta ? fecha(p.hasta) : '—'}</td>
                <td className="px-4 py-2.5 text-right tabular">{p.cuotas ?? '—'}</td>
                <td className="px-4 py-2.5 whitespace-nowrap tabular">{p.ajustePctMensual ? `${pct(p.ajustePctMensual)} /mes` : '—'}</td>
                <td className="px-4 py-2.5"><Badge tone={e.tone}>{e.texto}</Badge></td>
                <td className="px-4 py-2.5 text-xs text-seco max-w-[16rem]">{p.nota ?? ''}</td>
                {puedeEditar && (
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    {baja_ ? (
                      <span className="text-xs text-seco">—</span>
                    ) : (
                      <div className="flex gap-2">
                        <Btn chico variant="secundario" cargando={trabajando === p.id} onClick={() => void cambiar(p)}>{p.estado === 'ACTIVA' ? 'Pausar' : 'Activar'}</Btn>
                        <Btn chico variant="peligro" disabled={trabajando === p.id} onClick={() => setBaja(p)}>Dar de baja</Btn>
                      </div>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </Table>
      )}

      {baja && (
        <ModalMotivo
          titulo="Dar de baja la proyección"
          texto={`${baja.concepto}: deja de proyectarse desde hoy y no se puede volver a activar. Lo ya pasado no cambia.`}
          confirmar="Dar de baja"
          peligro
          onConfirmar={(m) => cancelarProyeccion(baja.id, m)}
          onClose={() => setBaja(null)}
        />
      )}
      {eligiendo && (
        <Modal titulo="Nueva proyección" onClose={() => setEligiendo(false)} ancho="max-w-md">
          <div className="space-y-4">
            <Field label="¿En qué unidad del Flujo?">
              <Desplegable value={unidadNueva} onChange={setUnidadNueva} opciones={unidadesElegibles.map((u) => ({ value: u.id, label: nombreUnidad(u.id) }))} />
            </Field>
            <div className="flex justify-end gap-2">
              <Btn variant="secundario" onClick={() => setEligiendo(false)}>Cancelar</Btn>
              <Btn disabled={!unidadNueva} onClick={() => (setNueva(unidadNueva), setEligiendo(false))}>Seguir</Btn>
            </div>
          </div>
        </Modal>
      )}
      {nueva && <ModalProyeccion unidadId={nueva} onClose={() => setNueva(null)} />}
    </div>
  )
}

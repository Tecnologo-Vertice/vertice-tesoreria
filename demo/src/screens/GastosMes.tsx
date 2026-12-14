import { useMemo, useState } from 'react'
import { useStore } from '../store'
import type { EstadoGastoMes, GastoMes } from '../types'
import { Badge, Btn, Card, Desplegable, Empty, Field, inputCls, Kpi, Modal, Table, Tabs, type Tone } from '../components/ui'
import { AvisoTesoreria } from '../components/Tesoreria'
import { fecha, fechaHora, money } from '../lib/format'
import { puede as tienePermiso } from '../lib/permisos'
import { analizarPlanilla } from '../lib/gastosMes'

/**
 * Gastos del mes (gastosMesPreparar_ y "Gastos Mes Control" del Apps Script, 0038, 0043 y 0050): la planilla GASTOS del mes
 * cruzada con las facturas que el Flujo proyecta. Cada renglón cruza con una factura (con ±1 % de tolerancia en el importe),
 * queda pendiente de factura o se saltea por vencido. Acá se ve qué cuadra y qué no, y quien edita el Flujo la carga de nuevo.
 */

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']
const CLAVE_UNIDAD = 'vertice.gastos.unidad'

const ESTADOS: Record<EstadoGastoMes, { texto: string; tone: Tone; ayuda: string }> = {
  CUADRA: { texto: 'Cuadra', tone: 'verde', ayuda: 'Cruzó con una factura y el importe está dentro de ±1 % (o $1).' },
  DIFERENCIA: { texto: 'No cuadra', tone: 'rojo', ayuda: 'Cruzó con una factura (por número) pero el importe se pasa de ±1 %. Revisá cuál está mal.' },
  SIN_DATO: { texto: 'Sin dato', tone: 'naranja', ayuda: 'Se cargó antes de que se guardara el importe de la factura: volvé a cargar la planilla para controlarlo.' },
  SIN_FACTURA: { texto: 'Sin factura', tone: 'dorado', ayuda: 'No hay factura cargada: queda como pendiente de factura en el Flujo, en la fecha de la planilla.' },
  SALTEADA: { texto: 'Salteada', tone: 'neutro', ayuda: 'Vencida según la planilla y sin factura: se toma como ya pagada y no entra al Flujo.' },
}
type Filtro = 'TODOS' | EstadoGastoMes

const pct = (n: number | undefined) => (n === undefined ? '' : `${n > 0 ? '+' : ''}${n.toLocaleString('es-AR', { maximumFractionDigits: 2 })} %`)

/** Los renglones como texto para volver a pegar (se edita y se carga de nuevo). */
function aTexto(gs: GastoMes[]): string {
  const dmy = (f?: string) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : '')
  return [
    'HOJA\tNOMBRE\tCUIT\tFACTURA\tIMPORTE\tFECHA\tPAMI\tFILA',
    ...gs.map((g) => [g.hoja ?? '', g.nombre, g.cuit ?? '', g.factura ?? '', String(g.importe).replace('.', ','), dmy(g.fecha), g.pami ? 'SI' : '', g.fila ?? ''].join('\t')),
  ].join('\n')
}

export function GastosMes() {
  const { tesoreria, usuario, empresa } = useStore()
  const [unidadSel, setUnidadSel] = useState(() => {
    try {
      return localStorage.getItem(CLAVE_UNIDAD) ?? ''
    } catch {
      return ''
    }
  })
  const [filtro, setFiltro] = useState<Filtro>('TODOS')
  const [cargando, setCargando] = useState<{ texto: string } | null>(null)

  const unidades = tesoreria?.unidades ?? []
  const todas = tesoreria?.gastosMes
  // Por defecto, la primera unidad que ya tiene planilla (Dax Salud), si no la de siempre.
  const unidadId = unidades.some((u) => u.id === unidadSel)
    ? unidadSel
    : (unidades.find((u) => (todas ?? []).some((g) => g.unidadId === u.id)) ?? unidades.find((u) => u.porDefecto) ?? unidades[0])?.id ?? ''
  const gastos = useMemo(() => (todas ?? []).filter((g) => g.unidadId === unidadId), [todas, unidadId])
  const control = useMemo(() => (tesoreria?.gastosControl ?? []).filter((c) => c.unidadId === unidadId), [tesoreria, unidadId])
  const cuenta = (e: EstadoGastoMes) => gastos.filter((g) => g.estado === e).length

  if (!tesoreria || !tesoreria.disponible) return <AvisoTesoreria />
  const unidad = unidades.find((u) => u.id === unidadId)
  const puede = tienePermiso(usuario.rol, 'EDITAR_FLUJO')
  const nombreUnidad = (u: (typeof unidades)[number]) => (unidades.filter((x) => x.nombre === u.nombre).length > 1 ? `${empresa(u.empresaId).corto} · ${u.nombre}` : u.nombre)
  const visibles = filtro === 'TODOS' ? gastos : gastos.filter((g) => g.estado === filtro)
  const primero = gastos[0]
  const totalPlanilla = gastos.reduce((a, g) => a + g.importe, 0)
  const elegirUnidad = (v: string) => {
    setUnidadSel(v)
    setFiltro('TODOS')
    try {
      localStorage.setItem(CLAVE_UNIDAD, v)
    } catch {
      /* sin almacenamiento: no se recuerda */
    }
  }
  // Filas y meses donde manda la planilla, agrupados por fila.
  const porFila = new Map<string, string[]>()
  for (const c of control) porFila.set(c.fila, [...(porFila.get(c.fila) ?? []), c.mes])

  return (
    <div className="space-y-6" data-testid="gastos-mes">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-serif text-2xl text-crema">Gastos del mes</h2>
          <p className="text-sm text-seco max-w-3xl">
            La planilla GASTOS del mes (colaboradores y honorarios) se cruza con las facturas que el Flujo proyecta: si coinciden, la fecha de pago es la de la planilla; si no hay factura, queda pendiente
            de factura. Un importe cuadra si está dentro de ±1 % (o $1) de la factura.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Desplegable compacto title="Unidad" value={unidadId} onChange={elegirUnidad} opciones={unidades.map((u) => ({ value: u.id, label: nombreUnidad(u) }))} />
          {puede ? (
            <Btn onClick={() => setCargando({ texto: gastos.length ? aTexto(gastos) : '' })}>{gastos.length ? 'Editar o reemplazar la planilla' : 'Cargar la planilla'}</Btn>
          ) : (
            <Badge title="La planilla la carga Administración o el Controller">Solo consulta</Badge>
          )}
        </div>
      </div>

      {gastos.length === 0 ? (
        <Empty texto={`${unidad ? unidad.nombre : 'Esta unidad'} no tiene planilla GASTOS cargada.${puede ? ' Cargala con el botón de arriba.' : ''}`} />
      ) : (
        <>
          <p className="text-xs text-seco">
            {primero.archivo ?? `GASTOS ${MESES[primero.mes - 1].toUpperCase()}`} · {MESES[primero.mes - 1]} {primero.anio} · cargada por {primero.cargadoPor} el {fechaHora(primero.cargadoEn)} · reemplaza a la carga anterior de la unidad
          </p>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Kpi label="Renglones" value={String(gastos.length)} sub={money(totalPlanilla)} />
            <Kpi label="Cuadran" value={String(cuenta('CUADRA'))} tone="verde" sub="±1 % contra la factura" />
            <Kpi label="No cuadran" value={String(cuenta('DIFERENCIA'))} tone={cuenta('DIFERENCIA') ? 'rojo' : 'crema'} sub="el importe se pasa de ±1 %" />
            <Kpi label="Sin factura" value={String(cuenta('SIN_FACTURA'))} tone={cuenta('SIN_FACTURA') ? 'dorado' : 'crema'} sub="pendientes de factura en el Flujo" />
            <Kpi label="Salteadas" value={String(cuenta('SALTEADA'))} sub="vencidas: se toman como pagadas" />
          </div>
          {cuenta('SIN_DATO') > 0 && <p className="text-sm text-amber-300">{cuenta('SIN_DATO')} renglón(es) se cargaron antes de que se guardara el importe de la factura: no se pueden controlar hasta que se vuelva a cargar la planilla.</p>}

          <Tabs
            compacto
            value={filtro}
            onChange={setFiltro}
            tabs={[
              { id: 'TODOS', label: 'Todos', n: gastos.length },
              { id: 'DIFERENCIA', label: 'No cuadran', n: cuenta('DIFERENCIA'), tone: 'rojo' },
              { id: 'CUADRA', label: 'Cuadran', n: cuenta('CUADRA') },
              { id: 'SIN_FACTURA', label: 'Sin factura', n: cuenta('SIN_FACTURA') },
              { id: 'SALTEADA', label: 'Salteadas', n: cuenta('SALTEADA') },
            ]}
          />

          <Table head={['Renglón', 'Planilla', 'Factura cruzada', 'Importe factura', 'Diferencia', 'Control', 'Fecha en el Flujo', 'Fila del Flujo']}>
            {visibles.map((g) => {
              const e = ESTADOS[g.estado]
              return (
                <tr key={g.id} data-estado={g.estado}>
                  <td className="px-4 py-2.5">
                    <p className="font-semibold">{g.nombre}</p>
                    <p className="text-xs text-seco">{g.hoja ?? ''}</p>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular whitespace-nowrap">
                    {money(g.importe)}
                    {g.factura && <p className="text-xs text-seco text-right">{g.factura}</p>}
                  </td>
                  <td className="px-4 py-2.5 text-xs">{g.facturaNumero ? `${g.facturaNumero} · ${g.facturaProveedor ?? ''}` : <span className="text-seco">—</span>}</td>
                  <td className="px-4 py-2.5 text-right tabular whitespace-nowrap">{g.importeFactura !== undefined ? money(g.importeFactura) : <span className="text-seco">—</span>}</td>
                  <td className={`px-4 py-2.5 text-right tabular whitespace-nowrap ${g.estado === 'DIFERENCIA' ? 'text-red-300 font-semibold' : ''}`}>
                    {g.diferencia !== undefined ? (
                      <>
                        {money(g.diferencia)}
                        <p className="text-xs">{pct(g.diferenciaPct)}</p>
                      </>
                    ) : (
                      <span className="text-seco">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge tone={e.tone} title={e.ayuda}>
                      {e.texto}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-xs">
                    {g.pami && <p className="text-seco">PAMI</p>}
                    {g.fechaFlujo ? fecha(g.fechaFlujo) : <span className="text-seco">—</span>}
                  </td>
                  <td className="px-4 py-2.5 text-xs">{g.fila ?? <span className="text-seco">—</span>}</td>
                </tr>
              )
            })}
          </Table>
          {visibles.length === 0 && <p className="text-sm text-seco">No hay renglones en ese estado.</p>}

          <Card className="p-4">
            <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-acento mb-2">Dónde manda la planilla (Gastos Mes Control)</p>
            <p className="text-xs text-seco mb-3">En estas filas y meses del Flujo, lo proyectado sale de la planilla.</p>
            {porFila.size === 0 ? (
              <p className="text-sm text-seco italic">La planilla no marcó ninguna fila.</p>
            ) : (
              <ul className="text-[0.8125rem] space-y-1" data-testid="gastos-control">
                {[...porFila].map(([fila, meses]) => (
                  <li key={fila} className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{fila}</span>
                    {[...new Set(meses)].sort((a, b) => a.slice(3).localeCompare(b.slice(3)) || a.localeCompare(b)).map((m) => (
                      <Badge key={m}>{m}</Badge>
                    ))}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}

      {cargando && unidad && <ModalPlanilla unidadId={unidad.id} unidadNombre={nombreUnidad(unidad)} anioMes={primero ? { anio: primero.anio, mes: primero.mes } : undefined} archivoInicial={primero?.archivo} textoInicial={cargando.texto} onClose={() => setCargando(null)} />}
    </div>
  )
}

function ModalPlanilla({ unidadId, unidadNombre, anioMes, archivoInicial, textoInicial, onClose }: { unidadId: string; unidadNombre: string; anioMes?: { anio: number; mes: number }; archivoInicial?: string; textoInicial: string; onClose: () => void }) {
  const { tesoreria, cargarGastosMes } = useStore()
  const hoy = tesoreria?.hoy ?? ''
  const [anio, setAnio] = useState(String(anioMes?.anio ?? (Number(hoy.slice(0, 4)) || 2026)))
  const [mes, setMes] = useState(String(anioMes?.mes ?? Number(hoy.slice(5, 7))))
  const [archivo, setArchivo] = useState(archivoInicial ?? '')
  const [texto, setTexto] = useState(textoInicial)
  const [enviando, setEnviando] = useState(false)
  const analisis = useMemo(() => analizarPlanilla(texto, Number(anio) || 2026), [texto, anio])
  const nombreArchivo = archivo.trim() || `GASTOS ${MESES[Number(mes) - 1].toUpperCase()}`
  const total = analisis.lineas.reduce((a, l) => a + l.importe, 0)
  const puedeCargar = analisis.lineas.length > 0 && analisis.errores.length === 0 && !enviando && Number(anio) >= 2000

  return (
    <Modal titulo={`Planilla GASTOS · ${unidadNombre}`} onClose={onClose} ancho="max-w-4xl">
      <div className="space-y-4">
        <p className="text-sm text-seco">
          Pegá los renglones desde el Excel (columnas HOJA, NOMBRE, CUIT, FACTURA, IMPORTE, FECHA, PAMI y FILA) o editá los que ya están cargados. Al cargar se reemplaza <b>toda</b> la planilla de la unidad: lo que
          puso la carga anterior en el Flujo se deshace y se vuelve a calcular.
        </p>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Mes">
            <Desplegable value={mes} onChange={setMes} opciones={MESES.map((m, i) => ({ value: String(i + 1), label: m }))} />
          </Field>
          <Field label="Año">
            <input className={inputCls} inputMode="numeric" value={anio} onChange={(e) => setAnio(e.target.value.replace(/\D/g, '').slice(0, 4))} />
          </Field>
          <Field label="Archivo">
            <input className={inputCls} value={archivo} placeholder={`GASTOS ${MESES[Number(mes) - 1].toUpperCase()}`} onChange={(e) => setArchivo(e.target.value)} />
          </Field>
        </div>
        <Field label="Renglones" hint="Separados por tabulaciones (copiados del Excel) o por punto y coma. La primera línea puede ser el encabezado.">
          <textarea
            data-testid="gastos-texto"
            className="w-full min-h-52 bg-botella border border-borde text-crema text-[0.8125rem] font-mono rounded-xl p-3 focus:border-acento focus:ring-2 focus:ring-dorado/30 outline-none"
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            spellCheck={false}
          />
        </Field>
        <div className="text-sm space-y-1">
          <p>
            {analisis.lineas.length} renglón(es) leídos · {money(total)}
            {analisis.lineas.some((l) => l.fecha === null && !l.pami) && <span className="text-amber-300"> · hay renglones sin fecha: se saltean</span>}
          </p>
          {analisis.errores.map((e) => (
            <p key={e} className="text-red-300">
              {e}
            </p>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            disabled={!puedeCargar}
            onClick={async () => {
              setEnviando(true)
              const r = await cargarGastosMes(unidadId, Number(anio), Number(mes), nombreArchivo, analisis.lineas)
              setEnviando(false)
              if (r) onClose()
            }}
          >
            {enviando ? 'Cargando…' : 'Cargar y reemplazar'}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

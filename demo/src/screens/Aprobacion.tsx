import { useRef, useState } from 'react'
import { useStore } from '../store'
import { CATEGORIAS } from '../data/demo'
import { Aviso, Badge, BadgeVencimiento, Btn, Card, Desplegable, Empty, Field, inputCls, SelectorCuenta, TablaDatos, Tabs, claseBtn } from '../components/ui'
import { cuentasFactura, enLista } from '../lib/cuentas'
import { useFiltro } from '../components/Filtros'
import { FormFactura } from '../components/FormFactura'
import { SelectorCategoria } from '../components/SelectorCategoria'
import { addDays, fecha, fechaHora, fmtCuit, iso, money, nroComprobante } from '../lib/format'
import { puede } from '../lib/permisos'
import { posibleDuplicadoLocal } from '../lib/duplicados'
import { esperaFactura } from '../lib/pagos'
import { EditorMetodosPago, VistaMetodosPago } from '../components/MetodosPago'
import { BotonCargarPago } from './Pagos'
import { limpiarMetodos, metodosDeFactura, validarMetodos } from '../lib/metodosPago'
import type { Documento, Factura, MetodoPago, MetodoPagoLinea } from '../types'

/** Documentos que entraron y no terminaron en una factura nueva: en lectura, con error o duplicados. */
const enEntrada = (d: Documento) => d.estado === 'PENDIENTE' || d.estado === 'LEYENDO' || d.estado === 'ERROR' || d.estado === 'DUPLICADO'

export function Aprobacion() {
  const { modo, facturas, documentos, usuario, toast, subirFactura, leerAhora, proveedor, empresa } = useStore()
  const [tab, setTab] = useState<'PENDIENTES' | 'ERRORES' | 'ENTRADA' | 'HISTORIAL'>('PENDIENTES')
  const [subiendo, setSubiendo] = useState(false)
  const inputArchivo = useRef<HTMLInputElement>(null)
  const pendientes = facturas.filter((f) => f.estado === 'PENDIENTE_APROBACION')
  const errores = facturas.filter((f) => f.estado === 'ERROR')
  const historial = facturas.filter((f) => f.aprobadoEn || f.estado === 'RECHAZADA').sort((a, b) => (b.aprobadoEn ?? '').localeCompare(a.aprobadoEn ?? ''))
  const entrada = documentos.filter(enEntrada)
  const enCola = entrada.filter((d) => d.estado === 'PENDIENTE' || d.estado === 'LEYENDO').length
  const puedeSubir = puede(usuario.rol, 'APROBAR') || puede(usuario.rol, 'PAGAR')

  const lista = tab === 'PENDIENTES' ? pendientes : tab === 'ERRORES' ? errores : historial
  const filtro = useFiltro(lista, {
    clave: 'aprobacion',
    texto: (f) => {
      const p = proveedor(f.proveedorId)
      return [p?.nombre, p?.cuit, f.tipo, nroComprobante(f.puntoVenta, f.numero), f.cae, f.cuentaContable, empresa(f.empresaId).nombre, f.total.toFixed(2)].join(' ')
    },
    empresa: (f) => f.empresaId,
    proveedor: (f) => proveedor(f.proveedorId)?.nombre ?? '',
    cuenta: (f) => f.cuentaContable,
    alta: (f) => f.creadoEn ?? f.fecha,
    vencimiento: (f) => f.vencimiento,
    importe: (f) => f.total,
  })

  async function elegir(archivo: File) {
    if (archivo.size > 4 * 1024 * 1024) return toast('El archivo pesa más de 4 MB. Mandá un PDF más liviano o una foto.', 'error')
    setSubiendo(true)
    await subirFactura(archivo)
    setSubiendo(false)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <p className="text-sm text-seco">Las facturas llegan por mail o se suben a mano; la IA las lee y acá se decide cuenta contable y método de pago.</p>
        <BotonCargarPago variant="secundario" className="md:ml-auto shrink-0" />
        {puedeSubir && (
          <div className="flex gap-2 shrink-0">
            <input
              ref={inputArchivo}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              className="hidden"
              onChange={(e) => {
                const a = e.target.files?.[0]
                e.target.value = ''
                if (a) void elegir(a)
              }}
            />
            <Btn disabled={subiendo} onClick={() => inputArchivo.current?.click()}>
              {subiendo ? '✦ La IA está leyendo…' : 'Subir factura'}
            </Btn>
          </div>
        )}
      </div>
      <Tabs
        compacto
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'PENDIENTES', label: 'Nuevas', n: pendientes.length },
          { id: 'ERRORES', label: 'Con error', n: errores.length },
          { id: 'ENTRADA', label: 'Archivos recibidos', n: entrada.length },
          { id: 'HISTORIAL', label: 'Historial', n: historial.length },
        ]}
      />

      {tab === 'ENTRADA' ? (
        <div className="space-y-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
            <p className="text-sm text-seco">
              Archivos que llegaron y no se convirtieron en una factura nueva: en lectura, con error o repetidos. Nada se pierde: se vuelve a leer o se descarta con motivo.
            </p>
            {modo === 'conectado' && enCola > 0 && (
              <Btn variant="secundario" onClick={() => void leerAhora()}>
                Leer ahora ({enCola})
              </Btn>
            )}
          </div>
          {entrada.length === 0 && <Empty texto="Todo lo que llegó ya está en Nuevas o Con error." />}
          {entrada.map((d) => (
            <TarjetaDocumento key={d.id} d={d} />
          ))}
        </div>
      ) : (
        <>
          {lista.length > 0 && filtro.barra}
          {lista.length === 0 && <Empty texto="Nada pendiente en esta bandeja." />}
          {lista.length > 0 && filtro.visibles.length === 0 && <Empty texto="Nada coincide con la búsqueda o los filtros." />}
          <div className="space-y-4">
            {filtro.visibles.map((f) => (
              <TarjetaFactura key={f.id} f={f} modo={tab} nueva={filtro.esNueva(f)} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

const ESTADO_DOC: Record<Documento['estado'], { label: string; tone: 'neutro' | 'dorado' | 'rojo' | 'verde' | 'azul' | 'naranja' }> = {
  PENDIENTE: { label: 'Esperando lectura', tone: 'azul' },
  LEYENDO: { label: 'La IA está leyendo', tone: 'azul' },
  LEIDO: { label: 'Leída', tone: 'verde' },
  DUPLICADO: { label: 'Ya estaba cargada', tone: 'naranja' },
  ERROR: { label: 'No se pudo leer', tone: 'rojo' },
  DESCARTADO: { label: 'Descartado', tone: 'neutro' },
}

function TarjetaDocumento({ d }: { d: Documento }) {
  const { usuario, abrirArchivo, reintentarDocumento, descartarDocumento } = useStore()
  const puedeActuar = puede(usuario.rol, 'APROBAR')
  const [descartando, setDescartando] = useState(false)
  const [motivo, setMotivo] = useState('')
  const est = ESTADO_DOC[d.estado]
  const quien = d.remitente ? `${d.remitente} · ` : d.cargadoPor ? `Subida por ${d.cargadoPor} · ` : ''
  const asunto = d.asunto ? `"${d.asunto}" · ` : ''

  return (
    <Card className="space-y-3">
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <Badge tone={est.tone}>{est.label}</Badge>
            <Badge>{d.origen}</Badge>
            {d.intentos > 1 && <Badge>{d.intentos} intentos</Badge>}
          </div>
          <button
            onClick={() => void abrirArchivo('facturas', d.storagePath)}
            className="font-semibold text-crema underline decoration-borde hover:decoration-dorado truncate block max-w-full text-left"
          >
            {d.nombre}
          </button>
          <p className="text-xs text-seco truncate">
            {quien}
            {asunto}
            {fechaHora(d.recibidoEn)}
          </p>
        </div>
        {puedeActuar && !descartando && (d.estado === 'ERROR' || d.estado === 'DUPLICADO') && (
          <div className="flex gap-2 shrink-0">
            <Btn variant="secundario" onClick={() => setDescartando(true)}>
              Descartar
            </Btn>
            <Btn variant="secundario" onClick={() => void reintentarDocumento(d.id)}>
              Volver a leer
            </Btn>
          </div>
        )}
      </div>
      {d.error && (
        <Aviso compacto tipo={d.estado === 'DUPLICADO' ? 'info' : 'error'}>{d.error}</Aviso>
      )}
      {descartando && (
        <div className="flex flex-col md:flex-row gap-2 md:items-end">
          <div className="flex-1">
            <Field label="Motivo" hint="Queda en la auditoría con tu nombre">
              <input autoFocus value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: es un presupuesto, es una factura de otra empresa…" className={inputCls} />
            </Field>
          </div>
          <Btn variant="secundario" onClick={() => setDescartando(false)}>
            Cancelar
          </Btn>
          <Btn variant="peligro" disabled={!motivo.trim()} onClick={() => void descartarDocumento(d.id, motivo.trim())}>
            Confirmar descarte
          </Btn>
        </div>
      )}
    </Card>
  )
}

function TarjetaFactura({ f, modo, nueva }: { f: Factura; modo: 'PENDIENTES' | 'ERRORES' | 'HISTORIAL'; nueva?: boolean }) {
  const { hojaActiva, modo: modoApp, facturas, pagos, proveedor, empresa, catalogos, usuario, aprobarFactura, definirCategoriaFactura, aprobarYaPagada, rechazarFactura, abrirArchivo, catalogosXubio } = useStore()
  const [trayendoPlan, setTrayendoPlan] = useState(false)
  const puedeTraerPlan = usuario.rol === 'ADMINISTRACION' || usuario.rol === 'ADMIN'
  const opcionesCuenta = cuentasFactura(catalogos, f.empresaId)
  const p = proveedor(f.proveedorId) ?? { nombre: f.proveedorId, cuit: '', cuentaHabitual: undefined }
  const e = empresa(f.empresaId)
  // Posible duplicado (0042): lo arma la base; en la demo, con la misma regla en el navegador. Solo aviso: no bloquea.
  const duplicado = f.posibleDuplicado ?? (modoApp === 'demo' ? posibleDuplicadoLocal(f, facturas, (id) => proveedor(id)?.cuit) : undefined)
  // Pagos que Tesorería cargó sin factura a este proveedor en esta empresa: la misma búsqueda que hace la base al aprobar
  // (aprobar_factura_y_vincular). Se avisa antes, para que quien aprueba sepa que la factura ya tiene un pago esperándola.
  const esNC = /^nota de cr/i.test(f.tipo)
  const pagosEsperando = modo === 'HISTORIAL' || esNC ? [] : pagos.filter((x) => esperaFactura(x) && x.empresaId === f.empresaId && x.proveedorId === f.proveedorId)
  const esperandoDeLaHoja = hojaActiva && pagosEsperando.some((x) => x.gestion === 'HOJA')
  const puedeAprobar = puede(usuario.rol, 'APROBAR')
  const cambiaCategoria = modo !== 'HISTORIAL' && puede(usuario.rol, 'CAMBIAR_CATEGORIA')
  const [abierta, setAbierta] = useState(false)
  const [cuenta, setCuenta] = useState(f.cuentaContable ?? p.cuentaHabitual ?? '')
  // Con qué se paga (A-D3, 0066): una lista, opcional. La primera línea es el método principal; sin líneas queda Transferencia, como en el Apps Script.
  const [lineas, setLineas] = useState<MetodoPagoLinea[]>(() => {
    const l = metodosDeFactura(f).map((x) => ({ ...x }))
    return l.length ? l : [{ metodo: 'TRANSFERENCIA' }]
  })
  const metodo: MetodoPago = lineas[0]?.metodo ?? 'TRANSFERENCIA'
  const dias = lineas[0]?.dias ?? 30
  // Solo se guarda el detalle si dice algo más que el método principal (varias líneas, o datos de cuenta, importe o nota) o si ya había uno.
  const hayDetalle = lineas.length > 1 || lineas.some((x) => x.cbu || x.cuit || x.importe != null || x.nota)
  const metodos = hayDetalle || f.metodosPago?.length ? limpiarMetodos(lineas) : undefined
  // Fecha de pago al aprobar (0041): obligatoria salvo cheque y notas de crédito; no puede ser anterior a hoy.
  const hoyIso = iso(new Date())
  const topeIso = iso(addDays(new Date(), 365))
  // Arranca en el vencimiento de la factura (hoy si ya venció); se puede cambiar.
  const [fechaPagoAprob, setFechaPagoAprob] = useState(() => {
    const v = (f.vencimiento ?? '').slice(0, 10)
    return !v || v < hoyIso ? hoyIso : v > topeIso ? topeIso : v
  })
  const [rechazando, setRechazando] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [editando, setEditando] = useState(false)
  // "Aprobar · ya pagada" (PagoAlAprobar.gs del Apps Script)
  const [yaPagada, setYaPagada] = useState(false)
  const [yaEnXubio, setYaEnXubio] = useState(false)
  const [origenYa, setOrigenYa] = useState('')
  const [fechaYa, setFechaYa] = useState(() => new Date().toISOString().slice(0, 10))
  const [chequeYa, setChequeYa] = useState('')
  const [acreditaYa, setAcreditaYa] = useState('')
  const editable = puedeAprobar && puede(usuario.rol, 'CAMBIAR_FECHAS') && modo !== 'HISTORIAL' && f.pagado === 0 && f.estadoXubio !== 'SUBIDA'
  const esCheque = metodo === 'CHEQUE' || metodo === 'ECHEQ'
  const cuentaValida = enLista(opcionesCuenta, cuenta)
  const pideFechaPago = !esCheque && metodo !== 'TARJETA' && !f.tipo.startsWith('Nota de Cr')
  const errMetodos = validarMetodos(lineas, f.total)
  const fechaPagoMala = pideFechaPago && (!fechaPagoAprob || fechaPagoAprob < hoyIso || fechaPagoAprob > topeIso)

  const motivoAprobar = !cuentaValida ? (cuenta ? 'Para aprobar, elegí una cuenta contable que esté en el plan de Xubio.' : 'Para aprobar, falta elegir la cuenta contable.') : errMetodos.hay ? errMetodos.motivo : fechaPagoMala ? 'Para aprobar, poné una fecha de pago desde hoy hasta dentro de un año.' : ''

  const panelRechazo = (
    <div className="space-y-2">
      <Field label="Motivo del rechazo" hint="Queda en la auditoría con tu nombre">
        <input autoFocus value={motivo} onChange={(ev) => setMotivo(ev.target.value)} placeholder="Ej.: factura duplicada, importe mal facturado…" className={inputCls} />
      </Field>
      <div className="flex justify-end gap-2">
        <Btn variant="secundario" onClick={() => setRechazando(false)}>
          Cancelar
        </Btn>
        <Btn variant="peligro" disabled={!motivo.trim()} onClick={() => rechazarFactura(f.id, motivo.trim())}>
          Confirmar rechazo
        </Btn>
      </div>
    </div>
  )

  return (
    <Card className="p-0 overflow-hidden">
      <button onClick={() => setAbierta((a) => !a)} className="w-full text-left px-6 py-5 flex flex-col md:flex-row md:items-center gap-3 hover:bg-suave/60 transition-colors">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            {nueva && <Badge tone="azul">Nueva</Badge>}
            <Badge tone="dorado">{e.corto}</Badge>
            <Badge>{f.origen}</Badge>
            {!cambiaCategoria && <Badge>{CATEGORIAS[f.categoriaVertice] ?? f.categoriaVertice}</Badge>}
            {f.tipo === 'Factura M' && <Badge tone="naranja">Factura M: revisar retención</Badge>}
            {pagosEsperando.length > 0 && (
              <Badge tone="azul" title="Tesorería ya cargó un pago sin factura a este proveedor">
                {pagosEsperando.length === 1 ? 'Ya tiene un pago cargado' : `Ya tiene ${pagosEsperando.length} pagos cargados`}
              </Badge>
            )}
            {duplicado && modo !== 'HISTORIAL' && (
              <Badge tone="naranja" title={`Se parece a: ${duplicado}`}>
                Posible duplicado
              </Badge>
            )}
            {!f.validacionOk && <Badge tone="rojo">Validación con error</Badge>}
            {f.validacionOk && modo !== 'HISTORIAL' && <Badge tone="verde">CAE y totales OK</Badge>}
            {f.estado === 'RECHAZADA' && <Badge tone="rojo">Rechazada</Badge>}
            {f.aprobadoEn && f.estado !== 'RECHAZADA' && <Badge tone="verde">Aprobada</Badge>}
          </div>
          <p className="font-semibold text-crema truncate">{p.nombre}</p>
          <p className="text-xs text-seco">
            CUIT {fmtCuit(p.cuit)} · {f.tipo} {nroComprobante(f.puntoVenta, f.numero)} · emitida {fecha(f.fecha)}
          </p>
        </div>
        <div className="text-right">
          <p className="cifra text-2xl text-crema">{money(f.total)}</p>
          <BadgeVencimiento vencimiento={f.vencimiento} />
        </div>
      </button>

      {/* Fuera del botón que abre la tarjeta: un control no puede ir adentro de otro. */}
      {cambiaCategoria && (
        <div className="px-6 pb-4 -mt-1">
          <SelectorCategoria valor={f.categoriaVertice} onChange={(v) => void definirCategoriaFactura(f.id, v)} />
        </div>
      )}

      {abierta && editando && (
        <div className="px-6 pb-6 border-t border-borde pt-5 grid md:grid-cols-2 gap-6">
          <FormFactura f={f} onCerrar={() => setEditando(false)} />
        </div>
      )}

      {abierta && !editando && (
        <div className="px-6 pb-6 border-t border-borde pt-5 grid md:grid-cols-2 gap-6 fade-up">
          {/* Izquierda: el comprobante */}
          <div className="space-y-3 text-sm min-w-0">
            <TablaDatos
              titulo="Lo que leyó la IA · comprobante"
              accion={
                editable && (
                  <button onClick={() => setEditando(true)} className={claseBtn('discreto', true)}>
                    Editar datos
                  </button>
                )
              }
              filas={[
                ['Empresa', e.nombre],
                ['Proveedor', p.nombre],
                ['CUIT', fmtCuit(p.cuit)],
                ['Comprobante', `${f.tipo} ${nroComprobante(f.puntoVenta, f.numero)}`],
                ['Emitida', fecha(f.fecha)],
                ['Vencimiento del pago', fecha(f.vencimiento)],
                ['CAE', <span key="c" className="font-mono text-[0.8125rem]">{f.cae || '—'}</span>],
                ['CAE vence', fecha(f.caeVencimiento)],
                [
                  'PDF',
                  f.pdfPath ? (
                    <button key="pdf" onClick={() => void abrirArchivo('facturas', f.pdfPath!)} className="enlace">
                      Abrir PDF
                    </button>
                  ) : f.driveUrl ? (
                    <a key="pdf" href={f.driveUrl} target="_blank" rel="noreferrer" className="enlace">
                      Abrir en Drive
                    </a>
                  ) : (
                    <span key="pdf" className="text-seco">{modoApp === 'demo' ? `Drive › ${e.corto} › ${p.nombre.split(' ')[0]}` : 'Sin link a Drive'}</span>
                  ),
                ],
              ]}
            />
            {pagosEsperando.length > 0 && (
              <Aviso tipo="info">
                <strong>{pagosEsperando.length === 1 ? 'Hay un pago sin factura de este proveedor' : `Hay ${pagosEsperando.length} pagos sin factura de este proveedor`}:</strong>{' '}
                {pagosEsperando.map((x) => `${money(x.importe)} del ${fecha(x.fecha)}, cargado por ${x.cargadoPor}`).join('; ')}.{' '}
                {esperandoDeLaHoja
                  ? 'Viene del Apps Script: se vincula a la factura ahí.'
                  : puede(usuario.rol, 'PAGAR')
                    ? 'Después de aprobar, si corresponde, vinculalo desde la factura en «2. Para pagar».'
                    : 'Después de aprobar, avisale a Tesorería para que lo vincule desde «2. Para pagar».'}
              </Aviso>
            )}
            {duplicado && modo !== 'HISTORIAL' && (
              <Aviso tipo="advertencia">
                <strong>Posible duplicado</strong> de: {duplicado}. Revisala antes de aprobar; si es la misma factura, rechazala con el motivo «duplicada».
              </Aviso>
            )}
            {f.advertencia && (
              <Aviso tipo="advertencia">
                <strong>Aviso:</strong> {f.advertencia}
              </Aviso>
            )}
            {f.motivoValidacion && (
              <Aviso tipo="error">
                <strong>Motivo:</strong> {f.motivoValidacion}
              </Aviso>
            )}
            {f.aprobadoEn && (
              <p className="text-xs text-seco">
                Aprobada por <span className="text-crema">{f.aprobadoPor}</span> el {new Date(f.aprobadoEn).toLocaleString('es-AR')}
              </p>
            )}
            {f.aprobadoEn && f.estado !== 'RECHAZADA' && <VistaMetodosPago f={f} />}
          </div>

          {/* Derecha: los importes y la decisión */}
          <div className="space-y-4 min-w-0">
            <TablaDatos
              titulo="Importes"
              filas={[
                ['Neto', money(f.neto)],
                ['IVA', money(f.iva)],
                ['Exento', f.exento ? money(f.exento) : undefined],
                ['Percepciones', money(f.percepciones)],
                ['Moneda', f.moneda && f.moneda !== 'ARS' ? `${f.moneda} · cotización ${f.cotizacion}` : undefined],
                ['Total', <strong key="t" className="cifra text-xl">{money(f.total)}</strong>],
              ]}
            />

            {modo !== 'HISTORIAL' && !puedeAprobar && <p className="text-sm text-seco">Solo consulta: aprueba el responsable de aprobaciones o Administración.</p>}

            {modo !== 'HISTORIAL' && puedeAprobar && (
              <div className="rounded-tarjeta border border-borde bg-suave/40 p-5 space-y-4">
                <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-seco">{modo === 'ERRORES' ? 'Excepción' : 'Aprobar'}</p>

                {rechazando && panelRechazo}

                {modo === 'PENDIENTES' && !rechazando && (
                  <>
                    <Field
                      label="Cuenta contable (plan de Xubio)"
                      hint={`Regla de oro: siempre la cuenta del plan, nunca una categoría genérica.${f.categoriaIa ? ` La IA lo clasificó como "${f.categoriaIa}".` : ''}${f.cuentaContable ? ' La cuenta viene de lo que se eligió la última vez para este proveedor.' : ''}`}
                      marcado={cuenta ? undefined : 'falta'}
                    >
                      <SelectorCuenta value={cuenta} onChange={setCuenta} opciones={opcionesCuenta} />
                    </Field>
                    {/* Una cuenta creada recién en Xubio no está en la lista hasta que se vuelve a leer el plan. */}
                    {puedeTraerPlan && (
                      <p className="text-xs text-seco -mt-1">
                        ¿No encontrás la cuenta porque la creaste recién en Xubio?{' '}
                        <button
                          type="button"
                          className={claseBtn('discreto', true)}
                          disabled={trayendoPlan}
                          data-testid="traer-plan-xubio"
                          onClick={async () => {
                            setTrayendoPlan(true)
                            await catalogosXubio()
                            setTrayendoPlan(false)
                          }}
                        >
                          {trayendoPlan ? 'Leyendo Xubio…' : 'Traer las cuentas de Xubio'}
                        </button>
                      </p>
                    )}
                    <Field comoDiv label="Con qué se paga" hint="Opcional. Podés indicar más de un método (por ejemplo, parte por transferencia y parte con e-cheq). Tesorería lo ve al pagar.">
                      <EditorMetodosPago lineas={lineas} onChange={setLineas} total={f.total} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                      {pideFechaPago && !yaPagada && (
                        <Field
                          label="Fecha de pago"
                          hint={`Obligatoria (salvo cheque y tarjeta), desde hoy hasta un año. El vencimiento de la factura (${fecha(f.vencimiento)}) se guarda y esta fecha pasa a ser la del pago.`}
                          marcado={fechaPagoMala ? 'falta' : undefined}
                        >
                          <input type="date" min={hoyIso} max={topeIso} value={fechaPagoAprob} onChange={(ev) => setFechaPagoAprob(ev.target.value)} className={inputCls} />
                        </Field>
                      )}
                    </div>
                    {yaPagada && (
                      <div className="rounded-control border border-borde p-4 space-y-3">
                        <p className="text-sm text-seco">La factura ya se pagó. Elegí cómo, con el método de pago de arriba. Sin banco, queda en Para pagar marcada y Tesorería solo adjunta el comprobante.</p>
                        <label className="flex items-center gap-2 text-sm">
                          <input id={`ya-xubio-${f.id}`} type="checkbox" checked={yaEnXubio} onChange={(ev) => setYaEnXubio(ev.target.checked)} />
                          El pago ya está cargado a mano en Xubio (queda contabilizado, no se envía nada)
                        </label>
                        <div className="grid sm:grid-cols-2 gap-3">
                          <Field label="Banco o caja de donde salió" hint="Vacío si no lo sabés">
                            <Desplegable
                              value={origenYa}
                              onChange={setOrigenYa}
                              opciones={[{ value: '', label: 'No lo sé' }, ...catalogos.cuentasOrigen.filter((c) => c.empresaId === f.empresaId).map((c) => ({ value: c.nombre, label: c.nombre }))]}
                            />
                          </Field>
                          <Field label="Fecha del pago">
                            <input id={`ya-fecha-${f.id}`} type="date" value={fechaYa} onChange={(ev) => setFechaYa(ev.target.value)} className={inputCls} />
                          </Field>
                          {esCheque && (yaEnXubio || origenYa) && (
                            <>
                              <Field label="Número de cheque" marcado={chequeYa ? undefined : 'falta'}>
                                <input id={`ya-cheque-${f.id}`} value={chequeYa} onChange={(ev) => setChequeYa(ev.target.value)} className={inputCls} />
                              </Field>
                              <Field label="Vencimiento del cheque" marcado={acreditaYa ? undefined : 'falta'}>
                                <input id={`ya-acredita-${f.id}`} type="date" value={acreditaYa} onChange={(ev) => setAcreditaYa(ev.target.value)} className={inputCls} />
                              </Field>
                            </>
                          )}
                        </div>
                        <div className="flex justify-end gap-2">
                          <Btn variant="secundario" onClick={() => setYaPagada(false)}>
                            Cancelar
                          </Btn>
                          <Btn
                            disabled={!cuentaValida || errMetodos.hay}
                            onClick={() =>
                              aprobarYaPagada(
                                f.id,
                                { cuentaContable: cuentaValida!, metodoPago: metodo, diasCheque: esCheque ? dias : undefined, metodos },
                                { yaEnXubio, cuentaOrigen: origenYa, fecha: fechaYa, numeroCheque: chequeYa, fechaAcreditacion: acreditaYa },
                              )
                            }
                          >
                            Confirmar: aprobada y ya pagada
                          </Btn>
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <Btn variant="peligro" onClick={() => setRechazando(true)}>
                        Rechazar
                      </Btn>
                      {!yaPagada && (
                        <Btn variant="secundario" onClick={() => setYaPagada(true)}>
                          Aprobar · ya pagada
                        </Btn>
                      )}
                      <Btn disabled={!cuentaValida || fechaPagoMala || errMetodos.hay} onClick={() => aprobarFactura(f.id, { cuentaContable: cuentaValida!, metodoPago: metodo, diasCheque: esCheque ? dias : undefined, metodos, fechaPago: pideFechaPago ? fechaPagoAprob : undefined })}>
                        {e.erp !== 'XUBIO' ? 'Aprobar (carga manual en Ralpharma)' : modoApp === 'demo' ? 'Aprobar y enviar a Xubio' : 'Aprobar'}
                      </Btn>
                    </div>
                    {motivoAprobar && (
                      <p className="text-xs text-seco text-right" data-testid="motivo-aprobar-deshabilitado">
                        {motivoAprobar}
                      </p>
                    )}
                  </>
                )}

                {modo === 'ERRORES' && !rechazando && (
                  <>
                    <p className="text-sm text-seco">No pasó la validación automática. Corregí los datos (se vuelve a validar al guardar) o descartala con motivo.</p>
                    <div className="flex justify-end gap-2">
                      <Btn variant="peligro" onClick={() => setRechazando(true)}>
                        Descartar
                      </Btn>
                      <Btn onClick={() => setEditando(true)}>Corregir datos</Btn>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}

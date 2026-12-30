import { useEffect, useState, type ReactNode } from 'react'
import { useStore } from '../store'
import { Aviso, Badge, Btn, Card, Desplegable, Empty, Field, inputCls, SelectorCuenta, TablaDatos, claseBtn } from '../components/ui'
import { cuentasOrigenDe, cuentasPara, enLista, sugerirCuentaOrigen } from '../lib/cuentas'
import { useFiltro } from '../components/Filtros'
import { fecha, fechaHora, fmtCuit, money, nroComprobante } from '../lib/format'
import { puede } from '../lib/permisos'
import { BotonCargarPago } from './Pagos'
import { estaContabilizado, faltaNumeroOp } from '../lib/pagos'
import type { ResultadoXubio } from '../data/fuente'
import type { FormaCargaXubio, Pago } from '../types'

const FORMAS: { id: FormaCargaXubio; label: string; desc: string }[] = [
  { id: 'ORDEN_PAGO', label: 'Orden de pago', desc: 'Con factura asociada: cancela la deuda del proveedor' },
  { id: 'SALIDA_FONDOS', label: 'Salida de fondos', desc: 'Sin factura: gastos bancarios, anticipos' },
  { id: 'ASIENTO_MANUAL', label: 'Asiento manual', desc: 'Impuestos, sueldos y casos especiales' },
]

/** Pestaña de la sección Pagos que muestra esta pantalla (la elige la barra de pestañas de Layout). */
export type TabContabilizacion = 'PENDIENTES' | 'SIN_NUMERO' | 'HECHOS'

export function Contabilizacion({ tab }: { tab: TabContabilizacion }) {
  const { pagos, empresa, proveedor, usuario, catalogosXubio, hojaActiva } = useStore()
  const [trayendo, setTrayendo] = useState(false)
  // Cada persona arranca viendo las empresas que le tocan (usuarios.empresas_a_cargo, 0048); puede pasar a ver todas las que tiene permitidas.
  const aCargo = usuario.empresasACargo?.length ? usuario.empresasACargo : null
  const [soloMias, setSoloMias] = useState(true)
  const deMisEmpresas = (p: Pago) => !aCargo || !soloMias || aCargo.includes(p.empresaId)
  const pagosVista = pagos.filter(deMisEmpresas)
  const pendientes = pagosVista.filter((p) => p.estado === 'CARGADO' || p.estado === 'REVISADO').sort((a, b) => b.cargadoEn.localeCompare(a.cargadoEn))
  const todosHechos = pagosVista.filter(estaContabilizado).sort((a, b) => (b.contabilizadoEn ?? '').localeCompare(a.contabilizadoEn ?? ''))
  // "N° OP / Asiento": contabilizados en Xubio a los que les falta el número. "Contabilizados" es el resto.
  const sinNumero = todosHechos.filter((p) => faltaNumeroOp(p, empresa(p.empresaId).erp, hojaActiva))
  const hechos = todosHechos.filter((p) => !sinNumero.includes(p))
  const sinCuenta = pendientes.filter((p) => !p.cuentaContable).length
  const lista = tab === 'PENDIENTES' ? pendientes : hechos
  const config = {
    texto: (p: Pago) =>
      [proveedor(p.proveedorId)?.nombre, proveedor(p.proveedorId)?.cuit, p.proveedorDestino, p.descripcion, p.observaciones, p.numeroCheque, p.cuentaOrigen, p.bancoOrigen,
        p.cuentaContable, p.medio, empresa(p.empresaId).nombre, p.importe.toFixed(2), p.numeroOp, p.xubioId].join(' '),
    empresa: (p: Pago) => p.empresaId,
    proveedor: (p: Pago) => proveedor(p.proveedorId)?.nombre ?? p.proveedorDestino ?? '',
    cuenta: (p: Pago) => p.cuentaContable,
    alta: (p: Pago) => p.cargadoEn,
    vencimiento: (p: Pago) => p.fecha,
    etiquetaFecha: 'Fecha del pago',
    importe: (p: Pago) => p.importe,
  }
  const filtroBase = useFiltro(lista, { clave: 'contabilizacion', ...config, activo: tab !== 'SIN_NUMERO' })
  // La pestaña N° OP / Asiento tiene su propio filtro guardado (los dos hooks se llaman siempre, en el mismo orden).
  const filtroNumero = useFiltro(sinNumero, { clave: 'contabilizacion-numero-op', ...config, activo: tab === 'SIN_NUMERO' })
  const filtro = tab === 'SIN_NUMERO' ? filtroNumero : filtroBase
  const listaActual = tab === 'SIN_NUMERO' ? sinNumero : lista

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <p className="text-sm text-seco">Cada pago llega con la cuenta sugerida y la forma de carga en Xubio. Nada pasa a "contabilizado" sin un id de Xubio o un responsable en Ralpharma.</p>
        <BotonCargarPago className="md:ml-auto shrink-0" />
        {puede(usuario.rol, 'CONTABILIZAR') && (
          <Btn
            variant="secundario"
            disabled={trayendo}
            title="Lee de Xubio el plan de cuentas y las cuentas de origen (bancos, cajas, e-cheqs) de cada empresa. Solo lectura."
            onClick={async () => {
              setTrayendo(true)
              await catalogosXubio()
              setTrayendo(false)
            }}
          >
            {trayendo ? 'Leyendo Xubio…' : 'Actualizar cuentas desde Xubio'}
          </Btn>
        )}
      </div>

      {aCargo && (
        <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="empresas-a-cargo">
          <span className="text-seco">{soloMias ? `Mostrando tus empresas: ${aCargo.map((id) => empresa(id).corto).join(', ')}.` : 'Mostrando todas las empresas que ves.'}</span>
          <button className={`${claseBtn('discreto', true)}`} onClick={() => setSoloMias(!soloMias)}>
            {soloMias ? 'Ver todas' : 'Ver solo las mías'}
          </button>
        </div>
      )}

      <p className="text-sm text-seco tabular">
        {listaActual.length} {listaActual.length === 1 ? 'pago' : 'pagos'} · {money(listaActual.reduce((a, p) => a + p.importe, 0))}
        {tab === 'PENDIENTES' && sinCuenta > 0 && (
          <span className="text-aviso">
            {' · '}
            {sinCuenta} sin cuenta definida
          </span>
        )}
      </p>

      {tab === 'SIN_NUMERO' && (
        <p className="text-xs text-seco">
          Pagos ya contabilizados en Xubio a los que todavía les falta el N° de orden de pago o de asiento. Se busca solo en Xubio a las 9 y a las 14 h; si no aparece (por ejemplo un asiento), se carga a mano en la tarjeta.
        </p>
      )}
      {listaActual.length > 0 && filtro.barra}
      {listaActual.length === 0 && <Empty texto={tab === 'SIN_NUMERO' ? 'No hay pagos esperando su N° de OP o de asiento.' : 'Bandeja vacía.'} />}
      {listaActual.length > 0 && filtro.visibles.length === 0 && <Empty texto="Nada coincide con la búsqueda o los filtros." />}
      <div className="space-y-4">
        {filtro.visibles.map((p) => (
          <TarjetaPago key={p.id} p={p} empresaNombre={empresa(p.empresaId).corto} erp={empresa(p.empresaId).erp} nueva={filtro.esNueva(p)} />
        ))}
      </div>
    </div>
  )
}

function TarjetaPago({ p, empresaNombre, erp, nueva }: { p: Pago; empresaNombre: string; erp: string; nueva?: boolean }) {
  const { hojaActiva, facturas, proveedor, catalogos, usuario, contabilizarPago, marcarRalpharma, abrirArchivo, anularPago, liberarPagoXubio, guardarNumeroOp } = useStore()
  // Envío a Xubio sin confirmar: se reservó para enviar y nunca quedó contabilizado. No se sabe si Xubio lo creó.
  const trabado = !!p.envioXubioEn && (p.estado === 'CARGADO' || p.estado === 'REVISADO')
  // Hasta que pase el plazo que define la base, el envío puede estar todavía saliendo: no se ofrece resolverlo
  // (la base tampoco lo acepta). Sin el dato del plazo, tampoco.
  const plazoSeg = catalogos.plazoEnvioXubioSeg
  const resolubleDesde = trabado && plazoSeg ? new Date(p.envioXubioEn!).getTime() + plazoSeg * 1000 : null
  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => {
    if (resolubleDesde == null || ahora >= resolubleDesde) return
    const t = setTimeout(() => setAhora(Date.now()), Math.min(resolubleDesde - ahora + 500, 30_000))
    return () => clearTimeout(t)
  }, [resolubleDesde, ahora])
  const envioEnCurso = trabado && (resolubleDesde == null || ahora < resolubleDesde)
  const [nroXubio, setNroXubio] = useState('')
  const [nroOp, setNroOp] = useState('')
  const [guardandoOp, setGuardandoOp] = useState(false)
  const [confirmandoLiberar, setConfirmandoLiberar] = useState(false)
  const puedeAnular = puede(usuario.rol, 'ANULAR_PAGO') && (p.gestion !== 'HOJA' || !hojaActiva) && !trabado && ['CARGADO', 'REVISADO', 'PENDIENTE_RALPHARMA', 'CONTABILIZADO'].includes(p.estado)
  const [anulando, setAnulando] = useState(false)
  const [motivoAnular, setMotivoAnular] = useState('')
  const puedeContabilizar = puede(usuario.rol, 'CONTABILIZAR')
  const planEmpresa = cuentasPara(catalogos, p.empresaId)
  const origenes = cuentasOrigenDe(catalogos.cuentasOrigen, p.empresaId)
  // Cuenta de origen: la que ya tiene el pago; si no, deducida del banco del comprobante (como producción).
  const sugeridaOrigen = p.cuentaOrigen ? null : sugerirCuentaOrigen(origenes, p.bancoOrigen, { esCheque: !!p.numeroCheque, numeroCuenta: p.numeroCuenta })
  const [cuenta, setCuenta] = useState(p.cuentaContable ?? '')
  const [origen, setOrigen] = useState(p.cuentaOrigen || sugeridaOrigen?.cuenta || '')
  const [forma, setForma] = useState<FormaCargaXubio>(p.formaCargaXubio)
  const [enviando, setEnviando] = useState(false)
  // Arranca plegada, como las facturas de Aprobación: solo la cabecera es clickeable.
  const [abierta, setAbierta] = useState(false)
  const facts = facturas.filter((f) => p.facturaIds.includes(f.id))
  const prov = proveedor(p.proveedorId)
  const hecho = p.estado === 'CONTABILIZADO' || p.estado === 'CONCILIADO'
  const cuentaValida = enLista(planEmpresa, cuenta)
  const sinLeer = p.estadoExtraccion === 'REVISION_MANUAL' || /^ERROR/.test(p.estadoExtraccion ?? '')
  const echeq = !!p.numeroCheque && (origenes.find((c) => c.nombre === origen)?.tipoCuenta === 4 || /cheq|chec/i.test(origen))
  // (0049) Un e-cheq marcado para el robot lo carga el robot: contabilizarlo por API lo duplicaría.
  const loCargaElRobot = !hecho && (p.estado === 'CARGADO' || p.estado === 'REVISADO') && (p.estadoXubioPago ?? '').toUpperCase() === 'CARGAR_A_MANO'
  const falta = p.importe <= 0 ? 'Falta el importe del pago' : !origen ? 'Falta la cuenta de origen' : !cuentaValida ? 'Falta la cuenta contable' : ''

  // Lo que contestó el envío y la pantalla tiene que explicar: posible duplicado (con el botón "Enviar igual"), falta de id de Xubio, avisos.
  const [respuesta, setRespuesta] = useState<ResultadoXubio | null>(null)
  const [confirmandoIgual, setConfirmandoIgual] = useState(false)
  async function contabilizar(confirmarDuplicado = false) {
    setEnviando(true)
    setConfirmandoIgual(false)
    const r = await contabilizarPago(p.id, { cuentaContable: cuentaValida ?? cuenta, formaCargaXubio: forma, cuentaOrigen: origen, ...(confirmarDuplicado ? { confirmarDuplicado: true } : {}) })
    setRespuesta(r)
    setEnviando(false)
  }

  const comprobante = p.comprobanteUrl ? (
    <a href={p.comprobanteUrl} target="_blank" rel="noreferrer" className="enlace">
      Abrir en Drive
    </a>
  ) : p.comprobante ? (
    <button onClick={() => void abrirArchivo('comprobantes', p.comprobante)} className="enlace">
      {p.comprobante.split('/').pop()}
    </button>
  ) : undefined

  return (
    <Card className="p-0 overflow-hidden">
      {/* Encabezado: quién, cuánto y en qué estado */}
      <button
        type="button"
        onClick={() => setAbierta((a) => !a)}
        aria-expanded={abierta}
        className="w-full text-left px-6 py-5 flex flex-col md:flex-row md:items-start justify-between gap-4 hover:bg-suave/60 transition-colors"
      >
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {nueva && <Badge tone="azul">Nuevo</Badge>}
            <Badge tone="dorado">{empresaNombre}</Badge>
            <Badge>{p.medio}</Badge>
            <Badge tone={facts.length ? 'azul' : 'naranja'}>{facts.length ? `${facts.length} factura(s)` : 'Sin factura'}</Badge>
            {p.gestion === 'HOJA' && (hojaActiva ? <Badge title="Copiado del dashboard de producción. Una prueba en seco no lo cambia de dueño; si lo contabilizás acá en real, la copia ya no lo pisa.">De la hoja</Badge> : <Badge title="Venía del sistema anterior (la hoja del Apps Script). Acá se trabaja como cualquier otro pago.">Venía del sistema anterior</Badge>)}
            {hecho && <Badge tone="verde">{p.xubioId === 'RALPHARMA' ? 'Cargado en Ralpharma' : `Xubio ${p.xubioId}`}</Badge>}
            {p.estado === 'REVISADO' && <Badge tone="verde">Revisado en seco</Badge>}
            {p.mailProveedorEnviado && <Badge tone="azul">Mail al proveedor</Badge>}
            {/* Avisos importantes: con la tarjeta plegada igual se tienen que ver (abierta, se explican abajo). */}
            {!abierta && trabado && <Badge tone="naranja">Envío a Xubio sin confirmar</Badge>}
            {!abierta && p.posibleDuplicado && <Badge tone="naranja">Posible duplicado</Badge>}
            {!abierta && sinLeer && <Badge tone="naranja">IA sin leer</Badge>}
            {!abierta && p.avisoImporte && <Badge tone="naranja">Revisar importe</Badge>}
          </div>
          <p className="text-lg font-bold text-crema leading-tight">{prov?.nombre ?? p.proveedorDestino ?? p.descripcion}</p>
          <p className="text-sm text-seco">
            {fecha(p.fecha)}
            {p.descripcion && (prov?.nombre || p.proveedorDestino) ? ` · ${p.descripcion}` : ''}
          </p>
        </div>
        <div className="md:text-right shrink-0">
          <p className="cifra text-2xl text-crema">{money(p.importe)}</p>
          <p className="text-[0.6875rem] text-seco mt-1.5">Cargado por {p.cargadoPor} · {fechaHora(p.cargadoEn)}</p>
        </div>
      </button>

      {/* Cuerpo: detalle a la izquierda, decisión a la derecha (solo con la tarjeta abierta) */}
      {abierta && (
      <div className="border-t border-borde p-6 grid lg:grid-cols-2 gap-6 fade-up">
        <div className="space-y-3 min-w-0">
          <TablaDatos
            titulo="Detalle del pago"
            filas={[
              ['Pagado a', prov?.nombre ?? p.proveedorDestino],
              ['CUIT', prov?.cuit ? fmtCuit(prov.cuit) : undefined],
              ['Fecha', fecha(p.fecha)],
              ['Medio', p.medio],
              ['Desde', p.cuentaOrigen || p.bancoOrigen || 'Sin definir'],
              ['N° de cuenta', p.numeroCuenta],
              ['Banco destino', p.bancoDestino],
              ['Cheque', p.numeroCheque ? `N° ${p.numeroCheque}${p.tipoCheque ? ' · ' + p.tipoCheque : ''} · acredita ${fecha(p.fechaAcreditacion)}` : undefined],
              ['Comprobante', comprobante],
              ...facts.map((f): [string, ReactNode] => [
                `${f.tipo} ${nroComprobante(f.puntoVenta, f.numero)}`,
                <span key={f.id}>
                  {money(f.total)}
                  {f.pagadoPct < 100 && <span className="text-aviso"> · {f.pagadoPct}% pagado</span>}
                </span>,
              ]),
              ['Contabilizado', p.contabilizadoEn ? `${p.contabilizadoPor} · ${fechaHora(p.contabilizadoEn)}` : undefined],
            ]}
          />
          {sinLeer && (
            <Aviso tipo="advertencia">
              La IA no pudo leer el comprobante ({p.estadoExtraccion}). Revisá importe, banco y fecha mirándolo antes de contabilizar.
            </Aviso>
          )}
          {p.avisoImporte && <Aviso tipo="advertencia">{p.avisoImporte}</Aviso>}
          {p.posibleDuplicado && (
            <Aviso tipo="advertencia">
              Posible pago duplicado: se parece a {p.posibleDuplicado}. Revisalo antes de contabilizar; si es otro pago, seguí normal.
            </Aviso>
          )}
          {p.avisoCheque && <Aviso tipo="info">{p.avisoCheque}</Aviso>}
          {p.observaciones && (
            <div className="rounded-tarjeta bg-suave border border-borde p-4">
              <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-seco mb-1">Comentario de {p.cargadoPor}</p>
              <p className="italic text-crema">"{p.observaciones}"</p>
            </div>
          )}
        </div>

        <div className="rounded-tarjeta border border-borde bg-suave/40 p-5 space-y-4 self-start w-full">
          <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-seco">{hecho ? 'Cómo quedó' : erp === 'XUBIO' ? 'Contabilizar en Xubio' : 'Carga en Ralpharma'}</p>
          {!hecho && !puedeContabilizar && <p className="text-sm text-seco">Lo contabiliza Administración.</p>}
          {envioEnCurso && (
            <Aviso tipo="info">
                <b className="text-crema">Envío a Xubio en curso</b> (salió {fechaHora(p.envioXubioEn!)}). Mientras tanto no se puede volver a enviar ni anular.{' '}
                {resolubleDesde != null
                  ? `Si a las ${new Date(resolubleDesde).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })} sigue sin quedar contabilizado, actualizá la pantalla: acá va a aparecer cómo resolverlo.`
                  : 'Actualizá la pantalla en unos minutos para ver cómo quedó.'}
              </Aviso>
          )}
          {trabado && !envioEnCurso && (
            <div className="space-y-3">
              <Aviso tipo="advertencia">
                <b>Envío a Xubio sin confirmar</b> ({fechaHora(p.envioXubioEn!)}). No se sabe si Xubio creó el comprobante, así que no se puede volver a enviar ni anular
                hasta resolverlo. {puedeContabilizar ? `Buscalo en Xubio de ${empresaNombre} y elegí qué pasó.` : 'Lo resuelve Administración.'}
              </Aviso>
              {puedeContabilizar && (
                <>
                  <Field label="Número del comprobante en Xubio" hint="Solo si lo encontraste en Xubio. Queda contabilizado con la cuenta contable y la forma elegidas abajo, sin enviar nada.">
                    <input id={`xubio-${p.id}`} value={nroXubio} onChange={(ev) => setNroXubio(ev.target.value)} placeholder="Ej.: OP-1234" className={inputCls} />
                  </Field>
                  {confirmandoLiberar && (
                    <div className="tono-error rounded-control border p-3 space-y-2">
                      <p className="text-[0.8125rem] text-error leading-snug">
                        ¿Seguro que no está en Xubio de {empresaNombre}? Al liberar, el pago se puede volver a enviar: si el comprobante sí existe, quedaría cargado dos veces.
                      </p>
                      <div className="flex justify-end gap-2">
                        <Btn variant="secundario" onClick={() => setConfirmandoLiberar(false)}>
                          Cancelar
                        </Btn>
                        <Btn variant="peligro" onClick={() => void liberarPagoXubio(p.id, '', {}).then(() => setConfirmandoLiberar(false))}>
                          Lo busqué y no está: liberar
                        </Btn>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Btn variant="secundario" disabled={!!nroXubio.trim() || confirmandoLiberar} onClick={() => setConfirmandoLiberar(true)} title={nroXubio.trim() ? 'Borrá el número para liberar' : undefined}>
                      No está en Xubio: liberar
                    </Btn>
                    <Btn
                      disabled={!nroXubio.trim() || !cuentaValida}
                      title={!nroXubio.trim() ? 'Falta el número de Xubio' : !cuentaValida ? 'Falta la cuenta contable' : undefined}
                      onClick={() => void liberarPagoXubio(p.id, nroXubio, { cuentaContable: cuentaValida ?? cuenta, formaCargaXubio: forma })}
                    >
                      Ya está en Xubio
                    </Btn>
                  </div>
                </>
              )}
            </div>
          )}
          {loCargaElRobot && (
            <Aviso tipo="info">
                <b className="text-crema">Lo carga el robot</b>: este e-cheq está marcado para que lo cargue el robot en Xubio. No se contabiliza desde acá para no duplicarlo.
              </Aviso>
          )}
          {!hecho && !loCargaElRobot && puedeContabilizar && erp === 'XUBIO' && (
            <>
              <Field
                label="Cuenta de origen (de dónde salió la plata)"
                marcado={!origen ? 'falta' : sugeridaOrigen && origen === sugeridaOrigen.cuenta ? 'ia' : undefined}
                hint={sugeridaOrigen && origen === sugeridaOrigen.cuenta ? sugeridaOrigen.nota : origenes.length ? undefined : 'Esta empresa no tiene cuentas de origen cargadas. Avisale a Tecnología para que las cargue.'}
              >
                <Desplegable
                  value={origen}
                  onChange={setOrigen}
                  opciones={[
                    ...(p.cuentaOrigen && !origenes.some((c) => c.nombre === p.cuentaOrigen) ? [{ value: p.cuentaOrigen, label: p.cuentaOrigen, detalle: 'La que vino en la hoja' }] : []),
                    ...origenes.map((c) => ({ value: c.nombre, label: c.nombre, detalle: sugeridaOrigen?.cuenta === c.nombre ? 'Sugerida' : undefined })),
                  ]}
                />
              </Field>
              {echeq && <p className="text-[0.75rem] text-aviso leading-snug">E-cheq: Xubio no deja crear esta orden de pago desde acá. La prueba (sin enviar nada) se puede hacer igual; para contabilizarla de verdad hay que cargarla a mano en Xubio.</p>}
              <Field
                label="Cuenta contable"
                marcado={!cuenta ? 'falta' : p.sugerenciaOrigen && !p.cuentaContable ? 'ia' : undefined}
                hint={p.sugerenciaOrigen ? `${p.sugerenciaOrigen === 'REGLA' ? 'Regla aprendida' : p.sugerenciaOrigen === 'IA' ? 'Sugerida por IA' : 'Elegida por Vivi'} · ${Math.round((p.sugerenciaConfianza ?? 0) * 100)}%` : 'Sin sugerencia: definila vos'}
              >
                <SelectorCuenta value={cuenta} onChange={setCuenta} opciones={planEmpresa} />
              </Field>
              <Field label="Forma de carga en Xubio" hint={FORMAS.find((f) => f.id === forma)?.desc}>
                <Desplegable value={forma} onChange={(v) => setForma(v as FormaCargaXubio)} opciones={FORMAS.map((f) => ({ value: f.id, label: f.label }))} />
              </Field>
              {respuesta && !respuesta.ok && respuesta.codigo === 'POSIBLE_DUPLICADO' && (
                <Aviso tipo="advertencia" titulo="Posible duplicado: no se envió nada" testId="aviso-duplicado">
                  <p>
                    Xubio ya tiene la orden de pago <b className="text-crema">{respuesta.duplicado?.op ?? ''}</b> por el mismo importe
                    {respuesta.duplicado ? ` (${money(respuesta.duplicado.importe)})` : ''} en los 2 días alrededor de la fecha del pago. Si es el mismo pago, no lo envíes de nuevo. Si es otro, podés enviarlo igual.
                  </p>
                  {!confirmandoIgual ? (
                    <div className="pt-1">
                      <Btn variant="secundario" disabled={enviando} onClick={() => setConfirmandoIgual(true)}>
                        Enviar igual
                      </Btn>
                    </div>
                  ) : (
                    <div className="pt-1 space-y-2">
                      <p className="font-bold">¿Seguro? Si ya estaba cargado en Xubio, queda repetido y hay que anularlo a mano allá.</p>
                      <div className="flex gap-2">
                        <Btn variant="secundario" onClick={() => setConfirmandoIgual(false)}>
                          No, volver
                        </Btn>
                        <Btn variant="peligro" disabled={enviando} onClick={() => void contabilizar(true)}>
                          Sí, enviar igual
                        </Btn>
                      </div>
                    </div>
                  )}
                </Aviso>
              )}
              {respuesta && !respuesta.ok && respuesta.codigo === 'FALTA_ID_XUBIO' && (
                <Aviso tipo="error" titulo="Falta subir la factura a Xubio" testId="aviso-falta-id">
                  <p>
                    No se envió la orden de pago: la factura <b className="text-crema">{respuesta.facturas?.join(', ')}</b> todavía no está en Xubio (o no se pudo leer su id), y la orden saldría a cuenta del proveedor sin saber qué cancela. Subí la factura a Xubio y volvé a contabilizar este pago.
                  </p>
                </Aviso>
              )}
              {respuesta?.ok && respuesta.avisos && respuesta.avisos.length > 0 && (
                <Aviso tipo="info" titulo="Para tener en cuenta" testId="avisos-envio">
                  <ul className="list-disc pl-4">
                    {respuesta.avisos.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </Aviso>
              )}
              <div className="flex items-center justify-end gap-3 pt-1">
                {falta &&<p className="text-[0.75rem] text-error">{falta}</p>}
                <Btn disabled={!!falta || enviando || trabado} onClick={() => void contabilizar()} title={trabado ? 'Primero resolvé el envío sin confirmar' : falta}>
                  {enviando ? 'Registrando en Xubio…' : 'Contabilizar en Xubio'}
                </Btn>
              </div>
            </>
          )}
          {!hecho && puedeContabilizar && erp === 'RALPHARMA' && (
            <>
              <p className="text-sm text-seco">Esta empresa no usa Xubio: se carga a mano en Ralpharma y acá se confirma con tu nombre.</p>
              <Btn className="w-full" variant="secundario" onClick={() => marcarRalpharma(p.id)}>
                Confirmo que lo cargué en Ralpharma
              </Btn>
            </>
          )}
          {puedeAnular && !anulando && (
            <button onClick={() => setAnulando(true)} className={`${claseBtn('peligro', true)}`}>
              Anular este pago
            </button>
          )}
          {puedeAnular && anulando && (
            <div className="tono-error rounded-control border p-3 space-y-2">
              <Field
                label="Motivo de la anulación"
                hint={
                  p.estado === 'CONTABILIZADO'
                    ? 'Lo aplicado vuelve a sus facturas. Como ya está contabilizado, queda pendiente de anular también en Xubio (o donde se cargó): el sistema lo anula solo cuando esa función está prendida; si no, hay que hacerlo a mano. Queda en la auditoría con tu nombre.'
                    : 'Lo aplicado vuelve a sus facturas. Queda en la auditoría con tu nombre.'
                }
              >
                <input id={`anular-${p.id}`} autoFocus value={motivoAnular} onChange={(ev) => setMotivoAnular(ev.target.value)} placeholder="Ej.: comprobante equivocado, pago duplicado…" className={inputCls} />
              </Field>
              <div className="flex justify-end gap-2">
                <Btn variant="secundario" onClick={() => setAnulando(false)}>
                  Cancelar
                </Btn>
                <Btn variant="peligro" disabled={!motivoAnular.trim()} onClick={() => void anularPago(p.id, motivoAnular.trim())}>
                  Confirmar anulación
                </Btn>
              </div>
            </div>
          )}
          {(hecho || p.estado === 'REVISADO') && p.detalleXubio && <p className="text-[0.8125rem] text-seco leading-snug">{p.detalleXubio}</p>}
          {hecho && erp === 'XUBIO' && p.xubioId !== 'RALPHARMA' && (
            <div className="rounded-control border border-borde p-3 space-y-2">
              <p className="text-[0.8125rem] text-seco leading-snug">
                {p.numeroOp ? (
                  <>
                    N° de OP / asiento: <b className="text-crema">{p.numeroOp}</b> · {p.numeroOpOrigen === 'XUBIO' ? 'traído de Xubio' : 'cargado a mano'}
                  </>
                ) : (
                  'Todavía sin N° de OP / asiento. Se busca solo en Xubio a las 9 y a las 14 h; si no aparece (por ejemplo un asiento), cargalo a mano.'
                )}
              </p>
              {puede(usuario.rol, 'PAGAR') && (
                <div className="flex flex-wrap items-center gap-2">
                  <input value={nroOp} onChange={(ev) => setNroOp(ev.target.value)} placeholder={p.numeroOp ? 'Corregir el N°' : 'Ej.: X-0001-00002312'} aria-label="N° de OP o de asiento" className={inputCls + ' flex-1 min-w-[10rem]'} />
                  <Btn
                    variant="secundario"
                    disabled={!nroOp.trim() || guardandoOp}
                    onClick={async () => {
                      // Cambiar un número que ya está pide confirmación (la base también lo exige).
                      if (p.numeroOp && p.numeroOp !== nroOp.trim() && !window.confirm(`Este pago ya tiene el N° ${p.numeroOp}. ¿Lo cambiás por ${nroOp.trim()}?`)) return
                      setGuardandoOp(true)
                      if (await guardarNumeroOp(p.id, nroOp.trim(), !!p.numeroOp)) setNroOp('')
                      setGuardandoOp(false)
                    }}
                  >
                    Guardar N°
                  </Btn>
                </div>
              )}
            </div>
          )}
          {hecho && (
            <TablaDatos
              filas={[
                ['Cuenta', p.cuentaContable],
                ['Forma', FORMAS.find((f) => f.id === p.formaCargaXubio)?.label],
                ['Desde', p.cuentaOrigen],
              ]}
            />
          )}
        </div>
      </div>
      )}
    </Card>
  )
}

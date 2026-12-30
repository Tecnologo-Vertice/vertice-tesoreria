import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../store'
import type { EstadoEspejo } from '../types'
import { AUDITORIA, SECCIONES, pestanasVisibles, seccionDef, seccionesDe, type Ruta, type Seccion } from '../lib/navegacion'
import { esperaFactura, estaContabilizado, faltaComprobante, faltaNumeroOp } from '../lib/pagos'
import { Aviso, Btn, Desplegable, type Tone, type TipoAviso } from './ui'
import { MenuUsuario, SelectorEmpresa } from './Usuario'

interface PestanaBarra {
  id: string
  label: string
  n?: number
  tone?: Tone
}

/**
 * Navegación principal dentro de una sección: pestañas subrayadas, como las de Cheques y Bancos del Apps Script.
 * En escritorio, si no entran en una línea pasan a la siguiente (nunca se desliza). En celular y tablet, un desplegable.
 * El contador solo aparece cuando hay algo (igual que los avisos del Apps Script).
 */
function PestanasSeccion({ pestanas, value, onChange }: { pestanas: PestanaBarra[]; value: string; onChange: (id: string) => void }) {
  const contador = (p: PestanaBarra, activo: boolean) =>
    p.n ? (
      <span
        className={`ml-2 inline-block min-w-5 px-1.5 rounded-pastilla text-[0.6875rem] tabular text-center ${
          activo ? 'bg-sobre-oro/15 text-sobre-oro' : p.tone === 'naranja' ? 'tono-aviso border' : p.tone === 'rojo' ? 'tono-error border' : 'bg-suave text-crema'
        }`}
      >
        {p.n}
      </span>
    ) : null
  return (
    <div className="mb-6">
      <div className="lg:hidden">
        <Desplegable
          className="w-full"
          value={value}
          onChange={onChange}
          title="Bandeja"
          opciones={pestanas.map((p) => ({ value: p.id, label: p.n ? `${p.label} · ${p.n}` : p.label }))}
        />
      </div>
      <nav className="hidden lg:flex flex-wrap gap-2" aria-label="Bandejas de la sección">
        {pestanas.map((p) => {
          const activo = p.id === value
          return (
            <button
              key={p.id}
              onClick={() => onChange(p.id)}
              aria-current={activo ? 'page' : undefined}
              className={`h-10 px-4 rounded-pastilla text-[0.8125rem] font-bold whitespace-nowrap shadow-tarjeta transition-colors ${
                activo ? 'bg-dorado text-sobre-oro' : 'bg-pino text-seco hover:text-crema'
              }`}
            >
              {p.label}
              {contador(p, activo)}
            </button>
          )
        })}
      </nav>
    </div>
  )
}

/** Íconos de línea, 20 px, color del texto. */
const ICONOS: Record<Seccion, ReactNode> = {
  facturas: <path d="M9 12l2 2 4-4M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />,
  pagos: <path d="M3 9h18M7 15h3M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" />,
  cheques: <path d="M3 7h18v10H3zM7 13h6M16 11h2" />,
  bancos: <path d="M3 10l9-6 9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18" />,
  flujo: <path d="M3 17l5-5 4 4 8-8M15 8h5v5" />,
  auditoria: <path d="M9 5h11M9 12h11M9 19h11M4 5h.01M4 12h.01M4 19h.01" />,
}

const CLAVE_MENU = 'vertice.menu.contraido'

type Tono = 'naranja' | 'rojo'
interface Cont {
  n?: number
  tone?: Tono
}

const esNotaCredito = (tipo: string) => tipo.startsWith('Nota de Cr')

/**
 * Contadores de lo pendiente, por sección y por pestaña. Son las mismas cuentas que tenía la barra lateral
 * (aprobación, para pagar, cheques vencidos, movimientos a revisar, para contabilizar y Ralpharma), repartidas por pestaña.
 */
function useContadores() {
  const { facturas, pagos, documentos, empresa, tesoreria, hojaActiva } = useStore()
  const hoyT = tesoreria?.hoy ?? ''

  const aprobacion = facturas.filter((f) => f.estado === 'PENDIENTE_APROBACION' || f.estado === 'ERROR').length + documentos.filter((d) => d.estado === 'ERROR').length
  // Las notas de crédito no se pagan: van en su pestaña, no en Para pagar.
  const paraPagar = facturas.filter((f) => (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL') && !esNotaCredito(f.tipo)).length
  const pagadas = facturas.filter((f) => f.estado === 'PAGADA').length
  const notasCredito = facturas.filter((f) => esNotaCredito(f.tipo) && (f.estado === 'PARA_PAGAR' || f.estado === 'PAGADA_PARCIAL' || f.estado === 'PAGADA')).length
  const sinFactura = pagos.filter(esperaFactura).length
  const faltaComp = facturas.filter((f) => f.estado === 'PARA_PAGAR' && f.yaPagadaSegunAdmin).length + pagos.filter(faltaComprobante).length
  const paraContabilizar = pagos.filter((p) => p.estado === 'CARGADO' || p.estado === 'REVISADO').length
  const hechos = pagos.filter(estaContabilizado)
  const sinNumero = hechos.filter((p) => faltaNumeroOp(p, empresa(p.empresaId).erp, hojaActiva)).length
  const ralpharma =
    facturas.filter((f) => f.estadoXubio === 'PENDIENTE_RALPHARMA' && empresa(f.empresaId).erp === 'RALPHARMA' && ['PARA_PAGAR', 'PAGADA_PARCIAL', 'PAGADA'].includes(f.estado)).length +
    pagos.filter((p) => p.estado === 'PENDIENTE_RALPHARMA').length
  const chequesVencidos = tesoreria?.cheques.filter((c) => (c.estado === 'EMITIDO' || c.estado === 'ENTREGADO') && c.fechaPago < hoyT).length ?? 0
  const aRevisar = tesoreria?.movimientos.filter((m) => m.estado === 'A_REVISAR').length ?? 0
  const pendXubio = tesoreria?.pendientesXubio ?? []

  const pos = (n: number, tone?: Tono): Cont => (n > 0 ? { n, tone } : {})
  const secciones: Record<Seccion, Cont> = {
    facturas: pos(aprobacion + paraPagar),
    pagos: pos(paraContabilizar + ralpharma),
    cheques: pos(chequesVencidos),
    bancos: pos(aRevisar),
    flujo: {},
    auditoria: {},
  }
  // Por pestaña: igual que antes en cada pantalla (se muestran aunque den 0, salvo las de tono que solo avisan cuando hay algo).
  const pestanas: Record<string, Cont> = {
    'facturas/pendientes': { n: aprobacion },
    'facturas/para-pagar': { n: paraPagar },
    'facturas/pagadas': { n: pagadas },
    'facturas/notas-credito': { n: notasCredito },
    'facturas/sin-factura': { n: sinFactura, tone: sinFactura ? 'naranja' : undefined },
    'facturas/falta-comprobante': { n: faltaComp, tone: faltaComp ? 'naranja' : undefined },
    'pagos/para-contabilizar': { n: paraContabilizar },
    'pagos/numero-op': { n: sinNumero, tone: sinNumero ? 'naranja' : undefined },
    'pagos/contabilizados': { n: hechos.length - sinNumero },
    'pagos/ralpharma': { n: ralpharma, tone: ralpharma ? 'naranja' : undefined },
    'cheques/emitidos': chequesVencidos ? { n: chequesVencidos, tone: 'naranja' } : {},
    'bancos/movimientos': { n: aRevisar },
    'bancos/xubio': pendXubio.length ? { n: pendXubio.length, tone: pendXubio.some((p) => p.estado === 'ERROR') ? 'rojo' : undefined } : {},
  }
  return { secciones, pestanas }
}

export function Layout({ ruta, onNav, children }: { ruta: Ruta; onNav: (s: Seccion, pestana?: string) => void; children: ReactNode }) {
  const { modo, cargando, usuario, espejo, hojaActiva, toasts, cerrarToast, recargar, refrescando } = useStore()
  const [actualizando, setActualizando] = useState(false)
  const { secciones: contSecciones, pestanas: contPestanas } = useContadores()
  // Barra lateral contraída (solo escritorio). Se recuerda; si no hay almacenamiento, la página anda igual.
  const [contraida, setContraida] = useState(() => {
    try {
      return localStorage.getItem(CLAVE_MENU) === '1'
    } catch {
      return false
    }
  })
  const alternarMenu = () =>
    setContraida((v) => {
      try {
        localStorage.setItem(CLAVE_MENU, v ? '0' : '1')
      } catch {
        /* sin almacenamiento: no se recuerda */
      }
      return !v
    })

  const actual = seccionDef(ruta.seccion)
  const pestanas = pestanasVisibles(ruta.seccion, usuario.rol)
  const pestanaActual = pestanas.find((p) => p.id === ruta.pestana)

  /** Un botón de la barra lateral. `chico` es el de Auditoría, abajo de todo. Con la barra contraída solo se ve el ícono. */
  const botonSeccion = (s: { id: Seccion; titulo: string; sub: string }, chico?: boolean) => {
    const activo = s.id === ruta.seccion
    const c = contSecciones[s.id]
    const hayN = c.n !== undefined && c.n > 0
    return (
      <button
        key={s.id}
        onClick={() => onNav(s.id)}
        aria-current={activo ? 'page' : undefined}
        aria-label={contraida ? `${s.titulo}${hayN ? ` (${c.n})` : ''}` : undefined}
        title={contraida ? s.titulo : undefined}
        className={`group relative w-full text-left rounded-[1rem] flex items-center ${contraida ? 'justify-center px-0' : 'pl-4 pr-3 gap-3'} ${chico ? 'py-2.5' : 'py-3'} ${activo ? 'bg-dorado text-sobre-oro' : 'text-seco hover:text-crema hover:bg-suave/70'}`}
      >
        <span className="relative flex">
          <svg width={chico && !contraida ? 16 : 20} height={chico && !contraida ? 16 : 20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            {ICONOS[s.id]}
          </svg>
          {contraida && hayN && (
            <span className="absolute -top-2 -right-3 min-w-4 h-4 px-1 rounded-pastilla bg-dorado text-sobre-oro text-[0.5625rem] font-bold tabular flex items-center justify-center">{(c.n ?? 0) > 99 ? '99+' : c.n}</span>
          )}
        </span>
        {!contraida && (
          <>
            <span className="flex-1 min-w-0">
              <span className={`block font-bold leading-tight ${chico ? 'text-[0.75rem]' : 'text-[0.875rem]'}`}>{s.titulo}</span>
              {!chico && <span className="block text-[0.6875rem] opacity-75">{s.sub}</span>}
            </span>
            {hayN && <span className={`text-[0.6875rem] font-bold tabular px-2 py-0.5 rounded-pastilla ${activo ? 'bg-sobre-oro/15 text-sobre-oro' : 'bg-suave text-crema'}`}>{c.n}</span>}
          </>
        )}
      </button>
    )
  }

  return (
    <div className="min-h-screen flex bg-botella">
      {/* Barra lateral (en escritorio se contrae a una columna de íconos) */}
      <aside className={`hidden md:flex shrink-0 flex-col bg-pino rounded-panel shadow-tarjeta sticky top-3 m-3 mr-0 h-[calc(100vh-1.5rem)] overflow-hidden transition-[width] duration-200 ease-out ${contraida ? 'w-[72px]' : 'w-[17rem]'}`}>
        <div className={`flex items-center pt-4 ${contraida ? 'justify-center px-2' : 'justify-end px-3'}`}>
          <button
            onClick={alternarMenu}
            title={contraida ? 'Expandir menú' : 'Contraer menú'}
            aria-label={contraida ? 'Expandir menú' : 'Contraer menú'}
            aria-expanded={!contraida}
            className="h-8 w-8 rounded-control flex items-center justify-center text-seco hover:text-crema hover:bg-suave/60"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              {contraida ? <path d="M13 17l5-5-5-5M6 17l5-5-5-5" /> : <path d="M11 17l-5-5 5-5M18 17l-5-5 5-5" />}
            </svg>
          </button>
        </div>
        {!contraida && (
          <div className="px-6 pt-1 pb-5">
            <img src="/logo-oscuro.svg" alt="Vértice" className="logo-oscuro h-9 w-auto" />
            <img src="/logo-claro.svg" alt="Vértice" className="logo-claro h-9 w-auto" />
            <p className="mt-2 text-[0.625rem] uppercase tracking-[0.2em] font-bold text-seco">VBI+ · Tesorería</p>
          </div>
        )}
        <nav className={`flex-1 overflow-y-auto overflow-x-hidden px-3 space-y-1 ${contraida ? 'pt-3' : ''}`}>{seccionesDe(SECCIONES, usuario.rol).map((s) => botonSeccion(s))}</nav>
        {seccionesDe([AUDITORIA], usuario.rol).length > 0 && <div className="px-3 pt-2 mt-2 border-t border-borde/60">{botonSeccion(AUDITORIA, true)}</div>}
        {!contraida && (
          <>
            <div className="mx-3 mb-3 mt-3 rounded-[1rem] bg-suave/70 px-4 py-3 text-[0.75rem] text-seco">
              {modo === 'demo' ? (
                <p className="text-[0.6875rem]">Demo con datos ficticios. Nada toca Xubio, Gmail ni Sheets.</p>
              ) : (
                <EstadoCopia espejo={espejo} hojaActiva={hojaActiva} />
              )}
            </div>
            <p className="px-6 pb-5 text-[0.5625rem] tracking-[0.2em] text-seco/70">VÉRTICE BI+ · 2026</p>
          </>
        )}
        {contraida && <div className="pb-4" />}
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Encabezado */}
        <header className="sticky top-0 z-40 h-20 bg-botella px-5 md:px-8 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="md:hidden">
              <img src="/logo-oscuro.svg" alt="Vértice" className="logo-oscuro h-7 w-auto" />
              <img src="/logo-claro.svg" alt="Vértice" className="logo-claro h-7 w-auto" />
            </div>
            <div className="hidden md:block min-w-0">
              <h1 className="font-serif text-[1.75rem] leading-none font-semibold text-crema truncate">{actual.titulo}</h1>
              <p className="text-[0.8125rem] text-seco mt-1 truncate">{pestanaActual ? pestanaActual.label.replace(/^\d+\.\s*/, '') : actual.sub}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {modo !== 'demo' && (
              <Btn
                variant="secundario"
                onClick={() => { setActualizando(true); void recargar().finally(() => setActualizando(false)) }}
                cargando={actualizando || refrescando}
              >
                {actualizando || refrescando ? 'Actualizando…' : 'Actualizar'}
              </Btn>
            )}
            {usuario.rol !== 'RESPONSABLE_UNIDAD' && <SelectorEmpresa />}
            <MenuUsuario />
          </div>
        </header>

        <main className="flex-1 min-w-0 px-5 pt-2 pb-8 md:px-8 md:pb-10">
          {/* Celular: las secciones (la barra lateral no se ve), en una grilla fija: nada se desliza. */}
          <nav className="md:hidden grid grid-cols-3 gap-2 mb-5" aria-label="Secciones">
            {seccionesDe([...SECCIONES, AUDITORIA], usuario.rol).map((s) => {
              const c = contSecciones[s.id]
              return (
                <button
                  key={s.id}
                  onClick={() => onNav(s.id)}
                  className={`min-w-0 truncate h-10 px-2 rounded-control text-xs font-bold border ${s.id === ruta.seccion ? 'bg-dorado text-sobre-oro border-dorado' : 'border-borde-fuerte text-crema'}`}
                >
                  {s.titulo}
                  {c.n ? ` · ${c.n}` : ''}
                </button>
              )
            })}
          </nav>
          <div className="max-w-[1400px] mx-auto">
            {pestanas.length > 1 && (
              <PestanasSeccion
                value={pestanaActual?.id ?? pestanas[0].id}
                onChange={(p) => onNav(ruta.seccion, p)}
                pestanas={pestanas.map((p) => {
                  const c = contPestanas[`${ruta.seccion}/${p.id}`] ?? {}
                  return { id: p.id, label: p.label, n: c.n, tone: c.tone }
                })}
              />
            )}
            {cargando ? (
              <div className="flex flex-col items-center justify-center py-24 text-center">
                <div className="animate-spin rounded-pastilla h-10 w-10 border-t-2 border-b-2 border-dorado mb-4" />
                <p className="text-seco">Cargando…</p>
              </div>
            ) : (
              children
            )}
          </div>
        </main>
      </div>

      {/* Los avisos van al elemento en pantalla completa si lo hay (la grilla del Flujo); si no, se verían recién al salir. */}
      {createPortal(
        <div className="fixed top-5 right-5 z-[60] space-y-2 w-[min(24rem,calc(100vw-2.5rem))]">
          {toasts.map((t) => (
            <Aviso
              key={t.id}
              tipo={({ ok: 'exito', error: 'error', info: 'info' } as Record<string, TipoAviso>)[t.tipo] ?? 'info'}
              onCerrar={() => cerrarToast(t.id)}
              className="fade-up shadow-lg"
            >
              {t.texto}
            </Aviso>
          ))}
        </div>,
        (document.fullscreenElement as HTMLElement | null) ?? document.body,
      )}
    </div>
  )
}

/** Cuándo se copió por última vez la hoja real (Facturas, Facturas_Aprobadas, Pagos) y qué filas quedaron afuera. */
function EstadoCopia({ espejo, hojaActiva }: { espejo: EstadoEspejo[]; hojaActiva: boolean }) {
  // Terminada la convivencia (0067) no hay copia que esperar: no se muestra una "copia vieja" en rojo.
  if (!hojaActiva) return <p className="text-[0.6875rem] pt-1">La app trabaja sola: la hoja del sistema anterior ya no se copia.</p>
  const pestanas = espejo.filter((e) => e.hoja !== 'Catalogos')
  if (pestanas.length === 0) return <p className="text-[0.6875rem] pt-1">Sin copia de la hoja real todavía.</p>
  const ultima = Math.max(...pestanas.map((e) => new Date(e.ultimaEn).getTime()))
  const minutos = Math.max(0, Math.round((Date.now() - ultima) / 60000))
  const omitidas = pestanas.flatMap((e) => e.detalle.map((d) => `${e.hoja}${d.fila ? ' fila ' + d.fila : ''}: ${d.motivo}`))
  return (
    <div className="text-[0.6875rem] pt-1 space-y-0.5">
      <p className="flex items-center gap-1.5">
        <span className={`inline-block w-1.5 h-1.5 rounded-pastilla ${minutos <= 25 ? 'bg-ok' : 'bg-error'}`} />
        <span className={minutos <= 25 ? 'text-ok' : 'text-aviso'}>
          Copia de la hoja real: {minutos < 1 ? 'recién' : minutos < 120 ? `hace ${minutos} min` : `hace ${Math.round(minutos / 60)} h`}
        </span>
      </p>
      {omitidas.length > 0 && (
        <p className="cursor-help underline decoration-dotted" title={omitidas.slice(0, 30).join('\n')}>
          {omitidas.length} fila(s) de la hoja sin copiar
        </p>
      )}
    </div>
  )
}

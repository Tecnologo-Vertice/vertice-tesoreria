import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { USUARIOS } from '../data/demo'
import { supabase } from '../lib/supabase'
import { puede, type Accion } from '../lib/permisos'
import type { Rol } from '../types'
import { BotonLetra, BotonTema, Btn, Desplegable, Modal } from './ui'

export const ROLES: Record<Rol, string> = {
  TESORERIA: 'Tesorería',
  ADMINISTRACION: 'Administración',
  APROBADOR: 'Aprobador',
  DIRECCION: 'Dirección',
  CONTROLLER: 'Controller',
  ADMIN: 'Administrador',
  RESPONSABLE_UNIDAD: 'Responsable de unidad',
}

/** Lo que cada permiso significa, en palabras del equipo (Mi cuenta). */
const PERMISOS_TEXTO: [Accion, string][] = [
  ['APROBAR', 'Aprobar y corregir facturas'],
  ['PAGAR', 'Cargar pagos'],
  ['ANULAR_PAGO', 'Anular pagos'],
  ['CONTABILIZAR', 'Contabilizar pagos'],
  ['CAMBIAR_FECHAS', 'Cambiar fechas de pago y vencimientos'],
  ['EDITAR_FLUJO', 'Editar el Flujo de caja'],
  ['CARGAR_SALDOS', 'Cargar saldos de las cuentas'],
  ['CONFIRMAR_CUIT', 'Confirmar el CUIT de un proveedor'],
  ['APROBAR_DIA_FLUJO', 'Aprobar los egresos del día'],
]

function iniciales(nombre: string) {
  const p = nombre.trim().split(/\s+/)
  return ((p[0]?.[0] ?? '') + (p.length > 1 ? (p[p.length - 1][0] ?? '') : '')).toUpperCase() || '?'
}

/** Empresa con la que se trabaja, como en Xubio: "Todas" o una sola de las que ve la persona. Filtra todo el sistema y se recuerda. */
export function SelectorEmpresa() {
  const { catalogos, empresaActiva, setEmpresaActiva } = useStore()
  if (catalogos.empresas.length < 2) return null
  return (
    <Desplegable
      compacto
      value={empresaActiva}
      onChange={setEmpresaActiva}
      title="Empresa"
      opciones={[{ value: '', label: 'Todas las empresas' }, ...[...catalogos.empresas].sort((a, b) => a.corto.localeCompare(b.corto)).map((e) => ({ value: e.id, label: e.nombre }))]}
    />
  )
}

/** Círculo con las iniciales de la persona. */
export function Avatar({ nombre, tam = 'h-10 w-10 text-[0.8125rem]' }: { nombre: string; tam?: string }) {
  return (
    <span aria-hidden="true" className={`inline-flex shrink-0 items-center justify-center rounded-pastilla bg-dorado text-sobre-oro font-bold ${tam}`}>
      {iniciales(nombre)}
    </span>
  )
}

/**
 * Área de usuario: el botón con las iniciales abre un menú con quién sos, la apariencia (modo y tamaño de letra),
 * "Mi cuenta" y cerrar sesión. En la demo, además, deja entrar como otra persona y reiniciar los datos.
 */
export function MenuUsuario() {
  const { modo, usuario, setUsuario, reiniciar } = useStore()
  const [abierto, setAbierto] = useState(false)
  const [cuenta, setCuenta] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!abierto) return
    const fuera = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setAbierto(false)
    }
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAbierto(false)
    }
    document.addEventListener('mousedown', fuera)
    document.addEventListener('keydown', tecla)
    return () => {
      document.removeEventListener('mousedown', fuera)
      document.removeEventListener('keydown', tecla)
    }
  }, [abierto])

  const item = 'w-full min-h-10 px-3 rounded-control text-left text-sm font-semibold text-crema hover:bg-suave flex items-center gap-2.5'

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setAbierto((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-label={`Menú de ${usuario.nombre}`}
        className="h-12 pl-1.5 pr-3 inline-flex items-center gap-2.5 rounded-pastilla bg-pino shadow-tarjeta hover:bg-suave transition-colors"
      >
        <Avatar nombre={usuario.nombre} tam="h-9 w-9 text-[0.75rem]" />
        <span className="hidden sm:block text-left leading-tight">
          <span className="block text-[0.8125rem] font-bold text-crema">{usuario.nombre}</span>
          <span className="block text-[0.6875rem] text-seco">{ROLES[usuario.rol]}</span>
        </span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-seco">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {abierto && (
        <div role="menu" className="absolute right-0 top-[calc(100%+0.5rem)] z-[70] w-80 rounded-tarjeta border border-borde bg-pino shadow-flotante p-2 menu-flotante">
          <div className="flex items-center gap-3 px-3 py-3">
            <Avatar nombre={usuario.nombre} tam="h-11 w-11 text-sm" />
            <div className="min-w-0">
              <p className="font-bold text-crema truncate">{usuario.nombre}</p>
              <p className="text-xs text-seco truncate">{usuario.email}</p>
            </div>
          </div>

          <div className="mx-1 my-1 rounded-control bg-suave/70 p-3 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[0.8125rem] font-semibold text-crema">Modo claro u oscuro</span>
              <BotonTema />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[0.8125rem] font-semibold text-crema">Tamaño de letra</span>
              <BotonLetra />
            </div>
          </div>

          {modo === 'demo' && (
            <div className="px-1 py-1">
              <p className="px-2 pt-2 pb-1 text-[0.6875rem] font-bold uppercase tracking-[0.08em] text-seco">Demo: entrar como</p>
              <div className="flex flex-wrap gap-1.5 px-2 pb-2">
                {USUARIOS.map((u) => (
                  <button
                    key={u.nombre}
                    onClick={() => setUsuario(u)}
                    aria-pressed={u.nombre === usuario.nombre}
                    title={ROLES[u.rol]}
                    className={`h-8 px-3 rounded-pastilla text-[0.75rem] font-bold ${u.nombre === usuario.nombre ? 'bg-dorado text-sobre-oro' : 'bg-suave text-crema hover:bg-borde'}`}
                  >
                    {u.nombre}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="border-t border-borde/70 mt-1 pt-1">
            <button role="menuitem" className={item} onClick={() => { setCuenta(true); setAbierto(false) }}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-seco">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
              </svg>
              Mi cuenta
            </button>
            {modo === 'demo' ? (
              <button role="menuitem" className={item} onClick={() => { setAbierto(false); void reiniciar() }} title="Vuelve los datos ficticios al inicio">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-seco">
                  <path d="M3 12a9 9 0 1 0 3-6.7" />
                  <path d="M3 4v5h5" />
                </svg>
                Reiniciar los datos de la demo
              </button>
            ) : (
              <button role="menuitem" className={`${item} !text-error`} onClick={() => supabase?.auth.signOut()}>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <path d="M16 17l5-5-5-5M21 12H9" />
                </svg>
                Cerrar sesión
              </button>
            )}
          </div>
        </div>
      )}

      {cuenta && <MiCuenta onClose={() => setCuenta(false)} />}
    </div>
  )
}

/** Mi cuenta: quién soy en el sistema, qué puedo hacer y qué empresas veo. Los datos los administra Tecnología. */
function MiCuenta({ onClose }: { onClose: () => void }) {
  const { modo, usuario, catalogos } = useStore()
  const aCargo = usuario.empresasACargo?.length ? catalogos.empresas.filter((e) => usuario.empresasACargo!.includes(e.id)) : []
  return (
    <Modal titulo="Mi cuenta" onClose={onClose} ancho="max-w-xl">
      <div className="space-y-5">
        <div className="flex items-center gap-4">
          <Avatar nombre={usuario.nombre} tam="h-16 w-16 text-xl" />
          <div className="min-w-0">
            <p className="text-lg font-bold text-crema truncate">{usuario.nombre}</p>
            <p className="text-sm text-seco truncate">{usuario.email}</p>
            <p className="text-sm text-seco">{ROLES[usuario.rol]}</p>
          </div>
        </div>

        <div className="rounded-control bg-suave/70 p-4">
          <p className="text-[0.8125rem] font-bold text-crema mb-2">Qué puedo hacer</p>
          <ul className="grid sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[0.8125rem]">
            {PERMISOS_TEXTO.map(([a, texto]) => {
              const si = puede(usuario.rol, a)
              return (
                <li key={a} className={`flex items-center gap-2 ${si ? 'text-crema' : 'text-seco/70'}`}>
                  <span className={`inline-flex h-4 w-4 items-center justify-center rounded-pastilla text-[0.625rem] font-bold ${si ? 'bg-ok/20 text-ok' : 'bg-borde/60 text-seco'}`}>{si ? '✓' : '–'}</span>
                  {texto}
                </li>
              )
            })}
          </ul>
        </div>

        <div className="rounded-control bg-suave/70 p-4">
          <p className="text-[0.8125rem] font-bold text-crema mb-2">Empresas que veo</p>
          <div className="flex flex-wrap gap-1.5">
            {catalogos.empresas.map((e) => (
              <span key={e.id} className="h-7 px-3 inline-flex items-center rounded-pastilla bg-pino text-[0.75rem] font-semibold text-crema">
                {e.corto}
              </span>
            ))}
          </div>
          {aCargo.length > 0 && <p className="text-xs text-seco mt-2">A mi cargo (aparecen primero): {aCargo.map((e) => e.corto).join(', ')}.</p>}
        </div>

        <p className="text-xs text-seco">El nombre, el rol y las empresas los cambia Tecnología. Si algo está mal, avisale a Brian.</p>

        <div className="flex justify-end gap-2">
          {modo !== 'demo' && (
            <Btn variant="peligro" onClick={() => supabase?.auth.signOut()}>
              Cerrar sesión
            </Btn>
          )}
          <Btn variant="secundario" onClick={onClose}>
            Cerrar
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

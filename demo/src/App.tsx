import { useEffect, useMemo, useRef, useState } from 'react'
import { StoreProvider, useStore } from './store'
import { Layout } from './components/Layout'
import { Vencimientos } from './screens/Vencimientos'
import { Aprobacion } from './screens/Aprobacion'
import { Pagos, type TabPagos } from './screens/Pagos'
import { Contabilizacion, type TabContabilizacion } from './screens/Contabilizacion'
import { TodosPagos } from './screens/TodosPagos'
import { Flujo } from './screens/Flujo'
import { FlujoDiario } from './screens/FlujoDiario'
import { Proyecciones } from './screens/Proyecciones'
import { GastosMes } from './screens/GastosMes'
import { Bancos, type TabBancos } from './screens/Bancos'
import { armarHash, leerRuta, pestanaPorDefecto, rutaPermitida, type Ruta, type Seccion } from './lib/navegacion'
import { Cheques } from './screens/Cheques'
import { Robot } from './screens/Robot'
import { Auditoria } from './screens/Auditoria'
import { Ralpharma } from './screens/Ralpharma'
import { FuenteDemo } from './data/fuenteDemo'
import { FuenteSupabase, usuarioActual } from './data/fuenteSupabase'
import { supabase } from './lib/supabase'
import { USUARIOS } from './data/demo'
import type { Fuente } from './data/fuente'
import type { Usuario } from './types'
import { Aviso, Btn } from './components/ui'
import { MenuUsuario } from './components/Usuario'

// Pestaña de la barra de sección -> pestaña que recibe cada pantalla.
const TAB_PAGOS: Record<string, TabPagos> = {
  'para-pagar': 'PARA_PAGAR',
  pagadas: 'PAGADAS',
  'notas-credito': 'NOTAS_CREDITO',
  'sin-factura': 'SIN_FACTURA',
  'falta-comprobante': 'FALTA_COMPROBANTE',
}
const TAB_CONTAB: Record<string, TabContabilizacion> = { 'para-contabilizar': 'PENDIENTES', 'numero-op': 'SIN_NUMERO', contabilizados: 'HECHOS' }
const TAB_BANCOS: Record<string, TabBancos> = { movimientos: 'MOVIMIENTOS', faltantes: 'FALTANTES', conciliacion: 'CONCILIACION', xubio: 'XUBIO' }

/** Una sola pantalla por ruta. Las pestañas de una misma pantalla devuelven el mismo componente en el mismo lugar: no se vuelve a montar al cambiar de pestaña. */
function Pantalla({ ruta }: { ruta: Ruta }) {
  const { seccion, pestana } = ruta
  if (seccion === 'facturas') {
    if (pestana === 'pendientes') return <Aprobacion />
    if (pestana === 'vencimientos') return <Vencimientos />
    return <Pagos tab={TAB_PAGOS[pestana] ?? 'PARA_PAGAR'} />
  }
  if (seccion === 'pagos') {
    if (pestana === 'ralpharma') return <Ralpharma />
    if (pestana === 'todos') return <TodosPagos />
    return <Contabilizacion tab={TAB_CONTAB[pestana] ?? 'PENDIENTES'} />
  }
  if (seccion === 'cheques') return pestana === 'robot' ? <Robot /> : <Cheques />
  if (seccion === 'bancos') return <Bancos tab={TAB_BANCOS[pestana] ?? 'MOVIMIENTOS'} />
  if (seccion === 'flujo') return pestana === 'detalle' ? <Flujo /> : pestana === 'gastos-mes' ? <GastosMes /> : pestana === 'proyecciones' ? <Proyecciones /> : <FlujoDiario />
  return <Auditoria />
}

const mismaRuta = (a: Ruta, b: Ruta) => a.seccion === b.seccion && a.pestana === b.pestana

export default function App() {
  const [ruta, setRuta] = useState<Ruta>(() => leerRuta(location.hash))
  // Última pestaña que se miró en cada sección: al volver a la sección se vuelve a esa.
  const ultimas = useRef<Partial<Record<Seccion, string>>>({})

  useEffect(() => {
    ultimas.current[ruta.seccion] = ruta.pestana
    // Un hash viejo (#aprobacion) o incompleto (#facturas) se deja escrito como #seccion/pestana.
    const canonico = '#' + armarHash(ruta)
    if (location.hash !== canonico) history.replaceState(null, '', canonico)
  }, [ruta])

  useEffect(() => {
    const onHash = () => setRuta((prev) => {
      const nueva = leerRuta(location.hash)
      return mismaRuta(prev, nueva) ? prev : nueva
    })
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const nav = (seccion: Seccion, pestana?: string) => {
    const nueva: Ruta = { seccion, pestana: pestana ?? ultimas.current[seccion] ?? pestanaPorDefecto(seccion) }
    setRuta(nueva)
    location.hash = armarHash(nueva)
  }

  const fuente = useMemo<Fuente>(() => (supabase ? new FuenteSupabase(supabase) : new FuenteDemo()), [])

  return (
    <Sesion fuente={fuente}>
      {(usuario) => (
        <StoreProvider fuente={fuente} usuarioInicial={usuario}>
          <Marco ruta={ruta} onNav={nav} />
        </StoreProvider>
      )}
    </Sesion>
  )
}

/** Dentro del store: si el rol no ve la pestaña pedida (el robot, por ejemplo), cae en la primera que sí ve. */
function Marco({ ruta, onNav }: { ruta: Ruta; onNav: (s: Seccion, p?: string) => void }) {
  const { usuario } = useStore()
  const efectiva = rutaPermitida(ruta, usuario.rol)
  // Al responsable de unidad, si escribe otra ruta a mano, se lo devuelve al Flujo (también en la barra de direcciones).
  const fueraDeAlcance = usuario.rol === 'RESPONSABLE_UNIDAD' && !mismaRuta(efectiva, ruta)
  useEffect(() => {
    if (fueraDeAlcance) onNav(efectiva.seccion, efectiva.pestana)
  })
  // Responsable de unidad sin unidades asignadas (alta a medias): el mensaje y nada más.
  if (usuario.rol === 'RESPONSABLE_UNIDAD' && !usuario.unidades?.length)
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 bg-botella">
        <Aviso tipo="advertencia">Todavía no tenés unidades asignadas: avisale a Tecnología.</Aviso>
        <MenuUsuario />
      </div>
    )
  return (
    <Layout ruta={efectiva} onNav={onNav}>
      <Pantalla ruta={efectiva} />
    </Layout>
  )
}

/** En demo no hay login. Conectado: Google por Supabase Auth y la tabla usuarios decide el rol. */
function Sesion({ fuente, children }: { fuente: Fuente; children: (u: Usuario) => React.ReactNode }) {
  const [estado, setEstado] = useState<'cargando' | 'sin-sesion' | 'sin-acceso' | 'ok'>(fuente.modo === 'demo' ? 'ok' : 'cargando')
  const [usuario, setUsuario] = useState<Usuario>(USUARIOS[0])
  const [email, setEmail] = useState('')

  useEffect(() => {
    if (!supabase) return
    const resolver = async () => {
      const { data } = await supabase!.auth.getSession()
      if (!data.session) return setEstado('sin-sesion')
      setEmail(data.session.user.email ?? '')
      const u = await usuarioActual(supabase!)
      if (!u) return setEstado('sin-acceso')
      setUsuario(u)
      setEstado('ok')
    }
    void resolver()
    const { data: sub } = supabase.auth.onAuthStateChange(() => void resolver())
    return () => sub.subscription.unsubscribe()
  }, [])

  if (estado === 'ok') return <>{children(usuario)}</>

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-pino border border-borde rounded-tarjeta p-8 text-center space-y-4 fade-up">
        <h1 className="font-serif text-4xl">Vértice BI+</h1>
        <p className="text-[0.625rem] tracking-[0.25em] uppercase text-acento">VBI+ · Tesorería y administración</p>
        {estado === 'cargando' && <p className="text-seco text-sm">Verificando sesión…</p>}
        {estado === 'sin-sesion' && (
          <>
            <p className="text-sm text-seco">Entrá con tu cuenta de Google de la empresa.</p>
            <Btn className="w-full justify-center" onClick={() => supabase!.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin } })}>
              Entrar con Google
            </Btn>
          </>
        )}
        {estado === 'sin-acceso' && (
          <>
            <Aviso tipo="error">La cuenta {email} no está habilitada en el sistema.</Aviso>
            <p className="text-xs text-seco">Pedile al administrador que la agregue a la tabla de usuarios con su rol.</p>
            <Btn variant="secundario" onClick={() => supabase!.auth.signOut()}>
              Salir
            </Btn>
          </>
        )}
      </div>
    </div>
  )
}

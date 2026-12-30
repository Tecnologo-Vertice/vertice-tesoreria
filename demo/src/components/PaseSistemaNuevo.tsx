import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { Aviso, Badge, Btn, Modal, inputCls } from './ui'
import { fechaHora } from '../lib/format'
import type { EstadoConvivencia } from '../types'

const FRASE = 'TERMINAR'

/**
 * "Pase al sistema nuevo" (0067), solo para ADMIN. Muestra si la hoja del Apps Script sigue conviviendo con la app y deja terminar la
 * convivencia: desde ahí la app rechaza la copia de la hoja y lo que venía de la hoja se anula, vincula y corrige como cualquier otro.
 * No cambia ningún dato ni el Flujo. Se puede volver atrás.
 */
export function PaseSistemaNuevo() {
  const { usuario, hojaActiva, estadoConvivencia, terminarConvivencia, reanudarConvivencia } = useStore()
  const [estado, setEstado] = useState<EstadoConvivencia | null>(null)
  const [abierto, setAbierto] = useState<'terminar' | 'reanudar' | null>(null)
  const [frase, setFrase] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [aviso, setAviso] = useState('')

  useEffect(() => {
    let vivo = true
    estadoConvivencia().then((e) => vivo && e && setEstado(e))
    return () => {
      vivo = false
    }
    // Se vuelve a pedir cuando cambia el interruptor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hojaActiva])

  if (usuario.rol !== 'ADMIN') return null
  const activa = estado?.hojaActiva ?? hojaActiva

  const cerrar = () => {
    setAbierto(null)
    setFrase('')
  }
  const confirmar = async () => {
    setEnviando(true)
    const r = abierto === 'terminar' ? await terminarConvivencia() : await reanudarConvivencia()
    setEnviando(false)
    if (!r) return
    setEstado(r)
    setAviso(abierto === 'terminar' && r.opRepetidas ? `Ojo: ${r.opRepetidas} pago(s) de la hoja repiten una OP que ya tiene otro pago del sistema; al tocarlos van a pedir resolver la repetida.` : '')
    cerrar()
  }

  return (
    <section className="rounded-tarjeta border border-borde bg-pino p-5 space-y-3" aria-label="Pase al sistema nuevo">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-serif text-xl text-crema">Pase al sistema nuevo</h3>
        {activa ? <Badge tone="naranja">Conviviendo con la hoja</Badge> : <Badge tone="verde">La app tiene el control</Badge>}
      </div>
      {activa ? (
        <p className="text-sm text-seco">
          Hoy el sistema anterior (el Apps Script) sigue pasando datos a esta app, y lo que viene de ahí se anula, se vincula y se corrige allá. Cuando ya no se use el sistema anterior,
          terminá este período en paralelo: la app va a dejar de recibir lo del sistema anterior y todo lo que venía de ahí se va a trabajar acá, como lo demás.
          <strong> No cambia ningún dato ni el Flujo.</strong> Se puede volver atrás.
        </p>
      ) : (
        <p className="text-sm text-seco">
          La convivencia terminó{estado?.terminadaEn ? ` el ${fechaHora(estado.terminadaEn)}` : ''}
          {estado?.terminadaPor ? ` (${estado.terminadaPor})` : ''}. La app ya no recibe datos del sistema anterior y lo que venía de ahí se trabaja acá como cualquier otro registro.
        </p>
      )}
      {estado && (
        <p className="text-xs text-seco">
          Que vienen del sistema anterior: {estado.facturasHoja} factura(s) y {estado.pagosHoja} pago(s) sin anular ({estado.pagosHojaCargados} en Cargado). Cada uno pasa al sistema nuevo cuando alguien lo toca.
        </p>
      )}
      {aviso && <Aviso tipo="advertencia">{aviso}</Aviso>}
      <div>
        {activa ? (
          <Btn variant="peligro" onClick={() => setAbierto('terminar')}>
            Terminar la convivencia con la hoja
          </Btn>
        ) : (
          <Btn variant="secundario" onClick={() => setAbierto('reanudar')}>
            Reanudar la convivencia (volver atrás)
          </Btn>
        )}
      </div>

      {abierto === 'terminar' && (
        <Modal titulo="Terminar la convivencia con la hoja" onClose={cerrar} ancho="max-w-xl">
          <div className="space-y-4">
            <Aviso tipo="advertencia">
              Antes de seguir, el envío de datos desde el Apps Script tiene que estar apagado. Si queda prendido, la app le va a contestar que ya no acepta nada de ahí (y no pisa ningún dato).
            </Aviso>
            <p className="text-sm">Para confirmar escribí <strong>{FRASE}</strong>:</p>
            <input className={inputCls} value={frase} onChange={(e) => setFrase(e.target.value)} aria-label="Escribí TERMINAR para confirmar" autoFocus />
            <div className="flex justify-end gap-2">
              <Btn variant="secundario" onClick={cerrar}>
                Cancelar
              </Btn>
              <Btn variant="peligro" disabled={frase.trim().toUpperCase() !== FRASE} cargando={enviando} onClick={confirmar}>
                Terminar la convivencia
              </Btn>
            </div>
          </div>
        </Modal>
      )}
      {abierto === 'reanudar' && (
        <Modal titulo="Reanudar la convivencia con la hoja" onClose={cerrar} ancho="max-w-xl">
          <div className="space-y-4">
            <p className="text-sm">La app vuelve a recibir datos del sistema anterior (el Apps Script) y lo que viene de ahí vuelve a trabajarse allá. Lo que ya pasó al sistema nuevo queda como está.</p>
            <div className="flex justify-end gap-2">
              <Btn variant="secundario" onClick={cerrar}>
                Cancelar
              </Btn>
              <Btn cargando={enviando} onClick={confirmar}>
                Reanudar
              </Btn>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}

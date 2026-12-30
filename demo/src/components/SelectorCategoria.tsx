import { CATEGORIAS } from '../data/demo'
import type { CategoriaVertice } from '../types'
import { Desplegable } from './ui'

/** La Categoría Vértice de una factura, para cambiarla desde la tarjeta: guarda al elegir (0074). */
export function SelectorCategoria({ valor, onChange }: { valor: CategoriaVertice; onChange: (v: CategoriaVertice) => void }) {
  return (
    // Los clics (también los del menú, que React hace subir por acá) no llegan a la tarjeta.
    <div className="inline-flex items-center gap-2" onClick={(ev) => ev.stopPropagation()}>
      <span className="text-xs text-seco">Categoría:</span>
      <Desplegable
        compacto
        title="Categoría Vértice"
        value={valor || 'PROVEEDOR'}
        onChange={(v) => {
          if (v !== valor) onChange(v as CategoriaVertice)
        }}
        opciones={Object.entries(CATEGORIAS).map(([value, label]) => ({ value, label }))}
      />
    </div>
  )
}

import { useMemo } from 'react'
import { useStore } from '../store'
import { Badge, Empty } from '../components/ui'
import { useFiltro } from '../components/Filtros'
import { fecha, fechaHora, money, moneyShort } from '../lib/format'
import type { EstadoPago, Pago } from '../types'

const ESTADO: Record<EstadoPago, { label: string; tone: 'neutro' | 'dorado' | 'rojo' | 'verde' | 'azul' | 'naranja' }> = {
  CARGADO: { label: 'Para contabilizar', tone: 'naranja' },
  REVISADO: { label: 'Revisado en seco', tone: 'dorado' },
  CONTABILIZADO: { label: 'Contabilizado', tone: 'verde' },
  CONCILIADO: { label: 'Conciliado', tone: 'verde' },
  PENDIENTE_RALPHARMA: { label: 'Pend. Ralpharma', tone: 'naranja' },
  ANULADO: { label: 'Anulado', tone: 'rojo' },
}

/** Todos los pagos, del más reciente al más viejo, en solo lectura (Todos los pagos del Apps Script). */
export function TodosPagos() {
  const { pagos, empresa, proveedor } = useStore()
  const lista = useMemo(() => [...pagos].sort((a, b) => b.cargadoEn.localeCompare(a.cargadoEn)), [pagos])
  const filtro = useFiltro(lista, {
    clave: 'pagos-todos',
    texto: (p) =>
      [proveedor(p.proveedorId)?.nombre, proveedor(p.proveedorId)?.cuit, p.proveedorDestino, p.descripcion, p.observaciones, p.numeroCheque, p.cuentaOrigen, p.bancoOrigen,
        p.cuentaContable, p.medio, empresa(p.empresaId).nombre, p.importe.toFixed(2), p.numeroOp, p.xubioId].join(' '),
    empresa: (p) => p.empresaId,
    proveedor: (p) => proveedor(p.proveedorId)?.nombre ?? p.proveedorDestino ?? '',
    cuenta: (p) => p.cuentaContable,
    alta: (p) => p.cargadoEn,
    vencimiento: (p) => p.fecha,
    etiquetaFecha: 'Fecha del pago',
    importe: (p) => p.importe,
  })
  const total = lista.filter((p) => p.estado !== 'ANULADO').reduce((a, p) => a + p.importe, 0)

  return (
    <div className="space-y-6">
      <div>
        <h2 className="titulo-pagina">Todos los pagos</h2>
        <p className="text-sm text-seco">Todos los pagos cargados, en cualquier estado. Solo consulta: para contabilizar o corregir uno, usá la pestaña que le corresponde.</p>
      </div>
      {lista.length > 0 && filtro.barra}
      <p className="text-xs text-seco">
        {lista.length} pago(s) · {moneyShort(total)} sin contar anulados
      </p>
      {lista.length === 0 && <Empty texto="Todavía no hay pagos." />}
      {lista.length > 0 && filtro.visibles.length === 0 && <Empty texto="Nada coincide con la búsqueda o los filtros." />}
      <div className="space-y-2">
        {filtro.visibles.map((p) => (
          <FilaPago key={p.id} p={p} nueva={filtro.esNueva(p)} />
        ))}
      </div>
    </div>
  )
}

function FilaPago({ p, nueva }: { p: Pago; nueva: boolean }) {
  const { empresa, proveedor, facturas } = useStore()
  const est = ESTADO[p.estado] ?? { label: p.estado, tone: 'neutro' as const }
  const prov = proveedor(p.proveedorId)
  const nFacturas = facturas.filter((f) => p.facturaIds.includes(f.id)).length
  return (
    <div className={`flex items-center gap-4 px-4 py-3 rounded-xl border border-borde bg-pino ${p.estado === 'ANULADO' ? 'opacity-60' : ''}`}>
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2 mb-0.5">
          {nueva && <Badge tone="azul">Nuevo</Badge>}
          <Badge tone="dorado">{empresa(p.empresaId).corto}</Badge>
          <Badge tone={est.tone}>{est.label}</Badge>
          <Badge>{p.medio}</Badge>
          <Badge tone={nFacturas ? 'azul' : 'naranja'}>{nFacturas ? `${nFacturas} factura(s)` : 'Sin factura'}</Badge>
          {p.xubioId && p.xubioId !== 'RALPHARMA' && <Badge tone="verde">Xubio {p.xubioId}</Badge>}
          {p.xubioId === 'RALPHARMA' && <Badge tone="verde">En Ralpharma</Badge>}
          {p.numeroOp && <Badge tone="azul">N° {p.numeroOp}</Badge>}
        </div>
        <p className="font-semibold truncate">{prov?.nombre ?? p.proveedorDestino ?? p.descripcion}</p>
        <p className="text-xs text-seco">
          {fecha(p.fecha)}
          {p.cuentaOrigen ? ` · desde ${p.cuentaOrigen}` : ''}
          {p.numeroCheque ? ` · cheque ${p.numeroCheque}` : ''} · cargado por {p.cargadoPor} el {fechaHora(p.cargadoEn)}
        </p>
      </div>
      <p className="font-serif text-xl">{money(p.importe)}</p>
    </div>
  )
}

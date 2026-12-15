// Faltantes para contabilizar (tarjeta del panel de Conciliación del Apps Script, cbxFaltantes): por cuenta y día,
// qué parte del extracto ya está resuelta y qué falta contabilizar.
//   A · impuestos (déb/créd, SIRCREB, sellos) → asiento del día
//   B · rendimientos de FCI del día (salen de la conciliación)
//   C · gastos bancarios + IVA → comprobante "Extracto Bancario" (uno por banco y día)
//   D · alertas: cobros y pagos del extracto que no se cruzaron con nada
// Lo demás (pagos, cobros, cheques, movimientos entre cuentas propias, lo ya contabilizado) va en "Ya resuelto".
import { useState } from 'react'
import { useStore } from '../store'
import type { CuentaBancaria, DocumentoBancario, MovimientoBancario } from '../types'
import { Badge, Btn, Card, Desplegable, Empty, Kpi } from '../components/ui'
import { fecha, money } from '../lib/format'
import { CATEGORIAS_MOV } from '../lib/tesoreria'

const HECHO: MovimientoBancario['estado'][] = ['CONTABILIZADO', 'CARGADO_A_MANO']
const COMPONENTE: Record<NonNullable<MovimientoBancario['componente']>, string> = {
  NETO: 'Neto',
  IVA: 'IVA',
  PERCEPCION_IVA: 'Perc. IVA',
  PERCEPCION_IIBB: 'Perc. IIBB',
}
const r2 = (n: number) => Math.round(n * 100) / 100
const suma = (ms: MovimientoBancario[]) => r2(ms.reduce((a, m) => a + m.importe, 0))

export interface Faltantes {
  impuestos: MovimientoBancario[]
  gastos: MovimientoBancario[]
  alertas: MovimientoBancario[]
  resueltos: { m: MovimientoBancario; par: string }[]
  /** Ya en un asiento o comprobante generado que todavía no subió a Xubio. */
  enDocumento: MovimientoBancario[]
  asiento?: DocumentoBancario
  comprobante?: DocumentoBancario
  total: number
}

/** Reparte los movimientos de una cuenta en un día como cbxFaltantes. Exportada para las pruebas. */
export function armarFaltantes(movs: MovimientoBancario[], docs: DocumentoBancario[], nombreCuenta: (id: string) => string): Faltantes {
  const asiento = docs.find((d) => d.tipo === 'ASIENTO' && !d.complemento)
  const comprobante = docs.find((d) => d.tipo === 'COMPROBANTE')
  const f: Faltantes = { impuestos: [], gastos: [], alertas: [], resueltos: [], enDocumento: [], asiento, comprobante, total: suma(movs) }
  for (const m of movs) {
    const hecho = HECHO.includes(m.estado)
    if (m.destinoXubio === 'ASIENTO' && !hecho) {
      // Con el asiento del día generado y todavía sin subir, ya está en camino; si ya subió, lo nuevo va al complementario.
      if (asiento && asiento.estadoXubio !== 'SUBIDA') f.enDocumento.push(m)
      else f.impuestos.push(m)
      continue
    }
    if (m.destinoXubio === 'COMPROBANTE' && !hecho) {
      if (m.facturaId && docs.find((d) => d.id === m.facturaId)?.estadoXubio !== 'SUBIDA') f.enDocumento.push(m)
      else if (m.facturaId) f.resueltos.push({ m, par: `En el comprobante ${comprobante?.numero ?? ''} (en Xubio)` })
      else f.gastos.push(m)
      continue
    }
    if (m.estado === 'A_REVISAR' || (m.categoria === 'SIN_CLASIFICAR' && m.estado !== 'INFORMATIVO' && !hecho)) {
      f.alertas.push(m)
      continue
    }
    f.resueltos.push({ m, par: parDe(m, nombreCuenta) })
  }
  f.gastos.sort((a, b) => (a.componente ?? '').localeCompare(b.componente ?? ''))
  return f
}

function parDe(m: MovimientoBancario, nombreCuenta: (id: string) => string): string {
  if (m.chequeId || m.categoria === 'CHEQUE_PAGADO') return `Cheque${m.numeroCheque ? ` ${m.numeroCheque}` : ''} (circuito de cheques)`
  if (m.pagoId) return `Pago${m.contraparte ? ` a ${m.contraparte}` : ''}`
  if (m.cobroId) return `Cobranza${m.contraparte ? ` de ${m.contraparte}` : ''}`
  if (m.contraparteCuentaId) return `Entre cuentas propias · ${nombreCuenta(m.contraparteCuentaId)}`
  if (m.asientoId || (m.destinoXubio === 'ASIENTO' && HECHO.includes(m.estado))) return 'En el asiento del día (en Xubio)'
  if (m.estado === 'CARGADO_A_MANO') return 'Cargado a mano en Xubio'
  if (m.categoria === 'SIN_CLASIFICAR' && m.estado === 'INFORMATIVO') return 'Otro movimiento'
  if (m.estado === 'INFORMATIVO' || m.categoria === 'INFORMATIVO') return 'Informativo'
  return CATEGORIAS_MOV[m.categoria] ?? m.categoria
}

export function FaltantesTab({ cuentas, dia, puede }: { cuentas: CuentaBancaria[]; dia: string; puede: boolean }) {
  const { tesoreria, empresa, generarAsientoBancario, generarComprobanteGastos } = useStore()
  const t = tesoreria!
  const nombreCuenta = (id: string) => t.cuentas.find((c) => c.id === id)?.nombre ?? id
  const [cuentaSel, setCuentaSel] = useState('')
  const [trabajando, setTrabajando] = useState<'' | 'ASIENTO' | 'COMPROBANTE'>('')

  // Cuentas con movimientos ese día o con rendimiento de un fondo propio; primero las que tienen algo pendiente.
  const datos = cuentas
    .map((c) => {
      const movs = t.movimientos.filter((m) => m.cuentaId === c.id && m.fecha === dia && m.estado !== 'IGNORADO')
      const docs = t.documentos.filter((d) => d.cuentaId === c.id && d.fecha === dia)
      const f = armarFaltantes(movs, docs, nombreCuenta)
      const fondos = t.conciliacion.filter((k) => k.fecha === dia && k.rendimiento && (k.cuentaId === c.id || t.cuentas.find((x) => x.id === k.cuentaId)?.cuentaMadreId === c.id))
      const pendientes = f.impuestos.length + f.gastos.length + f.alertas.length
      return { c, movs, f, fondos, pendientes }
    })
    .filter((x) => x.movs.length > 0 || x.fondos.length > 0)
    .sort((a, b) => Number(b.pendientes > 0) - Number(a.pendientes > 0) || a.c.orden - b.c.orden)

  if (datos.length === 0) return <Empty texto={`No hay movimientos importados del ${fecha(dia)} en estas cuentas. Subí los extractos primero (Movimientos bancarios).`} />

  const sel = datos.find((x) => x.c.id === cuentaSel) ?? datos[0]
  const { c, f, fondos } = sel
  const totalImpuestos = -suma(f.impuestos)
  const totalAlertas = suma(f.alertas)
  const resuelto = r2(f.resueltos.reduce((a, x) => a + x.m.importe, 0))
  const porSubir = r2(suma(f.enDocumento))
  const faltan = r2(f.total - resuelto - porSubir)
  // Si el extracto mezcla débitos y créditos el neto va con su signo; si es todo de un lado, se muestra el total en positivo.
  const mezcla = sel.movs.some((m) => m.importe > 0) && sel.movs.some((m) => m.importe < 0)
  const asientoSubido = f.asiento?.estadoXubio === 'SUBIDA'

  // Gastos: neto, IVA y percepciones, como la factura del banco.
  const comp = (k: NonNullable<MovimientoBancario['componente']>) => -suma(f.gastos.filter((m) => (m.componente ?? 'NETO') === k))
  const neto = comp('NETO')
  const iva = comp('IVA')
  const totalGastos = -suma(f.gastos)

  async function asiento() {
    setTrabajando('ASIENTO')
    try {
      await generarAsientoBancario(c.id, dia)
    } finally {
      setTrabajando('')
    }
  }
  async function comprobante() {
    setTrabajando('COMPROBANTE')
    try {
      await generarComprobanteGastos(c.id, dia)
    } finally {
      setTrabajando('')
    }
  }

  return (
    <div className="space-y-4" data-testid="faltantes">
      <Card className="p-5">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
          <div>
            <h3 className="font-serif text-2xl">Faltantes para contabilizar</h3>
            <p className="text-xs text-seco mt-1 max-w-2xl">
              Por cuenta y por día: el extracto contra lo que ya está resuelto. Impuestos y rendimientos de FCI van por el asiento del día; gastos bancarios e IVA, por el comprobante "Extracto Bancario" del
              banco. Los dos suben solos a Xubio desde Pendiente en Xubio.
            </p>
          </div>
          <Desplegable
            value={c.id}
            onChange={setCuentaSel}
            title="Cuenta"
            opciones={datos.map((x) => ({ value: x.c.id, label: `${x.c.nombre} · ${empresa(x.c.empresaId).corto}${x.pendientes ? ` · ${x.pendientes} pendiente(s)` : ' · al día'}` }))}
          />
        </div>
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Kpi label="Total del extracto" value={money(mezcla ? f.total : Math.abs(f.total))} sub={`${sel.movs.length} movimientos`} />
          <Kpi label="Resuelto" value={money(mezcla ? resuelto : Math.abs(resuelto))} sub={f.enDocumento.length > 0 ? `+ ${money(mezcla ? porSubir : Math.abs(porSubir))} por subir a Xubio` : 'ya está en Xubio'} />
          <Kpi label="Faltan" value={money(mezcla ? faltan : Math.abs(faltan))} tone={faltan !== 0 ? 'ambar' : 'verde'} sub={faltan !== 0 ? `${sel.pendientes} pendiente(s)` : 'Nada pendiente'} />
        </div>
        <p className="mt-4 text-sm">
          <b>{c.nombre}</b> · extracto del <b>{fecha(dia)}</b> · {sel.movs.length} movimientos · total <span className="tabular">{money(f.total)}</span> = ya resuelto{' '}
          <span className="tabular">{money(resuelto)}</span>
          {f.enDocumento.length > 0 && (
            <>
              {' '}+ generado, por subir a Xubio <span className="tabular">{money(porSubir)}</span>
            </>
          )}{' '}
          + faltantes <span className="tabular">{money(faltan)}</span>{' '}
          {sel.pendientes > 0 ? (
            <Badge tone="dorado">Faltan {sel.pendientes}</Badge>
          ) : f.enDocumento.length > 0 ? (
            <Badge>Por subir {f.enDocumento.length}</Badge>
          ) : (
            <Badge tone="verde">Todo contabilizado</Badge>
          )}
        </p>
        {f.enDocumento.length > 0 && (
          <p className="mt-2 text-xs text-amber-200">
            {f.enDocumento.length} movimiento(s) ya están en un asiento o comprobante generado que todavía no subió a Xubio ({money(-suma(f.enDocumento))}). Se sube solo; el estado está en Pendiente en Xubio.
          </p>
        )}
      </Card>

      <Card className="p-5">
        <p className="font-semibold">A · Impuestos → asiento del día</p>
        {f.asiento && (
          <p className={`mt-1 text-xs ${asientoSubido ? 'text-emerald-300' : 'text-amber-200'}`}>
            Asiento del {fecha(dia).slice(0, 5)} {asientoSubido ? 'contabilizado en Xubio' : 'generado: pendiente de subir a Xubio'}
            {f.asiento.total !== undefined && ` · ${money(f.asiento.total)}`}.
          </p>
        )}
        {f.impuestos.length === 0 ? (
          <p className="mt-1 text-xs text-seco">Sin impuestos pendientes.</p>
        ) : (
          <>
            <Lista filas={f.impuestos.map((m) => [m.descripcion, m.cuentaContable ?? 'Sin cuenta contable', money(-m.importe)])} cols={['Concepto', 'Cuenta', 'Importe']} />
            <div className="mt-2 flex items-center justify-end gap-3">
              <span className="text-sm">
                Total impuestos <b className="tabular">{money(totalImpuestos)}</b>
              </span>
              {puede && (
                <Btn onClick={() => void asiento()} disabled={trabajando !== ''}>
                  {trabajando === 'ASIENTO' ? 'Generando…' : asientoSubido ? 'Asiento complementario' : 'Contabilizar asiento'}
                </Btn>
              )}
            </div>
          </>
        )}
      </Card>

      {fondos.length > 0 && (
        <Card className="p-5">
          <p className="font-semibold">B · Rendimientos de FCI del día</p>
          <p className="text-xs text-seco mt-1">Tenencia de hoy menos la anterior, más rescates y menos suscripciones (sale de la conciliación).</p>
          <Lista filas={fondos.map((k) => [k.cuenta, `Saldo ${money(k.saldoExtracto ?? 0)} · anterior ${money(k.saldoAnterior ?? 0)}`, money(k.rendimiento!)])} cols={['Fondo', 'Cálculo', 'Rendimiento']} />
        </Card>
      )}

      <Card className="p-5">
        <p className="font-semibold">C · Gastos bancarios + IVA → comprobante "Extracto Bancario"</p>
        {f.comprobante && (
          <p className={`mt-1 text-xs ${f.comprobante.estadoXubio === 'SUBIDA' ? 'text-emerald-300' : 'text-amber-200'}`}>
            Comprobante {f.comprobante.numero} {f.comprobante.estadoXubio === 'SUBIDA' ? 'en Xubio' : 'generado: pendiente de subir a Xubio'}
            {f.comprobante.total !== undefined && ` · ${money(f.comprobante.total)}`}.
          </p>
        )}
        {f.gastos.length === 0 ? (
          <p className="mt-1 text-xs text-seco">Sin gastos pendientes.</p>
        ) : (
          <>
            <Lista filas={f.gastos.map((m) => [m.descripcion, COMPONENTE[m.componente ?? 'NETO'], money(-m.importe)])} cols={['Concepto', 'Componente', 'Importe']} />
            <div className="mt-2 flex flex-wrap items-center justify-end gap-3 text-sm">
              <span className="text-xs text-seco">
                Neto {money(neto)} · IVA {money(iva)}
                {neto ? ` (${Math.round((iva / neto) * 1000) / 10} %)` : ''}
              </span>
              <span>
                Total <b className="tabular">{money(totalGastos)}</b>
              </span>
              {puede && (
                <Btn onClick={() => void comprobante()} disabled={trabajando !== ''}>
                  {trabajando === 'COMPROBANTE' ? 'Generando…' : f.comprobante ? 'Rehacer comprobante' : 'Generar comprobante'}
                </Btn>
              )}
            </div>
          </>
        )}
      </Card>

      <Card className={`p-5 ${f.alertas.length ? 'border-amber-700/70' : ''}`}>
        <p className={`font-semibold ${f.alertas.length ? 'text-amber-200' : ''}`}>D · Alertas: cobros y pagos del extracto que no se cruzaron con nada</p>
        {f.alertas.length === 0 ? (
          <p className="mt-1 text-xs text-seco">Sin alertas: todo lo demás ya está resuelto.</p>
        ) : (
          <>
            <Lista filas={f.alertas.map((m) => [m.descripcion, m.importe < 0 ? money(-m.importe) : '', m.importe > 0 ? money(m.importe) : ''])} cols={['Concepto', 'Débito', 'Crédito']} />
            <div className="mt-2 flex items-center justify-end gap-3 text-sm">
              <span>
                Neto <b className="tabular">{money(totalAlertas)}</b>
              </span>
              <a href="#bancos/movimientos" className="text-acento underline text-xs">
                Clasificarlos en Movimientos bancarios
              </a>
            </div>
          </>
        )}
      </Card>

      {f.resueltos.length > 0 && (
        <details className="rounded-2xl border border-borde bg-pino px-5 py-3">
          <summary className="cursor-pointer text-sm text-seco">Ya resuelto ({f.resueltos.length}) · con qué se cruzó cada movimiento</summary>
          <Lista filas={f.resueltos.map(({ m, par }) => [m.descripcion, money(m.importe), par])} cols={['Concepto', 'Importe', 'Se cruzó con']} />
        </details>
      )}
    </div>
  )
}

function Lista({ cols, filas }: { cols: string[]; filas: string[][] }) {
  return (
    <div className="overflow-x-auto mt-2">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-seco">
            {cols.map((h, i) => (
              <th key={h} className={`font-normal py-1 pr-3 ${i > 0 && /Importe|Débito|Crédito|Rendimiento/.test(h) ? 'text-right' : 'text-left'}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {filas.map((f, i) => (
            <tr key={i} className="border-t border-borde/40">
              {f.map((v, j) => (
                <td key={j} className={`py-1 pr-3 ${j > 0 && /Importe|Débito|Crédito|Rendimiento/.test(cols[j]) ? 'text-right tabular whitespace-nowrap' : ''}`}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

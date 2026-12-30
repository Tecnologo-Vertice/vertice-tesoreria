import { useState, type ReactNode } from 'react'
import { useStore } from '../store'
import { Badge, Btn, Desplegable, Field, inputCls, Modal } from './ui'
import { METODOS_PAGO, esMetodoCheque, etiquetaMetodo, metodosDeFactura, validarMetodos } from '../lib/metodosPago'
import { money } from '../lib/format'
import type { Factura, MetodoPago, MetodoPagoLinea } from '../types'

/**
 * Lista de "con qué se paga" una factura (A-D3, 0066). Como en el Apps Script: se agregan líneas (Transferencia con CBU/alias y CUIT,
 * Cheque con días, Débito, Tarjeta, Caja), y además E-cheq, un importe y una nota por línea. Es opcional: sin líneas se aprueba igual.
 * La primera línea es el método principal de la factura.
 */
export function EditorMetodosPago({ lineas, onChange, total }: { lineas: MetodoPagoLinea[]; onChange: (l: MetodoPagoLinea[]) => void; total?: number }) {
  const errores = validarMetodos(lineas, total)
  const msg = (t?: string) =>
    t ? (
      <span className="text-[0.75rem] text-error mt-1 block leading-snug" role="alert">
        {t}
      </span>
    ) : null
  const cambiar = (i: number, cambio: Partial<MetodoPagoLinea>) => onChange(lineas.map((l, k) => (k === i ? { ...l, ...cambio } : l)))
  const numero = (v: string) => (v === '' ? undefined : Number(v))
  return (
    <div className="space-y-2">
      {lineas.length === 0 && <p className="text-xs text-seco">Sin detalle: se aprueba igual y queda como Transferencia, que es lo de siempre.</p>}
      {lineas.map((l, i) => (
        <div key={i} className="rounded-control border border-borde p-3 space-y-2 bg-botella/40">
          <div className="flex items-center gap-2">
            <span className="text-xs text-seco w-14 shrink-0">{i === 0 ? 'Principal' : `Método ${i + 1}`}</span>
            <div className="flex-1 min-w-0">
              <Desplegable
                value={l.metodo}
                onChange={(v) => cambiar(i, { metodo: v as MetodoPago, ...(esMetodoCheque(v as MetodoPago) ? { dias: l.dias ?? 30 } : {}) })}
                opciones={METODOS_PAGO.map((m) => ({ value: m.id, label: m.label }))}
              />
            </div>
            <Btn variant="discreto" chico onClick={() => onChange(lineas.filter((_, k) => k !== i))} ariaLabel={`Quitar el método ${i + 1}`}>
              Quitar
            </Btn>
          </div>
          <div className="grid sm:grid-cols-2 gap-2">
            {esMetodoCheque(l.metodo) && (
              <Field label="Días del cheque">
                <input type="number" min={0} max={365} value={l.dias ?? ''} onChange={(ev) => cambiar(i, { dias: numero(ev.target.value) })} className={inputCls} />
                {msg(errores.porLinea[i]?.dias)}
              </Field>
            )}
            {l.metodo === 'TRANSFERENCIA' && (
              <>
                <Field label="CBU o alias" hint="Opcional: Tesorería lo ve al pagar">
                  <input value={l.cbu ?? ''} onChange={(ev) => cambiar(i, { cbu: ev.target.value })} maxLength={60} className={inputCls} />
                </Field>
                <Field label="CUIT del titular" hint="Opcional, 11 números">
                  <input inputMode="numeric" value={l.cuit ?? ''} onChange={(ev) => cambiar(i, { cuit: ev.target.value })} className={inputCls} />
                  {msg(errores.porLinea[i]?.cuit)}
                </Field>
              </>
            )}
            <Field label="Importe de esta parte" hint="Opcional: si se paga en partes">
              <input type="number" min={0} step="0.01" value={l.importe ?? ''} onChange={(ev) => cambiar(i, { importe: numero(ev.target.value) })} className={inputCls} />
              {msg(errores.porLinea[i]?.importe)}
            </Field>
            <Field label="Nota" hint="Opcional">
              <input value={l.nota ?? ''} onChange={(ev) => cambiar(i, { nota: ev.target.value })} maxLength={200} className={inputCls} />
              {msg(errores.porLinea[i]?.nota)}
            </Field>
          </div>
        </div>
      ))}
      {lineas.length < 10 && (
        <Btn variant="secundario" chico onClick={() => onChange([...lineas, { metodo: lineas.length ? 'CHEQUE' : 'TRANSFERENCIA', dias: lineas.length ? 30 : undefined }])}>
          + Agregar método de pago
        </Btn>
      )}
      {errores.generales.map((t) => (
        <p key={t} className="text-sm text-error" role="alert">
          {t}
        </p>
      ))}
    </div>
  )
}

function Copiable({ texto, etiqueta }: { texto: string; etiqueta: string }) {
  const { toast } = useStore()
  return (
    <button
      type="button"
      title={`Copiar ${etiqueta}`}
      onClick={(ev) => {
        ev.stopPropagation()
        void navigator.clipboard
          ?.writeText(texto)
          .then(() => toast(`${etiqueta} copiado`))
          .catch(() => toast('No se pudo copiar: seleccionalo y copialo a mano', 'error'))
      }}
      className="enlace font-mono text-[0.75rem]"
    >
      {texto} <span className="text-seco not-italic">· copiar</span>
    </button>
  )
}

/**
 * Lo que ve Tesorería: todos los métodos con sus datos, con CBU/alias y CUIT para copiar.
 * Con `enRenglon` (fila de Para pagar) el título va en la misma línea y, si no hay método cargado, dice "Sin indicar".
 */
export function VistaMetodosPago({ f, enRenglon, accion }: { f: Pick<Factura, 'metodosPago' | 'metodoPago' | 'diasCheque'>; enRenglon?: boolean; accion?: ReactNode }) {
  const lineas = metodosDeFactura(f)
  if (lineas.length === 0 && !enRenglon) return null
  return (
    <div className="mt-1.5 space-y-1" data-testid="metodos-pago-factura">
      {!enRenglon && <p className="text-[0.625rem] uppercase tracking-[0.16em] font-bold text-seco">Se paga con</p>}
      {lineas.length === 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-seco">
          <span>Se paga con: Sin indicar</span>
          {accion}
        </div>
      )}
      {lineas.map((l, i) => (
        <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {enRenglon && <span className={i === 0 ? 'font-bold text-crema' : 'text-seco'}>{i === 0 ? 'Se paga con:' : 'y con:'}</span>}
          <Badge tone={i === 0 ? 'dorado' : 'neutro'}>{etiquetaMetodo(l)}</Badge>
          {l.importe != null && <span className="cifra">{money(l.importe)}</span>}
          {l.cbu && <Copiable texto={l.cbu} etiqueta="CBU o alias" />}
          {l.cuit && (
            <span className="text-seco">
              CUIT <Copiable texto={l.cuit} etiqueta="CUIT" />
            </span>
          )}
          {l.nota && <span className="text-seco">· {l.nota}</span>}
          {i === 0 && accion}
        </div>
      ))}
    </div>
  )
}

/** Cambiar con qué se paga una factura ya aprobada (Administración, quien aprueba y Tesorería). */
export function ModalMetodosPago({ factura, onClose }: { factura: Factura; onClose: () => void }) {
  const { definirMetodosPago } = useStore()
  const [lineas, setLineas] = useState<MetodoPagoLinea[]>(() => metodosDeFactura(factura).map((l) => ({ ...l })))
  const [guardando, setGuardando] = useState(false)
  const errorLineas = validarMetodos(lineas, factura.total)
  return (
    <Modal titulo="Con qué se paga" onClose={onClose} ancho="max-w-2xl">
      <div className="space-y-4">
        <p className="text-sm text-seco">El primer método es el principal de la factura. Si lo cambiás, cambia también la fecha en que cuenta el pago en el Flujo (por ejemplo, de transferencia a cheque).</p>
        <EditorMetodosPago lineas={lineas} onChange={setLineas} total={factura.total} />
        {errorLineas.hay && <p className="text-xs text-error">{errorLineas.motivo}</p>}
        <div className="flex justify-end gap-2">
          <Btn variant="secundario" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            cargando={guardando}
            disabled={errorLineas.hay}
            onClick={async () => {
              setGuardando(true)
              const bien = await definirMetodosPago(factura.id, lineas)
              setGuardando(false)
              if (bien) onClose()
            }}
          >
            Guardar
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

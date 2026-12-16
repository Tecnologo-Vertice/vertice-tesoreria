import type { Empresa, Factura, Proveedor } from '../types'

/** Resultado del control de CUIT de una factura (la vista facturas_control_cuit de 0053; en la demo se calcula acá). */
export interface ControlCuit {
  /** Pasa el control. */
  pasa: boolean
  /** No pasa y el sistema no deja vincular ni pagar. */
  bloquea: boolean
  /** Por qué no pasa (frases para mostrar). */
  motivo?: string
  /** Avisos que no frenan (exterior, confirmado por un controller). */
  aviso?: string
}

const soloDigitos = (t: string) => t.replace(/\D/g, '')

/** Dígito verificador de CUIT (módulo 11), igual que cuit_valido en SQL. */
export function cuitValido(cuit: string): boolean {
  const d = soloDigitos(cuit)
  if (d.length !== 11) return false
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]
  const suma = pesos.reduce((a, p, i) => a + p * Number(d[i]), 0)
  let dv = 11 - (suma % 11)
  if (dv === 11) dv = 0
  if (dv === 10) dv = 9
  return dv === Number(d[10])
}

/**
 * Versión de la demo del control (sin catálogo): dígito verificador, CUIT de la propia empresa y CUIT de otra empresa del grupo.
 * En la base real lo calcula control_cuit (migración 0053), que además mira el catálogo de proveedores de la empresa.
 */
export function controlCuitDemo(f: Pick<Factura, 'empresaId' | 'proveedorId'> & { tipo?: string }, proveedores: Proveedor[], empresas: Empresa[]): ControlCuit {
  const p = proveedores.find((x) => x.id === f.proveedorId)
  const e = empresas.find((x) => x.id === f.empresaId)
  if (!p || !e) return { pasa: true, bloquea: false }
  const cuit = soloDigitos(p.cuit)
  const motivos: string[] = []
  const exterior = /\bE\b/.test(f.tipo ?? '') || /^5[0-5]/.test(cuit)
  if (/^0+\d?$/.test(cuit) || cuit.length !== 11) {
    if (!exterior) motivos.push(`El proveedor ${p.nombre} no tiene CUIT cargado.`)
  } else if (!exterior && !cuitValido(cuit)) {
    motivos.push(`El CUIT de ${p.nombre} (CUIT ${cuit}) tiene el dígito verificador mal: puede estar mal cargado.`)
  }
  if (cuit === soloDigitos(e.cuit)) motivos.push(`El CUIT de ${p.nombre} (CUIT ${cuit}) es el de la propia empresa (${e.nombre}): una empresa no se paga a sí misma.`)
  else {
    const otra = empresas.find((x) => x.id !== e.id && soloDigitos(x.cuit) === cuit)
    if (otra) motivos.push(`El CUIT de ${p.nombre} (CUIT ${cuit}) es el de ${otra.nombre}, otra empresa del grupo: puede ser un CUIT cargado de más. Si es una operación legítima entre empresas, un controller lo confirma.`)
  }
  return motivos.length ? { pasa: false, bloquea: true, motivo: motivos.join(' ') } : { pasa: true, bloquea: false }
}

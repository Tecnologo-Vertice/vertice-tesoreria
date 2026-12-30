// Qué se completa solo al cargar un pago, a partir de lo que la IA leyó del comprobante: la empresa que paga,
// el proveedor que cobra y la cuenta de la que salió la plata. Regla común: se completa solo cuando hay una
// única coincidencia; si hay dos posibles, ninguna, o el CUIT y el nombre no dicen lo mismo, no se adivina y
// elige la persona. Un comprobante puede venir armado por un tercero: lo que se completa queda a la vista.

import { cuitValido } from './controlCuit'
import type { CuentaOrigen, Empresa, LecturaComprobante, MetodoPago, Proveedor } from '../types'

const normal = (s: string) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/** Nombre sin la forma societaria del final ("S.A.", "SRL", "S.A.S."): "Beratung S.A." y "BERATUNG SA" quedan iguales. */
export const sinSociedad = (s: string) => {
  let n = normal(s)
  for (let antes = ''; antes !== n; ) {
    antes = n
    n = n.replace(/ (s a s|s r l|s a u|s a|sa|srl|sas|sau|sociedad anonima|sociedad de responsabilidad limitada)$/, '')
  }
  return n
}
const palabras = (s: string) => new Set(sinSociedad(s).split(' ').filter(Boolean))
const contiene = (grande: Set<string>, chico: Set<string>) => chico.size > 0 && [...chico].every((p) => grande.has(p))
const mismas = (a: Set<string>, b: Set<string>) => contiene(a, b) && contiene(b, a)
const digitos = (s: string | undefined) => String(s ?? '').replace(/\D/g, '')
const unico = <T,>(l: T[]): T | null => (l.length === 1 ? l[0] : null)

/**
 * Elige entre lo que dice el CUIT y lo que dice el nombre. El CUIT manda; pero si el nombre señala con claridad a
 * otro, no se elige ninguno. Y si el CUIT leído es un CUIT bien formado que no está en la lista, tampoco se
 * cae al nombre: es alguien que no está cargado (o un comprobante que imita una razón social).
 */
function porCuitONombre<T extends { cuit: string }>(lista: T[], cuitLeido: string | undefined, porNombre: () => T | null): T | null {
  const cuit = digitos(cuitLeido)
  if (cuit.length === 11) {
    const delCuit = unico(lista.filter((x) => digitos(x.cuit) === cuit))
    if (delCuit) {
      const delNombre = porNombre()
      return delNombre && delNombre !== delCuit ? null : delCuit
    }
    if (cuitValido(cuit)) return null
  }
  return porNombre()
}

/**
 * La empresa que hizo el pago: por CUIT y, si no, por nombre. Por nombre vale con las mismas palabras ("BERATUNG SA");
 * o, con dos palabras o más en común, cuando todas las de uno están en el otro ("ROBLES HECTOR" → Héctor Daniel Robles).
 * Una sola palabra suelta no alcanza: "Beratung Insumos SRL" es otra empresa.
 */
export function empresaDeLectura(empresas: Empresa[], r: Pick<LecturaComprobante, 'pagador' | 'cuitPagador'>): Empresa | null {
  return porCuitONombre(empresas, r.cuitPagador, () => {
    const p = palabras(r.pagador ?? '')
    if (!p.size) return null
    const iguales = empresas.filter((e) => mismas(palabras(e.nombre), p))
    if (iguales.length) return unico(iguales)
    return unico(
      empresas.filter((e) => {
        const n = palabras(e.nombre)
        return (n.size >= 2 && contiene(p, n)) || (p.size >= 2 && contiene(n, p))
      }),
    )
  })
}

/** Desde cuántas letras se acepta un nombre cortado por el banco como comienzo del nombre de un proveedor. */
const MIN_NOMBRE_CORTADO = 15

/**
 * El proveedor que cobró: por CUIT; si no, por nombre con las mismas palabras (en cualquier orden); si no, cuando lo
 * leído es el comienzo del nombre del proveedor (los comprobantes cortan los nombres largos) y tiene 15 letras o más.
 * Al revés no vale: "Estudio Ejemplo Norte" no es "Estudio Ejemplo".
 */
export function proveedorDeLectura(proveedores: Proveedor[], r: Pick<LecturaComprobante, 'beneficiario' | 'cuitBeneficiario'>): Proveedor | null {
  return porCuitONombre(proveedores, r.cuitBeneficiario, () => {
    const nombre = sinSociedad(r.beneficiario ?? '')
    if (!nombre) return null
    const b = palabras(nombre)
    const iguales = proveedores.filter((x) => mismas(palabras(x.nombre), b))
    if (iguales.length) return unico(iguales)
    if (nombre.length < MIN_NOMBRE_CORTADO) return null
    return unico(proveedores.filter((x) => sinSociedad(x.nombre).startsWith(nombre)))
  })
}

/** Palabras que no distinguen un banco de otro. */
const VACIAS = new Set(['banco', 'bco', 'de', 'del', 'la', 'el', 'los', 'y', 'sa', 's', 'a', 'argentina', 'argentino', 'buenos', 'aires', 'nuevo', 'nueva', 'cia', 'compania', 'financiera', 'the', 'of', 'and', 'cta', 'cte', 'cc', 'ca', 'cuenta', 'corriente', 'caja', 'ahorro', 'ahorros', 'pesos', 'pago', 'industrial', 'commercial', 'bank', 'china'])
/** Otras formas de nombrar al mismo banco: el comprobante dice una y la cuenta puede estar cargada con otra. */
const ALIAS: { si: RegExp; claves: string[] }[] = [
  { si: /\bicbc\b|\bindustrial and commercial\b/, claves: ['icbc'] },
  { si: /\bbbva\b|\bfrances\b/, claves: ['bbva', 'frances'] },
  { si: /\bmercado ?pago\b|\bmp\b/, claves: ['mercado', 'mercadopago', 'mp'] },
]
function clavesBanco(banco: string): Set<string> {
  const n = normal(banco)
  const claves = new Set(n.split(' ').filter((p) => p.length >= 2 && !VACIAS.has(p) && !/^\d+$/.test(p)))
  for (const a of ALIAS) if (a.si.test(n)) for (const c of a.claves) claves.add(c)
  return claves
}

const esDeCheques = (c: CuentaOrigen) => c.tipoCuenta === 4 || /cheq|chec/.test(normal(c.nombre))
const noEsDeBanco = (c: CuentaOrigen) => esDeCheques(c) || c.tipoCuenta === 1 || /\b(fci|caja|remunerada)\b/.test(normal(c.nombre))
/** Los números de 4 cifras o más que tiene escritos la cuenta (en el nombre o en su número). Con menos, coincidirían por casualidad. */
const numerosDe = (c: CuentaOrigen) => `${c.nombre} ${c.numero ?? ''}`.match(/\d[\d\-/.]*\d/g)?.map((t) => digitos(t)).filter((t) => t.length >= 4) ?? []

/**
 * La cuenta de origen del pago entre las de la empresa. Primero las del banco leído; si hay varias, las del tipo que
 * corresponde al medio (un cheque sale de una chequera; una transferencia, de una cuenta de banco); si todavía hay
 * varias, la que tiene escrito el número de cuenta leído, o la que se llama igual que el banco. Devuelve '' si no queda
 * exactamente una.
 */
export function cuentaDeLectura(cuentas: CuentaOrigen[], r: Pick<LecturaComprobante, 'banco' | 'cuentaOrigenNumero' | 'medio'>): string {
  const banco = normal(r.banco)
  if (!banco) return ''
  const claves = clavesBanco(r.banco)
  // Sin una palabra que distinga al banco ("Caja", "Banco"): solo vale el nombre exacto de la cuenta.
  if (!claves.size) return unico(cuentas.filter((c) => normal(c.nombre) === banco))?.nombre ?? ''
  let candidatas = cuentas.filter((c) => {
    const propias = clavesBanco(`${c.nombre} ${c.banco ?? ''}`)
    return [...claves].some((k) => propias.has(k))
  })
  const achicar = (filtro: (c: CuentaOrigen) => boolean) => {
    const l = candidatas.filter(filtro)
    if (l.length) candidatas = l
  }
  const cheque: MetodoPago[] = ['CHEQUE', 'ECHEQ']
  if (candidatas.length > 1) achicar(cheque.includes(r.medio) ? esDeCheques : (c) => !noEsDeBanco(c))
  const leido = digitos(r.cuentaOrigenNumero)
  if (candidatas.length > 1 && leido.length >= 4) achicar((c) => numerosDe(c).some((n) => leido.includes(n) || n.includes(leido)))
  // Si todavía hay varias y una se llama exactamente como el banco leído, es esa.
  if (candidatas.length > 1) achicar((c) => normal(c.nombre) === banco)
  return candidatas.length === 1 ? candidatas[0].nombre : ''
}

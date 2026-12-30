// Cargar pago: del comprobante salen solos la empresa que paga, el proveedor que cobra y la cuenta de origen (30/12/2026, pedido de Tesorería).
// Regla: se completa solo con una única coincidencia; con dos posibles o ninguna, no se adivina.
// Datos inventados con la misma forma que los reales (nombres de cuentas, sociedades); no llama a la IA ni a una base.
// Uso: npm run test:lectura-pago   (node --import ./netlify/pruebas/resolver.mjs netlify/pruebas/lectura-pago.prueba.mts)
import { cerrar, check, lecturaGemini, simular } from './simulador.mts'
import { cuentaDeLectura, empresaDeLectura, proveedorDeLectura, sinSociedad } from '../../src/lib/lecturaPago.ts'
import { cuitConVerificador } from '../../src/lib/format.ts'
import type { CuentaOrigen, Empresa, Proveedor } from '../../src/types.ts'

/** Un CUIT bien formado (con su dígito verificador) que no es de nadie de la lista. */
const CUIT_AJENO = cuitConVerificador('30', '79999999')

const emp = (id: string, nombre: string, cuit: string): Empresa => ({ id, nombre, corto: nombre, cuit, erp: 'XUBIO' })
const EMPRESAS: Empresa[] = [
  emp('beratung', 'Beratung S.A.', '30-70000001-1'),
  emp('controlb', 'Control B', '30-70000002-2'),
  emp('farmacontrol', 'Farma Control S.A.', '30-70000003-3'),
  emp('hrobles', 'Héctor Daniel Robles', '20-10000004-4'),
  emp('india', 'INDIA ADV S.A.', '30-70000005-5'),
  emp('robles', 'Droguería Robles S.A.', '30-70000006-6'),
  emp('vertice', 'Vértice BI S.A.', '30-70000007-7'),
  emp('ysd', 'YSD Pharma S.A.', '30-70000008-8'),
]

// ================================================================ empresa que paga
check('nombre sin la sociedad: "Beratung S.A." = "BERATUNG SA"', sinSociedad('Beratung S.A.') === 'beratung' && sinSociedad('BERATUNG SA') === 'beratung' && sinSociedad('Estudio Uno S.R.L.') === 'estudio uno')
check('empresa por CUIT, aunque el nombre venga distinto', empresaDeLectura(EMPRESAS, { pagador: 'B. S.A.', cuitPagador: '30700000011' })?.id === 'beratung')
check('empresa por nombre (mayúsculas, sin puntos)', empresaDeLectura(EMPRESAS, { pagador: 'BERATUNG SA' })?.id === 'beratung')
check('empresa por nombre con tilde y sociedad', empresaDeLectura(EMPRESAS, { pagador: 'VERTICE BI S.A.' })?.id === 'vertice' && empresaDeLectura(EMPRESAS, { pagador: 'Drogueria Robles SA' })?.id === 'robles')
check('persona con el apellido primero: "ROBLES HECTOR DANIEL"', empresaDeLectura(EMPRESAS, { pagador: 'ROBLES HECTOR DANIEL' })?.id === 'hrobles')
check('nombre incompleto que alcanza: "ROBLES HECTOR"', empresaDeLectura(EMPRESAS, { pagador: 'ROBLES HECTOR' })?.id === 'hrobles')
check('"ROBLES" solo sirve para dos empresas: no elige', empresaDeLectura(EMPRESAS, { pagador: 'ROBLES' }) === null)
check('"Control B" y "Farma Control" no se confunden', empresaDeLectura(EMPRESAS, { pagador: 'CONTROL B SA' })?.id === 'controlb' && empresaDeLectura(EMPRESAS, { pagador: 'FARMA CONTROL S.A.' })?.id === 'farmacontrol' && empresaDeLectura(EMPRESAS, { pagador: 'CONTROL' }) === null)
check('pagador que no es del grupo, vacío o solo "S.A.": no elige', empresaDeLectura(EMPRESAS, { pagador: 'Otra Empresa SRL' }) === null && empresaDeLectura(EMPRESAS, {}) === null && empresaDeLectura(EMPRESAS, { pagador: 'S.A.' }) === null)
check('CUIT que no es de ninguna: cae al nombre', empresaDeLectura(EMPRESAS, { pagador: 'YSD PHARMA SA', cuitPagador: '30999999999' })?.id === 'ysd')
check('un CUIT bien formado que no es de ninguna empresa: no se cae al nombre (no es del grupo, o imita el nombre)', empresaDeLectura(EMPRESAS, { pagador: 'BERATUNG SA', cuitPagador: CUIT_AJENO }) === null)
check('el CUIT dice una empresa y el nombre otra: no elige', empresaDeLectura(EMPRESAS, { pagador: 'INDIA ADV SA', cuitPagador: '30700000011' }) === null)
check('una sola palabra en común no alcanza: "Beratung Insumos Médicos SRL", "PHARMA", "DANIEL"', empresaDeLectura(EMPRESAS, { pagador: 'Beratung Insumos Médicos SRL' }) === null && empresaDeLectura(EMPRESAS, { pagador: 'PHARMA' }) === null && empresaDeLectura(EMPRESAS, { pagador: 'DANIEL' }) === null)
check('solo ve las empresas de la persona: si no está en su lista, no la elige', empresaDeLectura(EMPRESAS.filter((e) => e.id !== 'india'), { pagador: 'INDIA ADV SA', cuitPagador: '30700000055' }) === null)

// ================================================================ proveedor que cobra
const prov = (id: string, nombre: string, cuit: string): Proveedor => ({ id, nombre, cuit, email: '', categoriaVertice: 'PROVEEDOR' })
const PROVEEDORES: Proveedor[] = [
  prov('p1', 'Aseguradora Ejemplo de Créditos y Garantías S.A.', '30711111111'),
  prov('p2', 'PEREZ JUAN CARLOS', '20222222222'),
  prov('p3', 'Estudio Ejemplo SRL', '30733333333'),
  prov('p4', 'Estudio Ejemplo Sur SRL', '30744444444'),
  prov('p5', 'Limpieza Sur S.A.', '30755555555'),
]
check('proveedor por CUIT', proveedorDeLectura(PROVEEDORES, { beneficiario: 'cualquiera', cuitBeneficiario: '30-73333333-3' })?.id === 'p3')
check('proveedor por nombre igual (sin sociedad, sin tildes)', proveedorDeLectura(PROVEEDORES, { beneficiario: 'LIMPIEZA SUR SA' })?.id === 'p5')
check('las mismas palabras en otro orden: "Juan Carlos Perez"', proveedorDeLectura(PROVEEDORES, { beneficiario: 'Juan Carlos Perez' })?.id === 'p2')
check('nombre cortado por el banco: "ASEGURADORA EJEMPLO DE CREDIT"', proveedorDeLectura(PROVEEDORES, { beneficiario: 'ASEGURADORA EJEMPLO DE CREDIT' })?.id === 'p1')
check('"Estudio Ejemplo" es exactamente uno (y no el "Sur")', proveedorDeLectura(PROVEEDORES, { beneficiario: 'ESTUDIO EJEMPLO S.R.L.' })?.id === 'p3')
check('comienzo que sirve para dos: no elige', proveedorDeLectura(PROVEEDORES, { beneficiario: 'ESTUDIO EJEM' }) === null)
check('parecido pero no igual, o muy corto: no elige', proveedorDeLectura(PROVEEDORES, { beneficiario: 'Limpieza Norte SA' }) === null && proveedorDeLectura(PROVEEDORES, { beneficiario: 'PEREZ' }) === null)
check('lo leído es más largo que un proveedor cargado: no es ese ("Estudio Ejemplo Norte" no es "Estudio Ejemplo")', proveedorDeLectura(PROVEEDORES, { beneficiario: 'Estudio Ejemplo Norte SRL' }) === null)
check('un CUIT bien formado que no está cargado: no se cae al nombre', proveedorDeLectura(PROVEEDORES, { beneficiario: 'LIMPIEZA SUR SA', cuitBeneficiario: CUIT_AJENO }) === null)
check('el CUIT dice un proveedor y el nombre otro: no elige', proveedorDeLectura(PROVEEDORES, { beneficiario: 'LIMPIEZA SUR SA', cuitBeneficiario: '30733333333' }) === null)
check('un CUIT mal leído (no cierra el verificador) no frena la coincidencia por nombre', proveedorDeLectura(PROVEEDORES, { beneficiario: 'LIMPIEZA SUR SA', cuitBeneficiario: '30999999999' })?.id === 'p5')
check('VEP o sin beneficiario: sin proveedor', proveedorDeLectura(PROVEEDORES, { beneficiario: 'ARCA - VEP' }) === null && proveedorDeLectura(PROVEEDORES, {}) === null)

// ================================================================ cuenta de origen
const cta = (nombre: string, extra: Partial<CuentaOrigen> = {}): CuentaOrigen => ({ id: nombre, empresaId: 'e', nombre, saldo: 0, ...extra })
const GRANDE = [
  cta('Banco Galicia CC $'),
  cta('BANCO HIPOTECARIO CA 5111 EMPRESA'),
  cta('Banco Hipotecario CC 0222 EMPRESA'),
  cta('BANCO HIPOTECARIO CC 7333 EMPRESA'),
  cta('Banco ICBC CC 0444-02100000-55'),
  cta('Banco Santander CC 8666/2'),
  cta('BRUBANK'),
  cta('BRUBANK REMUNERADA'),
  cta('CAJA', { tipoCuenta: 1 }),
  cta('CHEQUERA INTERBANKING', { tipoCuenta: 4 }),
  cta('CREDICOOP CC 191-001-010000/3'),
  cta('E-CHECS EMITIDOS - BANCO ICBC', { tipoCuenta: 4 }),
  cta('E-CHEQS BRUBANK', { tipoCuenta: 4 }),
  cta('FCI ALPHA ICBC'),
  cta('FCI TORONTO HIPOTECARIO'),
  cta('MACRO CC 300011112222545'),
  cta('Mercado pago', { banco: 'MP' }),
]
const leer = (banco: string, numero = '', medio: 'TRANSFERENCIA' | 'ECHEQ' | 'CHEQUE' = 'TRANSFERENCIA') => cuentaDeLectura(GRANDE, { banco, cuentaOrigenNumero: numero || undefined, medio })
check('un solo banco con ese nombre: "Banco de Galicia y Buenos Aires S.A.U."', leer('Banco de Galicia y Buenos Aires S.A.U.') === 'Banco Galicia CC $')
check('nombre exacto de la cuenta', leer('banco galicia cc $') === 'Banco Galicia CC $')
check('transferencia del ICBC: la cuenta corriente, no el fondo ni los e-cheqs', leer('ICBC') === 'Banco ICBC CC 0444-02100000-55')
check('"Industrial and Commercial Bank of China" es el ICBC', leer('Industrial and Commercial Bank of China (Argentina) S.A.U.') === 'Banco ICBC CC 0444-02100000-55')
check('e-cheq del ICBC: la cuenta de e-cheqs', leer('Banco ICBC', '', 'ECHEQ') === 'E-CHECS EMITIDOS - BANCO ICBC')
check('transferencia de Brubank: ni la remunerada ni los e-cheqs', leer('Brubank S.A.U.') === 'BRUBANK' && leer('BRUBANK', '', 'ECHEQ') === 'E-CHEQS BRUBANK')
check('Hipotecario tiene tres cuentas: sin número no elige', leer('Banco Hipotecario S.A.') === '')
check('Hipotecario con el número leído: elige la que lo tiene escrito', leer('Banco Hipotecario S.A.', '4-000-0000000222-9') === 'Banco Hipotecario CC 0222 EMPRESA' && leer('Banco Hipotecario', 'CC 0222') === 'Banco Hipotecario CC 0222 EMPRESA' && leer('Banco Hipotecario', '0440000000000000073330') === 'BANCO HIPOTECARIO CC 7333 EMPRESA')
check('número con barras y guiones: "8666/2" y "191-001-010000/3"', leer('Santander', '8666/2') === 'Banco Santander CC 8666/2' && leer('Banco Credicoop Coop. Ltdo.', '191-001-010000/3') === 'CREDICOOP CC 191-001-010000/3')
check('el comprobante muestra solo el final de la cuenta ("…0000545")', leer('Banco Macro', '0000545') === 'MACRO CC 300011112222545')
check('Mercado Pago, con el banco cargado como "MP"', leer('Mercado Pago') === 'Mercado pago' && leer('MercadoPago') === 'Mercado pago')
check('Hipotecario con un número que no es de ninguna de las tres: no elige', leer('Banco Hipotecario', '9-888-0000000999-1') === '')
check('"Banco Industrial" (otro banco) no es el ICBC', leer('Banco Industrial S.A.') === '')
check('"Banco Ciudad de Buenos Aires" no elige otra cuenta por "Buenos Aires"', cuentaDeLectura([cta('BANCO PROVINCIA DE BUENOS AIRES CC')], { banco: 'Banco Ciudad de Buenos Aires', medio: 'TRANSFERENCIA' }) === '' && cuentaDeLectura([cta('BANCO PROVINCIA DE BUENOS AIRES CC')], { banco: 'Banco de la Provincia de Buenos Aires', medio: 'TRANSFERENCIA' }) === 'BANCO PROVINCIA DE BUENOS AIRES CC')
check('"Caja" elige la cuenta CAJA (nombre exacto)', leer('Caja') === 'CAJA')
check('banco que la empresa no tiene, o sin banco: no elige', leer('Banco Nación') === '' && leer('') === '' && leer('Banco') === '')
const DOS = [cta('HIPOTECARIO DR CA'), cta('HIPOTECARIO DR CC'), cta('HIPOTECARIO DR FCI'), cta('CHEQUERA MACRO', { tipoCuenta: 4 }), cta('MACRO FCI')]
check('dos cuentas de banco sin número que las distinga: no elige', cuentaDeLectura(DOS, { banco: 'Banco Hipotecario', medio: 'TRANSFERENCIA', cuentaOrigenNumero: '123456' }) === '')
check('cheque del Macro: la chequera', cuentaDeLectura(DOS, { banco: 'Banco Macro S.A.', medio: 'CHEQUE' }) === 'CHEQUERA MACRO')
check('el número de la cuenta también puede estar en su campo "número"', cuentaDeLectura([cta('Galicia operativa', { banco: 'GALICIA', numero: '0001234-5 678-9' }), cta('Galicia sueldos', { banco: 'GALICIA', numero: '0009999-1 111-2' })], { banco: 'Banco Galicia', medio: 'TRANSFERENCIA', cuentaOrigenNumero: '0009999-1 111-2' }) === 'Galicia sueldos')

// ================================================================ la lectura de la IA trae los datos nuevos
const { leerComprobanteConGemini } = await import('../functions/lib/gemini.ts')
const m = simular()
m.gemini = () => lecturaGemini({ BENEFICIARIO: 'Limpieza Sur SA', CUIT_BENEFICIARIO: '30-75555555-5', PAGADOR: 'BERATUNG SA', CUIT_PAGADOR: '30700000011', BANCO_ORIGEN: 'Banco Galicia', NUMERO_CUENTA_ORIGEN: '0001234-5 678-9', MEDIO: 'TRANSFERENCIA', FECHA: '2026-12-30', IMPORTE: 1500.5, CONFIANZA: 0.9 })
let l = await leerComprobanteConGemini({ nombre: 'comprobante.pdf', mimeType: 'application/pdf', data: 'AAAA' })
check('la lectura devuelve pagador, sus CUIT (solo dígitos) y el número de cuenta de origen', l.pagador === 'BERATUNG SA' && l.cuitPagador === '30700000011' && l.cuitBeneficiario === '30755555555' && l.cuentaOrigenNumero === '0001234-5 678-9', JSON.stringify(l))
check('y lo de siempre sigue igual', l.beneficiario === 'Limpieza Sur SA' && l.banco === 'Banco Galicia' && l.importe === 1500.5 && l.fecha === '2026-12-30' && l.medio === 'TRANSFERENCIA')
check('de punta a punta: de esa lectura salen la empresa, el proveedor y la cuenta', empresaDeLectura(EMPRESAS, l)?.id === 'beratung' && proveedorDeLectura(PROVEEDORES, l)?.id === 'p5' && cuentaDeLectura(GRANDE, l) === 'Banco Galicia CC $')
m.gemini = () => lecturaGemini({ BENEFICIARIO: 'X', CUIT_BENEFICIARIO: '3075555', CUIT_PAGADOR: '', MEDIO: 'TRANSFERENCIA', FECHA: '2026-12-30', IMPORTE: 10, CONFIANZA: 0.5 })
l = await leerComprobanteConGemini({ nombre: 'c.pdf', mimeType: 'application/pdf', data: 'AAAA' })
check('un CUIT a medias no se usa; sin pagador ni cuenta, quedan vacíos', l.cuitBeneficiario === undefined && l.cuitPagador === undefined && l.pagador === undefined && l.cuentaOrigenNumero === undefined, JSON.stringify(l))

cerrar()

# 20 · Paridad con VBI+ v155 a v164: cierre del día, VEP de ARCA, comprobantes del banco y lectores (0044 y 0045) · 02/12/2026

Lo que el Apps Script sumó después de la 0041 y la app no tenía, sin contar lo que ya traen 0042 (doc 18) y 0043 (doc 19). Pedido de Santi: que el software quede igual al script.

| Versión VBI+ | Qué hace el script | En la app |
|---|---|---|
| (tarea de las 7 h) | Cierre del día: facturas no pagadas pasan a hoy con registro y mail al controller | `0044_cierre_del_dia.sql` + función `cierre-dia` (7 h, en seco) |
| 163 y 164 | VEP de ARCA: destino "ARCA - VEP", IIBB a INGRESOS BRUTOS A PAGAR, sin sugerencia de cuentas propias, la carga ofrece las cuentas de impuestos de la empresa | `src/lib/cuentas.ts`, `src/lib/ia.ts`, pantalla de pagos, prompt de Gemini |
| 156 | Las facturas del banco nacen aprobadas y suben solas a Xubio | `0045_comprobante_banco_aprobado.sql` |
| 155 | CSV de Santander con la fecha como texto | Lector `SANTANDER_CSV` (más `ICBC_CSV` y `CHUBUT_CSV`, que estaban sin lector) |
| 157 | Plan de cuentas de Vertice y búsqueda por nombre | Ya estaba: Vertice es empresa Xubio (sincroniza su plan) y el selector de cuentas busca |
| 158 | Cheques cobrados a hoy + débito en Xubio (lo hizo Brian) | [FALTA confirmar con Brian] si ya está en la app |

No se porta: `subirFrenadasProducto` (arreglo puntual de 3 filas, no es una función), el espejo y su aviso diferido, Registro Cambios, funciones de prueba y diagnóstico. Quedan para decisión de Santi: control de CUIT en pagos, módulo impositivo y bloqueo de fecha autorizada.

## Cierre del día (0044)

En la app lo vencido ya se proyecta hoy al calcular el Flujo (0028 y 0043): no se mueven fechas. Lo que faltaba:

- **Registro** (`cierres_dia`): una fila por empresa y día con las facturas que pasaron a hoy (factura, proveedor, comprobante, fecha original, saldo) y las proyecciones activas de la última semana. Re-ejecutable en el día. Cada uno lee solo sus empresas.
- **`cierre_del_dia(organización, simular)`**: solo días hábiles (la simulación corre igual y no guarda). Solo el servidor la ejecuta.
- **Mail** (`netlify/functions/cierre-dia.mts`, lunes a viernes 10:00 UTC = 7 h): al Controller, como `CIERRE_MAIL_` del script. Mismo contenido: tabla por empresa con total, proyecciones de la semana (hasta 30) y "el vencimiento no se modifica". Sin nada que avisar no manda. En seco por defecto (`CIERRE_DIA_ENVIO_REAL=true` para mandar) y sin proveedor de mail no manda (mismo PENDIENTE DE FIRMA que el control diario). Queda en `procesos_log` como `CIERRE_DIA`.

## VEP de ARCA

- Lectura con IA: si el comprobante es un VEP, el beneficiario es "ARCA - VEP" (el CUIT contribuyente es quien paga) y la descripción lleva el detalle y el número de VEP.
- Sugerencia de cuenta: un VEP no usa la memoria del proveedor (antes podía sugerir una cuenta propia). El de Ingresos Brutos o convenio multilateral va a INGRESOS BRUTOS A PAGAR; el resto lo elige la persona.
- Forma de carga: salida de fondos (antes, asiento manual). Sueldos siguen como asiento manual.
- Pantalla de carga de pagos: con un VEP sin factura aparece un recuadro con las cuentas de impuestos de la empresa (las mismas expresiones que `cuentasImpuestosEmpresa`: deudas fiscales y de seguridad social, anticipos, planes de pago, retenciones a depositar; sin bancarios, percepciones sufridas, sueldos ni proveedores), primero las "A PAGAR".
- La regla de cuentas propias por CUIT de la 0041 ya excluía VEP, AFIP e impuestos.

## Comprobantes del banco (0045)

`generar_comprobante_gastos` crea el "Extracto Bancario" aprobado (PARA_PAGAR → el trigger lo deja PAGADA) con aprobado_en y aprobado_por "Sistema". `xubio-bancos` lo sube en la próxima corrida. Los que ya estaban pendientes de aprobación no se tocan.

## Lectores de extractos

Portados de `iebParse_` de VBI+ (posiciones de columnas del script), porque no hay archivos reales en el repo. **Validar con el primer archivo de cada banco** antes de confiar:

- `SANTANDER_CSV`: "descargaUltimosMovimientos" o encabezado "Cuenta Corriente en pesos Nro. …"; fecha como texto; del más nuevo al más viejo.
- `ICBC_CSV`: encabezado "Fecha contable;Cod de concepto"; débito y crédito se suman; número de cheque en la columna 8.
- `CHUBUT_CSV`: "BEE_Reporte", encabezado con "CUIT cuenta" y "Comprobante"; el saldo viene solo en algunos movimientos.

## Pruebas

- `probar_0044.mjs` (en `test:tesoreria`): simulación sin guardar, facturas vencidas y saldo (control de totales), proyecciones de la semana, re-ejecución, día no hábil, permisos y RLS, `procesos_log`.
- `probar_tesoreria.mjs`: el comprobante del banco nace aprobado y PAGADA.
- `test:cierre` (`netlify/pruebas/cierre-vep.prueba.mts`): mail del cierre (asunto, total, escape, simulación) y su envío (en seco, real, sin proveedor, sin Controller, no hábil); VEP (detección, IIBB, cuentas de impuestos, memoria, forma de carga).
- `test:extractos`: Santander, ICBC y Chubut con fixtures.
- `npm test` completo, `typecheck` y `build`: OK.

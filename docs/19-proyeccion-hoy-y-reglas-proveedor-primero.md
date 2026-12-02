# 19 · Proyección al día actual y reglas PROVEEDOR_PRIMERO (0043) · 02/12/2026

Lo que quedó pendiente después de la 0042 (ver doc 18). Pedido de Santi.

| # | Qué | En el Apps Script | En la app |
|---|---|---|---|
| 4 | Lo vencido se proyecta hoy, no mañana | VBI+ v162 (01/12/2026): vencidas, sin fecha y anticipos van al día hábil actual | Migración `0043_proyeccion_al_dia_actual.sql` |
| 5 | Reglas que mandan por proveedor antes que por cuenta | Motor · Mapa Flujo, tipo `PROVEEDOR_PRIMERO` | Migración desde planillas (`transformar.mjs`) |
| 6 | Extracto subido en la cuenta de otra empresa | VBI+ v149 | Ya cubierto por 0041 (aviso `[OTRA_EMPRESA]` y "Subir igual"). Sin cambios |
| 8 | Fila Vertice 22008003 INGRESOS BRUTOS A PAGAR | Flujo original | Es un dato: entra con la migración desde planillas si la pestaña "Vertice v2" la tiene. Sin cambios de código |

## 4. Proyección al día actual (0043)

Las facturas vencidas ya iban al día hábil de hoy (fin de `flujo_lineas_entre`, desde 0028). Quedaban dos casos que iban a mañana:

- **Tramo ANTICIPO** de una factura con anticipo pendiente: `dia_habil_desde(greatest(fecha de la factura, hoy))`. Si la factura es de fecha futura, sigue en su fecha.
- **Planilla GASTOS del mes** (`cargar_gastos_mes`): el renglón con fecha vencida y la fecha de PAMI de respaldo van al día hábil de hoy.

Si hoy no es hábil, `dia_habil_desde` lleva al próximo hábil: en fin de semana o feriado da lo mismo que antes.

Las dos funciones parten de su última definición (0038) y solo cambia esa fecha. No toca tablas. La demo local (`tesoreriaDemo.ts`) hace lo mismo.

## 5. PROVEEDOR_PRIMERO

En el Mapa Flujo del Motor, `PROVEEDOR_PRIMERO` es una regla de proveedor que se aplica **antes** que las de cuenta (las de `PROVEEDOR` se aplican después). Ejemplos de hoy: Vesprini y Mauro Alejandro (Comisiones ID Entre Ríos), Vittalia (Expensas), Beltramino, Siseles, Edenred, Zurich, D Y R Insumos, Paniagua (Gastos de oficina).

- Prioridad: `5 × 100 − largo del texto`. Le gana a cualquier regla de cuenta (la más baja posible es 901) y queda detrás de las de la Llave Flujo v2 (1 y 5), como en el Motor.
- `PROVEEDOR|CUENTA` (por ejemplo `MAURO ALEJANDRO|HONORARIOS PROFESIONALES INTERNOS`): una sola regla con el texto del proveedor y la cuenta contable a la vez.
- Antes, estas filas quedaban como "tipo sin equivalente" en el reporte de la migración. Para traerlas, volver a correr la migración desde planillas.

## Pruebas

- `probar_0043.mjs` (en `test:tesoreria`): antes iba a mañana, después va a hoy; la fecha futura no cambia; el saldo sigue en su vencimiento; re-ejecución; permisos.
- `probar_tesoreria.mjs`: el anticipo del 30 % ahora espera el día hábil de hoy.
- `test:migracion`: dos reglas `PROVEEDOR_PRIMERO` en el fixture (simple y con `|`).
- `npm test` completo: OK.

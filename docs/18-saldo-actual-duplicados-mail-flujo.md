# 18 · Saldo actual, posible duplicado y facturas fuera del Flujo (0042) · 01/12/2026

Lo que el Apps Script sumó entre el 30/11 y el 01/12/2026 y la app todavía no tenía. Pedido de Santi.

| # | Qué | En el Apps Script | En la app |
|---|---|---|---|
| 1 | Saldo actual | VBI+ v159 · fila "Saldo actual" del Flujo original (Aux Saldo Actual) | `flujo_saldo_actual_entre` / `flujo_saldo_actual_rango` · fila **Saldo actual** en la grilla del Flujo y KPI en Consulta diaria |
| 2 | Posible duplicado en facturas | VBI+ v161 · aviso ámbar en Pendiente de aprobación | vista `facturas_posible_duplicado` · etiqueta **Posible duplicado** y aviso en la tarjeta de Aprobación |
| 3 | Facturas que no aparecen en el Flujo | VBI+ v162 · mail diario de las 8:15 (`controlFacturasFlujo`) | vista `facturas_fuera_del_flujo` · tres controles nuevos en `control_bancos`, que ya sale por mail (control-diario) |

## 1. Saldo actual

Por unidad y día hábil, hasta hoy:

    saldo actual = bancos del día hábil anterior − cheques que se debitan ese día − pagos del día

- **Bancos del día hábil anterior**: todas las cuentas activas con extracto de la unidad (las mismas que el control del Flujo). Si falta alguna, no hay saldo actual (`completo = false`) y la grilla muestra "Falta extracto".
- **Cheques del día**: marcados como debitados ese día, o sin marcar con fecha de pago en ese día hábil. Anulados y rechazados no cuentan.
- **Pagos del día**: transferencias y débitos. Los pagos con cheque cuentan por el cheque; caja y tarjeta no tocan los bancos; los anulados no cuentan. Un pago sin cuenta de origen va a la unidad por defecto de la empresa.
- Nunca días futuros. Cada uno ve solo sus empresas (`security invoker` sobre tablas con RLS).
- En la grilla: tooltip con el detalle (bancos, cuántas cuentas, cheques y pagos).

## 2. Posible duplicado

Para cada factura **pendiente de aprobación o con error**, hasta 3 facturas parecidas de la **misma empresa**:

- mismo proveedor (o mismo CUIT), total a menos de $1, fecha a ±5 días;
- misma clase: factura con factura, nota de crédito con nota de crédito;
- las rechazadas no cuentan: si se rechaza la otra ("es la misma"), el aviso se va solo.

Es una vista (se calcula al leer): no agrega columnas ni toca la tabla `facturas`, así que no dispara ningún trigger ni cambia la gestión HOJA/SISTEMA. Solo compara dentro de la empresa para no mostrar datos de otra. La factura se carga igual: el aviso no bloquea. La demo replica la regla en `src/lib/duplicados.ts`.

## 3. Facturas que no aparecen en el Flujo

`control_bancos` suma tres controles (gravedad 2, "Revisar"), que llegan en el mail diario que ya existe:

| Control | Cuándo |
|---|---|
| `FACTURA_SIN_FILA` | Para pagar y proyectada, pero cae en "Sin clasificar": falta la regla del Flujo (dice la cuenta) |
| `FACTURA_FUERA_FLUJO` | Para pagar con saldo y sin ninguna línea proyectada: el motor la saca cuando el banco ya muestra el débito o un pago sin factura la cubre. Falta registrar el pago |
| `FACTURA_SIN_APROBAR` | Pendiente de aprobación o con error: no se proyecta hasta aprobarla (incluye el aviso de posible duplicado) |

No se avisan: las rechazadas, las notas de crédito para pagar, los comprobantes del banco (ya van como `COMPROBANTE_PENDIENTE`), las ya pagadas según Administración y las que alguien sacó del Flujo a propósito (eliminar en la grilla).

Las demás filas de `control_bancos` quedan iguales (la prueba lo compara con un hash).

## Qué no cambia

- `flujo_lineas_entre` (misma definición) ni ninguna línea del Flujo.
- Ninguna tabla. Solo funciones y vistas nuevas, y `control_bancos` redefinida con las mismas columnas.
- La migración se puede correr dos veces.

## Pruebas

- `supabase/pruebas/probar_0042.mjs` (54 casos, dentro de `npm run test:tesoreria`).
- `netlify/pruebas/bancos-xubio.prueba.mts`: el mail muestra los tres controles nuevos con nombre legible.

## Para aplicar en la base real

Como siempre (CLAUDE.md): respaldar, ensayar (`ensayar_migracion.mjs`, se deshace) y aplicar con el OK de Brian. El Flujo tiene que dar igual.

## Pendiente (no entra en 0042)

- Proyectar en el día actual también los anticipos (hoy `hoy + 1`) y lo vencido de la planilla GASTOS (hoy `v_manana`), como hace VBI+ desde v162.
- Reglas de clasificación nuevas del Mapa Flujo / Reglas Estudio (Comisiones ID Entre Ríos, Vittalia, Nubecar, Zurich, D Y R Insumos, Paniagua, Beltramino/Siseles/Edenred, tipo PROVEEDOR_PRIMERO): se traen volviendo a cargar desde las planillas.
- Extracto subido en la cuenta de otra empresa (VBI+ v149) y renglón 22008003 INGRESOS BRUTOS A PAGAR en el Flujo de Vertice.

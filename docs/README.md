# Documentación

El estado del día a día (qué se hizo, qué falta, números del Flujo para comparar) no está acá: está en `agentes/00-orquestador/ESTADO_ACTUAL.md`, fuera de git. Acá queda lo que explica cómo está pensado el sistema.

## Vigente

| Documento | Qué explica |
|---|---|
| [01 · Decisión de stack](01-decision-stack.md) | Por qué TypeScript, React, Supabase y Netlify, y qué se descartó (12/10). |
| [12 · Cómo funciona VBI+](12-produccion-apps-script-como-funciona.md) | El Apps Script que usa el equipo: circuito, tareas automáticas y qué le falta a la app. |
| [14 · Aislamiento por empresa](14-aislamiento-por-empresa.md) | Organizaciones, empresas visibles y seguridad por fila. |
| [15 · Lo que se trajo del Apps Script](15-traido-del-apps-script.md) | Qué reglas de VBI+ se portaron y dónde quedaron. |
| [16 · Base de datos sin planillas](16-base-de-datos-sin-planillas.md) | Las tablas de Tesorería (migraciones 0023 a 0027) y qué reemplaza cada una. |
| [17 · Puesta en marcha de Tesorería](17-puesta-en-marcha-tesoreria.md) | Qué hay que prender (variables `*_ENVIO_REAL`, claves) y quién lo firma. |
| [18 · Saldo actual, duplicados y facturas fuera del Flujo](18-saldo-actual-duplicados-mail-flujo.md) | Migración 0042. |
| [19 · Proyección al día actual y reglas de proveedor](19-proyeccion-hoy-y-reglas-proveedor-primero.md) | Migración 0043. |
| [20 · Cierre del día, VEP, comprobantes del banco y lectores](20-paridad-cierre-vep-bancos.md) | Migraciones 0044 y 0045 (paridad con VBI+ v155 a v164). |

Las migraciones siguientes (0046 en adelante) se explican en su propio encabezado, en `demo/supabase/migrations/`.

## Histórico

[historico/](historico/) guarda los documentos de octubre, de la etapa de la primera demo: modelo de datos inicial, guion de la demo, hoja de ruta, prueba con el equipo del 14/10 y puesta en marcha del 15/10. Sirven para entender de dónde viene una decisión, pero ya no describen cómo es el sistema.

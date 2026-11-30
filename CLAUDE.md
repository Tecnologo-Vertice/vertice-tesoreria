# Vértice Tesorería: instrucciones para Claude

Este archivo es el contexto común del proyecto en cualquier compu (casa y trabajo). Lo que se decida y valga de ahora en más va acá o en `agentes/00-orquestador/`, no solo en la memoria local de Claude.

## Quién y cómo

- Trabaja Brian, del área de Tecnología de Vértice BI, solo. Escribir en español rioplatense simple (voseo).
- Equipo:
  - Santi: controller de Tesorería; mantiene el Apps Script VBI+, el motor del Flujo y las planillas.
  - Vivi: Tesorería, carga pagos.
  - Guido: Administración, contabiliza en Xubio y concilia.
- Ocho empresas del grupo: cinco con Xubio y tres con Ralpharma, que no tiene API.
- Objetivo: la app nueva (`demo/`) tiene que hacer todo lo que hace el Apps Script, con todo el contenido de Santi, para reemplazarlo.
- Claude trabaja como orquestador de agentes (`agentes/`, ver `agentes/README.md`). Delegar en modelos más baratos (Sonnet) y cuidar los tokens.

## Al empezar una sesión

1. `git pull` en esta carpeta.
2. Leer `agentes/00-orquestador/ESTADO_ACTUAL.md`: dónde quedamos, números del Flujo para comparar, tandas que faltan.
3. Si hace falta más detalle: `agentes/00-orquestador/PARIDAD_COMPLETA.md` (matriz contra el Apps Script), `DECISIONES.md` y `PREGUNTAS_SANTI.md`.

Al cerrar una tanda, actualizar `ESTADO_ACTUAL.md`.

## Dónde está cada cosa

| Qué | Dónde | Llega a la otra compu por |
|---|---|---|
| App (React + Supabase + funciones de Netlify) | `demo/` | git (GitHub `Tecnologo-Vertice/vertice-tesoreria`, `main`) |
| Plan, paridad, revisiones, bitácoras | `agentes/` (fuera de git) | Google Drive |
| Copias del Apps Script (solo lectura, tienen claves) | `vertice_desarrollo_*/`, `apps_script_*/`, `vertice_produccion/` (fuera de git) | Google Drive |
| Herramientas de la base real (ensayo, aplicar, respaldo, carga) | `../herramientas_base/` (ver su README) | Google Drive |
| Respaldos de la base | `../respaldos_base/` | Google Drive |
| Contraseña de la base | `demo/.env.basereal` (fuera de git) | Google Drive |

Netlify publica solo cada push a `main`.

## Reglas que no se negocian

- **El Apps Script no se toca.** Solo lectura: nunca `clasp push` ni editar las copias bajadas. No insistir con rotar las claves que tiene escritas.
- **Las planillas de Google son de solo lectura.** Nunca escribir, actualizar, agregar, limpiar, insertar ni copiar.
- **Sin el OK explícito de Brian para esa acción concreta,** no se aplican migraciones en la base real, no se confirma una carga y no se hace push a `main`. Un OK anterior no vale para la siguiente.
- **Antes de aplicar en la base real:** respaldar (`node respaldar.mjs ...`) y ensayar (`node ensayar_migracion.mjs ...`, se deshace). El Flujo tiene que dar igual.
- **Nunca copiar claves, tokens ni contraseñas** a documentos, commits ni servicios externos. Nunca imprimir `demo/.env.basereal`. El mail del usuario es privado.
- **No commitear `agentes/`, `Flujo/` ni datos reales** (fotos de planillas, informes con datos van fuera del repositorio).
- **Todo lo que escribe afuera** (Xubio, bancos, mails, robot) va detrás de una variable `*_ENVIO_REAL` apagada por defecto.

## Reglas técnicas de la base (Supabase / Postgres)

- **Permisos:** desde la 0021 las funciones no tienen EXECUTE por defecto. Toda función nueva o redefinida lleva `revoke execute ... from public, anon` y `grant execute ... to authenticated` y/o `service_role`. Las pruebas con PGlite no detectan un grant faltante.
- **Funciones que escriben:** SECURITY DEFINER con `set search_path = public`, `exigir_rol` y `exigir_empresa`, y auditoría. Las tablas nuevas llevan RLS con `empresas_visibles()`. Las vistas, `security_invoker`.
- **Fechas:** siempre `hoy_ar()`, nunca `current_date` (es UTC; después de las 21 da el día siguiente). Días hábiles con `es_dia_habil` y `dia_habil_desde`, que tienen en cuenta los feriados.
- **Migraciones:** `demo/supabase/migrations/00XX_nombre.sql`, que se puedan correr dos veces. Al redefinir una función, partir de su última definición vigente. Después, `npm run sql:unir` regenera `supabase/instalar_todo.sql`.
- **Pagos reales:** hoy todos son `gestion='HOJA'` (espejo de la planilla). No romper `espejar_pagos`.
- **Crons de Netlify:** en UTC (Argentina es UTC-3) y con `tomar_bloqueo`.
- **Fin de línea:** LF.

## Pruebas (en `demo/`)

`npm test` corre todo, incluidas `test:sql`, `test:tesoreria` y las de cada tanda. También `npm run typecheck` y `npm run build`.

Los mensajes "El sistema no puede encontrar la ruta especificada" de PGlite en Windows son ruido.

## Git

- Push desde la herramienta Bash, no desde PowerShell. La primera vez en cada compu pide iniciar sesión en GitHub (se abre una ventana).
- Si se trabaja en las dos compus: `git pull` al empezar y `git push` al terminar. No tener abierta la misma carpeta de Drive con git en las dos compus a la vez.

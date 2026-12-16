# Vértice Tesorería: instrucciones para Claude

Este archivo es el contexto común del proyecto en cualquier compu (casa y trabajo). Lo que se decida y valga de ahora en más va acá o en `agentes/00-orquestador/`, no solo en la memoria local de Claude.

## Quién y cómo

- Trabaja Brian, del área de Tecnología de Vértice BI, solo. Escribir en español rioplatense simple (voseo).
- El equipo trabaja todos los días en **VBI+**, el sistema hecho en Apps Script (sus pantallas, no planillas a mano). VBI+ ya escribe solo en Xubio y avisa a los proveedores. Referencia: la presentación "VBI+ — De la factura al Flujo de caja".
- Equipo (roles según esa presentación):
  - Santi: controller. Sube los extractos, concilia los bancos (Ok o F), carga ajustes en el Flujo. Mantiene VBI+, el motor del Flujo y las planillas.
  - Agustín: Contabilidad, compañero nuevo (diciembre 2026). Concilia junto con Santi.
  - Vivi: Tesorería. Decide qué pagar con el Flujo, paga y carga el pago.
  - Guido y Mariela: Administración. Aprueban facturas, corrigen lo que la IA no leyó y resuelven rechazos de Xubio. Guido contabiliza en Xubio.
  - Felipe: jefe de Brian. En el sistema mira sobre todo el Flujo de caja.
- **Nombres (decisión del 16/12/2026).** La app nueva (`demo/`) se llama **Vértice BI+** y su sigla dentro del sistema es **VBI+**. En este archivo y en los documentos anteriores a esa fecha, "VBI+" es el sistema viejo de Apps Script; de ahora en más a ese se lo llama "el Apps Script".
- Ocho empresas del grupo: cinco con Xubio y tres con Ralpharma, que no tiene API.
- Objetivo: la app nueva (`demo/`) tiene que hacer todo lo que hace VBI+, con todo el contenido de Santi, para reemplazarlo. El pase es por módulo: el mismo día se apagan en VBI+ las tareas de ese módulo y se prenden las de la app. Comparar siempre "la misma pantalla en VBI+ y en la app".
- Claude trabaja como orquestador de agentes (`agentes/`, ver `agentes/README.md`). Delegar en modelos más baratos (Sonnet) y cuidar los tokens.

## Al empezar una sesión

1. `git pull` en esta carpeta (y en la copia local, ver abajo).
2. Leer `agentes/00-orquestador/ESTADO_ACTUAL.md`: dónde quedamos, números del Flujo para comparar, tandas que faltan.
3. Si hace falta más detalle, en `agentes/00-orquestador/`: `PARIDAD_ACTUALIZADA_2026-12-11.md` (matriz contra VBI+), `DECISIONES.md`, `PREGUNTAS_SANTI.md` y `REVISION_PAGOS_FLUJO_2026-12-11.md` (arreglos pendientes antes de prender el envío a Xubio).

Al cerrar una tanda, actualizar `ESTADO_ACTUAL.md`.

## Dónde está cada cosa

| Qué | Dónde | Llega a la otra compu por |
|---|---|---|
| App (React + Supabase + funciones de Netlify) | `demo/` | git (GitHub `Tecnologo-Vertice/vertice-tesoreria`, `main`) |
| Documentación | `docs/` (índice en `docs/README.md`; lo de octubre en `docs/historico/`) | git |
| Controles de GitHub (CI, CodeQL, Dependabot, señal de vida de Supabase) y agentes revisores | `.github/`, `.claude/agents/` | git |
| Plan, paridad, revisiones, bitácoras | `agentes/` (fuera de git) | Google Drive |
| Copias del Apps Script (solo lectura, tienen claves) | `vertice_desarrollo_*_2026-11-26*/` (fuera de git) | Google Drive |
| Herramientas de la base real (ensayo, aplicar, respaldo, carga, reloj adelantado) | `../herramientas_base/` (ver su README) | Google Drive |
| Respaldos de la base | `../respaldos_base/` | Google Drive |
| Lo archivado (copias viejas del Apps Script, parches ya aplicados, material inicial) | `../_archivo_2026-12/` (ver su LEEME) | Google Drive |
| Contraseña de la base | `demo/.env.basereal` (fuera de git) | Google Drive |

**Copia local fuera de Drive.** `npm` adentro de la carpeta de Drive deja librerías rotas (archivos vacíos). La demo y las pruebas se corren desde una copia de git fuera de Drive (worktree; en la compu del trabajo, `C:\Users\admic\vertice-local`). Para ponerla al día: `git checkout --detach main` y `npm ci` en su `demo/`.

**Netlify** publica cada push a `main` que toque la app. Con la regla `ignore` de `demo/netlify.toml` no publica si el cambio es solo de migraciones, pruebas, scripts, documentación o cosas fuera de `demo/`. Tesorería sigue en la cuenta vieja de Netlify (créditos gratis) hasta que Brian decida el pase a la cuenta nueva.

**Supabase** está en el plan gratis: se pausa tras 7 días sin actividad. La mantienen viva las tareas programadas de Netlify y, además, la señal de vida diaria de GitHub Actions (`.github/workflows/senal-de-vida.yml`, secretos `SUPABASE_URL` y `SUPABASE_ANON_KEY`).

## Reglas que no se negocian

- **El Apps Script no se toca.** Solo lectura: nunca `clasp push` ni editar las copias bajadas. No insistir con rotar las claves que tiene escritas.
- **Las planillas de Google son de solo lectura.** Nunca escribir, actualizar, agregar, limpiar, insertar ni copiar.
- **Sin el OK explícito de Brian para esa acción concreta,** no se aplican migraciones en la base real, no se confirma una carga y no se hace push a `main`. Un OK anterior no vale para la siguiente. Los commits locales sí se pueden hacer.
- **Antes de aplicar en la base real:** respaldar (`node respaldar.mjs ...`) y ensayar (`node ensayar_migracion.mjs ...`, se deshace). El Flujo tiene que dar igual, o cambiar solo en lo que se buscaba y explicarlo.
- **Nunca copiar claves, tokens ni contraseñas** a documentos, commits ni servicios externos. Nunca imprimir `demo/.env.basereal`. El mail del usuario es privado.
- **No commitear `agentes/`, `Flujo/` ni datos reales** (fotos de planillas, informes con datos van fuera del repositorio).
- **Todo lo que escribe afuera** (Xubio, bancos, mails, robot) va detrás de una variable `*_ENVIO_REAL` apagada por defecto.
- **Barreras automáticas** (`.claude/settings.json` y `.claude/hooks/guardia.mjs`): bloquean leer o nombrar archivos `.env` (salvo `.env.example`) y `clasp push`, y preguntan siempre antes de `git push` y de `--confirmo`. No sacarlas ni esquivarlas; si una frena algo legítimo, avisar a Brian.

## Herramientas de Claude

- `/nueva-migracion` y `/cerrar-tanda` (`.claude/skills/`): los pasos de siempre para armar una migración y cerrar una tanda.
- context7 (`.mcp.json`): documentación al día de React, Supabase, Netlify y demás librerías. Solo se le preguntan cosas de librerías; nunca código, datos ni nombres del proyecto. La primera vez en cada compu Claude Code pide aprobarlo.

## Reglas técnicas de la base (Supabase / Postgres)

- **Permisos:** desde la 0021 las funciones no tienen EXECUTE por defecto. Toda función nueva o redefinida lleva `revoke execute ... from public, anon` y `grant execute ... to authenticated` y/o `service_role`. Las pruebas con PGlite no detectan un grant faltante. Desde la 0051 el rol `postgres` crea funciones sin EXECUTE para PUBLIC en cualquier esquema: si se instala una extensión, revisar los grants de sus funciones.
- **Funciones que escriben:** SECURITY DEFINER con `set search_path = public`, `exigir_rol` y `exigir_empresa`, y auditoría. Las tablas nuevas llevan RLS con `empresas_visibles()`. Las vistas, `security_invoker`.
- **Fechas:** siempre `hoy_ar()`, nunca `current_date` (es UTC; después de las 21 da el día siguiente). Días hábiles con `es_dia_habil` y `dia_habil_desde`, que tienen en cuenta los feriados.
- **Migraciones:** `demo/supabase/migrations/00XX_nombre.sql`, que se puedan correr dos veces. Al redefinir una función, partir de su última definición vigente. Después, `npm run sql:unir` regenera `supabase/instalar_todo.sql`.
- **Flujo:** cuando una regla del Flujo difiere de VBI+, primero leer el motor (`proyeccionesAlMotor_` y vecinas en `vertice_desarrollo_motor_flujo_2026-11-26/ConectorFlujoV2.js`). Si VBI+ hace lo mismo, no se "arregla" solo en la app: se pregunta a Santi, porque en la semana en paralelo los dos tienen que dar igual.
- **Pagos reales:** hoy todos son `gestion='HOJA'` (espejo de lo que carga VBI+). No romper `espejar_pagos`.
- **Crons de Netlify:** en UTC (Argentina es UTC-3) y con `tomar_bloqueo`.
- **Fin de línea:** LF.

## Pruebas (en `demo/`, desde la copia local)

`npm test` corre todo, incluidas `test:sql`, `test:tesoreria` y las de cada tanda. También `npm run typecheck`, `npm run lint` y `npm run build`.

- **Que no dependan del día.** Nada de fechas fijas que se vencen: calcularlas desde `hoy_ar()` y con días hábiles. Antes de cerrar una tanda que toque fechas o el Flujo, correr `test:tesoreria` con el reloj adelantado (sábado, lunes, feriado, cambio de mes) con `../herramientas_base/adelantar_reloj.mjs`.
- **Que combinen migraciones.** Los errores aparecen en el cruce (por ejemplo 0041 con 0046, pago con cheque, pago con robot): cada tanda prueba también la combinación con las funciones que toca.

Los mensajes "El sistema no puede encontrar la ruta especificada" de PGlite en Windows son ruido.

## Git

- Push desde la herramienta Bash, no desde PowerShell. La primera vez en cada compu pide iniciar sesión en GitHub (se abre una ventana).
- Si se trabaja en las dos compus: `git pull` al empezar y `git push` al terminar. No tener abierta la misma carpeta de Drive con git en las dos compus a la vez.

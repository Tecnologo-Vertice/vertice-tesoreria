---
name: cerrar-tanda
description: Cierre de una tanda de Tesorería: pruebas completas, reloj adelantado, juntar en main sin perder cambios locales y actualizar ESTADO_ACTUAL. Usar cuando Brian pide /cerrar-tanda.
disable-model-invocation: true
argument-hint: "<rama o número de tanda>"
---

# Cerrar la tanda $ARGUMENTS

## 1. Pruebas (en la copia local fuera de Drive, en la rama de la tanda)
- En `demo/`: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`. Todo en 0 MAL. Los "El sistema no puede encontrar la ruta especificada" de PGlite son ruido.
- Reloj adelantado (siempre que la tanda toque fechas o el Flujo). Desde `demo/`, para DIAS = 0, 5, 6, 18 y 21 (además, el próximo 1/1 o cambio de mes si cae cerca):
  `DIAS=n NODE_OPTIONS="--import=file:///G:/Otros%20ordenadores/Mi%20port%C3%A1til/Vertice%20Bi/Vertice/herramientas_base/adelantar_reloj.mjs" npm run test:tesoreria`
  Anotar OK/MAL de cada corrida. Si algo falla solo con el reloj movido, es una fecha fija en una prueba o un `current_date`: arreglarlo antes de seguir.

## 2. Juntar en main (carpeta de Drive)
- `git update-index --refresh`. Los "M" fantasma de Drive: si `git hash-object f` es igual a `git rev-parse HEAD:f`, `git checkout -- f`.
- Si hay cambios locales a propósito (hoy: `demo/package.json` con `test:evaluar`), guardarlos aparte y volver a ponerlos después del merge.
- Borrar la copia de la migración que se usó para el ensayo en `demo/supabase/migrations/` de Drive.
- `git merge --ff-only <rama>` (o merge normal si main avanzó) y verificar `git log --oneline -3`.
- Nunca commitear `agentes/`, `Flujo/` ni datos reales.

## 3. Anotar
- Agregar una línea al final de `agentes/00-orquestador/ESTADO_ACTUAL.md` con: fecha, migración y commits, qué hace, resultados (npm test, reloj, revisor, ensayo con los números del Flujo), qué falta (OK para aplicar / push) y si el push publica en Netlify.
- Si hubo decisiones de Brian, a `DECISIONES.md`; si quedaron dudas sobre VBI+, a `PREGUNTAS_SANTI.md`.

## 4. No hacer sin OK explícito de Brian
Aplicar en la base real (`--confirmo`) ni push. La guardia de `.claude/hooks/guardia.mjs` igual lo pregunta.

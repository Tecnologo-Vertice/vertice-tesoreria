---
name: nueva-migracion
description: Pasos para armar una migración nueva de Supabase en Tesorería (permisos, fechas, idempotencia, pruebas, revisor, ensayo). Usar cuando Brian pide /nueva-migracion.
disable-model-invocation: true
argument-hint: "<qué tiene que hacer la migración>"
---

# Nueva migración: $ARGUMENTS

Seguir en orden. Si se delega en un constructor (Sonnet), pasarle esta lista completa.

## 1. Preparar
- Trabajar en la copia local fuera de Drive (`C:\Users\admic\vertice-local` o `-b`): `git checkout --detach main`, rama `tanda-00XX`, `npm ci` en `demo/` si hace falta.
- Número: la siguiente a la última de `demo/supabase/migrations/`. Nombre `00XX_que_hace.sql`.
- Si hay una regla del Flujo distinta de VBI+, leer antes el motor (`proyeccionesAlMotor_` y vecinas en `vertice_desarrollo_motor_flujo_2026-11-26/ConectorFlujoV2.js`). Si VBI+ hace lo mismo, no se "arregla" solo en la app: va a `agentes/00-orquestador/PREGUNTAS_SANTI.md`.

## 2. Escribir (reglas de CLAUDE.md)
- Que se pueda correr dos veces (`create or replace`, `if not exists`, `do $$ ... $$` con chequeos).
- Al redefinir una función: partir de su ÚLTIMA definición vigente (buscar con grep la migración más nueva que la toca).
- Toda función nueva o redefinida: `revoke execute ... from public, anon` y `grant execute ... to authenticated` y/o `service_role`.
- Funciones que escriben: SECURITY DEFINER, `set search_path = public`, `exigir_rol(...)`, `exigir_empresa(...)`, auditoría.
- Tablas nuevas: RLS con `empresas_visibles()`. Vistas: `security_invoker`.
- Fechas: `hoy_ar()`, nunca `current_date`. Días hábiles con `es_dia_habil` / `dia_habil_desde`.
- Pagos reales son `gestion='HOJA'`: no romper `espejar_pagos`.
- Lo que escribe afuera (Xubio, bancos, mails, robot) detrás de una variable `*_ENVIO_REAL` apagada.
- Fin de línea LF.

## 3. Probar
- `demo/supabase/pruebas/probar_00XX.mjs` con PGlite: el caso pedido, los permisos (anon no puede; el rol correcto sí, el incorrecto no), correrla dos veces, y la COMBINACIÓN con las funciones que toca (pago con cheque, robot, migraciones anteriores que redefinen lo mismo). Fechas calculadas desde `hoy_ar()`, nunca fijas.
- Sumarla a `test:tesoreria` en `demo/package.json`.
- `npm run sql:unir`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`.
- Si toca fechas o el Flujo: `/cerrar-tanda` corre además el reloj adelantado.

## 4. Revisar y ensayar
- Revisor `revisor-base` (y `revisor-seguridad` si toca permisos, archivos o funciones de Netlify) sobre el diff. Corregir hasta LISTA.
- Ensayo contra la base real (se deshace): copiar la migración a la carpeta de Drive `demo/supabase/migrations/`, `node ensayar_migracion.mjs 00XX_...sql` desde `../herramientas_base/`. Tiene que dar FLUJO IGUAL o cambiar solo en lo buscado (explicarlo). Después borrar la copia de Drive antes de juntar la rama.

## 5. Lo que necesita OK de Brian (cada vez, uno no vale para el siguiente)
- Aplicar: `node respaldar.mjs antes_00XX` y después `node ensayar_migracion.mjs 00XX_...sql --confirmo` (una sola vez).
- Push a main.
- Antes de pedir el OK, contarle: qué hace, resultado del ensayo, si el push publica en Netlify (toca `demo/src` o `netlify/functions`).

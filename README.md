# Vértice Tesorería · la app que reemplaza a VBI+

La app nueva de Tesorería: facturas, aprobación, pagos, cheques, bancos y Flujo de caja para las ocho empresas del grupo. Reemplaza por módulos a VBI+, el sistema en Apps Script que el equipo usa hoy.

Publicada en https://verticetesoreria.netlify.app (con login de Google). Netlify publica solo cada push a `main` que toque la app.

## Qué hay

| Carpeta / archivo | Qué es |
|---|---|
| [demo/](demo/) | La app: React + TypeScript + Tailwind (Vite), base Postgres en Supabase (`supabase/`: migraciones y pruebas) y funciones de Netlify (`netlify/functions/`: Xubio, bancos, IA, ingesta, tareas programadas). `gas/` tiene los carteros de Apps Script que todavía traen facturas desde Gmail y Drive. |
| [docs/](docs/README.md) | Documentación: índice con lo vigente y, aparte, lo histórico (la etapa de octubre). |
| [.github/](.github/) | CI (tipos, lint, pruebas, build), CodeQL, Dependabot y la señal de vida diaria de Supabase. |
| [CLAUDE.md](CLAUDE.md) | Reglas del proyecto (base real, permisos, fechas, pruebas, git). |

Fuera de git, en la misma carpeta de Drive: `agentes/` (estado, decisiones, paridad), las copias de solo lectura de VBI+ (`vertice_desarrollo_*_2026-11-26*/`, tienen claves), y al lado `../herramientas_base/` (respaldar, ensayar y aplicar migraciones) y `../respaldos_base/`.

## Correr la demo

La demo corre con datos ficticios, sin login ni base real. **No instalar dentro de la carpeta de Google Drive** (las librerías quedan rotas): usar una copia de git fuera de Drive.

```bash
cd demo
npm ci
npm run dev        # http://127.0.0.1:5173
npm test           # todas las pruebas (también typecheck, lint y build)
```

## Reglas

- Sin datos reales en el repositorio (PDF, CUIT, planillas): van fuera de git.
- Ninguna clave en el código: van en las variables de entorno de Netlify.
- Lo que escribe afuera (Xubio, bancos, mails, robot) está apagado por defecto detrás de `*_ENVIO_REAL`.
- Las decisiones con Santi se anotan en `agentes/00-orquestador/DECISIONES.md`, no en el chat.

# proyecto_futuro · Vértice Tesorería fuera de Apps Script

Carpeta del sistema nuevo. Acá vive todo lo que reemplaza, por etapas, al Apps Script de producción. Nada de esta carpeta toca Xubio, Gmail, Drive ni la hoja de Santi.

## Qué hay

| Carpeta / archivo | Qué es |
|---|---|
| [demo/](demo/) | La app (Vite + React + TypeScript + Tailwind). Corre en **modo demo** con datos ficticios, o en **modo conectado** con base real. Incluye `supabase/` (SQL), `netlify/functions/` (IA, Xubio, ingesta) y `gas/` (puente del Apps Script). |
| [docs/](docs/README.md) | Documentación: índice con lo vigente y, aparte, lo histórico (la etapa de octubre). |
| `vertice_desarrollo_*_2026-11-26*/` | Copias de solo lectura del Apps Script (VBI+) del 26/11. **Tienen claves: no se commitean** (fuera de git). Las copias más viejas están en `../_archivo_2026-12/`. |

## Correr la demo

```bash
cd demo
npm install
npm run dev        # http://localhost:5173
npm run build      # genera dist/ para publicar
npm run preview    # sirve dist/ en http://localhost:4173
```

## Publicar en Netlify (cuenta de la empresa)

Opción A, desde la terminal:

```bash
npm install -g netlify-cli
cd demo
netlify login
netlify init          # crear sitio nuevo, build "npm run build", publish "dist"
netlify deploy --prod
```

Opción B, sin instalar nada: `npm run build` y arrastrar la carpeta `demo/dist` en https://app.netlify.com/drop.

El archivo `demo/netlify.toml` ya trae el comando de build, el redirect para la SPA y el header `noindex`.

## Reglas de esta carpeta

- Solo datos ficticios. Si algún día entra un PDF o CUIT real, va a `.gitignore` y no se commitea.
- Ninguna clave en el código. Cuando haya backend, las claves van a variables de entorno de Netlify o a Supabase Vault.
- Lo que se decide con Santi se anota en `docs/` como decisión fechada, no en el chat.

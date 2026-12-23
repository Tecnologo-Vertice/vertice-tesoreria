-- 0056 · Cartero de Gmail y Drive dentro de la app.
--
-- Reemplaza a los dos carteros del Apps Script (gas/CarteroGmail.gs y gas/CarteroDrive.gs): funciones programadas de
-- Netlify leen Gmail y Drive solo en lectura y meten cada archivo por el mismo camino que /api/ingesta/adjunto.
-- Como no se puede etiquetar ni marcar nada en Google, acá se anota qué mails y archivos ya se miraron:
--   · estado LISTO: se mandó todo lo que tenía, o no tenía nada que mandar (sin adjuntos útiles, archivo de más de 4 MB).
--   · estado FALLO: algo falló (red, Storage, la base); se reintenta en la próxima pasada, hasta 5 veces.
--   · estado ABANDONADO: falló 5 veces; deja de reintentarse y se carga a mano.
-- Lo que ya está en documentos (por id de mail o de archivo + nombre) tampoco se vuelve a bajar: eso lo controla documentos.
-- Se puede correr dos veces. Solo lo usa el servidor (service_role): sin reglas de lectura para las personas.

create table if not exists cartero_google_vistos (
  organizacion_id uuid not null references organizaciones,
  origen          text not null check (origen in ('GMAIL', 'DRIVE')),
  clave           text not null,                 -- id del mail (Gmail) o del archivo (Drive)
  estado          text not null check (estado in ('LISTO', 'FALLO', 'ABANDONADO')),
  intentos        integer not null default 0,
  motivo          text,
  actualizado_en  timestamptz not null default now(),
  primary key (organizacion_id, origen, clave)
);

alter table cartero_google_vistos enable row level security;
revoke all on cartero_google_vistos from public, anon, authenticated;
grant all on cartero_google_vistos to service_role;

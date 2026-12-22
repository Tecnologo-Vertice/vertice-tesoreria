-- 0054: la auditoría también registra la conciliación de un pago con su débito del banco, los asientos bancarios
-- y el comprobante de gastos del banco. Hasta acá esas acciones no dejaban rastro de quién ni cuándo (revisión del 21/12/2026),
-- y son parte de la historia de un pago que se ve en la pantalla Movimientos.
--
-- Se hace con disparadores sobre las tablas, sin redefinir conciliar_lotes, conciliar_movimientos, generar_asiento_bancario,
-- generar_asiento_complemento ni generar_comprobante_gastos: así queda registrado por cualquier camino que escriba.
-- No cambia el Flujo, la conciliación (Ok/F) ni los asientos. Se puede correr dos veces.

-- Quién lo hizo: la persona que está usando la app; si lo hizo una tarea del servidor, "Sistema" (como el resto de la auditoría).
create or replace function auditoria_quien(out nombre text, out r rol)
language plpgsql stable security definer set search_path = public as $$
declare u usuarios;
begin
  u := usuario_actual();
  nombre := coalesce(u.nombre, 'Sistema');
  r := coalesce(u.rol, 'ADMIN');
end $$;
revoke execute on function auditoria_quien() from public, anon, authenticated;

-- Pago conciliado con un débito del banco (uno a uno por movimientos_bancarios.pago_id; lotes por movimientos_pagos).
-- La conciliación se recalcula cada vez que cambia un pago: el mismo vínculo se anota una sola vez.
create or replace function auditar_conciliacion()
returns trigger language plpgsql security definer set search_path = public as $$
declare m movimientos_bancarios; v_pago uuid; v_detalle text; q record;
begin
  if tg_table_name = 'movimientos_pagos' then
    select * into m from movimientos_bancarios where id = new.movimiento_id;
    v_pago := new.pago_id;
  else
    m := new;
    v_pago := new.pago_id;
  end if;
  if v_pago is null or m.id is null then return new; end if;
  v_detalle := 'Conciliado con el débito del ' || to_char(m.fecha, 'DD/MM/YYYY') || ' por $ ' || to_char(abs(m.importe), 'FM999G999G999G990D00')
    || coalesce(' · ' || (select c.nombre from cuentas_origen c where c.id = m.cuenta_origen_id), '')
    || case when tg_table_name = 'movimientos_pagos' then ' (un débito que cubre varios pagos)' else '' end;
  if exists (select 1 from auditoria a where a.entidad = 'PAGO' and a.entidad_id = v_pago::text and a.accion = 'PAGO_CONCILIADO' and a.detalle = v_detalle) then
    return new;
  end if;
  select * into q from auditoria_quien();
  insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle, empresa_id)
  values (q.nombre, q.r, 'PAGO_CONCILIADO', 'PAGO', v_pago::text, v_detalle, m.empresa_id);
  return new;
end $$;
revoke execute on function auditar_conciliacion() from public, anon, authenticated;

drop trigger if exists trg_auditar_conciliacion on movimientos_bancarios;
create trigger trg_auditar_conciliacion after update of pago_id on movimientos_bancarios
for each row when (new.pago_id is not null and new.pago_id is distinct from old.pago_id)
execute function auditar_conciliacion();

drop trigger if exists trg_auditar_conciliacion_lote on movimientos_pagos;
create trigger trg_auditar_conciliacion_lote after insert on movimientos_pagos
for each row execute function auditar_conciliacion();

-- Asiento bancario (diario, complemento, transferencia propia o ajuste): queda quién lo generó.
create or replace function auditar_asiento()
returns trigger language plpgsql security definer set search_path = public as $$
declare u usuarios;
begin
  select * into u from usuarios x where x.email = lower(new.creado_por) or x.nombre = new.creado_por order by (x.email = lower(new.creado_por)) desc limit 1;
  insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle, empresa_id)
  values (coalesce(u.nombre, new.creado_por), coalesce(u.rol, 'ADMIN'), 'ASIENTO_BANCARIO', 'CUENTA', coalesce(new.cuenta_origen_id::text, new.id::text),
          to_char(new.fecha, 'DD/MM/YYYY') || ' · ' || new.descripcion, new.empresa_id);
  return new;
end $$;
revoke execute on function auditar_asiento() from public, anon, authenticated;

drop trigger if exists trg_auditar_asiento on asientos;
create trigger trg_auditar_asiento after insert on asientos
for each row execute function auditar_asiento();

-- Comprobante de gastos del banco (la factura "Extracto Bancario" que nace del extracto).
create or replace function auditar_comprobante_gastos()
returns trigger language plpgsql security definer set search_path = public as $$
declare q record;
begin
  select * into q from auditoria_quien();
  insert into auditoria (usuario, rol, accion, entidad, entidad_id, detalle, empresa_id)
  values (q.nombre, q.r, 'COMPROBANTE_GASTOS', 'FACTURA', new.id::text,
          'Comprobante de gastos del banco del ' || to_char(new.fecha, 'DD/MM/YYYY') || ' por $ ' || to_char(new.total, 'FM999G999G999G990D00'), new.empresa_id);
  return new;
end $$;
revoke execute on function auditar_comprobante_gastos() from public, anon, authenticated;

drop trigger if exists trg_auditar_comprobante_gastos on facturas;
create trigger trg_auditar_comprobante_gastos after insert on facturas
for each row when (new.tipo = 'Extracto Bancario')
execute function auditar_comprobante_gastos();

-- La búsqueda de "¿ya está anotado?" de auditar_conciliacion y la historia de cada factura y pago
-- entran por acá; sin este índice recorrerían la tabla entera en cada conciliación.
create index if not exists auditoria_por_entidad on auditoria (entidad, entidad_id, accion);

begin;
alter table public.pedidos
  add column if not exists estado_cocina text not null default 'pendiente',
  add column if not exists metodo_pago text,
  add column if not exists mesa_efectivo smallint,
  add column if not exists efectivo_intento uuid,
  add column if not exists efectivo_huella text,
  add column if not exists servido_en timestamptz,
  add column if not exists efectivo_cobrado_en timestamptz,
  add column if not exists efectivo_cobrado_por text;

create unique index if not exists pedidos_efectivo_intento_idx
  on public.pedidos (efectivo_intento) where efectivo_intento is not null;
create index if not exists pedidos_efectivo_pendiente_idx
  on public.pedidos (mesa_efectivo, id) where metodo_pago = 'efectivo' and estado = 'pendiente';
commit;

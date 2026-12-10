begin;
set local lock_timeout = '2s';

create table if not exists public.jornadas_local (
  fecha date primary key,
  abierta_en timestamptz not null default now(),
  abierta_por text not null,
  estado text not null default 'abierta' check (estado in ('abierta','cerrada','revisar')),
  cerrada_en timestamptz
);
create table if not exists public.jornada_cierres (
  fecha date not null references public.jornadas_local(fecha),
  revision integer not null check (revision>0),
  cerrado_en timestamptz not null default now(),
  cerrado_por text not null,
  resumen jsonb not null,
  primary key(fecha,revision)
);
create table if not exists public.jornada_cobros (
  origen text not null check(origen in ('pedido','camarero')),
  referencia text not null,
  fecha date not null references public.jornadas_local(fecha),
  cobrado_en timestamptz not null,
  metodo text not null check(metodo in ('credito_web','efectivo','terminal')),
  importe_cent bigint not null check(importe_cent>=0),
  registrado_por text not null,
  primary key(origen,referencia)
);
create index if not exists jornada_cobros_fecha on public.jornada_cobros(fecha);
create table if not exists public.jornada_facturas (
  numero text primary key,
  origen text not null,
  referencia text not null,
  fecha date not null references public.jornadas_local(fecha),
  registrada_en timestamptz not null default now(),
  importe_cent bigint not null check(importe_cent>=0),
  registrada_por text not null,
  unique(origen,referencia),
  foreign key(origen,referencia) references public.jornada_cobros(origen,referencia)
);
create index if not exists jornada_facturas_fecha on public.jornada_facturas(fecha);
create table if not exists public.jornada_cancelaciones (
  origen text not null check(origen in ('pedido','camarero')),
  referencia text not null,
  fecha date not null references public.jornadas_local(fecha),
  motivo text not null check(length(btrim(motivo)) between 5 and 240),
  fecha_evento timestamptz not null default now(),
  registrada_por text not null,
  primary key(origen,referencia)
);
alter table public.camarero_comandas add column if not exists cancelada_en timestamptz;

create or replace function public.fecha_jornada_instante(instante timestamptz)
returns date language sql stable set search_path=pg_catalog
as $$ select ((instante at time zone 'Atlantic/Canary')-interval '5 hours')::date $$;

create or replace function public.jornada_tocar(dia date, actor text)
returns void language sql set search_path=pg_catalog
as $$
  insert into public.jornadas_local as j(fecha,abierta_por) values(dia,actor)
  on conflict(fecha) do update set estado='revisar' where j.estado='cerrada'
$$;

create or replace function public.jornada_observar_pedido()
returns trigger language plpgsql set search_path=pg_catalog as $$
declare
  dia date;
  dia_cobro date;
  pago_ahora boolean;
  cents bigint;
begin
  if TG_OP='UPDATE' then
    if NEW.estado is not distinct from OLD.estado and
       (to_jsonb(NEW)->'estado_cocina') is not distinct from (to_jsonb(OLD)->'estado_cocina') and
       (to_jsonb(NEW)->'barra_listo') is not distinct from (to_jsonb(OLD)->'barra_listo')
    then return NEW; end if;
  end if;
  dia:=public.fecha_jornada_instante(coalesce(NEW.fecha::timestamptz,now()));
  perform public.jornada_tocar(dia,'automática');
  pago_ahora:=lower(btrim(coalesce(NEW.estado,''))) in ('paid','pagado');
  if TG_OP='UPDATE' then
    pago_ahora:=pago_ahora and lower(btrim(coalesce(OLD.estado,''))) not in ('paid','pagado');
  end if;
  if pago_ahora then
    cents:=case when NEW.total::numeric between 0 and 90071992547409 then round(NEW.total::numeric*100)::bigint end;
    if cents is not null and cents>=0 and not exists(
      select 1 from public.jornada_cobros where origen='pedido' and referencia=NEW.id::text
    ) then
      dia_cobro:=public.fecha_jornada_instante(now());
      perform public.jornada_tocar(dia_cobro,'automática');
      insert into public.jornada_cobros(origen,referencia,fecha,cobrado_en,metodo,importe_cent,registrado_por)
      values('pedido',NEW.id::text,dia_cobro,now(),'credito_web',cents,'estado pagado registrado en Neon')
      on conflict(origen,referencia) do nothing;
    end if;
  end if;
  return NEW;
end $$;

create or replace function public.jornada_observar_comanda()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if TG_OP='UPDATE' then
    if NEW.cocina_listo is not distinct from OLD.cocina_listo and NEW.barra_listo is not distinct from OLD.barra_listo
      and NEW.servida_en is not distinct from OLD.servida_en and NEW.cancelada_en is not distinct from OLD.cancelada_en
    then return NEW; end if;
  end if;
  perform public.jornada_tocar(public.fecha_jornada_instante(NEW.creada_en),'automática');
  return NEW;
end $$;

drop trigger if exists jornadas_pedidos_evento on public.pedidos;
create trigger jornadas_pedidos_evento after insert or update on public.pedidos
  for each row execute function public.jornada_observar_pedido();
drop trigger if exists jornadas_comandas_evento on public.camarero_comandas;
create trigger jornadas_comandas_evento after insert or update on public.camarero_comandas
  for each row execute function public.jornada_observar_comanda();
commit;

-- ------------------------------------------------------------------
-- Todo en la nube: Supabase deja de ser "copia de respaldo" y pasa a ser la
-- única fuente de los datos. Lo que ve una persona es lo que ven todas.
--
-- 1. `app_config`: la configuración que hasta ahora vivía en el navegador de
--    cada quien (categorías de ingreso y gasto, bancos, aulas, plantillas de
--    WhatsApp, equivalencias y descartes de préstamos). Una fila por clave,
--    el valor en jsonb.
-- 2. `bcv_rates.rate` admite null: una fecha puede tener solo la tasa euro.
--    Antes esa fecha no se podía guardar en la nube y se quedaba en un equipo.
--
-- Se puede correr más de una vez sin romper nada.
-- ------------------------------------------------------------------

create table if not exists public.app_config (
  clave        text primary key,
  valor        jsonb not null,
  updated_at   timestamptz not null default now(),
  updated_by   text not null default ''
);
comment on table public.app_config is
  'Configuración compartida (categorías, bancos, aulas, plantillas, alias de préstamos). Una fila por clave.';

alter table public.app_config enable row level security;

-- Leer: cualquier cuenta aprobada. Son listas de opciones, no datos personales.
drop policy if exists "aprobados_leen_config" on public.app_config;
create policy "aprobados_leen_config" on public.app_config
  for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.aprobado));

-- Escribir: tecnología, finanzas y control de estudio. Qué clave puede tocar
-- cada rol lo decide además el servidor (config.functions.ts).
drop policy if exists "gestores_escriben_config" on public.app_config;
create policy "gestores_escriben_config" on public.app_config
  for all to authenticated
  using ((select public.is_finanzas()) or (select public.is_celador_estudios()))
  with check ((select public.is_finanzas()) or (select public.is_celador_estudios()));

drop trigger if exists set_updated_at_app_config on public.app_config;
create trigger set_updated_at_app_config
  before update on public.app_config
  for each row execute function public.update_updated_at();

alter table public.bcv_rates alter column rate drop not null;

-- 3. Orden de las transacciones dentro de un mismo día (las flechas
--    arriba/abajo). Antes ese orden era la posición en el navegador; en la
--    nube hace falta guardarlo.
alter table public.transactions add column if not exists orden integer not null default 0;

-- Device console for every family: WaterController (monitor + tank/pump nodes) gets the same
-- factory batches, firmware, locked IDs, settings and support lookup that LoRa already has.
-- Activation is read from public.devices.confirmed_at (set when the device first reports), never from owners.

create table if not exists public.wc_factory_devices (
  device_id text primary key check (device_id ~ '^[0-9a-f]{8}$'),
  product text not null check (product in ('watercontroller','wc-tank-node','wc-pump-node')),
  code_hash text not null, batch text not null, registered_at timestamptz not null default now());
create table if not exists public.wc_firmware (
  id bigint generated always as identity primary key,
  product text not null check (product in ('watercontroller','wc-tank-node','wc-pump-node')),
  version text not null, sha256 text not null, size_bytes integer not null, storage_path text not null,
  signature text, notes text, active boolean not null default false, created_at timestamptz not null default now(),
  unique (product, version));
create table if not exists public.wc_device_locks (
  device_id text primary key, product text not null, locked_at timestamptz not null default now(), reason text not null);
create table if not exists public.wc_support_log (
  id bigint generated always as identity primary key, admin_id uuid not null, device_id text not null, reason text not null, at timestamptz not null default now());
create table if not exists public.wc_admin_settings (
  id boolean primary key default true check (id),
  require_factory_register boolean not null default true,
  grace_days integer not null default 7 check (grace_days between 0 and 60),
  node_report_minutes integer not null default 5 check (node_report_minutes between 1 and 120),
  offline_after_minutes integer not null default 15 check (offline_after_minutes between 2 and 1440),
  updated_at timestamptz not null default now());
insert into public.wc_admin_settings (id) values (true) on conflict do nothing;

do $$ declare t text; begin
  foreach t in array array['wc_factory_devices','wc_firmware','wc_device_locks','wc_support_log','wc_admin_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "admins read" on public.%I', t);
    execute format('create policy "admins read" on public.%I for select using (private.is_admin())', t);
  end loop;
end $$;
drop policy if exists "admins update settings" on public.wc_admin_settings;
create policy "admins update settings" on public.wc_admin_settings for update using (private.is_admin()) with check (private.is_admin());
revoke all on public.wc_factory_devices, public.wc_support_log from anon, authenticated;  -- hashes and logs are never readable from the browser
grant select on public.wc_firmware, public.wc_device_locks, public.wc_admin_settings to authenticated;
grant update on public.wc_admin_settings to authenticated;

create or replace function public.admin_wc_register_batch(p_batch text, p_rows jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  if coalesce(length(trim(p_batch)), 0) < 3 then raise exception 'name the batch'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'no rows'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r
     where exists (select 1 from public.devices d where d.id = r->>'id')
        or exists (select 1 from public.wc_factory_devices f where f.device_id = r->>'id')
        or exists (select 1 from public.lora_factory_devices f where f.device_id = r->>'id')) then
    raise exception 'some device IDs are already in use; generate the batch again';
  end if;
  insert into public.wc_factory_devices (device_id, product, code_hash, batch)
  select r->>'id', r->>'product', r->>'code_hash', p_batch from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  perform private.audit('factory.batch', jsonb_build_object('family', 'watercontroller', 'batch', p_batch, 'units', n));
  return n;
end $$;

-- One list for both families: units made, claimed (an account added it) and activated (it has reported), never who owns it.
create or replace function public.admin_device_batches(p_family text) returns table(batch text, product text, units bigint, claimed bigint, activated bigint, made timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  if p_family = 'lora' then
    return query select f.batch, f.product, count(*), count(d.id), count(d.confirmed_at), min(f.registered_at)
      from public.lora_factory_devices f left join public.devices d on d.id = f.device_id group by f.batch, f.product order by min(f.registered_at) desc;
  else
    return query select f.batch, f.product, count(*), count(d.id), count(d.confirmed_at), min(f.registered_at)
      from public.wc_factory_devices f left join public.devices d on d.id = f.device_id group by f.batch, f.product order by min(f.registered_at) desc;
  end if;
end $$;

create or replace function public.admin_wc_set_firmware_active(p_id bigint, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare f record;
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  select * into f from public.wc_firmware where id = p_id;
  if f is null then raise exception 'no such release'; end if;
  if p_active and f.signature is null then raise exception 'this release is not signed; sign it before activating'; end if;
  if p_active then update public.wc_firmware set active = false where product = f.product and active and id <> p_id; end if;
  update public.wc_firmware set active = p_active where id = p_id;
  perform private.audit('firmware.' || case when p_active then 'activate' else 'deactivate' end, jsonb_build_object('product', f.product, 'version', f.version));
end $$;

create or replace function public.admin_wc_unlock(p_device text, p_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'give a reason'; end if;
  insert into public.wc_support_log (admin_id, device_id, reason) values ((select auth.uid()), p_device, 'unlock: ' || p_reason);
  delete from public.wc_device_locks where device_id = p_device;
  return found;
end $$;

-- Support lookup by ID: type, name, activation, firmware and last report. Never the owner. Logged with a reason.
create or replace function public.admin_wc_support_lookup(p_device text, p_reason text)
returns table(product text, name text, created_at timestamptz, locked boolean, batch text, activated boolean, fw text, last_report timestamptz, online boolean)
language plpgsql security definer set search_path = '' as $$
declare off_min integer;
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'give a reason'; end if;
  insert into public.wc_support_log (admin_id, device_id, reason) values ((select auth.uid()), p_device, p_reason);
  select offline_after_minutes into off_min from public.wc_admin_settings where id;
  return query
    select d.product, d.name, d.created_at, false, f.batch, d.confirmed_at is not null, s.fw, s.received_at, coalesce(s.received_at > now() - make_interval(mins => off_min), false)
      from public.devices d
      left join public.wc_factory_devices f on f.device_id = d.id
      left join public.device_status s on s.device_id = d.id
     where d.id = p_device and d.product in ('watercontroller','wc-tank-node','wc-pump-node')
    union all
    select l.product, null, l.locked_at, true, null, false, null, null, false
      from public.wc_device_locks l where l.device_id = p_device and not exists (select 1 from public.devices d where d.id = p_device);
end $$;

revoke execute on function public.admin_wc_register_batch(text, jsonb), public.admin_device_batches(text), public.admin_wc_set_firmware_active(bigint, boolean),
  public.admin_wc_unlock(text, text), public.admin_wc_support_lookup(text, text) from public, anon;
grant execute on function public.admin_wc_register_batch(text, jsonb), public.admin_device_batches(text), public.admin_wc_set_firmware_active(bigint, boolean),
  public.admin_wc_unlock(text, text), public.admin_wc_support_lookup(text, text) to authenticated;

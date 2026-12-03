-- Jaldhara Vistarak (extender) is a fourth WaterController-family product.
do $$ declare t text; c text; begin
  foreach t in array array['wc_factory_devices','wc_firmware'] loop
    for c in select conname from pg_constraint where conrelid = ('public.' || t)::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%wc-tank-node%' loop
      execute format('alter table public.%I drop constraint %I', t, c);
    end loop;
    execute format($f$alter table public.%I add constraint %I check (product in ('watercontroller','wc-tank-node','wc-pump-node','wc-extender'))$f$, t, t || '_product_check');
  end loop;
end $$;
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
     where d.id = p_device and d.product in ('watercontroller','wc-tank-node','wc-pump-node','wc-extender')
    union all
    select l.product, null, l.locked_at, true, null, false, null, null, false
      from public.wc_device_locks l where l.device_id = p_device and not exists (select 1 from public.devices d where d.id = p_device);
end $$;
revoke execute on function public.admin_wc_support_lookup(text, text) from public, anon;
grant execute on function public.admin_wc_support_lookup(text, text) to authenticated;

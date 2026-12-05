-- The Hub's device product ID is now 'jaldhara-hub' everywhere (the app, firmware and device cloud used
-- 'water-controller', the website 'watercontroller', so the website could not name the devices).
-- The plan group key stays 'watercontroller' (the whole Jaldhara family, referenced by plans and subscriptions).
begin;
alter table public.wc_factory_devices drop constraint if exists wc_factory_devices_product_check;
alter table public.wc_firmware drop constraint if exists wc_firmware_product_check;
update public.wc_factory_devices set product = 'jaldhara-hub' where product in ('watercontroller', 'water-controller');
update public.wc_firmware set product = 'jaldhara-hub' where product in ('watercontroller', 'water-controller');
alter table public.wc_factory_devices add constraint wc_factory_devices_product_check
  check (product in ('jaldhara-hub', 'wc-tank-node', 'wc-pump-node', 'wc-extender'));
alter table public.wc_firmware add constraint wc_firmware_product_check
  check (product in ('jaldhara-hub', 'wc-tank-node', 'wc-pump-node', 'wc-extender'));
update public.wc_device_locks set product = 'jaldhara-hub' where product in ('watercontroller', 'water-controller');
update public.devices set product = 'jaldhara-hub' where product in ('watercontroller', 'water-controller');
update public.shop_products set device_product = 'jaldhara-hub' where device_product in ('watercontroller', 'water-controller');
update public.plan_groups set products = array_replace(array_replace(products, 'watercontroller', 'jaldhara-hub'), 'water-controller', 'jaldhara-hub');
update public.campaigns set products = array_replace(array_replace(products, 'watercontroller', 'jaldhara-hub'), 'water-controller', 'jaldhara-hub');

create or replace function public.admin_wc_support_lookup(p_device text, p_reason text)
 returns table(product text, name text, created_at timestamp with time zone, locked boolean, batch text, activated boolean, fw text, last_report timestamp with time zone, online boolean)
 language plpgsql security definer set search_path to ''
as $function$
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
     where d.id = p_device and d.product in ('jaldhara-hub','wc-tank-node','wc-pump-node','wc-extender')
    union all
    select l.product, null, l.locked_at, true, null, false, null, null, false
      from public.wc_device_locks l where l.device_id = p_device and not exists (select 1 from public.devices d where d.id = p_device);
end $function$;
commit;

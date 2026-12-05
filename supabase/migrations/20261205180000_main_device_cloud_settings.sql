-- Admin settings are for the main devices only (Jaldhara Hub, Sarthi gateway): how often they report to the cloud and
-- when they count as offline. How often modules/nodes report to their Hub is the owner's choice, in the app.

-- Jaldhara: the module intervals leave the admin settings
create or replace function public.wc_device_settings()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('offline_after_minutes', offline_after_minutes) from public.wc_admin_settings where id;
$$;
alter table public.wc_admin_settings
  drop column if exists node_report_minutes,
  drop column if exists header_fast_minutes,
  drop column if exists storage_check_minutes,
  drop column if exists pump_report_s,
  drop column if exists extender_report_s;

-- Sarthi gateway: how often it syncs with the cloud, and when it counts as offline
alter table public.lora_admin_settings
  add column if not exists gateway_sync_s          integer not null default 300 check (gateway_sync_s between 60 and 3600),
  add column if not exists gateway_offline_minutes integer not null default 10  check (gateway_offline_minutes between 2 and 1440);
alter table public.lora_admin_settings drop constraint if exists lora_admin_settings_offline_vs_sync;
alter table public.lora_admin_settings add constraint lora_admin_settings_offline_vs_sync
  check (gateway_offline_minutes * 60 >= gateway_sync_s * 2);

-- for the app (any signed-in user): when each main device counts as offline
create or replace function public.device_settings()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'jaldhara_offline_minutes', (select offline_after_minutes from public.wc_admin_settings where id),
    'sarthi_gateway_offline_minutes', (select gateway_offline_minutes from public.lora_admin_settings where id));
$$;
revoke all on function public.device_settings() from public, anon;
grant execute on function public.device_settings() to authenticated;

create or replace function public.admin_overview()
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare off_min integer; gw_min integer;
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  select offline_after_minutes into off_min from public.wc_admin_settings where id;
  select gateway_offline_minutes into gw_min from public.lora_admin_settings where id;
  return jsonb_build_object(
    'users', (select count(*) from auth.users),
    'new_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'subscribers', coalesce((select jsonb_object_agg(plan, n) from (select plan, count(*) n from public.subscriptions
        where status in ('active', 'trialing', 'past_due') and (current_period_end is null or current_period_end > now()) group by plan) x), '{}'),
    'devices', coalesce((select jsonb_object_agg(product, n) from (select product, count(*) n from public.devices group by product) x), '{}'),
    -- main devices: their "offline after" setting; trackers and others: 10 minutes
    'online', coalesce((select jsonb_object_agg(product, n) from (
        select d.product, count(*) n from public.devices d
          left join public.device_status st on st.device_id = d.id
          left join public.lora_gateways g on g.device_id = d.id
          left join public.lora_children c on c.device_id = d.id
         where greatest(st.received_at, g.last_seen, c.last_heard) > now() - make_interval(mins =>
               case when d.product like 'jaldhara-%' or d.product like 'wc-%' then coalesce(off_min, 10)
                    when d.product = 'lora-gateway' then coalesce(gw_min, 10) else 10 end)
         group by d.product) x), '{}'),
    'alerts_24h', (select count(*) from public.alert_events where kind = 'raised' and at > now() - interval '24 hours'),
    'pending_orders', (select count(*) from public.shop_orders where status = 'pending'),
    'revenue_30d', (select coalesce(sum(total), 0) from public.shop_orders where status = 'paid' and decided_at > now() - interval '30 days'),
    'live_campaigns', (select count(*) from public.campaigns where active and now() between starts_at and ends_at),
    'factory_unclaimed', (select count(*) from public.lora_factory_devices where first_claimed_at is null));
end $function$;

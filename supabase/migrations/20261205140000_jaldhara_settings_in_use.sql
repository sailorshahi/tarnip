-- The Jaldhara settings on the admin website now take effect:
--   node_report_minutes   -> sent to each Hub in the reply to its report (device-ingest); the Hub uses it for its
--                            modules until the owner picks their own interval in the app. The Hub accepts 5 to 45 min.
--   offline_after_minutes -> the offline push alert (device-watch), the app's online/offline, and the admin overview.

alter table public.wc_admin_settings drop constraint if exists wc_admin_settings_node_report_minutes_check;
update public.wc_admin_settings set node_report_minutes = least(45, greatest(5, node_report_minutes));
alter table public.wc_admin_settings add constraint wc_admin_settings_node_report_minutes_check check (node_report_minutes between 5 and 45);

-- for the app (any signed-in user): the two values, nothing else from the admin settings
create or replace function public.wc_device_settings()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('offline_after_minutes', offline_after_minutes, 'node_report_minutes', node_report_minutes)
    from public.wc_admin_settings where id;
$$;
revoke all on function public.wc_device_settings() from public, anon;
grant execute on function public.wc_device_settings() to authenticated;

create or replace function public.admin_overview()
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare off_min integer;
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  select offline_after_minutes into off_min from public.wc_admin_settings where id;
  return jsonb_build_object(
    'users', (select count(*) from auth.users),
    'new_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'subscribers', coalesce((select jsonb_object_agg(plan, n) from (select plan, count(*) n from public.subscriptions
        where status in ('active', 'trialing', 'past_due') and (current_period_end is null or current_period_end > now()) group by plan) x), '{}'),
    'devices', coalesce((select jsonb_object_agg(product, n) from (select product, count(*) n from public.devices group by product) x), '{}'),
    -- Jaldhara: the admin "offline after" setting; others: 10 minutes
    'online', coalesce((select jsonb_object_agg(product, n) from (
        select d.product, count(*) n from public.devices d
          left join public.device_status st on st.device_id = d.id
          left join public.lora_gateways g on g.device_id = d.id
          left join public.lora_children c on c.device_id = d.id
         where greatest(st.received_at, g.last_seen, c.last_heard) > now() - make_interval(mins =>
               case when d.product like 'jaldhara-%' or d.product like 'wc-%' then coalesce(off_min, 10) else 10 end)
         group by d.product) x), '{}'),
    'alerts_24h', (select count(*) from public.alert_events where kind = 'raised' and at > now() - interval '24 hours'),
    'pending_orders', (select count(*) from public.shop_orders where status = 'pending'),
    'revenue_30d', (select coalesce(sum(total), 0) from public.shop_orders where status = 'paid' and decided_at > now() - interval '30 days'),
    'live_campaigns', (select count(*) from public.campaigns where active and now() between starts_at and ends_at),
    'factory_unclaimed', (select count(*) from public.lora_factory_devices where first_claimed_at is null));
end $function$;

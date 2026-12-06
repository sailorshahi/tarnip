-- Jaldhara Hub → cloud: the normal interval is 5 to 60 minutes in 5-minute steps. A Hub whose owner has no Cloud
-- plan only checks in (every free_checkin_hours, nothing on change, no alerts); the cloud tells the Hub in its reply.
alter table public.wc_admin_settings
  add column if not exists free_checkin_hours integer not null default 4 check (free_checkin_hours between 1 and 24);
alter table public.wc_admin_settings drop constraint if exists wc_admin_settings_cloud_report_s_check;
update public.wc_admin_settings set cloud_report_s = least(3600, greatest(300, round(cloud_report_s / 300.0)::int * 300));
alter table public.wc_admin_settings add constraint wc_admin_settings_cloud_report_s_check
  check (cloud_report_s between 300 and 3600 and cloud_report_s % 300 = 0);
alter table public.wc_admin_settings alter column cloud_report_s set default 300;

-- Which Hubs' owners have the Cloud plan (any paid Jaldhara plan, within the grace days after it lapses).
-- For the cloud functions only (service role).
create or replace function public.wc_has_cloud(p_devices text[])
returns table (device_id text, has_cloud boolean) language sql stable security definer set search_path to '' as $$
  select d.id, exists (
    select 1 from public.subscriptions s
     where s.user_id = d.owner and s.grp = 'watercontroller' and s.plan <> 'wc_free'
       and s.status in ('active', 'trialing', 'past_due')
       and (s.current_period_end is null
            or s.current_period_end + make_interval(days => (select grace_days from public.wc_admin_settings where id)) > now()))
  from public.devices d where d.id = any(p_devices);
$$;
revoke all on function public.wc_has_cloud(text[]) from public, anon, authenticated;
grant execute on function public.wc_has_cloud(text[]) to service_role;

-- Jaldhara firmware images (signed with the offline release key, firmware/tools/fw_release.py in IOT-Waterlevel).
-- Private: the cloud hands a Hub a link valid for 15 minutes when its owner starts an update.
insert into storage.buckets (id, name, public) values ('wc-firmware', 'wc-firmware', false) on conflict (id) do nothing;

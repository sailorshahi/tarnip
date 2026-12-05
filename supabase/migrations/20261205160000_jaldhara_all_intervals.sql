-- Jaldhara settings: how often every module reports to the Hub, and the Hub to the cloud. device-ingest sends them
-- to each Hub in the reply to its report; the Hub passes the module intervals on. The owner's own choices in the app
-- (header and storage intervals) win over these defaults.
alter table public.wc_admin_settings
  add column if not exists header_fast_minutes   integer not null default 1   check (header_fast_minutes between 1 and 5),
  add column if not exists storage_check_minutes integer not null default 120 check (storage_check_minutes between 10 and 1440),
  add column if not exists pump_report_s         integer not null default 30  check (pump_report_s between 10 and 300),
  add column if not exists extender_report_s     integer not null default 60  check (extender_report_s between 30 and 600),
  add column if not exists cloud_report_s        integer not null default 60  check (cloud_report_s between 15 and 900),
  add column if not exists cloud_active_s        integer not null default 15  check (cloud_active_s between 5 and 120);

-- a Hub must be able to report at least twice before it is shown as offline
alter table public.wc_admin_settings drop constraint if exists wc_admin_settings_offline_vs_cloud;
alter table public.wc_admin_settings add constraint wc_admin_settings_offline_vs_cloud
  check (offline_after_minutes * 60 >= cloud_report_s * 2);

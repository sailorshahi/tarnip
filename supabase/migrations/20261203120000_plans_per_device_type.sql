-- Plans belong to a device type ("plan group"). A customer sees and buys a group's plans only once they own a
-- registered device of that group, and can hold one plan per group (e.g. a LoRa plan and a WaterController plan).

create table public.plan_groups (
  grp text primary key check (grp ~ '^[a-z0-9_-]{1,32}$'),
  name text not null check (char_length(name) between 1 and 40),
  products text[] not null check (cardinality(products) > 0),
  sort int not null default 0);
insert into public.plan_groups values
  ('lora', 'LoRa Tracker', array['lora-tracker', 'lora-gateway'], 0),
  ('watercontroller', 'WaterController', array['watercontroller'], 1);
alter table public.plan_groups enable row level security;
create policy "anyone reads plan groups" on public.plan_groups for select using (true);
create policy "admins manage plan groups" on public.plan_groups for all using (private.is_admin()) with check (private.is_admin());

alter table public.plans add column grp text not null default 'lora' references public.plan_groups;
alter table public.plans alter column grp drop default;
create index on public.plans (grp);

alter table public.subscriptions add column grp text not null default 'lora' references public.plan_groups;
alter table public.subscriptions alter column grp drop default;
alter table public.subscriptions drop constraint subscriptions_pkey;
alter table public.subscriptions add primary key (user_id, grp);

-- Does the signed-in person own a registered device of this group?
create function private.owns_group(g text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.devices d join public.plan_groups pg on d.product = any (pg.products)
                  where pg.grp = g and d.owner = (select auth.uid()));
$$;
revoke all on function private.owns_group(text) from public, anon;
grant execute on function private.owns_group(text) to authenticated;

-- Plans are visible only to owners of that device type (and admins).
drop policy "anyone reads public plans" on public.plans;
create policy "owners read their device plans" on public.plans for select
  using (private.is_admin() or (public and private.owns_group(grp)));

-- Tracker limits now look only at the LoRa plan.
create or replace function private.lora_limits(u uuid) returns public.lora_plan_limits
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select l from public.subscriptions s
       join public.lora_plan_limits l on l.plan = s.plan
      where s.user_id = u and s.grp = 'lora'
        and s.status in ('active', 'trialing', 'past_due')
        and (s.current_period_end is null
             or s.current_period_end + make_interval(days => (select grace_days from public.lora_admin_settings)) > now())),
    (select l from public.lora_plan_limits l where l.plan = 'free'));
$$;

-- ---------- orders ----------
create or replace function public.place_order(p_items jsonb) returns bigint language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); oid bigint; it jsonb; tot numeric := 0; p record; pl record; nplan int := 0;
begin
  if uid is null then raise exception 'sign in first'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 50 then raise exception 'cart is empty'; end if;
  if (select count(*) from public.shop_orders where user_id = uid and status = 'pending') >= 5 then
    raise exception 'you already have 5 orders waiting; we will confirm them soon'; end if;
  insert into public.shop_orders (user_id, total) values (uid, 0) returning id into oid;
  for it in select * from jsonb_array_elements(p_items) loop
    if it ? 'plan' then
      nplan := nplan + 1;
      if nplan > 1 then raise exception 'one plan per order'; end if;
      select * into pl from public.plans where plan = it->>'plan' and public;
      if pl is null or (pl.price_month = 0 and pl.price_year = 0) then raise exception 'no such plan'; end if;
      if not private.owns_group(pl.grp) then raise exception 'register a device of this type first'; end if;
      if it->>'billing' not in ('month', 'year') then raise exception 'choose monthly or yearly'; end if;
      insert into public.shop_order_items (order_id, plan, billing, name, price)
      values (oid, pl.plan, it->>'billing', pl.name || ' plan (' || (case it->>'billing' when 'month' then 'monthly' else 'yearly' end) || ')',
              case it->>'billing' when 'month' then pl.price_month else pl.price_year end);
    else
      select * into p from public.shop_products where id = (it->>'product_id')::int and active;
      if p is null then raise exception 'a product in your cart is no longer available'; end if;
      insert into public.shop_order_items (order_id, product_id, name, qty, price)
      values (oid, p.id, p.name, greatest(1, least(100, coalesce((it->>'qty')::int, 1))), p.price);
    end if;
  end loop;
  select coalesce(sum(price * qty), 0) into tot from public.shop_order_items where order_id = oid;
  update public.shop_orders set total = tot where id = oid;
  return oid;
end $$;

create or replace function public.admin_decide_order(p_order bigint, p_approve boolean) returns text language plpgsql security definer set search_path = '' as $$
declare o record; it record;
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  select * into o from public.shop_orders where id = p_order for update;
  if o is null then raise exception 'no such order'; end if;
  if o.status <> 'pending' then raise exception 'order already %', o.status; end if;
  if p_approve then
    if o.user_id is null then raise exception 'the customer deleted their account'; end if;
    insert into public.shop_entitlements (user_id, product_id, order_id)
      select o.user_id, i.product_id, o.id from public.shop_order_items i where i.order_id = o.id and i.product_id is not null
      on conflict (user_id, product_id) do nothing;
    for it in select i.plan, i.billing, pl.grp from public.shop_order_items i join public.plans pl on pl.plan = i.plan where i.order_id = o.id loop
      insert into public.subscriptions as s (user_id, grp, plan, status, current_period_end, updated_at)
      values (o.user_id, it.grp, it.plan, 'active', now() + case it.billing when 'month' then interval '1 month' else interval '1 year' end, now())
      on conflict (user_id, grp) do update set
        plan = excluded.plan, status = 'active', updated_at = now(),
        current_period_end = case when s.plan = excluded.plan and s.current_period_end > now()
                                  then s.current_period_end + case it.billing when 'month' then interval '1 month' else interval '1 year' end
                                  else excluded.current_period_end end;
    end loop;
  end if;
  update public.shop_orders set status = case when p_approve then 'paid' else 'cancelled' end, decided_at = now(), decided_by = (select auth.uid()) where id = o.id;
  perform private.audit(case when p_approve then 'order.approve' else 'order.cancel' end, jsonb_build_object('order', o.id, 'total', o.total));
  if p_approve then perform private.lora_apply_plan_limits(); end if;
  return case when p_approve then 'paid' else 'cancelled' end;
end $$;

-- ---------- admin ----------
drop function public.admin_customers(text, integer);
create function public.admin_customers(p_search text default '', p_limit int default 100)
returns table (user_id uuid, email text, joined timestamptz, last_sign_in timestamptz, subs jsonb, devices jsonb, orders bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  return query
    select u.id, u.email::text, u.created_at, u.last_sign_in_at,
           coalesce((select jsonb_object_agg(s.grp, jsonb_build_object('plan', s.plan, 'status', s.status, 'period_end', s.current_period_end))
                       from public.subscriptions s where s.user_id = u.id), '{}'),
           coalesce((select jsonb_object_agg(x.product, x.n) from (select d.product, count(*) n from public.devices d where d.owner = u.id group by d.product) x), '{}'),
           (select count(*) from public.shop_orders o where o.user_id = u.id)
      from auth.users u
     where coalesce(p_search, '') = '' or u.email ilike '%' || replace(replace(p_search, '%', ''), '_', '') || '%'
     order by u.created_at desc
     limit least(greatest(coalesce(p_limit, 100), 1), 500);
end $$;

drop function public.admin_set_subscription(uuid, text, text, timestamptz);
create function public.admin_set_subscription(p_user uuid, p_grp text, p_plan text, p_status text, p_period_end timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'no such customer'; end if;
  if coalesce(p_plan, '') = '' then
    delete from public.subscriptions where user_id = p_user and grp = p_grp;
  else
    if not exists (select 1 from public.plans where plan = p_plan and grp = p_grp) then raise exception 'that plan is not a % plan', p_grp; end if;
    insert into public.subscriptions (user_id, grp, plan, status, current_period_end, updated_at) values (p_user, p_grp, p_plan, p_status, p_period_end, now())
    on conflict (user_id, grp) do update set plan = excluded.plan, status = excluded.status, current_period_end = excluded.current_period_end, updated_at = now();
  end if;
  perform private.audit('subscription.set', jsonb_build_object('user', p_user, 'group', p_grp, 'plan', p_plan, 'status', p_status, 'until', p_period_end));
  perform private.lora_apply_plan_limits();
end $$;

create or replace function public.admin_save_plan(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  if not exists (select 1 from public.plan_groups where grp = p->>'grp') then raise exception 'no such device type'; end if;
  if exists (select 1 from public.plans where plan = p->>'plan' and grp <> p->>'grp') then raise exception 'that key belongs to another device type'; end if;
  insert into public.plans (plan, grp, name, tagline, price_month, price_year, features, sort, public, updated_at)
  values (p->>'plan', p->>'grp', p->>'name', coalesce(p->>'tagline', ''), (p->>'price_month')::numeric, (p->>'price_year')::numeric,
          coalesce((select array_agg(trim(f)) from jsonb_array_elements_text(p->'features') f where trim(f) <> ''), '{}'),
          coalesce((p->>'sort')::int, 0), coalesce((p->>'public')::boolean, true), now())
  on conflict (plan) do update set name = excluded.name, tagline = excluded.tagline, price_month = excluded.price_month,
    price_year = excluded.price_year, features = excluded.features, sort = excluded.sort, public = excluded.public, updated_at = now();
  if p->>'grp' = 'lora' then
    insert into public.lora_plan_limits (plan, max_children, max_members, history_days, updated_at)
    values (p->>'plan', (p->>'max_children')::int, (p->>'max_members')::int, (p->>'history_days')::int, now())
    on conflict (plan) do update set max_children = excluded.max_children, max_members = excluded.max_members,
      history_days = excluded.history_days, updated_at = now();
    perform private.lora_apply_plan_limits();
  end if;
  perform private.audit('plan.save', p - 'features');
end $$;

revoke all on function public.admin_customers(text, integer) from public, anon;
grant execute on function public.admin_customers(text, integer) to authenticated;
revoke all on function public.admin_set_subscription(uuid, text, text, text, timestamptz) from public, anon;
grant execute on function public.admin_set_subscription(uuid, text, text, text, timestamptz) to authenticated;

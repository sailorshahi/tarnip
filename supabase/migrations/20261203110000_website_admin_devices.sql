-- Super-admin read access to factory IDs (hashes only), firmware releases and locked IDs; firmware switch.
create policy "admins read factory devices" on public.lora_factory_devices for select using (private.is_admin());
create policy "admins read firmware" on public.lora_firmware for select using (private.is_admin());
create policy "admins read locked ids" on public.lora_device_locks for select using (private.is_admin());

-- Make one release the active one for its product (only signed releases), or turn it off.
create function public.admin_set_firmware_active(p_id bigint, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare f record;
begin
  if not private.is_admin() then raise exception 'admins only'; end if;
  select * into f from public.lora_firmware where id = p_id;
  if f is null then raise exception 'no such release'; end if;
  if p_active and f.signature is null then raise exception 'this release is not signed; sign it with tools/fw_release.py first'; end if;
  if p_active then update public.lora_firmware set active = false where product = f.product and active and id <> p_id; end if;
  update public.lora_firmware set active = p_active where id = p_id;
  perform private.audit('firmware.' || case when p_active then 'activate' else 'deactivate' end,
                        jsonb_build_object('product', f.product, 'version', f.version));
end $$;
revoke all on function public.admin_set_firmware_active(bigint, boolean) from public, anon;
grant execute on function public.admin_set_firmware_active(bigint, boolean) to authenticated;

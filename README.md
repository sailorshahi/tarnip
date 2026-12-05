# TARNIP website (tarnip.com)

Shop, plans and the super-admin console for every TARNIP product. Static pages (GitHub Pages) on the shared
Supabase project **IOT** (`vnxietfoxngueixhclqk`), the same database and accounts as the TARNIP app: a customer
signs in with the same e-mail code on the website and in the app, and a plan bought here applies to their
devices at once.

## Pages
| Page | For | What it does |
|---|---|---|
| `index.html` | everyone | Shop: categories, products, cart, order. Under-construction gate (admins always see the site). |
| `plans.html?g=<type>` | customers with a registered device of that type | That device type's plan cards (monthly / yearly). Choosing a plan places an order for an admin to confirm. Not linked from the public site. |
| `account.html` | customers | One tile per device type: a registered one opens its plans; otherwise a disabled tile says "Registration pending". Also purchased products and orders. |
| `admin.html` | TARNIP staff | Super-admin console (below). |

## Super-admin console (`admin.html`)
- **Overview:** accounts, paying subscribers, orders waiting, confirmed revenue, live campaigns, alerts, devices registered / online per product.
- **Customers:** search by e-mail, plan per device type and device counts; change a customer's plan, status and end date for a device type.
- **Orders:** confirm paid (grants products, starts or extends the plan) or cancel.
- **Plans:** grouped by device type (Sarthi, Jaldhara; new types are rows in `plan_groups`). Prices and features, plus the LoRa tracker limits for LoRa plans.
- **Announcements & ads:** campaigns (home card, banner, pop-up, push) with product / country targeting, frequency caps and statistics; send a live push campaign.
- **Ad slots:** Google AdMob unit IDs per placement, on/off.
- **Devices:** LoRa support lookup by ID (logged with a reason), factory batches made in the browser (same format as `tools/factory_batch.py` in LoRaTracker), firmware release on/off, locked IDs, LoRa settings.
- **Shop catalogue, Site, Admins, Audit log.**

Privacy: admins see customers' e-mails and plans for billing, but never device names or locations per customer.
Device support works by device ID only, and every lookup is logged.

Every rule is enforced in the database (row-level security and `admin_*` functions that check `private.is_admin()`),
not by the page. Prices are taken from the database when an order is placed.

## Database
Migrations in `supabase/migrations/` (already applied to the IOT project):
- `20261203100000_website.sql`: site settings, shop tables, `plans`, orders, audit log, admin functions.
- `20261203110000_website_admin_devices.sql`: admin read access to factory IDs, firmware and locked IDs; firmware switch.
- `20261203120000_plans_per_device_type.sql`: plans belong to a device type (`plan_groups`); one subscription per customer per type; a customer can read and order a type's plans only if they own a registered device of that type (`private.owns_group`).

Tables shared with the app (`subscriptions`, `campaigns`, `ad_slots`, `devices`, `lora_*`, `app_admins`) come from the
IOT-Waterlevel and LoRaTracker repos.

## Admins
Admins are rows in `public.app_admins`. Add or remove them on the console's Admins page (the person must have signed in once).

## Not done yet
- Online payment (Razorpay): orders are confirmed by hand for now.
- E-mail to the customer when an order is confirmed.
- Firmware upload from the console (use `tools/fw_release.py`).
- Image uploads for products (paste an https image URL for now).

## Devices console (Admin → Devices)
Pick a family (Jaldhara: Hub, Mapak tank node, Shakti pump node, Vistarak extender; or Sarthi: Tag + Setu gateway), then: Support lookup, Factory batches (units / claimed / activated), Firmware, Locked IDs, Settings.
WaterController tables and functions: `wc_factory_devices`, `wc_firmware`, `wc_device_locks`, `wc_support_log`, `wc_admin_settings`, `admin_wc_*`, `admin_device_batches` (migration 20261203140000).
Not wired yet on the device/app side for WaterController: factory-code check at registration, firmware offers, automatic ID lock on account deletion, and reading the settings.
Device names live in `config.js` (`products`) so they can be renamed in one place.

## Product names
Display names are only labels. Internal IDs stay the same (`jaldhara-hub` (was `watercontroller`; plan group key still `watercontroller`), `wc-tank-node`, `wc-pump-node`, `wc-extender`, `lora-tracker`, `lora-gateway`) so devices, orders and subscriptions keep working. Rename in `config.js`, the shop catalogue and `plan_groups.name`.

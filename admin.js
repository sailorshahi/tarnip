// TARNIP super-admin console. Every read and write is checked again by the database (private.is_admin()),
// so this page only decides what to show. Customer e-mails are shown for billing only; device names and
// locations are never listed per customer (support looks a device up by its ID, with a logged reason).
const SECTIONS = [["overview", "Overview"], ["customers", "Customers"], ["orders", "Orders"], ["plans", "Plans"], ["campaigns", "Announcements & ads"],
  ["adslots", "Ad slots"], ["devices", "Devices"], ["shop", "Shop catalogue"], ["site", "Site"], ["admins", "Admins"], ["audit", "Audit log"]];
const fd = f => Object.fromEntries(new FormData(f));
const sel = (name, opts, v) => `<select name="${name}">${opts.map(o => { const [k, t] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(k)}" ${String(k) === String(v ?? "") ? "selected" : ""}>${esc(t)}</option>`; }).join("")}</select>`;
const local = d => d ? new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : "";
const iso = v => v ? new Date(v).toISOString() : null;
const pill = (t, k) => `<span class="pill ${k || ""}">${esc(t)}</span>`;
const S = {}; // per-section scratch state

const views = {
  async overview(m) {
    const o = await run(sb.rpc("admin_overview")); if (!o) return;
    const prods = [...new Set([...Object.keys(TARNIP.products), ...Object.keys(o.devices)])];
    const subs = Object.values(o.subscribers).reduce((a, b) => a + b, 0);
    m.innerHTML = `<h1>Overview</h1><div class="tiles">
      <div class="tile"><small>Accounts</small><b>${o.users}</b><span>${o.new_7d} new this week</span></div>
      <div class="tile"><small>Paying subscribers</small><b>${subs}</b><span>${Object.entries(o.subscribers).map(([p, n]) => `${esc(p)}: ${n}`).join(", ") || "none yet"}</span></div>
      <div class="tile"><small>Orders waiting</small><b>${o.pending_orders}</b><span><a href="#orders">Review orders</a></span></div>
      <div class="tile"><small>Confirmed, last 30 days</small><b>${money(o.revenue_30d)}</b><span>from website orders</span></div>
      <div class="tile"><small>Live campaigns</small><b>${o.live_campaigns}</b><span><a href="#campaigns">Manage</a></span></div>
      <div class="tile"><small>Device alerts, 24 h</small><b>${o.alerts_24h}</b><span>raised across all devices</span></div>
      <div class="tile"><small>Factory IDs not yet claimed</small><b>${o.factory_unclaimed}</b><span>LoRa stock</span></div></div>
      <h2>Devices</h2><table><tr><th>Product</th><th>Registered</th><th>Online now</th><th></th></tr>${prods.map(p => { const n = o.devices[p] || 0, on = o.online[p] || 0;
        return `<tr><td>${esc(productName(p))}</td><td>${n}</td><td>${on}</td><td><div class="meter" aria-hidden="true"><i style="width:${n ? Math.round(on / n * 100) : 0}%"></i></div></td></tr>`; }).join("")}</table>
      <p><small>Online = reported recently: Jaldhara devices within the "offline after" time in Jaldhara settings, others within 10 minutes.</small></p>`;
  },

  async customers(m) {
    S.q = S.q || "";
    const [rows, plans, groups] = await Promise.all([run(sb.rpc("admin_customers", { p_search: S.q, p_limit: 200 })),
      sb.from("plans").select("plan,name,grp").order("sort").then(r => r.data || []), sb.from("plan_groups").select("*").order("sort").then(r => r.data || [])]);
    if (!rows) return; S.plans = plans; S.groups = groups; S.cust = rows;
    m.innerHTML = `<h1>Customers</h1><form id="sf" class="inline"><input name="q" placeholder="Search by e-mail" value="${esc(S.q)}" aria-label="Search by e-mail"><button>Search</button></form>
      <p><small>E-mail and plans are shown for billing and support. Device names and locations are not shown here.</small></p>
      <table><tr><th>Customer</th><th>Plans</th><th>Devices</th><th>Orders</th><th></th></tr>${rows.map((c, i) => `<tr><td>${esc(c.email)}<br><small>Joined ${day(c.joined)} · last seen ${day(c.last_sign_in)}</small></td>
        <td>${groups.map(g => { const s = c.subs[g.grp]; return `<div><small>${esc(g.name)}:</small> ${s ? pill(planName(s.plan), "ok") + (s.status !== "active" ? " " + pill(s.status, "warn") : "") + (s.period_end ? ` <small>until ${day(s.period_end)}</small>` : "") : pill("free")}</div>`; }).join("")}</td>
        <td>${Object.entries(c.devices).map(([p, n]) => `${esc(productName(p))}: ${n}`).join("<br>") || "—"}</td><td>${c.orders}</td>
        <td><button class="alt" onclick="editSub(${i})">Change plan</button></td></tr>`).join("") || `<tr><td colspan="5">No customers found.</td></tr>`}</table><div id="ed"></div>`;
    $("#sf").onsubmit = e => { e.preventDefault(); S.q = e.target.q.value.trim(); draw(); };
  },

  async orders(m) {
    S.ostatus = S.ostatus || "pending";
    let q = sb.from("shop_orders").select("*,shop_order_items(name,qty,price,plan,billing)").order("id", { ascending: false }).limit(200);
    if (S.ostatus !== "all") q = q.eq("status", S.ostatus);
    const [os, cust] = await Promise.all([run(q), run(sb.rpc("admin_customers", { p_search: "", p_limit: 500 }))]); if (!os) return;
    const email = Object.fromEntries((cust || []).map(c => [c.user_id, c.email]));
    m.innerHTML = `<h1>Orders</h1><div class="seg">${["pending", "paid", "cancelled", "all"].map(s => `<button class="${S.ostatus === s ? "on" : ""}" onclick="S.ostatus='${s}';draw()">${s === "paid" ? "Confirmed" : s[0].toUpperCase() + s.slice(1)}</button>`).join("")}</div>
      <p><small>Online payment is not connected yet. Confirm an order after the customer has paid: products appear in their account and a plan starts at once (renewing the same plan extends it).</small></p>
      <table><tr><th>Order</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th><th></th></tr>${os.map(o => `<tr><td>#${o.id}<br><small>${when(o.created_at)}</small></td><td>${esc(email[o.user_id] || "deleted account")}</td>
        <td>${o.shop_order_items.map(i => esc(i.name) + (i.qty > 1 ? " × " + i.qty : "")).join("<br>")}</td><td>${money(o.total)}</td>
        <td>${pill(o.status === "paid" ? "Confirmed" : o.status, o.status === "paid" ? "ok" : o.status === "cancelled" ? "bad" : "warn")}${o.decided_at ? `<br><small>${when(o.decided_at)}</small>` : ""}</td>
        <td>${o.status === "pending" ? `<div class="row"><button onclick="decide(${o.id},true)">Confirm paid</button><button class="alt" onclick="decide(${o.id},false)">Cancel</button></div>` : ""}</td></tr>`).join("") || `<tr><td colspan="6">No orders here.</td></tr>`}</table>`;
  },

  async plans(m) {
    const [plans, limits, groups] = await Promise.all([run(sb.from("plans").select("*").order("sort")), run(sb.from("lora_plan_limits").select("*")), run(sb.from("plan_groups").select("*").order("sort"))]); if (!plans) return;
    S.groups = groups || []; S.planRows = plans.map(p => ({ ...p, ...(limits || []).find(l => l.plan === p.plan) }));
    m.innerHTML = `<h1>Plans</h1><p>Plans belong to a device type. Customers only see a type's plans after registering such a device; on their account page the type shows as "Registration pending" until then. Limits apply in the app at once.</p>
      ${S.groups.map(g => { const rows = S.planRows.map((p, i) => [p, i]).filter(([p]) => p.grp === g.grp);
        return `<h2>${esc(g.name)}</h2><table><tr><th>Plan</th><th>Monthly</th><th>Yearly</th>${g.grp === "lora" ? "<th>Trackers</th><th>Members</th><th>History</th>" : ""}<th>Shown</th><th></th></tr>${rows.map(([p, i]) => `<tr><td><b>${esc(p.name)}</b><br><small>${esc(p.plan)}</small></td><td>${money(p.price_month)}</td><td>${money(p.price_year)}</td>
        ${g.grp === "lora" ? `<td>${p.max_children ?? "—"}</td><td>${p.max_members ?? "—"}</td><td>${p.history_days ? p.history_days + " d" : "—"}</td>` : ""}<td>${p.public ? "Yes" : "Hidden"}</td>
        <td><div class="row"><button class="alt" onclick="editPlan(${i})">Edit</button>${p.plan !== "free" ? `<button class="alt" onclick="delPlan('${esc(p.plan)}')">Delete</button>` : ""}</div></td></tr>`).join("") || `<tr><td colspan="7">No plans yet.</td></tr>`}</table><p><button onclick="editPlan(-1,'${esc(g.grp)}')">Add ${esc(g.name)} plan</button></p>`; }).join("")}<div id="ed"></div>`;
  },

  async campaigns(m) {
    const [cs, stats] = await Promise.all([run(sb.from("campaigns").select("*").order("created_at", { ascending: false })), run(sb.rpc("admin_campaign_stats"))]); if (!cs) return;
    S.camps = cs; const st = Object.fromEntries((stats || []).map(s => [s.campaign_id, s])); const now = Date.now();
    m.innerHTML = `<h1>Announcements & ads</h1><p>Announcements reach everyone. Sponsored campaigns reach free accounts only; subscribers never see them. Nothing is ever shown over an SOS, zone or device alert.</p>
      <table><tr><th>Campaign</th><th>Where</th><th>Audience</th><th>Dates</th><th>Shown / tapped</th><th></th></tr>${cs.map((c, i) => { const s = st[c.id] || {}, live = c.active && Date.parse(c.starts_at) <= now && Date.parse(c.ends_at) > now;
        return `<tr><td><b>${esc(c.title)}</b><br>${pill(c.kind === "sponsored" ? "Sponsored" : "Announcement", c.kind === "sponsored" ? "warn" : "")} ${live ? pill("Live", "ok") : pill(c.active ? "Scheduled/ended" : "Off")}</td>
        <td>${esc(c.placement.replace("_", " "))}</td><td>${c.products.length ? c.products.map(productName).map(esc).join(", ") : "All products"}<br><small>${c.countries.length ? esc(c.countries.join(", ")) : "All countries"}</small></td>
        <td><small>${when(c.starts_at)}<br>to ${when(c.ends_at)}</small></td><td>${s.shown || 0} / ${s.tapped || 0}${s.shown ? `<br><small>${Math.round((s.tapped || 0) / s.shown * 100)}% tap rate</small>` : ""}</td>
        <td><div class="row"><button class="alt" onclick="editCamp(${i})">Edit</button>${c.placement === "push" && live ? `<button onclick="sendPush(${i})">Send push</button>` : ""}<button class="alt" onclick="delCamp(${i})">Delete</button></div></td></tr>`; }).join("") || `<tr><td colspan="6">No campaigns yet.</td></tr>`}</table>
      <p><button onclick="editCamp(-1)">New campaign</button></p><div id="ed"></div>`;
  },

  async adslots(m) {
    const slots = await run(sb.from("ad_slots").select("*").order("placement")); if (!slots) return;
    m.innerHTML = `<h1>Ad slots (Google AdMob)</h1><p>Third-party ads for free accounts that gave consent. Until real unit IDs are saved and a slot is switched on, the app shows no third-party ads (development builds use Google's test IDs).</p>
      ${slots.map(s => `<form class="card pad slot" data-p="${esc(s.placement)}"><h3>${esc(s.placement.replace("_", " "))}</h3>
        <label><input type="checkbox" name="enabled" ${s.enabled ? "checked" : ""} style="width:auto"> Switched on</label>
        <label>Android unit ID<input name="android_unit" value="${esc(s.android_unit)}" placeholder="ca-app-pub-0000000000000000/0000000000" pattern="ca-app-pub-[0-9]+/[0-9]+"></label>
        <label>iOS unit ID<input name="ios_unit" value="${esc(s.ios_unit)}" placeholder="ca-app-pub-0000000000000000/0000000000" pattern="ca-app-pub-[0-9]+/[0-9]+"></label>
        <label>Minutes between ads<input name="min_minutes_between" type="number" min="1" max="1440" value="${s.min_minutes_between}"></label><button>Save</button><small> Last change ${when(s.updated_at)}</small></form>`).join("")}`;
    $$("form.slot").forEach(f => f.onsubmit = async e => { e.preventDefault(); const v = fd(f);
      if (await run(sb.from("ad_slots").update({ enabled: !!v.enabled, android_unit: v.android_unit || null, ios_unit: v.ios_unit || null, min_minutes_between: +v.min_minutes_between, updated_at: new Date().toISOString() }).eq("placement", f.dataset.p))) { toast("Saved"); draw(); } });
  },

  async devices(m) {
    S.fam ||= "wc"; S.tab ||= "lookup";
    const F = FAMILIES[S.fam], tabs = [["lookup", "Support lookup"], ["batches", "Factory batches"], ["firmware", "Firmware"], ["locks", "Locked IDs"], ["settings", "Settings"]];
    const head = `<h1>Devices</h1><div class="tabs" role="tablist" aria-label="Device family">${Object.entries(FAMILIES).map(([k, f]) => `<button class="${k === S.fam ? "on" : ""}" onclick="devPick('${k}')">${esc(f.title)}</button>`).join("")}</div>
      <p class="muted">${esc(F.about)}</p>
      <div class="tabs" role="tablist" aria-label="Device tools">${tabs.map(([k, t]) => `<button class="${k === S.tab ? "on" : ""}" onclick="devTab('${k}')">${t}</button>`).join("")}</div>`;
    const body = await DEV[S.tab](F);
    m.innerHTML = head + body.html; body.wire?.();
  },

  async shop(m) {
    const [cats, ps] = await Promise.all([run(sb.from("shop_categories").select("*").order("sort")), run(sb.from("shop_products").select("*").order("id"))]); if (!cats) return;
    S.cats = cats; S.prods = ps || [];
    m.innerHTML = `<h1>Shop catalogue</h1><h2>Products</h2><table><tr><th>Product</th><th>Category</th><th>Price</th><th>Shown</th><th></th></tr>${S.prods.map((p, i) => `<tr><td>${esc(p.name)}<br><small>${esc(p.kind)}${p.device_product ? " · app device: " + esc(productName(p.device_product)) : ""}</small></td><td>${esc(cats.find(c => c.id === p.category_id)?.name || "—")}</td><td>${p.price > 0 ? money(p.price) : "On request"}</td><td>${p.active ? "Yes" : "Hidden"}</td>
      <td><div class="row"><button class="alt" onclick="editProd(${i})">Edit</button><button class="alt" onclick="delRow('shop_products',${p.id})">Delete</button></div></td></tr>`).join("")}</table><p><button onclick="editProd(-1)">Add product</button></p><div id="ed"></div>
      <h2>Categories</h2><table>${cats.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.kind)}</td><td>${esc(c.slug)}</td><td>${c.sort}</td><td><button class="alt" onclick="delRow('shop_categories',${c.id})">Delete</button></td></tr>`).join("")}</table>
      <form id="cf"><h3>Add category</h3><label>Name<input name="name" required maxlength="60"></label><label>Slug<input name="slug" required pattern="[a-z0-9-]{1,40}"></label><label>Type ${sel("kind", ["hardware", "software"])}</label><label>Order<input name="sort" type="number" value="${cats.length}"></label><button>Add category</button></form>`;
    $("#cf").onsubmit = async e => { e.preventDefault(); const v = fd(e.target); v.sort = +v.sort; if (await run(sb.from("shop_categories").insert(v))) draw(); };
  },

  async site(m) {
    const s = await settings();
    m.innerHTML = `<h1>Site</h1><p>Now: <b>${s.mode === "live" ? "Published" : "Under construction"}</b>. Admins always see the full site.</p>
      <form id="f"><label>Mode ${sel("mode", [["construction", "Under construction"], ["live", "Published"]], s.mode)}</label><label>Under-construction message<textarea name="message" maxlength="2000">${esc(s.message)}</textarea></label><button>Save changes</button></form>`;
    $("#f").onsubmit = async e => { e.preventDefault(); const v = fd(e.target); if (await run(sb.from("site_settings").upsert(Object.entries(v).map(([key, value]) => ({ key, value }))))) { toast("Saved"); draw(); } };
  },

  async admins(m) {
    const a = await run(sb.rpc("admin_list_admins")); if (!a) return;
    m.innerHTML = `<h1>Admins</h1><p>Admins can see customers' e-mails and plans, confirm orders, change plans, send announcements and look up devices by ID. Add only TARNIP staff.</p>
      <table>${a.map(x => `<tr><td>${esc(x.email)}</td><td>since ${day(x.created_at)}</td><td>${x.user_id === ME.id ? pill("You") : `<button class="alt" onclick="rmAdmin('${x.user_id}','${esc(x.email)}')">Remove</button>`}</td></tr>`).join("")}</table>
      <form id="f" class="inline"><input name="email" type="email" required placeholder="E-mail of a TARNIP account" aria-label="E-mail"><button>Add admin</button></form><p><small>They must have signed in once (in the app or on this website) first.</small></p>`;
    $("#f").onsubmit = async e => { e.preventDefault(); const v = fd(e.target); if (await run(sb.rpc("admin_add_admin", { p_email: v.email }))) { toast("Admin added"); draw(); } };
  },

  async audit(m) {
    const [a, sl, admins] = await Promise.all([run(sb.from("admin_audit").select("*").order("at", { ascending: false }).limit(200)),
      run(sb.from("lora_support_log").select("*").order("at", { ascending: false }).limit(100)), run(sb.rpc("admin_list_admins"))]);
    const who = Object.fromEntries((admins || []).map(x => [x.user_id, x.email]));
    m.innerHTML = `<h1>Audit log</h1><h2>Admin changes</h2><table><tr><th>When</th><th>Admin</th><th>Action</th><th>Details</th></tr>${(a || []).map(r => `<tr><td>${when(r.at)}</td><td>${esc(who[r.admin_id] || "former admin")}</td><td>${esc(r.action)}</td><td><code>${esc(JSON.stringify(r.detail))}</code></td></tr>`).join("") || `<tr><td colspan="4">Nothing yet.</td></tr>`}</table>
      <h2>Device support lookups</h2><table><tr><th>When</th><th>Admin</th><th>Device</th><th>Reason</th></tr>${(sl || []).map(r => `<tr><td>${when(r.at)}</td><td>${esc(who[r.admin_id] || "former admin")}</td><td>${esc(r.device_id)}</td><td>${esc(r.reason)}</td></tr>`).join("") || `<tr><td colspan="4">Nothing yet.</td></tr>`}</table>`;
  }
};

// ---------- actions ----------
const planName = k => S.plans?.find(p => p.plan === k)?.name || k;
function editSub(i) {
  const c = S.cust[i], g0 = S.groups[0]?.grp, def = grp => c.subs[grp];
  $("#ed").innerHTML = `<form id="sf2" class="card pad"><h3>Plan for ${esc(c.email)}</h3><label>Device type ${sel("grp", S.groups.map(g => [g.grp, g.name]), g0)}</label>
    <div id="sfx"></div><p><small>Choosing "Free" removes their subscription for that device type. Limits apply in the app straight away.</small></p><div class="row"><button>Save plan</button><button type="button" class="alt" onclick="$('#ed').innerHTML=''">Close</button></div></form>`;
  const fill = () => { const grp = $("#sf2").grp.value, s = def(grp), until = s?.period_end || new Date(Date.now() + 365 * 864e5).toISOString();
    $("#sfx").innerHTML = `<label>Plan ${sel("plan", [["", "Free"], ...S.plans.filter(p => p.grp === grp && p.plan !== "free").map(p => [p.plan, p.name])], s?.plan || "")}</label>
      <label>Status ${sel("status", [["active", "Active"], ["trialing", "Trial"], ["past_due", "Payment due"], ["canceled", "Cancelled"]], s?.status || "active")}</label><label>Until<input name="until" type="date" value="${until.slice(0, 10)}"></label>`; };
  fill(); $("#sf2").grp.onchange = fill; $("#sf2").scrollIntoView({ behavior: "smooth" });
  $("#sf2").onsubmit = async e => { e.preventDefault(); const v = fd(e.target);
    if (await run(sb.rpc("admin_set_subscription", { p_user: c.user_id, p_grp: v.grp, p_plan: v.plan, p_status: v.status, p_period_end: v.until ? new Date(v.until + "T23:59:59").toISOString() : null }))) { toast("Plan saved"); draw(); } };
}
async function decide(id, ok) {
  if (!confirm(ok ? `Confirm order #${id} as paid? The customer gets the products and plan at once.` : `Cancel order #${id}?`)) return;
  if (await run(sb.rpc("admin_decide_order", { p_order: id, p_approve: ok }))) { toast(ok ? "Order confirmed" : "Order cancelled"); draw(); }
}
function editPlan(i, grp) {
  const p = i >= 0 ? S.planRows[i] : { plan: "", grp, name: "", tagline: "", price_month: 0, price_year: 0, features: [], sort: S.planRows.length, public: true, max_children: 2, max_members: 1, history_days: 1 };
  const g = S.groups.find(x => x.grp === p.grp), lora = p.grp === "lora";
  $("#ed").innerHTML = `<form id="pf" class="card pad"><h3>${i >= 0 ? "Edit " + esc(p.name) : "New " + esc(g.name) + " plan"}</h3><input type="hidden" name="grp" value="${esc(p.grp)}">
    <label>Key (fixed once saved)<input name="plan" required pattern="[a-z0-9_-]{1,32}" value="${esc(p.plan)}" ${i >= 0 ? "readonly" : ""}></label><label>Name<input name="name" required maxlength="40" value="${esc(p.name)}"></label>
    <label>Tagline<input name="tagline" maxlength="120" value="${esc(p.tagline)}"></label><div class="row2"><label>Monthly (₹, 0 for a free tier)<input name="price_month" type="number" min="0" step="1" value="${p.price_month}"></label><label>Yearly (₹)<input name="price_year" type="number" min="0" step="1" value="${p.price_year}"></label></div>
    <label>Features, one per line<textarea name="features" rows="5">${esc(p.features.join("\n"))}</textarea></label>
    ${lora ? `<h3>Sarthi Tag limits</h3><div class="row2"><label>Trackers<input name="max_children" type="number" min="0" max="1000" value="${p.max_children ?? 2}"></label><label>Members<input name="max_members" type="number" min="0" max="100" value="${p.max_members ?? 1}"></label><label>History (days)<input name="history_days" type="number" min="1" max="3650" value="${p.history_days ?? 1}"></label></div>` : `<p><small>Limits for ${esc(g.name)} plans are listed as features for now; the app does not enforce a limit for this device type yet.</small></p>`}
    <div class="row2"><label>Order<input name="sort" type="number" value="${p.sort}"></label><label><input type="checkbox" name="public" ${p.public ? "checked" : ""} style="width:auto"> Show to owners of this device</label></div>
    <div class="row"><button>Save plan</button><button type="button" class="alt" onclick="$('#ed').innerHTML=''">Close</button></div></form>`;
  $("#pf").scrollIntoView({ behavior: "smooth" });
  $("#pf").onsubmit = async e => { e.preventDefault(); const v = fd(e.target);
    const body = { ...v, public: !!v.public, features: v.features.split("\n"), price_month: +v.price_month, price_year: +v.price_year, sort: +v.sort };
    if (lora) { body.max_children = +v.max_children; body.max_members = +v.max_members; body.history_days = +v.history_days; }
    if (await run(sb.rpc("admin_save_plan", { p: body }))) { toast("Plan saved"); draw(); } };
}
async function delPlan(p) { if (confirm(`Delete plan ${p}? Hide it instead if anyone might still buy it.`) && await run(sb.rpc("admin_delete_plan", { p_plan: p }))) draw(); }
function editCamp(i) {
  const c = i >= 0 ? S.camps[i] : { kind: "announcement", placement: "home_card", title: "", body: "", products: [], countries: ["IN"], priority: 0, max_per_user: 3, min_hours_between: 24, starts_at: new Date().toISOString(), ends_at: new Date(Date.now() + 14 * 864e5).toISOString(), active: true };
  $("#ed").innerHTML = `<form id="cpf" class="card pad"><h3>${i >= 0 ? "Edit campaign" : "New campaign"}</h3>
    <div class="row2"><label>Type ${sel("kind", [["announcement", "Announcement (everyone)"], ["sponsored", "Sponsored (free accounts only)"]], c.kind)}</label><label>Where ${sel("placement", [["home_card", "Home card"], ["banner", "Banner"], ["popup", "Pop-up"], ["push", "Push notification"]], c.placement)}</label></div>
    <label>Title<input name="title" required maxlength="80" value="${esc(c.title)}"></label><label>Text<textarea name="body" maxlength="400" rows="3">${esc(c.body)}</textarea></label>
    <label>Image URL (https, optional)<input name="image_url" type="url" pattern="https://.*" value="${esc(c.image_url)}"></label>
    <div class="row2"><label>Button label<input name="cta_label" maxlength="24" value="${esc(c.cta_label)}"></label><label>Button link (https:// or app link)<input name="cta_url" pattern="(https://|watercontroller://).*" value="${esc(c.cta_url)}"></label></div>
    <label>Advertiser (sponsored only)<input name="advertiser" maxlength="60" value="${esc(c.advertiser)}"></label>
    <fieldset><legend>Owners of (none ticked = everyone)</legend>${Object.entries(TARNIP.products).map(([k, t]) => `<label class="ck"><input type="checkbox" name="pr_${k}" ${c.products.includes(k) ? "checked" : ""}> ${esc(t)}</label>`).join("")}</fieldset>
    <label>Countries (2-letter codes, comma separated; empty = all)<input name="countries" value="${esc(c.countries.join(", "))}"></label>
    <div class="row2"><label>Starts<input name="starts_at" type="datetime-local" required value="${local(c.starts_at)}"></label><label>Ends<input name="ends_at" type="datetime-local" required value="${local(c.ends_at)}"></label></div>
    <div class="row2"><label>Priority<input name="priority" type="number" value="${c.priority}"></label><label>Max times per person<input name="max_per_user" type="number" min="1" max="1000" value="${c.max_per_user}"></label><label>Hours between showings<input name="min_hours_between" type="number" min="0" max="720" value="${c.min_hours_between}"></label></div>
    <label><input type="checkbox" name="active" ${c.active ? "checked" : ""} style="width:auto"> Active</label>
    <div class="row"><button>Save campaign</button><button type="button" class="alt" onclick="$('#ed').innerHTML=''">Close</button></div><p><small>Push campaigns are sent with the "Send push" button once live; saving does not send anything.</small></p></form>`;
  $("#cpf").scrollIntoView({ behavior: "smooth" });
  $("#cpf").onsubmit = async e => { e.preventDefault(); const v = fd(e.target);
    const row = { kind: v.kind, placement: v.placement, title: v.title, body: v.body || "", image_url: v.image_url || null, cta_label: v.cta_label || null, cta_url: v.cta_url || null,
      advertiser: v.kind === "sponsored" ? (v.advertiser || null) : null, products: Object.keys(TARNIP.products).filter(k => v["pr_" + k]),
      countries: (v.countries || "").split(",").map(s => s.trim().toUpperCase()).filter(s => /^[A-Z]{2}$/.test(s)), priority: +v.priority, max_per_user: +v.max_per_user,
      min_hours_between: +v.min_hours_between, starts_at: iso(v.starts_at), ends_at: iso(v.ends_at), active: !!v.active };
    if (Date.parse(row.ends_at) <= Date.parse(row.starts_at)) return toast("The end must be after the start", true);
    if ((row.cta_label && !row.cta_url) || (!row.cta_label && row.cta_url)) return toast("Give both a button label and a link, or neither", true);
    if (await run(i >= 0 ? sb.from("campaigns").update(row).eq("id", S.camps[i].id) : sb.from("campaigns").insert(row))) { toast("Campaign saved"); draw(); } };
}
async function delCamp(i) { if (confirm(`Delete "${S.camps[i].title}" and its statistics?`)) { await run(sb.from("campaign_events").delete().eq("campaign_id", S.camps[i].id)); if (await run(sb.from("campaigns").delete().eq("id", S.camps[i].id))) draw(); } }
async function sendPush(i) {
  const c = S.camps[i];
  if (!confirm(`Send "${c.title}" as a push notification now to everyone it targets${c.kind === "sponsored" ? " (free accounts only)" : ""}? This can't be undone.`)) return;
  const { data, error } = await sb.functions.invoke("send-campaign-push", { body: { campaignId: c.id } });
  if (error) return toast(error.message, true);
  toast(`Sent to ${data.people} people (${data.devices} phones)`); draw();
}
async function fwSet(rpc, id, on) { if (confirm(on ? "Make this the active release? Owners will be offered the update." : "Turn this release off?") && await run(sb.rpc(rpc, { p_id: id, p_active: on }))) draw(); }
async function unlock(rpc, id) { const r = prompt(`Unlock ${id} so it can be added to an account again. Reason:`); if (r && await run(sb.rpc(rpc, { p_device: id, p_reason: r }))) { toast("Unlocked"); draw(); } }
async function rmAdmin(uid, email) { if (confirm(`Remove ${email} as admin?`) && await run(sb.rpc("admin_remove_admin", { p_user: uid }))) draw(); }
async function delRow(t, id) { if (confirm("Delete this item?") && await run(sb.from(t).delete().eq("id", id))) draw(); }
function editProd(i) {
  const p = i >= 0 ? S.prods[i] : { name: "", slug: "", summary: "", page_html: "", price: 0, kind: "hardware", active: true, category_id: S.cats[0]?.id };
  $("#ed").innerHTML = `<form id="prf" class="card pad"><h3>${i >= 0 ? "Edit " + esc(p.name) : "New product"}</h3>
    <label>Name<input name="name" required maxlength="80" value="${esc(p.name)}"></label><label>Slug<input name="slug" required pattern="[a-z0-9-]{1,60}" value="${esc(p.slug)}"></label>
    <div class="row2"><label>Category ${sel("category_id", S.cats.map(c => [c.id, c.name]), p.category_id)}</label><label>Type ${sel("kind", ["hardware", "software"], p.kind)}</label><label>App device ${sel("device_product", [["", "None"], ...Object.entries(TARNIP.products)], p.device_product)}</label></div>
    <label>Summary<input name="summary" maxlength="300" value="${esc(p.summary)}"></label><label>Image URL (https, optional; otherwise a generated picture)<input name="image_url" type="url" pattern="https://.*" value="${esc(p.image_url)}"></label>
    <div class="row2"><label>Price (₹, 0 = on request)<input name="price" type="number" min="0" step="0.01" value="${p.price}"></label><label>Software link for customers (https)<input name="access_url" type="url" pattern="https://.*" value="${esc(p.access_url)}"></label></div>
    <label>Product page (HTML; scripts are removed)<textarea name="page_html" rows="6">${esc(p.page_html)}</textarea></label><label><input type="checkbox" name="active" ${p.active ? "checked" : ""} style="width:auto"> Show in shop</label>
    <div class="row"><button>Save product</button><button type="button" class="alt" onclick="$('#ed').innerHTML=''">Close</button></div></form>`;
  $("#prf").scrollIntoView({ behavior: "smooth" });
  $("#prf").onsubmit = async e => { e.preventDefault(); const v = fd(e.target);
    const row = { ...v, active: !!v.active, price: +v.price, category_id: +v.category_id, device_product: v.device_product || null, access_url: v.access_url || null, image_url: v.image_url || null };
    if (await run(i >= 0 ? sb.from("shop_products").update(row).eq("id", p.id) : sb.from("shop_products").insert(row))) { toast("Saved"); draw(); } };
}

// ---------- devices: one set of tools per device family ----------
const FAMILIES = {
  wc: { title: "Jaldhara (hub + nodes)", about: "The Jaldhara water system: Hub, Mapak (tank node), Shakti (pump node) and Vistarak (extender).", products: ["jaldhara-hub", "wc-tank-node", "wc-pump-node", "wc-extender"], qr: "WC1",
    lookup: "admin_wc_support_lookup", register: "admin_wc_register_batch", fwTable: "wc_firmware", fwRpc: "admin_wc_set_firmware_active", lockTable: "wc_device_locks", unlockRpc: "admin_wc_unlock", settings: "wc_admin_settings", batches: "wc" },
  lora: { title: "Sarthi (tag + gateway)", about: "Sarthi Tag trackers and the Sarthi Setu gateway.", products: ["lora-tracker", "lora-gateway"], qr: "LT1",
    lookup: "lora_support_lookup", register: "lora_admin_register_batch", fwTable: "lora_firmware", fwRpc: "admin_set_firmware_active", lockTable: "lora_device_locks", unlockRpc: "lora_admin_unlock", settings: "lora_admin_settings", batches: "lora" }
};
function devPick(k) { S.fam = k; S.tab = "lookup"; S.fwPage = 0; draw(); }
function fwProduct(p) { S.fwProduct = p; S.fwPage = 0; draw(); }
function fwPage(n) { S.fwPage = Math.max(0, n); draw(); }
function fwSize(n) { S.fwSize = n; S.fwPage = 0; draw(); }
function devTab(k) { S.tab = k; draw(); }
const pct = (a, b) => b ? Math.round(100 * a / b) + "%" : "—";
const DEV = {
  async lookup(F) {
    return { html: `<h2>Support lookup</h2><p>Look up one device by its 8-character ID. Shows type, name, activation and status only, never who owns it. Every lookup is logged with your reason.</p>
      <form id="lk" class="inline"><input name="id" placeholder="Device ID, e.g. 1a2b3c4d" pattern="[0-9a-fA-F]{8}" required aria-label="Device ID"><input name="reason" placeholder="Reason (ticket number, what the customer asked)" minlength="5" required aria-label="Reason"><button>Look up</button></form><div id="lkr"></div>`,
      wire() { $("#lk").onsubmit = async e => { e.preventDefault(); const v = fd(e.target);
        const r = await run(sb.rpc(F.lookup, { p_device: v.id.toLowerCase(), p_reason: v.reason })); if (!r) return;
        $("#lkr").innerHTML = r.length ? `<table>${r.map(d => F.batches === "wc"
          ? `<tr><td>${esc(productName(d.product))}</td><td>${esc(d.name || "—")}</td><td>${d.locked ? pill("Locked", "bad") : d.activated ? pill("Activated", "ok") : pill("Not activated yet", "warn")}</td><td>${d.batch ? "Batch " + esc(d.batch) : ""}</td><td>${d.fw ? "Firmware " + esc(d.fw) : ""}</td><td>${d.last_report ? (d.online ? pill("Online", "ok") : pill("Offline", "bad")) + " last report " + when(d.last_report) : "Never reported"}</td></tr>`
          : `<tr><td>${esc(productName(d.product))}</td><td>${esc(d.name || "—")}</td><td>${d.locked ? pill("Locked", "bad") : esc(d.mode || "")} ${d.battery != null ? d.battery + "% battery" : ""}</td><td>Last heard ${when(d.last_heard || d.last_seen_gateway)}</td><td>${d.last_lat != null ? `<a href="https://www.openstreetmap.org/?mlat=${d.last_lat}&mlon=${d.last_lon}#map=16/${d.last_lat}/${d.last_lon}" target="_blank" rel="noopener">Last position</a> (${esc(d.last_source || "")})` : "No position"}</td></tr>`).join("")}</table>` : "<p>No device of this family with that ID.</p>"; }; } };
  },
  async batches(F) {
    const rows = await run(sb.rpc("admin_device_batches", { p_family: F.batches })) || [];
    return { html: `<h2>Factory batches</h2><p>Only IDs made here can be added to an account. A new batch is generated in this browser: the pairing codes are downloaded to your computer and only their hashes go to the cloud. <b>Claimed</b> = added to an account; <b>Activated</b> = the device has connected and reported at least once.</p>
      <table><tr><th>Batch</th><th>Product</th><th>Units</th><th>Claimed</th><th>Activated</th><th>Made</th></tr>${rows.map(b => `<tr><td>${esc(b.batch)}</td><td>${esc(productName(b.product))}</td><td>${b.units}</td><td>${b.claimed} (${pct(b.claimed, b.units)})</td><td>${b.activated} (${pct(b.activated, b.units)})</td><td>${day(b.made)}</td></tr>`).join("") || `<tr><td colspan="6">No batches yet.</td></tr>`}</table>
      <form id="fb" class="inline"><select name="product" aria-label="Product">${F.products.map(p => `<option value="${p}">${esc(productName(p))}</option>`).join("")}</select><input name="count" type="number" min="1" max="2000" value="50" aria-label="Units" style="max-width:7rem"><input name="batch" placeholder="Batch name, e.g. 2026-12-A" pattern="[A-Za-z0-9_-]{3,40}" required aria-label="Batch name"><button>Make batch</button></form><div id="fbr"></div>`,
      wire() { $("#fb").onsubmit = e => { e.preventDefault(); makeBatch(F, fd(e.target)); }; } };
  },
  async firmware(F) {
    S.fwProduct = F.products.includes(S.fwProduct) ? S.fwProduct : F.products[0];
    S.fwSize = S.fwSize || 5;
    const from = (S.fwPage || 0) * S.fwSize;
    const res = await run(sb.from(F.fwTable).select("id,product,version,size_bytes,active,signature,notes,created_at", { count: "exact" }).eq("product", S.fwProduct).order("created_at", { ascending: false }).range(from, from + S.fwSize - 1), true);
    const fw = res?.data || [], total = res?.count ?? fw.length, pages = Math.max(1, Math.ceil(total / S.fwSize));
    if ((S.fwPage || 0) > pages - 1) { S.fwPage = pages - 1; return DEV.firmware(F); }
    const pg = S.fwPage || 0;
    return { html: `<h2>Firmware releases</h2><p>Releases are signed and uploaded with the release tool, then switched on here. One release per node type can be active; devices offer it to their owners.</p>
      <div class="inline"><label for="fwp">Node type</label><select id="fwp" onchange="fwProduct(this.value)">${F.products.map(p => `<option value="${p}" ${p === S.fwProduct ? "selected" : ""}>${esc(productName(p))}</option>`).join("")}</select></div>
      <table><tr><th>Version</th><th>Size</th><th>Signed</th><th>Added</th><th></th></tr>${fw.map(f => `<tr><td>${esc(f.version)}${f.notes ? `<br><small>${esc(f.notes)}</small>` : ""}</td><td>${Math.round(f.size_bytes / 1024)} KB</td><td>${f.signature ? "Yes" : pill("No", "bad")}</td><td>${day(f.created_at)}</td>
        <td>${f.active ? `${pill("Active", "ok")} <button class="alt" onclick="fwSet('${F.fwRpc}',${f.id},false)">Turn off</button>` : `<button class="alt" onclick="fwSet('${F.fwRpc}',${f.id},true)" ${f.signature ? "" : "disabled"}>Make active</button>`}</td></tr>`).join("") || `<tr><td colspan="5">No releases for ${esc(productName(S.fwProduct))} yet.</td></tr>`}</table>
      <nav class="pager" aria-label="Firmware pages"><span class="muted">${total ? `${from + 1}–${from + fw.length} of ${total}` : "0 releases"}</span>
        <span><button class="alt" onclick="fwPage(${pg - 1})" ${pg <= 0 ? "disabled" : ""}>Previous</button> <span>Page ${pg + 1} of ${pages}</span> <button class="alt" onclick="fwPage(${pg + 1})" ${pg >= pages - 1 ? "disabled" : ""}>Next</button></span>
        <label class="muted">Per page <select onchange="fwSize(+this.value)">${[5, 10, 20, 50].map(n => `<option ${n === S.fwSize ? "selected" : ""}>${n}</option>`).join("")}</select></label></nav>` };
  },
  async locks(F) {
    const locks = await run(sb.from(F.lockTable).select("*").order("locked_at", { ascending: false })) || [];
    return { html: `<h2>Locked IDs</h2><p>Devices whose owner deleted their account. They can't be added again until unlocked.</p>
      <table>${locks.map(l => `<tr><td><code>${esc(l.device_id)}</code></td><td>${esc(productName(l.product))}</td><td>${day(l.locked_at)}</td><td>${esc(l.reason)}</td><td><button class="alt" onclick="unlock('${F.unlockRpc}','${esc(l.device_id)}')">Unlock</button></td></tr>`).join("") || "<tr><td>None.</td></tr>"}</table>` };
  },
  async settings(F) {
    const cfg = await run(sb.from(F.settings).select("*").maybeSingle());
    if (!cfg) return { html: "<p>No settings found.</p>" };
    const lora = F.batches === "lora";
    return { html: `<h2>${lora ? "Sarthi" : "Jaldhara"} settings</h2><form id="ls">
      ${lora ? `<label>Relayed position shared with owners ${sel("gateway_position", [["coarse", "Coarse (area only)"], ["precise", "Precise"]], cfg.gateway_position)}</label>
        <label>Coarse grid size (m)<input name="coarse_grid_m" type="number" min="100" max="5000" value="${cfg.coarse_grid_m}"></label>
        <h3>Gateway → cloud</h3><p><small>How often each gateway checks in with the cloud. Tracker packets are always sent at once. How often trackers report is the owner's choice, in the app.</small></p>
        <label>Sync every (seconds, 60 to 3600)<input name="gateway_sync_s" type="number" min="60" max="3600" value="${cfg.gateway_sync_s}"></label>
        <label>Show a gateway as offline after (minutes without contact; at least twice the sync interval)<input name="gateway_offline_minutes" type="number" min="2" max="1440" value="${cfg.gateway_offline_minutes}"></label>`
        : `<h3>Hub → cloud</h3><p><small>A change (pump, alert, level) is always sent at once, at most every 5 seconds. How often the modules report to their Hub is the owner's choice, in the app.</small></p>
        <label>Normal (minutes)${sel("cloud_report_min", Array.from({ length: 12 }, (_, i) => [String((i + 1) * 5), `${(i + 1) * 5} min`]), String(Math.round(cfg.cloud_report_s / 60)))}</label>
        <label>While the pump runs (seconds, 5 to 120; Cloud plan only)<input name="cloud_active_s" type="number" min="5" max="120" value="${cfg.cloud_active_s}"></label>
        <label>Without the Cloud plan: check in every (hours, 1 to 24; nothing else is sent and there are no alerts)<input name="free_checkin_hours" type="number" min="1" max="24" value="${cfg.free_checkin_hours}"></label>
        <label>Show a device as offline after (minutes without a report; also when owners get the offline alert; Cloud plan only; at least twice the normal cloud interval)<input name="offline_after_minutes" type="number" min="2" max="1440" value="${cfg.offline_after_minutes}"></label>`}
      <label>Grace days after a plan lapses<input name="grace_days" type="number" min="0" max="60" value="${cfg.grace_days}"></label>
      <label><input type="checkbox" name="require_factory_register" ${cfg.require_factory_register ? "checked" : ""} style="width:auto"> Only accept factory-registered IDs</label><button>Save settings</button></form>`,
      wire() { $("#ls").onsubmit = async e => { e.preventDefault(); const v = fd(e.target);
        const row = lora ? { gateway_position: v.gateway_position, coarse_grid_m: +v.coarse_grid_m, gateway_sync_s: +v.gateway_sync_s, gateway_offline_minutes: +v.gateway_offline_minutes }
          : { cloud_report_s: +v.cloud_report_min * 60, cloud_active_s: +v.cloud_active_s, free_checkin_hours: +v.free_checkin_hours, offline_after_minutes: +v.offline_after_minutes };
        Object.assign(row, { grace_days: +v.grace_days, require_factory_register: !!v.require_factory_register, updated_at: new Date().toISOString() });
        if (await run(sb.from(F.settings).update(row).eq("id", true))) toast("Saved"); }; } };
  }
};

// Factory batch, same format as tools/factory_batch.py: 4-byte random ID, 8-byte random code,
// cloud stores sha256("TARNIP-PC:<id>:<code>"), label QR "TARNIP:LT1:<id>:<code>" (LoRa) or "TARNIP:WC1:..." (WaterController).
const hex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, "0")).join("");
async function sha(s) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join(""); }
function download(name, text) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" })); a.download = name; a.textContent = name; return a; }
async function makeBatch(F, v) {
  const n = +v.count; if (!(n >= 1 && n <= 2000)) return toast("1 to 2000 units per batch", true);
  if (!confirm(`Make ${n} ${productName(v.product)} IDs in batch ${v.batch}? You'll download the label and provisioning files once; they can't be shown again.`)) return;
  const ids = new Set(), rows = [];
  while (rows.length < n) { const id = hex(4); if (ids.has(id) || id === "00000000" || id === "ffffffff") continue; ids.add(id); rows.push({ id, code: hex(8) }); }
  const reg = await Promise.all(rows.map(async r => ({ id: r.id, product: v.product, code_hash: await sha(`TARNIP-PC:${r.id}:${r.code}`) })));
  const done = await run(sb.rpc(F.register, { p_batch: v.batch, p_rows: reg })); if (!done) return;
  const labels = "device_id,product,qr\n" + rows.map(r => `${r.id},${v.product},TARNIP:${F.qr}:${r.id}:${r.code}`).join("\n") + "\n";
  const prov = rows.map(r => `PROV ${r.id} ${r.code}`).join("\n") + "\n";
  const a1 = download(`${v.batch}-labels.csv`, labels), a2 = download(`${v.batch}-prov.txt`, prov);
  $("#fbr").innerHTML = `<div class="card pad"><p><b>${done} units registered.</b> Download both files now and keep them in the factory only. They won't be shown again.</p><div class="row"></div></div>`;
  $("#fbr .row").append(a1, a2); [a1, a2].forEach(a => a.className = "btn"); a1.click();
}

// ---------- shell ----------
let ME;
async function draw() {
  const k = SECTIONS.some(s => s[0] === location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  $("#side").innerHTML = SECTIONS.map(([id, t]) => `<a href="#${id}" ${id === k ? 'aria-current="page"' : ""}>${t}</a>`).join("");
  const m = $("#m"); m.setAttribute("aria-busy", "true");
  try { await views[k](m); } catch (e) { m.innerHTML = `<p role="alert">${esc(e.message)}</p>`; }
  m.removeAttribute("aria-busy");
}
addEventListener("hashchange", () => { $("#ed")?.remove(); draw(); });
(async () => {
  ME = await me();
  if (!ME) return authBox($("#m"), () => location.reload(), "Super admin sign-in");
  if (!ME.is_admin) return $("#m").innerHTML = `<h1>No admin access</h1><p>${esc(ME.email)} is not a TARNIP admin. Ask an existing admin to add you under Admins.</p><button class="alt" onclick="signOut()">Sign out</button>`;
  $("#out").hidden = false; $("#side").hidden = false; $("#who").textContent = ME.email; draw();
})();

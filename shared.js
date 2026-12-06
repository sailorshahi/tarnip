const sb = supabase.createClient(TARNIP.url, TARNIP.key);
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = n => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const day = d => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
const when = d => d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
const productName = p => TARNIP.products[p] || p;
const store = { get(k, d) { try { return JSON.parse(sessionStorage.getItem(k)) ?? d; } catch (e) { return d; } }, set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };
const safeHtml = h => window.DOMPurify ? DOMPurify.sanitize(h || "") : esc(h);

function toast(msg, bad) {
  const t = document.createElement("div"); t.className = "toast" + (bad ? " bad" : ""); t.setAttribute("role", bad ? "alert" : "status"); t.textContent = msg;
  document.body.append(t); setTimeout(() => t.classList.add("out"), 3200); setTimeout(() => t.remove(), 3800);
}
// Runs a Supabase call; shows its error and returns null when it fails.
async function run(p, raw) { const r = await p; if (r.error) { toast(r.error.message, true); return null; } return raw ? r : (r.data ?? true); }

async function me() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data } = await sb.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle();
  return { ...user, is_admin: !!data };
}
async function settings() {
  const { data } = await sb.from("site_settings").select("*");
  return Object.fromEntries((data || []).map(r => [r.key, r.value]));
}
async function signOut() { await sb.auth.signOut(); location.href = "./"; }

// Sign-in by e-mail code, the same way as the TARNIP app (one account for the app and the website).
function authBox(el, onDone, title = "Sign in to TARNIP") {
  el.innerHTML = `<div class="auth card"><h2>${esc(title)}</h2><p>Use the e-mail you use in the TARNIP app.</p>
    <div class="seg" role="tablist"><button type="button" class="on" id="tp">Password</button><button type="button" id="tc">E-mail code</button></div>
    <form id="pf"><label>E-mail<input name="e" type="email" autocomplete="username" required></label>
      <label>Password<input name="p" type="password" autocomplete="current-password" required minlength="6"></label>
      <button>Sign in</button> <p class="muted">No password yet? Sign in with an e-mail code, then set one in My account. Forgot it? Use an e-mail code too.</p><p id="pm" role="alert"></p></form>
    <form id="af" hidden><label>E-mail<input name="e" type="email" autocomplete="email" required></label><button>Send code</button><p id="am" role="alert"></p></form>
    <form id="cf" hidden><h3>Enter your code</h3><p id="cm"></p><label>Code<input name="c" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" required></label>
    <div class="row"><button>Sign in</button><button type="button" class="alt" id="back">Use another e-mail</button></div><p id="ce" role="alert"></p></form></div>`;
  const pf = $("#pf", el), af = $("#af", el), cf = $("#cf", el);
  const mode = pw => { pf.hidden = !pw; af.hidden = pw; cf.hidden = true; $("#tp", el).classList.toggle("on", pw); $("#tc", el).classList.toggle("on", !pw); };
  $("#tp", el).onclick = () => mode(true); $("#tc", el).onclick = () => mode(false);
  pf.onsubmit = async e => {
    e.preventDefault(); const b = $("button", pf); b.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: pf.e.value.trim(), password: pf.p.value });
    b.disabled = false;
    if (error) return $("#pm", el).textContent = error.message === "Invalid login credentials" ? "Wrong e-mail or password." : error.message;
    onDone();
  };
  af.onsubmit = async e => {
    e.preventDefault(); const b = $("button", af); b.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email: af.e.value.trim() });
    b.disabled = false;
    if (error) return $("#am", el).textContent = error.message;
    af.hidden = true; cf.hidden = false; $("#cm", el).textContent = `We sent a code to ${af.e.value.trim()}. It is valid for a few minutes.`; cf.c.focus();
  };
  $("#back", el).onclick = () => mode(false);
  cf.onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.verifyOtp({ email: af.e.value.trim(), token: cf.c.value.trim(), type: "email" });
    if (error) return $("#ce", el).textContent = error.message;
    onDone();
  };
}

// Set or change the password of the signed-in account (works for accounts created by e-mail code).
function passwordBox(el) {
  el.innerHTML = `<form id="sp" class="card pad"><h3>Password</h3><p class="muted">Set a password to sign in without waiting for an e-mail code. The TARNIP app keeps working with e-mail codes.</p>
    <label>New password (min 8 characters)<input name="p" type="password" autocomplete="new-password" minlength="8" required></label><button>Save password</button><p id="spm" role="alert"></p></form>`;
  $("#sp", el).onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.updateUser({ password: e.target.p.value });
    $("#spm", el).textContent = error ? error.message : "Password saved."; if (!error) e.target.reset();
  };
}

// Header shared by the customer pages.
function header(u, active, extra = "") {
  const l = (h, t, k) => `<a href="${h}"${active === k ? ' aria-current="page"' : ""}>${t}</a>`;
  return `<header><a class="logo" href="./">TARNIP</a><nav>${l("./", "Shop", "shop")}${l("account.html", u ? "My account" : "Sign in", "account")}${u?.is_admin ? l("admin.html", "Admin", "admin") : ""}</nav>${extra}</header>`;
}

// Generated SVG pictures, themed through CSS variables. Picks art from product text; image_url overrides it.
function art(txt = "", kind = "") {
  const t = (txt + " " + kind).toLowerCase();
  if (/drone|uav|quad/.test(t)) return `<svg class="art" viewBox="0 0 220 150" role="img" aria-label="Drone"><g class="float"><path class="st" d="M72 72L42 42M148 72L178 42M72 82L42 112M148 82L178 112"/><rect class="f1" x="82" y="56" width="56" height="38" rx="14"/><circle class="f2" cx="110" cy="75" r="9"/><path class="st" d="M96 96v10M124 96v10"/>${[[42, 42], [178, 42], [42, 112], [178, 112]].map(([x, y], i) => `<ellipse class="f3 rot" style="animation-delay:-${i * .07}s" cx="${x}" cy="${y}" rx="24" ry="4"/>`).join("")}</g></svg>`;
  if (/aqua|water|tank|pump|leak/.test(t)) return `<svg class="art" viewBox="0 0 220 150" role="img" aria-label="Water tank"><defs><clipPath id="tk"><rect x="65" y="22" width="90" height="108" rx="12"/></clipPath></defs><rect class="f3" x="65" y="22" width="90" height="108" rx="12"/><g clip-path="url(#tk)"><path class="f1 wave" d="M-100 70q25-14 50 0t50 0t50 0t50 0t50 0t50 0V140H-100z"/></g><rect class="no st" x="65" y="22" width="90" height="108" rx="12"/><path class="st" d="M155 40h30v-14M65 118H35"/><circle class="f2 drop" cx="185" cy="40" r="4"/></svg>`;
  if (/lora|track|gps|gateway/.test(t)) return `<svg class="art" viewBox="0 0 220 150" role="img" aria-label="Tracker"><g class="no st pulse"><circle cx="110" cy="70" r="26"/><circle cx="110" cy="70" r="44"/><circle cx="110" cy="70" r="62"/></g><g class="float"><path class="f1" d="M110 34c-17 0-30 13-30 30 0 22 30 50 30 50s30-28 30-50c0-17-13-30-30-30z"/><circle class="f2" cx="110" cy="64" r="11"/></g></svg>`;
  if (/gate|attend|auth|rfid|bio|access/.test(t)) return `<svg class="art" viewBox="0 0 220 150" role="img" aria-label="Attendance terminal"><g class="float"><rect class="f3" x="72" y="12" width="76" height="126" rx="14"/><rect class="f1" x="83" y="24" width="54" height="36" rx="6"/><path class="st2 tick" d="M97 42l8 8 16-16"/><g class="no st pulse"><circle cx="110" cy="96" r="8"/><circle cx="110" cy="96" r="15"/><circle cx="110" cy="96" r="22"/></g></g></svg>`;
  return `<svg class="art" viewBox="0 0 220 150" role="img" aria-label="Software dashboard"><rect class="f3" x="22" y="18" width="176" height="114" rx="10"/><rect class="f1" x="22" y="18" width="176" height="18" rx="10"/>${[0, 1, 2, 3, 4].map(i => `<rect class="f1 bar" style="animation-delay:${i * .15}s" x="${40 + i * 28}" y="${110 - [30, 52, 38, 66, 48][i]}" width="18" height="${[30, 52, 38, 66, 48][i]}" rx="3"/>`).join("")}<path class="st2 no" d="M40 70l28-14 28 8 28-24 28 14"/></svg>`;
}
const pic = p => `<div class="pic">${p.image_url ? `<img src="${esc(p.image_url)}" alt="${esc(p.name)}" loading="lazy">` : art(p.name + " " + (p.slug || ""), p.kind)}</div>`;

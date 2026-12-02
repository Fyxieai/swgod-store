// SWGOD store Worker.
//  - Public: /api/products (catalog from D1), /api/checkout (Stripe), /api/session, /img/u/:id.(webp|jpg)
//  - Admin:  /api/admin/* (password login, products CRUD). Auth is enforced HERE, not in the HTML.
// Single source of truth: D1. Checkout prices come from the same rows the storefront shows.

const MAX_LINES = 20, MAX_QTY = 10;
const SESSION_DAYS = 7, PBKDF2_ITER = 100000;
const MAX_FAILS = 5, FAIL_WINDOW_MS = 15 * 60 * 1000;
const SITE_ORIGIN = 'https://swgodclothing.com'; // fixed origin for Stripe product images (admin may be used on workers.dev)
const SYNC_CAP_ADMIN = 25, SYNC_CAP_CRON = 38;   // Stripe calls per run; stays inside Workers' per-request subrequest limit

const json = (o, status = 200, headers = {}) =>
  new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const bad = (msg, status = 400) => json({ error: msg }, status);

/* ------------------------------ catalog ------------------------------ */
const imgUrl = r => (r.file ? `img/products/${r.file}` : `/img/u/${r.id}.webp`);

async function loadCatalog(env, { includeInactive = false } = {}) {
  const [prods, vars, imgs] = await Promise.all([
    env.DB.prepare(`SELECT * FROM products ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY sort, created_at`).all(),
    env.DB.prepare('SELECT * FROM variants WHERE active = 1 ORDER BY slug, sort, id').all(),
    env.DB.prepare('SELECT id, slug, file, (webp IS NOT NULL) AS up FROM images ORDER BY slug, sort, id').all()
  ]);
  const vBy = {}, iBy = {};
  for (const v of vars.results) (vBy[v.slug] ||= []).push(v);
  for (const i of imgs.results) (iBy[i.slug] ||= []).push(i);
  return prods.results.map(p => {
    const options = JSON.parse(p.options);
    return {
      slug: p.slug, title: p.title, desc: p.description, price: p.price_cents / 100, active: !!p.active, options,
      images: (iBy[p.slug] || []).map(i => (i.up ? `/img/u/${i.id}.webp` : `img/products/${i.file}`)),
      imageIds: (iBy[p.slug] || []).map(i => i.id),
      variants: (vBy[p.slug] || []).map(v => ({ id: v.id, attrs: JSON.parse(v.attrs), label: v.label, sku: v.sku, soldOut: !v.in_stock, stripeId: v.stripe_product_id || null }))
    };
  });
}

/* ------------------------------ stripe ------------------------------- */
function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === 'object' ? form(x, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x))));
    else if (typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}
async function stripe(env, method, path, body) {
  const r = await fetch('https://api.stripe.com/v1' + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body ? form(body).toString() : undefined
  });
  const d = await r.json();
  if (!r.ok) throw Object.assign(new Error(d.error?.message || 'stripe error'), { status: r.status, stripe: d.error });
  return d;
}

async function checkout(request, env) {
  const shipping = parseInt(env.SHIPPING_CENTS ?? '', 10);
  if (!env.STRIPE_SECRET_KEY || Number.isNaN(shipping) || shipping < 0) return bad('Checkout is not open yet.', 503);
  let body; try { body = await request.json(); } catch { return bad('Bad request.'); }
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > MAX_LINES) return bad('Your cart is empty or too large.');

  const catalog = await loadCatalog(env); // active products only
  const origin = new URL(request.url).origin;
  const firstImg = {};
  const imgRows = await env.DB.prepare('SELECT id, slug, file, (jpeg IS NOT NULL) AS up FROM images ORDER BY slug, sort, id').all();
  for (const r of imgRows.results) if (!(r.slug in firstImg)) firstImg[r.slug] = r;
  const seeds = await env.DB.prepare('SELECT slug, seed_first FROM products').all();
  const seedFirst = Object.fromEntries(seeds.results.map(r => [r.slug, r.seed_first]));

  const picked = [];
  for (const it of items) {
    const p = catalog.find(x => x.slug === it.slug);
    const v = p && p.variants.find(x => x.label === it.variant);
    const qty = Math.floor(Number(it.qty));
    if (!p || !v || v.soldOut || !(qty >= 1 && qty <= MAX_QTY)) return bad('An item in your cart is no longer available. Please remove it and try again.');
    picked.push({ p, v, qty });
  }
  // Prefer the synced Stripe Product (so every order rolls up under it). Tax code + images live on that product.
  // A variant that isn't synced yet falls back to inline product data, so a sync gap can never block a sale.
  const buildLines = useIds => picked.map(({ p, v, qty }) => {
    const price = { currency: 'usd', unit_amount: Math.round(p.price * 100), tax_behavior: 'exclusive' };
    if (useIds && v.stripeId) return { quantity: qty, price_data: { ...price, product: v.stripeId } };
    const f = firstImg[p.slug];
    const image = f ? (f.up ? `${origin}/img/u/${f.id}.jpg` : f.file === seedFirst[p.slug] ? `${origin}/img/checkout/${p.slug}.jpg` : null) : null;
    return { quantity: qty, price_data: { ...price, product_data: { name: `${p.title} — ${v.label}`, images: image ? [image] : undefined, tax_code: 'txcd_30011000', metadata: { slug: p.slug, variant: v.label, sku: v.sku || '' } } } };
  });
  const create = line_items => stripe(env, 'POST', '/checkout/sessions', {
      mode: 'payment', line_items,
      automatic_tax: { enabled: true },
      adaptive_pricing: { enabled: false },
      billing_address_collection: 'auto',
      shipping_address_collection: { allowed_countries: (env.ALLOWED_COUNTRIES || 'US').split(',') },
      shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', display_name: shipping === 0 ? 'Free shipping' : 'Shipping',
        fixed_amount: { amount: shipping, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010001' } }],
      phone_number_collection: { enabled: true },
      success_url: `${origin}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/index.html`
    });
  try {
    let s;
    try { s = await create(buildLines(true)); }
    catch (e) {
      if (!picked.some(x => x.v.stripeId)) throw e;
      console.error('checkout with synced products failed, retrying inline', e.stripe?.code, e.stripe?.param, e.message);
      s = await create(buildLines(false)); // e.g. a Stripe product was archived out from under us
    }
    return json({ url: s.url });
  } catch (e) {
    console.error('checkout error', e.status, e.stripe?.code, e.stripe?.param, e.message);
    return bad('We could not start checkout. Please try again.', 502);
  }
}

async function session(request, env) {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id)) return bad('Bad request.');
  try {
    const s = await stripe(env, 'GET', `/checkout/sessions/${id}?expand[]=line_items`);
    return json({
      paid: s.payment_status === 'paid', total: s.amount_total / 100,
      tax: (s.total_details?.amount_tax || 0) / 100, shipping: (s.total_details?.amount_shipping || 0) / 100,
      items: (s.line_items?.data || []).map(l => ({ name: l.description, qty: l.quantity, amount: l.amount_total / 100 }))
    });
  } catch { return bad('Not found.', 404); }
}

/* ------------------------------ images ------------------------------- */
const b64 = buf => { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function serveImage(url, env) {
  const m = url.pathname.match(/^\/img\/u\/(\d+)\.(webp|jpg)$/);
  if (!m) return null;
  const row = await env.DB.prepare(`SELECT ${m[2] === 'jpg' ? 'jpeg' : 'webp'} AS d FROM images WHERE id = ?`).bind(+m[1]).first();
  if (!row?.d) return new Response('Not found', { status: 404 });
  const bytes = unb64(row.d); // sniff the real type: the display image is JPEG when a browser (Safari) can't encode WebP
  const type = m[2] === 'jpg' || (bytes[0] === 0xff && bytes[1] === 0xd8) ? 'image/jpeg' : 'image/webp';
  return new Response(bytes, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable' } });
}

/* ------------------------------- auth -------------------------------- */
const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const unhex = h => Uint8Array.from(h.match(/../g) || [], x => parseInt(x, 16));
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
function safeEq(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

const COOKIE = '__Host-swgod_session';
const cookieOf = req => (req.headers.get('Cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
const setCookie = (v, maxAge) => `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

async function currentAdmin(request, env) {
  const t = cookieOf(request);
  if (!t || !/^[0-9a-f]{64}$/.test(t)) return null;
  const row = await env.DB.prepare('SELECT email, expires FROM sessions WHERE token_hash = ?').bind(await sha256(t)).first();
  return row && row.expires > Date.now() ? row.email : null;
}

// Writes must come from our own origin (defense in depth on top of SameSite=Strict).
const sameOrigin = req => { const o = req.headers.get('Origin'); return !!o && new URL(o).host === new URL(req.url).host; };

async function login(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown', now = Date.now();
  await env.DB.prepare('DELETE FROM login_attempts WHERE ts < ?').bind(now - FAIL_WINDOW_MS).run();
  const fails = (await env.DB.prepare('SELECT COUNT(*) c FROM login_attempts WHERE ip = ? AND ts > ?').bind(ip, now - FAIL_WINDOW_MS).first()).c;
  const maxFails = parseInt(env.LOGIN_MAX_FAILS ?? String(MAX_FAILS), 10); // 0 = lockout disabled
  if (maxFails > 0 && fails >= maxFails) return bad('Too many attempts. Try again in 15 minutes.', 429);
  let b; try { b = await request.json(); } catch { return bad('Bad request.'); }
  const email = String(b.email || '').trim().toLowerCase(), password = String(b.password || '');
  const row = email && password.length <= 200 ? await env.DB.prepare('SELECT * FROM admins WHERE email = ?').bind(email).first() : null;
  // Always burn one hash so unknown emails and wrong passwords take the same time.
  const calc = await pbkdf2(password.slice(0, 200), row ? unhex(row.salt) : enc.encode('swgod-no-such-user'), row ? row.iterations : PBKDF2_ITER);
  if (!row || !safeEq(calc, row.hash)) {
    await env.DB.prepare('INSERT INTO login_attempts(ip, ts) VALUES(?, ?)').bind(ip, now).run();
    return bad('Wrong email or password.', 401);
  }
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now).run();
  await env.DB.prepare('INSERT INTO sessions(token_hash, email, expires) VALUES(?, ?, ?)').bind(await sha256(token), email, now + SESSION_DAYS * 864e5).run();
  return json({ ok: true, email }, 200, { 'Set-Cookie': setCookie(token, SESSION_DAYS * 86400) });
}

/* --------------------------- admin products --------------------------- */
const slugify = t => t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'product';
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);

function validateProduct(b) {
  const title = clean(b.title, 120);
  if (!title) return { error: 'Title is required.' };
  const dollars = Number(b.price);
  const cents = Math.round(dollars * 100);
  if (!Number.isFinite(dollars) || cents < 50 || cents > 1000000) return { error: 'Price must be between $0.50 and $10,000.' };
  const description = String(b.description ?? '').replace(/\r/g, '').slice(0, 4000);
  if (!Array.isArray(b.options) || b.options.length < 1 || b.options.length > 2) return { error: 'Add one or two options (like Size and Color).' };
  const options = [];
  for (const o of b.options) {
    const name = clean(o.name, 30);
    const values = [...new Set((Array.isArray(o.values) ? o.values : []).map(v => clean(v, 30)).filter(Boolean))];
    if (!name || !values.length || values.length > 20) return { error: 'Each option needs a name and 1–20 values.' };
    if (values.some(v => v.includes(' / '))) return { error: 'Option values cannot contain " / ".' };
    options.push({ name, values });
  }
  if (new Set(options.map(o => o.name.toLowerCase())).size !== options.length) return { error: 'Option names must be different.' };
  const combos = options.reduce((a, o) => a * o.values.length, 1);
  if (combos > 100) return { error: 'Too many size/color combinations (max 100).' };
  const soldOut = new Set((Array.isArray(b.soldOut) ? b.soldOut : []).map(String));
  return { title, cents, description, options, soldOut, active: b.active === false ? 0 : 1 };
}

// Rebuild a product's variants from its option lists. Variants are NEVER deleted: a removed combo is archived
// (and its Stripe product archived by the sync), and a returning combo revives the old row so its sales history continues.
async function syncVariants(env, slug, options, soldOut) {
  const names = options.map(o => o.name);
  const combos = options.reduce((acc, o) => acc.flatMap(a => o.values.map(v => [...a, v])), [[]]);
  const existing = await env.DB.prepare('SELECT id, label, attrs, in_stock, active, sort FROM variants WHERE slug = ?').bind(slug).all();
  const have = new Map(existing.results.map(r => [r.label, r]));
  const keep = new Set(), stmts = [];
  combos.forEach((vals, i) => {
    const label = vals.join(' / '), attrs = JSON.stringify(Object.fromEntries(names.map((n, k) => [n, vals[k]]))), stock = soldOut.has(label) ? 0 : 1;
    keep.add(label);
    const r = have.get(label);
    if (!r) stmts.push(env.DB.prepare('INSERT INTO variants(slug, attrs, label, sku, in_stock, sort, active, stripe_dirty) VALUES(?, ?, ?, ?, ?, ?, 1, 1)').bind(slug, attrs, label, '', stock, i));
    else if (!r.active || r.attrs !== attrs || r.in_stock !== stock || r.sort !== i)
      stmts.push(env.DB.prepare('UPDATE variants SET attrs = ?, in_stock = ?, sort = ?, active = 1, stripe_dirty = 1, rev = rev + 1 WHERE id = ?').bind(attrs, stock, i, r.id));
  });
  for (const [label, r] of have) if (!keep.has(label) && r.active) stmts.push(env.DB.prepare('UPDATE variants SET active = 0, stripe_dirty = 1, rev = rev + 1 WHERE id = ?').bind(r.id));
  if (stmts.length) await env.DB.batch(stmts);
}

// Product-level changes (title, description, visibility, photos) touch every variant's Stripe product.
const markProductDirty = (env, slug) => env.DB.prepare('UPDATE variants SET stripe_dirty = 1, rev = rev + 1 WHERE slug = ?').bind(slug).run();

/* --------------------------- stripe catalog sync --------------------------- */
// One Stripe Product per size/color, id `swgod_v<variantId>` (predictable, so retries can never duplicate).
// Archive, never delete. Failures leave the row dirty; the cron and the admin "Sync now" button retry.
async function syncStripe(env, cap) {
  if (!env.STRIPE_SECRET_KEY) return { synced: 0, remaining: -1 };
  const rows = (await env.DB.prepare(`SELECT v.id, v.slug, v.label, v.sku, v.active vactive, v.stripe_product_id sid, v.rev,
      p.title, p.description, p.active pactive, p.seed_first,
      (SELECT id FROM images i WHERE i.slug = v.slug ORDER BY sort, id LIMIT 1) first_id,
      (SELECT file FROM images i WHERE i.slug = v.slug ORDER BY sort, id LIMIT 1) first_file,
      (SELECT (jpeg IS NOT NULL) FROM images i WHERE i.slug = v.slug ORDER BY sort, id LIMIT 1) first_up
    FROM variants v JOIN products p ON p.slug = v.slug WHERE v.stripe_dirty = 1 ORDER BY v.id LIMIT ?`).bind(cap).all()).results;
  const done = [];
  for (const r of rows) {
    const image = r.first_id ? (r.first_up ? `${SITE_ORIGIN}/img/u/${r.first_id}.jpg` : r.first_file === r.seed_first ? `${SITE_ORIGIN}/img/checkout/${r.slug}.jpg` : null) : null;
    const fields = {
      name: `${r.title} — ${r.label}`.slice(0, 250),
      description: (r.description || '').slice(0, 1000) || undefined,
      active: r.pactive && r.vactive ? 'true' : 'false',
      images: image ? [image] : undefined,
      metadata: { source: env.STRIPE_ID_PREFIX ? 'swgod-test' : 'swgod', slug: r.slug, variant: r.label, variant_id: String(r.id), sku: r.sku || '' }
    };
    const id = r.sid || `${env.STRIPE_ID_PREFIX || 'swgod_v'}${r.id}`; // STRIPE_ID_PREFIX is set only in local test runs
    try {
      if (r.sid) await stripe(env, 'POST', `/products/${id}`, fields);
      else {
        try { await stripe(env, 'POST', '/products', { id, tax_code: 'txcd_30011000', ...fields }); }
        catch (e) { if (e.stripe?.code !== 'resource_already_exists') throw e; await stripe(env, 'POST', `/products/${id}`, fields); }
      }
      done.push([id, r.id, r.rev]);
    } catch (e) { console.error('stripe sync failed', r.id, e.stripe?.code, e.stripe?.param, e.message); }
  }
  // Clear "dirty" only if nobody edited the row while we were talking to Stripe (rev unchanged).
  if (done.length) await env.DB.batch(done.map(([sid, vid, rev]) =>
    env.DB.prepare('UPDATE variants SET stripe_product_id = ?, stripe_dirty = CASE WHEN rev = ? THEN 0 ELSE 1 END WHERE id = ?').bind(sid, rev, vid)));
  const left = (await env.DB.prepare('SELECT COUNT(*) c FROM variants WHERE stripe_dirty = 1').first()).c;
  return { synced: done.length, attempted: rows.length, remaining: left };
}
async function stripeStatus(env) {
  const r = await env.DB.prepare('SELECT COUNT(*) total, SUM(active) active, SUM(stripe_dirty) pending, SUM(stripe_product_id IS NOT NULL) linked FROM variants').first();
  return { variants: r.total, active: r.active, pending: r.pending, linked: r.linked };
}

async function adminRoute(request, env, url, ctx) {
  const path = url.pathname.replace(/^\/api\/admin/, '') || '/';
  const method = request.method;

  if (path === '/login' && method === 'POST') return sameOrigin(request) ? login(request, env) : bad('Bad origin.', 403);
  const email = await currentAdmin(request, env);
  if (!email) return bad('Please sign in.', 401);
  if (method !== 'GET' && !sameOrigin(request)) return bad('Bad origin.', 403);

  if (path === '/me' && method === 'GET') return json({ email });
  const kick = () => ctx.waitUntil(syncStripe(env, SYNC_CAP_ADMIN).catch(e => console.error('sync', e.message)));
  if (path === '/stripe' && method === 'GET') return json(await stripeStatus(env));
  if (path === '/stripe/sync' && method === 'POST') return json({ ...(await syncStripe(env, SYNC_CAP_CRON)), ...(await stripeStatus(env)) });
  if (path === '/logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(cookieOf(request))).run();
    return json({ ok: true }, 200, { 'Set-Cookie': setCookie('', 0) });
  }
  if (path === '/password' && method === 'POST') {
    let b; try { b = await request.json(); } catch { return bad('Bad request.'); }
    const row = await env.DB.prepare('SELECT * FROM admins WHERE email = ?').bind(email).first();
    const cur = await pbkdf2(String(b.current || '').slice(0, 200), unhex(row.salt), row.iterations);
    if (!safeEq(cur, row.hash)) return bad('Current password is wrong.', 401);
    const next = String(b.next || '');
    if (next.length < 10 || next.length > 200) return bad('New password must be at least 10 characters.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await env.DB.batch([
      env.DB.prepare('UPDATE admins SET salt = ?, hash = ?, iterations = ? WHERE email = ?').bind(hex(salt), await pbkdf2(next, salt, PBKDF2_ITER), PBKDF2_ITER, email),
      env.DB.prepare('DELETE FROM sessions WHERE email = ? AND token_hash != ?').bind(email, await sha256(cookieOf(request)))
    ]);
    return json({ ok: true });
  }

  if (path === '/products' && method === 'GET') return json(await loadCatalog(env, { includeInactive: true }));

  if (path === '/products' && method === 'POST') {
    let b; try { b = await request.json(); } catch { return bad('Bad request.'); }
    const v = validateProduct(b); if (v.error) return bad(v.error);
    let slug = slugify(v.title), n = 2;
    while (await env.DB.prepare('SELECT 1 FROM products WHERE slug = ?').bind(slug).first()) slug = `${slugify(v.title).slice(0, 55)}-${n++}`;
    const now = Date.now(), max = (await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) m FROM products').first()).m;
    await env.DB.prepare('INSERT INTO products(slug, title, description, price_cents, options, active, sort, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(slug, v.title, v.description, v.cents, JSON.stringify(v.options.map(o => o.name)), v.active, max + 1, now, now).run();
    await syncVariants(env, slug, v.options, v.soldOut); kick();
    return json({ slug }, 201);
  }

  if (path === '/products/order' && method === 'POST') {
    let b; try { b = await request.json(); } catch { return bad('Bad request.'); }
    if (!Array.isArray(b.slugs)) return bad('Bad request.');
    await env.DB.batch(b.slugs.map((s, i) => env.DB.prepare('UPDATE products SET sort = ? WHERE slug = ?').bind(i, String(s))));
    return json({ ok: true });
  }

  let m = path.match(/^\/products\/([a-z0-9-]+)$/);
  if (m) {
    const slug = m[1];
    if (!(await env.DB.prepare('SELECT 1 FROM products WHERE slug = ?').bind(slug).first())) return bad('Not found.', 404);
    if (method === 'PUT') {
      let b; try { b = await request.json(); } catch { return bad('Bad request.'); }
      const v = validateProduct(b); if (v.error) return bad(v.error);
      await env.DB.prepare('UPDATE products SET title=?, description=?, price_cents=?, options=?, active=?, updated_at=? WHERE slug=?')
        .bind(v.title, v.description, v.cents, JSON.stringify(v.options.map(o => o.name)), v.active, Date.now(), slug).run();
      await syncVariants(env, slug, v.options, v.soldOut); await markProductDirty(env, slug); kick();
      return json({ ok: true });
    }
    if (method === 'DELETE') { // soft delete: hidden from the store, rejected at checkout, recoverable by re-activating
      await env.DB.prepare('UPDATE products SET active = 0, updated_at = ? WHERE slug = ?').bind(Date.now(), slug).run();
      await markProductDirty(env, slug); kick();
      return json({ ok: true });
    }
  }

  m = path.match(/^\/products\/([a-z0-9-]+)\/images$/);
  if (m) {
    const slug = m[1];
    if (!(await env.DB.prepare('SELECT 1 FROM products WHERE slug = ?').bind(slug).first())) return bad('Not found.', 404);
    if (method === 'POST') { // multipart: webp (display) + jpeg (checkout), both made in the browser
      const f = await request.formData().catch(() => null);
      const webp = f?.get('webp'), jpeg = f?.get('jpeg');
      if (!webp || !jpeg || typeof webp === 'string' || typeof jpeg === 'string') return bad('Bad upload.');
      if (webp.size > 900000 || jpeg.size > 600000 || !webp.size || !jpeg.size) return bad('Image is too large.');
      if (!['image/webp', 'image/jpeg'].includes(webp.type) || jpeg.type !== 'image/jpeg') return bad('Unsupported image type.');
      const count = (await env.DB.prepare('SELECT COUNT(*) c FROM images WHERE slug = ?').bind(slug).first()).c;
      if (count >= 12) return bad('Max 12 photos per product.');
      const sort = (await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) m FROM images WHERE slug = ?').bind(slug).first()).m + 1;
      const r = await env.DB.prepare('INSERT INTO images(slug, webp, jpeg, sort) VALUES(?, ?, ?, ?)')
        .bind(slug, b64(await webp.arrayBuffer()), b64(await jpeg.arrayBuffer()), sort).run();
      return json({ id: r.meta.last_row_id }, 201);
    }
    if (method === 'PUT') { // body {ids:[...]}: new order; any image not listed is removed
      let b; try { b = await request.json(); } catch { return bad('Bad request.'); }
      const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger);
      const mine = (await env.DB.prepare('SELECT id FROM images WHERE slug = ?').bind(slug).all()).results.map(r => r.id);
      const stmts = ids.filter(i => mine.includes(i)).map((id, k) => env.DB.prepare('UPDATE images SET sort = ? WHERE id = ?').bind(k, id));
      for (const id of mine) if (!ids.includes(id)) stmts.push(env.DB.prepare('DELETE FROM images WHERE id = ?').bind(id));
      if (stmts.length) await env.DB.batch(stmts);
      await markProductDirty(env, slug); kick();
      return json({ ok: true });
    }
  }
  return bad('Not found.', 404);
}

/* ------------------------------- router ------------------------------- */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), p = url.pathname;
    try {
      if (p === '/api/products' && request.method === 'GET')
        return json((await loadCatalog(env)).map(pr => ({ ...pr, variants: pr.variants.map(({ stripeId, ...v }) => v) })), 200, { 'Cache-Control': 'public, max-age=20' });
      if (p === '/api/checkout') return request.method === 'POST' ? checkout(request, env) : bad('Method not allowed.', 405);
      if (p === '/api/session') return request.method === 'GET' ? session(request, env) : bad('Method not allowed.', 405);
      if (p.startsWith('/api/admin/')) return await adminRoute(request, env, url, ctx);
      if (p.startsWith('/img/u/')) return (await serveImage(url, env)) || new Response('Not found', { status: 404 });
    } catch (e) {
      console.error('unhandled', p, e && e.message);
      return bad('Something went wrong.', 500);
    }
    return env.ASSETS.fetch(request);
  },
  // Safety net: retry anything the admin-triggered sync couldn't finish.
  async scheduled(event, env, ctx) { ctx.waitUntil(syncStripe(env, SYNC_CAP_CRON).catch(e => console.error('cron sync', e.message))); }
};

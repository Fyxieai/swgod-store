/* SWGOD storefront — shared chrome, grid, product page, cart drawer, page transition.
   Checkout posts the cart to /api/checkout (Worker), which re-prices it from the catalog and returns a Stripe Checkout URL. */
const CONFIG = {
  marquee: 'STRONGER WITH GOD ✚ SWGOD ✚ ',
  email: 'swgodclothing@gmail.com',
  nav: ['faq', 'refund', 'contact'],
  titles: { faq: 'FAQ', refund: 'Shipping & Returns', contact: 'Contact', terms: 'Terms of Service', privacy: 'Privacy Policy' }
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const money = n => '$' + Number(n).toFixed(2);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get() { try { return JSON.parse(localStorage.getItem('swgod-cart') || '[]'); } catch { return []; } },
  set(v) { try { localStorage.setItem('swgod-cart', JSON.stringify(v)); } catch {} }
};
let PRODUCTS = [];
let go = href => { location.href = href; }; // replaced by the curtain transition once it is set up

const BAG = `<svg viewBox="0 0 48 48" fill="none" stroke="#111" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"><path d="M9 16h30l-2.4 24H11.4z"/><path d="M17 20v-5a7 7 0 0 1 14 0v5"/></svg>`;
const BURGER = `<svg viewBox="0 0 34 34" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round"><circle cx="17" cy="17" r="14.5"/><path d="M9 12.5h16M9 17h16M9 21.5h16"/></svg>`;

/* ---------------- chrome ---------------- */
function chrome() {
  const links = `<a href="index.html">Shop</a>`;
  const sub = CONFIG.nav.map(k => `<a href="page.html?p=${k}">${CONFIG.titles[k]}</a>`).join('');
  document.body.insertAdjacentHTML('afterbegin', `
  <header class="header">
    <nav class="nav" aria-label="Main">
      ${links}
      <div class="has-dropdown"><button type="button" aria-haspopup="true">Explore</button>
        <div class="sub-nav">${sub}<img class="note-cross" src="img/cross-note.svg" alt=""></div></div>
    </nav>
    <button class="burger" type="button" aria-label="Menu" aria-expanded="false">${BURGER}</button>
    <a class="logo" href="index.html" aria-label="SWGOD — home"><img src="img/logo-spinning-cross.gif" alt="SWGOD cross logo"></a>
    <button class="cart-btn" type="button" aria-label="Open cart">${BAG}<span class="cart-count" aria-hidden="true">0</span></button>
    <div class="mobile-menu" id="mm"><a href="index.html">Shop</a>${sub}<img class="note-cross" src="img/cross-note.svg" alt=""></div>
  </header>`);
  document.body.insertAdjacentHTML('beforeend', `
  <footer class="footer">
    <div class="footer-inner">
      <div class="footer-brand"><img src="img/logo-spinning-cross.gif" alt=""><p>© ${new Date().getFullYear()} SWGOD<br>Stronger With God</p></div>
      <div><h3>Info</h3><ul>
        <li><a href="page.html?p=faq">FAQ</a></li><li><a href="page.html?p=refund">Shipping &amp; Returns</a></li><li><a href="page.html?p=contact">Contact</a></li></ul></div>
      <div class="news"><h3>Questions?</h3><p>Free shipping on every US order.</p><p><a href="mailto:${CONFIG.email}"><u>${CONFIG.email}</u></a></p></div>
    </div>
    <div class="legal"><a href="page.html?p=privacy">Privacy Policy</a><a href="page.html?p=terms">Terms of Service</a><a href="page.html?p=refund">Shipping &amp; Returns</a></div>
  </footer>
  <div class="scrim" id="scrim"></div>
  <aside class="drawer" id="drawer" aria-label="Cart" aria-hidden="true">
    <div class="drawer-head"><h2>CART</h2><button class="x" type="button" aria-label="Close cart">×</button></div>
    <div class="lines" id="lines"></div>
    <div class="drawer-foot"><div class="sum"><span>SUBTOTAL</span><span id="sub">$0.00</span></div>
      <button class="btn" id="checkout" type="button">Checkout</button>
      <p class="fine" id="checkout-msg" role="status">Free shipping on US orders. Tax calculated at checkout.</p></div>
  </aside>
  <div class="curtain" id="curtain" aria-hidden="true"><i class="outer"></i><i class="inner"></i></div>`);

  // dropdown / mobile menu
  const burger = $('.burger'), mm = $('#mm');
  burger.addEventListener('click', () => { const on = mm.classList.toggle('on'); burger.setAttribute('aria-expanded', on); });
  $('.has-dropdown>button').addEventListener('click', e => e.currentTarget.parentElement.classList.toggle('open'));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeCart(); mm.classList.remove('on'); $('.has-dropdown').classList.remove('open'); } });

  // marquee (duplicated so the -50% loop is seamless)
  const m = $('[data-marquee]');
  if (m) { const t = CONFIG.marquee.repeat(10); m.innerHTML = `<div class="marquee-track"><span>${t}</span><span>${t}</span></div>`; }
}

/* ---------------- cart ---------------- */
function openCart() { $('#drawer').classList.add('on'); $('#scrim').classList.add('on'); $('#drawer').setAttribute('aria-hidden', 'false'); }
function closeCart() { $('#drawer').classList.remove('on'); $('#scrim').classList.remove('on'); $('#drawer').setAttribute('aria-hidden', 'true'); }
function renderCart() {
  const cart = store.get();
  const count = cart.reduce((n, l) => n + l.qty, 0);
  const badge = $('.cart-count'); badge.textContent = count; badge.classList.toggle('on', count > 0);
  const lines = $('#lines');
  if (!cart.length) { lines.innerHTML = '<div class="empty">CART IS EMPTY</div>'; }
  else lines.innerHTML = cart.map((l, i) => `<div class="line"><img src="${esc(l.img.includes('/') ? l.img : 'img/products/' + l.img)}" alt="">
    <div><b>${esc(l.title)}</b><small>${esc(l.variant)} · qty ${l.qty}</small>
    <button class="rm" type="button" data-rm="${i}">remove</button></div>
    <span>${money(l.price * l.qty)}</span></div>`).join('');
  $('#sub').textContent = money(cart.reduce((n, l) => n + l.price * l.qty, 0));
  $$('[data-rm]').forEach(b => b.onclick = () => { const c = store.get(); c.splice(+b.dataset.rm, 1); store.set(c); renderCart(); });
}
async function startCheckout() {
  const cart = store.get(), btn = $('#checkout'), msg = $('#checkout-msg');
  if (!cart.length) { msg.textContent = 'Your cart is empty.'; return; }
  btn.disabled = true; btn.textContent = 'One moment…'; msg.textContent = '';
  try {
    const r = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: cart.map(l => ({ slug: l.slug, variant: l.variant, qty: l.qty })) }) });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.url) { location.href = d.url; return; }
    msg.textContent = d.error || 'Something went wrong — please try again.';
  } catch { msg.textContent = 'Something went wrong — please try again.'; }
  btn.disabled = false; btn.textContent = 'Checkout';
}
function addToCart(p, variant) {
  const cart = store.get(), key = p.slug + '|' + variant;
  const hit = cart.find(l => l.key === key);
  if (hit) hit.qty++; else cart.push({ key, slug: p.slug, title: p.title, variant, price: Number(p.price), img: p.images[0], qty: 1 });
  store.set(cart); renderCart(); openCart();
}

/* ---------------- pages ---------------- */
const loadProducts = () => fetch('/api/products').then(r => { if (!r.ok) throw new Error('catalog'); return r.json(); }).then(d => (PRODUCTS = d));

function home() {
  const g = $('#grid');
  if (!PRODUCTS.length) { g.innerHTML = '<div class="doc"><h1>Coming soon</h1><p>New pieces are on the way.</p></div>'; return; }
  g.innerHTML = PRODUCTS.map(p => `<a class="card" href="product.html?p=${esc(p.slug)}">
    <div class="card-img"><img src="${esc(p.images[0] || 'img/logo-spinning-cross.gif')}" alt="${esc(p.title)}" loading="lazy">
    ${p.images[1] ? `<img class="alt" src="${esc(p.images[1])}" alt="" loading="lazy">` : ''}</div>
    <div class="card-info"><h2 class="card-title">${esc(p.title)}</h2><p class="card-meta">BUY NOW | ${money(p.price)}</p></div></a>`).join('');
}

function product() {
  const slug = new URLSearchParams(location.search).get('p');
  const p = PRODUCTS.find(x => x.slug === slug);
  const root = $('#pdp');
  if (!p) { root.innerHTML = '<div class="doc"><h1>Not found</h1><p>That piece doesn\'t exist. <a href="index.html"><u>Back to shop</u></a></p></div>'; return; }
  document.title = `${p.title.replace(/"/g, '')} — SWGOD`;
  const [o1, o2] = p.options || [];
  const vals = k => [...new Set(p.variants.map(v => v.attrs[k]))];
  const sel = {};
  root.innerHTML = `
    <div class="thumbs" id="thumbs">${p.images.map((f, i) => `<button type="button" class="${i ? '' : 'on'}" data-i="${i}" aria-label="Photo ${i + 1}"><img src="${esc(f)}" alt=""></button>`).join('')}</div>
    <div class="stage"><img id="stage" src="${esc(p.images[0] || 'img/logo-spinning-cross.gif')}" alt="${esc(p.title)}"></div>
    <div class="buy"><h1>${esc(p.title)}</h1><hr class="dash">
      ${[o1, o2].filter(Boolean).map(k => `<div class="opt-label">${esc(k)}</div><div class="opts" data-k="${esc(k)}">${vals(k).map(v => `<button type="button" class="opt" data-v="${esc(v)}">${esc(v)}</button>`).join('')}</div>`).join('')}
      <div class="price">${money(p.price)}</div>
      ${p.desc ? `<div class="desc">${esc(p.desc)}</div>` : ''}
      <div class="acc"><button type="button">Shipping</button><div>Free shipping on every US order. All sales final — see <a href="page.html?p=refund"><u>Shipping &amp; Returns</u></a>.</div></div>
      <button class="btn" id="add" type="button" disabled>Select ${esc((o1 || 'option').toLowerCase())}</button>
      <p class="fine" style="text-align:center">Free shipping on US orders. Tax calculated at checkout.</p></div>`;
  $$('#thumbs button').forEach(b => b.onclick = () => { $('#stage').src = p.images[+b.dataset.i]; $$('#thumbs button').forEach(x => x.classList.toggle('on', x === b)); });
  const need = [o1, o2].filter(Boolean);
  $$('.opts').forEach(box => box.onclick = e => {
    const b = e.target.closest('.opt'); if (!b) return;
    sel[box.dataset.k] = b.dataset.v; $$('.opt', box).forEach(x => x.classList.toggle('on', x === b));
    const ok = need.every(k => sel[k]); const add = $('#add'); add.disabled = !ok;
    const v = ok && p.variants.find(x => x.label === need.map(k => sel[k]).join(' / '));
    if (v && v.soldOut) { add.disabled = true; add.textContent = 'Sold out'; return; }
    add.textContent = ok ? 'Add to cart' : 'Select ' + (need.find(k => !sel[k]) || '').toLowerCase();
  });
  $('#add').onclick = () => addToCart(p, need.map(k => sel[k]).join(' / '));
  if (p.variants.length && p.variants.every(v => v.soldOut)) { $('#add').disabled = true; $('#add').textContent = 'Sold out'; $$('.opt').forEach(o => (o.disabled = true)); }
  pager(p);
  $$('.acc button').forEach(b => b.onclick = () => b.parentElement.classList.toggle('open'));
}

async function success() {
  const id = new URLSearchParams(location.search).get('session_id');
  const box = $('#doc');
  let d = null;
  try { const r = await fetch('/api/session?id=' + encodeURIComponent(id || '')); if (r.ok) d = await r.json(); } catch {}
  if (d && d.paid) {
    store.set([]); renderCart();
    box.innerHTML = `<h1>Thank you ✚</h1><p>Your order is confirmed. A receipt is on its way to your email.</p>
      <hr class="dash">${d.items.map(i => `<p>${esc(i.name)} × ${i.qty} — ${money(i.amount)}</p>`).join('')}
      <hr class="dash"><p>Shipping ${money(d.shipping)} · Tax ${money(d.tax)}<br><b>Total ${money(d.total)}</b></p>
      <a class="btn" href="index.html">Keep shopping</a>`;
  } else {
    box.innerHTML = `<h1>Order not confirmed</h1><p>We couldn't confirm a payment for this order. Your cart is still saved — nothing has been cleared.</p><a class="btn" href="index.html">Back to shop</a>`;
  }
}

/* previous / next product: visible buttons, arrow keys, and a horizontal swipe on touch screens */
function pager(p) {
  const i = PRODUCTS.findIndex(x => x.slug === p.slug), n = PRODUCTS.length;
  if (n < 2 || i < 0) return;
  const href = k => `product.html?p=${PRODUCTS[(i + k + n) % n].slug}`;
  $('#pager').innerHTML = `<a href="${href(-1)}" aria-label="Previous product">‹</a><span>${i + 1} / ${n}</span><a href="${href(1)}" aria-label="Next product">›</a>`;
  addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || $('#drawer').classList.contains('on')) return;
    go(href(e.key === 'ArrowRight' ? 1 : -1));
  });
  let t = null;
  document.addEventListener('touchstart', e => {
    const x = e.touches[0].clientX;
    // ignore: multi-touch, the scrolling thumbnail strip, the cart/menu, and the screen edges (browser back/forward swipe)
    if (e.touches.length !== 1 || e.target.closest('.thumbs, .drawer, .mobile-menu') || x < 24 || x > innerWidth - 24) { t = null; return; }
    t = { x, y: e.touches[0].clientY };
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (!t) return;
    const dx = e.changedTouches[0].clientX - t.x, dy = e.changedTouches[0].clientY - t.y; t = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) go(href(dx < 0 ? 1 : -1));
  }, { passive: true });
}

async function textPage() {
  const k = new URLSearchParams(location.search).get('p');
  let pg = null;
  try { pg = (await (await fetch('pages.json')).json())[k]; } catch {}
  const title = pg ? pg.title : 'Page not found';
  document.title = title + ' — SWGOD';
  $('#doc').innerHTML = `<h1>${esc(title)}</h1>` + (pg ? pg.html : '<p><a href="index.html"><u>Back to shop</u></a></p>');
}

/* ---------------- curtain transition ---------------- */
function curtain() {
  const c = $('#curtain'), o = $('.outer', c), i = $('.inner', c);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let wiping = false; try { wiping = sessionStorage.getItem('swgod-wipe') === '1'; sessionStorage.removeItem('swgod-wipe'); } catch {}
  if (wiping && !reduce) {
    o.style.transform = 'none'; i.style.transform = 'none'; c.classList.add('cover');
    document.documentElement.classList.remove('wiping');
    const ease = 'cubic-bezier(.65,0,.35,1)';
    i.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], { duration: 550, easing: ease, fill: 'forwards' });
    o.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], { duration: 550, delay: 110, easing: ease, fill: 'forwards' }).onfinish = () => c.classList.remove('cover');
  } else document.documentElement.classList.remove('wiping');
  const wipeTo = href => {
    c.classList.add('cover');
    const ease = 'cubic-bezier(.65,0,.35,1)';
    o.animate([{ transform: 'translateX(-100%)' }, { transform: 'none' }], { duration: 450, easing: ease, fill: 'forwards' });
    i.animate([{ transform: 'translateX(-100%)' }, { transform: 'none' }], { duration: 450, delay: 90, easing: ease, fill: 'forwards' }).onfinish = () => {
      try { sessionStorage.setItem('swgod-wipe', '1'); } catch {}
      location.href = href;
    };
  };
  go = href => (reduce ? (location.href = href) : wipeTo(new URL(href, location.href).href));
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.target || reduce) return;
    const u = new URL(a.href, location.href);
    if (u.origin !== location.origin || (u.pathname === location.pathname && u.search === location.search)) return;
    e.preventDefault(); wipeTo(u.href);
  });
  addEventListener('pageshow', e => { if (e.persisted) { c.classList.remove('cover'); o.getAnimations().concat(i.getAnimations()).forEach(a => a.cancel()); } });
}

/* ---------------- boot ---------------- */
chrome();
curtain();
$('.cart-btn').onclick = openCart;
$('.x').onclick = closeCart;
$('#checkout').onclick = startCheckout;
// coming back from Stripe with the back button restores the page from cache — reset the button
addEventListener('pageshow', e => { if (e.persisted) { const b = $('#checkout'); b.disabled = false; b.textContent = 'Checkout'; } });
$('#scrim').onclick = closeCart;
renderCart();
const page = document.body.dataset.page;
if (page === 'success') success();
else if (page === 'text') textPage();
else loadProducts().then(() => (page === 'home' ? home() : product())).catch(() => { const t = $('#grid') || $('#pdp'); if (t) t.innerHTML = '<div class="doc"><h1>Couldn\'t load</h1><p>Please refresh.</p></div>'; });

/* SWGOD admin — phone-first product manager. All authorization is enforced by the Worker (/api/admin/*). */
const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + Number(n).toFixed(2);
let products = [];

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
  if (opts.json !== undefined) { init.body = JSON.stringify(opts.json); init.headers['Content-Type'] = 'application/json'; }
  if (opts.form) init.body = opts.form;
  const r = await fetch('/api/admin' + path, init);
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login') { if (path !== '/me') showLogin('Please sign in again.'); throw new Error('auth'); }
  if (!r.ok) throw new Error(d.error || 'Something went wrong.');
  return d;
}
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ------------------------------ login ------------------------------ */
function showLogin(msg = '') {
  app.innerHTML = `<div class="wrap center"><div class="top"><img src="img/logo-spinning-cross.gif" alt=""><h1>SWGOD Admin</h1></div>
    <form class="card" id="lf"><label for="em">Email</label><input id="em" type="email" autocomplete="username" required>
    <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
    <div class="err" id="err" role="alert">${esc(msg)}</div><button class="btn primary" style="width:100%">Sign in</button></form></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault(); const b = $('#lf button'); b.disabled = true;
    try { await api('/login', { method: 'POST', json: { email: $('#em').value, password: $('#pw').value } }); await showList(); }
    catch (er) { $('#err').textContent = er.message; b.disabled = false; }
  };
}

/* ------------------------------- list ------------------------------ */
const valuesOf = (p, name) => [...new Set(p.variants.map(v => v.attrs[name]))];
const bodyOf = (p, over = {}) => ({
  title: p.title, price: p.price, description: p.desc, active: p.active,
  options: p.options.map(n => ({ name: n, values: valuesOf(p, n) })),
  soldOut: p.variants.filter(v => v.soldOut).map(v => v.label), ...over
});

async function showList(note = '') {
  products = await api('/products');
  const live = products.filter(p => p.active), gone = products.filter(p => !p.active);
  const st = await api('/stripe').catch(() => null);
  const card = (p, i, arr) => `<div class="card" data-slug="${esc(p.slug)}"><div class="row">
      <img class="thumb" src="${esc(p.images[0] || 'img/logo-spinning-cross.gif')}" alt="">
      <div class="grow"><div class="title">${esc(p.title)}${p.active && p.variants.length && p.variants.every(v => v.soldOut) ? '<span class="pill">sold out</span>' : ''}</div>
      <div class="meta">${money(p.price)} · ${p.variants.length} options · ${p.images.length} photos</div></div></div>
      <div class="actions"><button class="btn small" data-a="edit">Edit</button>
      ${p.active ? `<button class="btn small" data-a="up" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button><button class="btn small" data-a="down" ${i === arr.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
      <a class="btn small" href="product.html?p=${esc(p.slug)}" target="_blank" rel="noopener">View</a><button class="btn small danger" data-a="del">Delete</button>`
        : `<button class="btn small primary" data-a="restore">Restore</button>`}</div></div>`;
  app.innerHTML = `<div class="wrap"><div class="top"><img src="img/logo-spinning-cross.gif" alt=""><h1>Products</h1>
    <button class="btn small" id="pw">Password</button><button class="btn small" id="out">Sign out</button></div>
    <div class="ok" role="status">${esc(note)}</div>
    ${st ? `<div class="meta" style="margin-bottom:8px">Stripe catalog: ${st.linked} of ${st.variants} items linked${st.pending ? ` · <b>${st.pending} syncing</b> <button class="btn small" id="sync">Sync now</button>` : ' · all up to date ✓'}</div>` : ''}
    <div class="actions" style="margin:0 0 14px"><button class="btn primary" id="add">+ Add product</button><a class="btn" href="/" target="_blank" rel="noopener">View store</a></div>
    ${live.map(card).join('') || '<div class="card meta">No products yet. Tap “Add product”.</div>'}
    ${gone.length ? `<details><summary>Deleted / hidden (${gone.length})</summary>${gone.map(card).join('')}</details>` : ''}</div>`;
  $('#add').onclick = () => showEdit(null);
  if ($('#sync')) $('#sync').onclick = async e => { e.target.disabled = true; e.target.textContent = 'Syncing…'; try { const r = await api('/stripe/sync', { method: 'POST' }); showList(r.remaining ? `Synced ${r.synced}; ${r.remaining} still pending — tap Sync now again.` : 'Stripe is up to date.'); } catch (er) { if (er.message !== 'auth') alert(er.message); showList(); } };
  $('#out').onclick = async () => { await api('/logout', { method: 'POST' }).catch(() => {}); showLogin(); };
  $('#pw').onclick = showPassword;
  $$('[data-a]').forEach(b => b.onclick = async () => {
    const slug = b.closest('[data-slug]').dataset.slug, p = products.find(x => x.slug === slug), a = b.dataset.a;
    try {
      if (a === 'edit') return showEdit(p);
      if (a === 'del') { if (!confirm(`Delete “${p.title}”?\n\nIt disappears from the store right away. You can restore it later from “Deleted / hidden”.`)) return; await api('/products/' + slug, { method: 'DELETE' }); return showList(`“${p.title}” deleted.`); }
      if (a === 'restore') { await api('/products/' + slug, { method: 'PUT', json: bodyOf(p, { active: true }) }); return showList(`“${p.title}” is back in the store.`); }
      if (a === 'up' || a === 'down') {
        const order = live.map(x => x.slug), i = order.indexOf(slug), j = a === 'up' ? i - 1 : i + 1;
        [order[i], order[j]] = [order[j], order[i]]; await api('/products/order', { method: 'POST', json: { slugs: order } }); return showList('Order saved.');
      }
    } catch (er) { if (er.message !== 'auth') alert(er.message); }
  });
}

/* ------------------------------ password --------------------------- */
function showPassword() {
  app.innerHTML = `<div class="wrap"><div class="top"><h1>Change password</h1></div><form class="card" id="pf">
    <label for="c">Current password</label><input id="c" type="password" autocomplete="current-password" required>
    <label for="n">New password <span class="hint">(at least 10 characters)</span></label><input id="n" type="password" autocomplete="new-password" minlength="10" required>
    <div class="err" id="err" role="alert"></div><div class="actions"><button class="btn primary">Save password</button><button type="button" class="btn" id="back">Cancel</button></div></form></div>`;
  $('#back').onclick = () => showList();
  $('#pf').onsubmit = async e => {
    e.preventDefault();
    try { await api('/password', { method: 'POST', json: { current: $('#c').value, next: $('#n').value } }); showList('Password changed.'); }
    catch (er) { $('#err').textContent = er.message; }
  };
}

/* ----------------------------- edit / add -------------------------- */
async function toBlobs(file) {
  const bmp = await createImageBitmap(file);
  const draw = (max, type, q) => {
    const sc = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
    c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise(r => c.toBlob(r, type, q));
  };
  let main = null;
  for (const [max, q] of [[1500, .85], [1500, .72], [1200, .7], [1000, .65]]) {
    // Safari can't encode WebP and quietly hands back PNG, so fall back to JPEG there.
    main = await draw(max, 'image/webp', q); if (main.type !== 'image/webp') main = await draw(max, 'image/jpeg', q);
    if (main.size <= 850000) break;
  }
  const jpeg = await draw(800, 'image/jpeg', .85);
  if (main.size > 850000) throw new Error(`“${file.name}” is too large even after shrinking.`);
  return { webp: main, jpeg };
}

function showEdit(p) {
  const isNew = !p;
  const opts = isNew ? [{ name: 'Size', values: ['S', 'M', 'L', 'XL'] }, { name: 'Color', values: [] }]
    : p.options.map(n => ({ name: n, values: valuesOf(p, n) }));
  while (opts.length < 2) opts.push({ name: '', values: [] });
  const sold = new Set(isNew ? [] : p.variants.filter(v => v.soldOut).map(v => v.label));
  let photos = isNew ? [] : p.images.map((url, i) => ({ id: p.imageIds[i], url }));
  app.innerHTML = `<div class="wrap"><div class="top"><h1>${isNew ? 'Add product' : 'Edit product'}</h1></div>
    <form id="ef"><div class="card">
    <label for="t">Name</label><input id="t" type="text" maxlength="120" required value="${esc(p?.title)}" placeholder='"SWGOD" Tee'>
    <label for="pr">Price (USD)</label><input id="pr" type="number" inputmode="decimal" min="0.5" step="0.01" required value="${p ? p.price.toFixed(2) : ''}" placeholder="30.00">
    <label for="d">Description <span class="hint">(shown on the product page)</span></label><textarea id="d" maxlength="4000">${esc(p?.desc)}</textarea>
    <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="act" ${!p || p.active ? 'checked' : ''}> Visible in the store</label></div>
    <div class="card"><strong>Sizes &amp; colors</strong><div class="hint">Type the choices separated by commas. Leave the second row empty if there is only one kind of choice.</div>
    ${opts.map((o, k) => `<div class="two"><div><label>Choice ${k + 1} name</label><input type="text" data-on="${k}" value="${esc(o.name)}" placeholder="${k ? 'Color' : 'Size'}"></div>
      <div><label>Values</label><input type="text" data-ov="${k}" value="${esc(o.values.join(', '))}" placeholder="${k ? 'BLK, WHT' : 'S, M, L, XL'}"></div></div>`).join('')}
    <label>Sold out <span class="hint">(tick anything that is out of stock)</span></label><div class="checks" id="soldbox"></div></div>
    <div class="card"><strong>Photos</strong><div class="hint">The first photo is the main one. Use ◀ ▶ to reorder.</div>
    <div class="photos" id="ph" style="margin:10px 0"></div>
    <input id="files" type="file" accept="image/*" multiple hidden><button type="button" class="btn" id="addph">+ Add photos</button><div class="err" id="perr"></div></div>
    <div class="err" id="err" role="alert"></div>
    <div class="sticky"><button type="button" class="btn" id="cancel">Cancel</button><button class="btn primary" id="save">Save</button></div></form></div>`;

  const readOpts = () => [0, 1].map(k => ({ name: $(`[data-on="${k}"]`).value.trim(), values: $(`[data-ov="${k}"]`).value.split(',').map(s => s.trim()).filter(Boolean) })).filter(o => o.name || o.values.length);
  const combos = () => readOpts().filter(o => o.name && o.values.length).reduce((a, o) => a.flatMap(x => o.values.map(v => [...x, v])), [[]]).map(c => c.join(' / '));
  const drawSold = () => {
    const cs = combos(); $('#soldbox').innerHTML = cs.length > 100 ? '<span class="hint">Too many combinations.</span>' : cs.map(c => `<label><input type="checkbox" data-s="${esc(c)}" ${sold.has(c) ? 'checked' : ''}>${esc(c)}</label>`).join('') || '<span class="hint">Add sizes or colors above first.</span>';
    $$('[data-s]').forEach(x => x.onchange = () => (x.checked ? sold.add(x.dataset.s) : sold.delete(x.dataset.s)));
  };
  $$('[data-on],[data-ov]').forEach(x => x.oninput = drawSold); drawSold();

  const drawPhotos = () => {
    $('#ph').innerHTML = photos.map((ph, i) => `<div class="photo"><img src="${esc(ph.url)}" alt="">${i === 0 ? '<div class="first">MAIN</div>' : ''}
      <div class="acts"><button type="button" data-m="-1" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move left">◀</button><button type="button" data-m="1" data-i="${i}" ${i === photos.length - 1 ? 'disabled' : ''} aria-label="Move right">▶</button><button type="button" data-r="${i}" aria-label="Remove photo">✕</button></div></div>`).join('') || '<div class="meta">No photos yet.</div>';
    $$('[data-m]').forEach(b => b.onclick = () => { const i = +b.dataset.i, j = i + +b.dataset.m;[photos[i], photos[j]] = [photos[j], photos[i]]; drawPhotos(); });
    $$('[data-r]').forEach(b => b.onclick = () => { photos.splice(+b.dataset.r, 1); drawPhotos(); });
  };
  drawPhotos();
  $('#addph').onclick = () => $('#files').click();
  $('#files').onchange = async e => {
    $('#perr').textContent = 'Preparing photos…';
    try {
      for (const f of e.target.files) { if (photos.length >= 12) break; const blobs = await toBlobs(f); photos.push({ blobs, url: URL.createObjectURL(blobs.webp) }); }
      $('#perr').textContent = ''; drawPhotos();
    } catch (er) { $('#perr').textContent = er.message || 'Could not read that photo.'; }
    e.target.value = '';
  };
  $('#cancel').onclick = () => showList();
  $('#ef').onsubmit = async e => {
    e.preventDefault(); const save = $('#save'), err = $('#err'); save.disabled = true; err.textContent = '';
    try {
      const body = { title: $('#t').value, price: $('#pr').value, description: $('#d').value, active: $('#act').checked,
        options: readOpts().filter(o => o.name && o.values.length), soldOut: [...sold].filter(s => combos().includes(s)) };
      let slug = p?.slug;
      if (isNew) slug = (await api('/products', { method: 'POST', json: body })).slug; else await api('/products/' + slug, { method: 'PUT', json: body });
      const ids = [];
      for (const ph of photos) {
        if (ph.id) { ids.push(ph.id); continue; }
        const fd = new FormData(); fd.append('webp', ph.blobs.webp, 'p.webp'); fd.append('jpeg', ph.blobs.jpeg, 'p.jpg');
        ids.push((await api(`/products/${slug}/images`, { method: 'POST', form: fd })).id);
      }
      await api(`/products/${slug}/images`, { method: 'PUT', json: { ids } });
      showList(`“${body.title}” saved.`);
    } catch (er) { if (er.message !== 'auth') { err.textContent = er.message; save.disabled = false; } }
  };
}

/* ------------------------------- boot ------------------------------ */
api('/me').then(() => showList()).catch(() => showLogin());

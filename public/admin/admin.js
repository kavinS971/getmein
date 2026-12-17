// GetMeIn admin panel
(() => {
  const { esc, money, api } = GMI;
  const $ = id => document.getElementById(id);
  const STATUS_LABEL = {
    pending_payment: 'Awaiting payment', paid: 'New', processing: 'Processing',
    shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled',
  };
  const fmtDate = s => new Date(s.replace(' ', 'T') + 'Z').toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const statusBadge = s => `<span class="status s-${esc(s)}">${esc(STATUS_LABEL[s] || s)}</span>`;
  const thumb = p => `<div class="thumb" style="background:${esc(GMI.bg(p))}">${p.images?.[0] ? `<img src="${esc(p.images[0])}" alt="">` : esc(p.emoji || '🎁')}</div>`;
  const rupeeInput = v => (v == null ? '' : v / 100);

  let categories = [];
  let products = [];

  // ---------- Auth ----------
  async function boot() {
    try {
      await api('/api/admin/me');
      showApp();
    } catch {
      $('login-view').classList.remove('hidden');
      $('l-email').focus();
    }
  }

  $('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const err = $('login-error');
    err.classList.add('hidden');
    try {
      await api('/api/admin/login', { method: 'POST', body: { email: $('l-email').value, password: $('l-pass').value } });
      $('login-view').classList.add('hidden');
      showApp();
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });

  $('logout').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  });

  // Any 401 after login → back to login screen
  async function call(url, opts) {
    try { return await api(url, opts); }
    catch (e) { if (e.status === 401) location.reload(); throw e; }
  }

  function showApp() {
    $('app-view').classList.remove('hidden');
    const tab = location.hash.slice(1) || 'dashboard';
    switchTab(['dashboard', 'orders', 'products', 'categories'].includes(tab) ? tab : 'dashboard');
  }

  // ---------- Tabs ----------
  function switchTab(tab) {
    document.querySelectorAll('.sidebar nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('[data-view]').forEach(s => s.classList.toggle('hidden', s.dataset.view !== tab));
    history.replaceState(null, '', '#' + tab);
    window.scrollTo(0, 0);
    ({ dashboard: loadDashboard, orders: loadOrders, products: loadProducts, categories: loadCategories })[tab]();
  }
  document.querySelectorAll('.sidebar nav button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.goto)));
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

  // ---------- Dashboard ----------
  async function loadDashboard() {
    const s = await call('/api/admin/stats');
    $('todo-pill').textContent = s.toFulfil || '';
    const h = new Date().getHours();
    $('greet').textContent = (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + ' · ' +
      new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
    const SI = {
      rupee: '<svg viewBox="0 0 24 24"><path d="M6 4h12M6 9h12M14 20 7 13h3a4.5 4.5 0 0 0 0-9"/></svg>',
      box: '<svg viewBox="0 0 24 24"><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>',
      clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
      bag: '<svg viewBox="0 0 24 24"><path d="M6 7h12l1 14H5L6 7Z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>',
    };
    $('stats').innerHTML = `
      <div class="stat accent"><i class="si">${SI.rupee}</i><span>Total revenue</span><strong>${money(s.revenue)}</strong></div>
      <div class="stat"${s.toFulfil ? ' data-goto-tab="orders"' : ''}><i class="si warn">${SI.box}</i><span>To fulfil</span><strong>${s.toFulfil}</strong></div>
      <div class="stat"><i class="si">${SI.clock}</i><span>Orders today</span><strong>${s.todayOrders}</strong></div>
      <div class="stat"><i class="si">${SI.bag}</i><span>Paid orders · Products</span><strong>${s.paidOrders} · ${s.products}</strong></div>`;
    $('stats').querySelectorAll('[data-goto-tab]').forEach(el => el.addEventListener('click', () => switchTab(el.dataset.gotoTab)));
    $('recent').innerHTML = s.recent.length ? `<table class="table"><tbody>${s.recent.map(o => `
      <tr class="click" data-order="${o.id}">
        <td><strong>${esc(o.order_number)}</strong><br><span class="muted">${esc(o.customer_name)}</span></td>
        <td>${statusBadge(o.status)}</td>
        <td class="num">${money(o.total)}<br><span class="muted">${fmtDate(o.created_at)}</span></td>
      </tr>`).join('')}</tbody></table>` : '<p class="muted">No orders yet. They’ll show up here once customers pay.</p>';
    $('low-stock').innerHTML = s.lowStock.length ? `<table class="table"><tbody>${s.lowStock.map(p => `
      <tr><td>${esc(p.name)}</td><td class="num"><strong style="color:${p.stock ? '#c77a00' : 'var(--danger)'}">${p.stock} left</strong></td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">All products are well stocked 👍</p>';
    $('recent').querySelectorAll('[data-order]').forEach(r => r.addEventListener('click', () => openOrder(r.dataset.order)));
  }

  // ---------- Orders ----------
  let orderStatus = '';
  let searchTimer;
  document.querySelectorAll('#order-tabs button').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('#order-tabs button').forEach(x => x.classList.toggle('active', x === b));
    orderStatus = b.dataset.status;
    loadOrders();
  }));
  $('order-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadOrders, 250); });

  function orderQuery() {
    const q = new URLSearchParams();
    if (orderStatus) q.set('status', orderStatus);
    if ($('order-search').value.trim()) q.set('q', $('order-search').value.trim());
    return q.toString();
  }

  async function loadOrders() {
    $('export').href = '/api/admin/orders.csv?' + orderQuery();
    const orders = await call('/api/admin/orders?' + orderQuery());
    $('orders-table').innerHTML = `
      <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Items</th><th>Status</th><th class="num">Total</th></tr></thead>
      <tbody>${orders.length ? orders.map(o => `
        <tr class="click" data-order="${o.id}">
          <td><strong>${esc(o.order_number)}</strong></td>
          <td>${fmtDate(o.created_at)}</td>
          <td>${esc(o.customer_name)}<br><span class="muted">${esc(o.phone)} · ${esc(o.city)}</span></td>
          <td>${o.item_count || 0}${o.gift_wrap ? ' 🎀' : ''}</td>
          <td>${statusBadge(o.status)}${o.payment_status === 'failed' ? ' <span class="status s-cancelled">Payment failed</span>' : ''}</td>
          <td class="num"><strong>${money(o.total)}</strong></td>
        </tr>`).join('') : '<tr><td colspan="6" class="empty-row">No orders found.</td></tr>'}
      </tbody>`;
    $('orders-table').querySelectorAll('[data-order]').forEach(r => r.addEventListener('click', () => openOrder(r.dataset.order)));
  }

  async function openOrder(id) {
    const o = await call('/api/admin/orders/' + id);
    const address = `${o.customer_name}\n${o.address}\n${o.city}, ${o.state} - ${o.pincode}\nPhone: ${o.phone}`;
    $('order-body').innerHTML = `
      <div class="dlg-head">
        <div><h2>${esc(o.order_number)}</h2><span class="muted">Placed ${fmtDate(o.created_at)} · ${statusBadge(o.status)}</span></div>
        <button type="button" class="x" data-close>✕</button>
      </div>
      <div class="info-grid">
        <div class="box">
          <h4>Customer</h4>
          <p><strong>${esc(o.customer_name)}</strong><br>
          <a href="tel:${esc(o.phone)}">📞 ${esc(o.phone)}</a><br>
          <a href="mailto:${esc(o.email)}">✉️ ${esc(o.email)}</a></p>
        </div>
        <div class="box">
          <h4>Ship to <button class="copy" id="copy-addr">Copy</button></h4>
          <p style="white-space:pre-line">${esc(o.address)}<br>${esc(o.city)}, ${esc(o.state)} - ${esc(o.pincode)}</p>
        </div>
        ${o.notes ? `<div class="box" style="grid-column:1/-1;background:#fff8e1"><h4>Customer notes / personalisation</h4><p style="white-space:pre-line">${esc(o.notes)}</p></div>` : ''}
      </div>
      <table class="table" style="margin-top:16px">
        <thead><tr><th>Item</th><th class="num">Price</th><th class="num">Qty</th><th class="num">Amount</th></tr></thead>
        <tbody>${o.items.map(i => `<tr><td>${esc(i.name)}${i.variant ? ` <span class="status s-processing">${esc(i.variant)}</span>` : ''}</td><td class="num">${money(i.price)}</td><td class="num">${i.qty}</td><td class="num">${money(i.price * i.qty)}</td></tr>`).join('')}
          <tr><td colspan="3">Subtotal</td><td class="num">${money(o.subtotal)}</td></tr>
          <tr><td colspan="3">Shipping${o.gift_wrap && !o.gift_wrap_fee ? ' + gift wrap 🎀' : ''}</td><td class="num">${money(o.shipping)}</td></tr>
          ${o.gift_wrap_fee ? `<tr><td colspan="3"><strong>Gift wrap every item 🎀</strong></td><td class="num">${money(o.gift_wrap_fee)}</td></tr>` : ''}
          <tr><td colspan="3"><strong>Total</strong></td><td class="num"><strong>${money(o.total)}</strong></td></tr>
        </tbody>
      </table>
      <p class="muted" style="font-size:.88rem">Payment: <strong>${esc(o.payment_status)}</strong>${o.razorpay_payment_id ? ` · Razorpay ID: <code>${esc(o.razorpay_payment_id)}</code>` : ''}</p>
      <form id="order-form" class="form-grid" style="margin-top:8px">
        <div class="field"><label>Order status</label>
          <select class="select" name="status">${Object.entries(STATUS_LABEL).map(([v, l]) => `<option value="${v}" ${v === o.status ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label>Courier</label><input class="input" name="courier" value="${esc(o.courier)}" placeholder="e.g. Delhivery, DTDC"></div>
        <div class="field full"><label>Tracking number <span class="muted">(shown to customer)</span></label><input class="input" name="tracking_number" value="${esc(o.tracking_number)}"></div>
        <div class="field full"><label>Internal note <span class="muted">(only admins see this)</span></label><textarea class="input" name="admin_note" rows="2">${esc(o.admin_note)}</textarea></div>
        <div class="full dlg-foot" style="margin-top:4px"><span id="order-saved" class="yes hidden">✓ Saved</span><span style="flex:1"></span>
          <button type="button" class="btn btn-outline btn-sm" data-close>Close</button>
          <button class="btn btn-primary btn-sm">Update order</button></div>
      </form>`;
    const dlg = $('order-dialog');
    dlg.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => dlg.close()));
    $('copy-addr').addEventListener('click', () => {
      navigator.clipboard?.writeText(address);
      $('copy-addr').textContent = 'Copied!';
    });
    $('order-form').addEventListener('submit', async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      if (body.status === 'cancelled' && o.status !== 'cancelled' && o.payment_status === 'paid'
        && !confirm('Cancel this paid order? Remember to issue the refund from your Razorpay dashboard.')) return;
      try {
        await call('/api/admin/orders/' + o.id, { method: 'PATCH', body });
        $('order-saved').classList.remove('hidden');
        loadOrders();
        loadDashboard();
      } catch (ex) { alert(ex.message); }
    });
    dlg.showModal();
  }

  // ---------- Products ----------
  async function loadCategoriesList() {
    categories = await call('/api/admin/categories');
    const opts = categories.map(c => `<option value="${c.id}">${esc(c.emoji)} ${esc(c.name)}</option>`).join('');
    $('p-category').innerHTML = '<option value="">— No category —</option>' + opts;
    const filter = $('product-cat-filter');
    const current = filter.value;
    filter.innerHTML = '<option value="">All categories</option>' + opts;
    filter.value = current;
  }

  async function loadProducts() {
    [products] = await Promise.all([call('/api/admin/products'), loadCategoriesList()]);
    renderProducts();
  }
  $('product-search').addEventListener('input', renderProducts);
  $('product-cat-filter').addEventListener('change', renderProducts);
  $('no-photo-filter').addEventListener('change', renderProducts);

  function renderProducts() {
    const term = $('product-search').value.trim().toLowerCase();
    const cat = Number($('product-cat-filter').value) || 0;
    const noPhoto = $('no-photo-filter').checked;
    const missing = products.filter(p => !p.images.length).length;
    $('no-photo-count').textContent = missing || '';
    const list = products.filter(p => (!term || p.name.toLowerCase().includes(term))
      && (!cat || p.category_id === cat) && (!noPhoto || !p.images.length));
    $('products-table').innerHTML = `
      <thead><tr><th></th><th>Product</th><th>Category</th><th class="num">Price</th><th class="num">Shipping</th><th class="num">Stock</th><th>Bestseller</th><th>Visible</th></tr></thead>
      <tbody>${list.length ? list.map(p => `
        <tr class="click" data-product="${p.id}">
          <td style="width:60px">${thumb(p)}</td>
          <td><strong>${esc(p.name)}</strong>${p.images.length ? ` <span class="muted">· ${p.images.length} 📷</span>` : '<span class="no-photo">No photo</span>'}
            ${p.variants.length ? `<br><span class="muted">${esc(p.variants.join(', '))}</span>` : ''}</td>
          <td>${esc(p.category_name || '—')}</td>
          <td class="num">${money(p.price)}${p.mrp > p.price ? `<br><span class="mrp">${money(p.mrp)}</span>` : ''}</td>
          <td class="num">${p.shipping == null ? '<span class="muted">default</span>' : money(p.shipping)}</td>
          <td class="num"><strong style="color:${p.stock === 0 ? 'var(--danger)' : p.stock <= 5 ? '#c77a00' : 'inherit'}">${p.stock}</strong></td>
          <td>${p.featured ? '<span class="yes">★ Yes</span>' : '<span class="no">—</span>'}</td>
          <td>${p.active ? '<span class="yes">● Live</span>' : '<span class="no">Hidden</span>'}</td>
        </tr>`).join('') : '<tr><td colspan="8" class="empty-row">No products found.</td></tr>'}
      </tbody>`;
    $('products-table').querySelectorAll('[data-product]').forEach(r =>
      r.addEventListener('click', () => openProduct(products.find(p => p.id === Number(r.dataset.product)))));
  }

  // ----- Photo manager: existing photos ({src}) and new uploads ({file, url}) in display order -----
  const MAX_PHOTOS = 8;
  let photos = [];
  function setPhotos(list) {
    photos.forEach(ph => ph.file && URL.revokeObjectURL(ph.url));
    photos = list;
    renderPhotos();
  }
  function renderPhotos() {
    $('photo-grid').innerHTML = photos.map((ph, i) => `
      <div class="photo ${i ? '' : 'cover'}">
        <img src="${esc(ph.file ? ph.url : ph.src)}" alt="">
        ${i === 0 ? '<span class="tag">Cover</span>' : ph.file ? '<span class="tag new">New</span>' : ''}
        <div class="acts">
          <button type="button" data-move="${i}" data-dir="-1" title="Move left" ${i === 0 ? 'disabled' : ''}>◀</button>
          <button type="button" data-remove="${i}" title="Remove photo">✕</button>
          <button type="button" data-move="${i}" data-dir="1" title="Move right" ${i === photos.length - 1 ? 'disabled' : ''}>▶</button>
        </div>
      </div>`).join('');
  }
  $('photo-grid').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.remove) {
      const [gone] = photos.splice(Number(b.dataset.remove), 1);
      if (gone.file) URL.revokeObjectURL(gone.url);
    } else if (b.dataset.move) {
      const i = Number(b.dataset.move), j = i + Number(b.dataset.dir);
      [photos[i], photos[j]] = [photos[j], photos[i]];
    }
    renderPhotos();
  });
  $('p-images').addEventListener('change', e => {
    const files = [...e.target.files];
    e.target.value = '';
    const room = MAX_PHOTOS - photos.length;
    if (files.length > room) alert(`A product can have up to ${MAX_PHOTOS} photos. ${room ? `Only the first ${room} were added.` : ''}`);
    photos.push(...files.slice(0, Math.max(room, 0)).map(file => ({ file, url: URL.createObjectURL(file) })));
    renderPhotos();
  });

  let editingProduct = null;
  $('add-product').addEventListener('click', () => openProduct(null));
  $('product-dialog').addEventListener('close', () => setPhotos([]));

  function openProduct(p) {
    editingProduct = p;
    const f = $('product-form');
    f.reset();
    $('product-error').classList.add('hidden');
    $('product-title').textContent = p ? 'Edit product' : 'Add product';
    $('delete-product').classList.toggle('hidden', !p);
    if (p) {
      f.elements.name.value = p.name;
      f.price.value = p.price / 100;
      f.mrp.value = p.mrp ? p.mrp / 100 : '';
      f.category_id.value = p.category_id || '';
      f.stock.value = p.stock;
      f.shipping.value = rupeeInput(p.shipping);
      f.gift_wrap.value = rupeeInput(p.gift_wrap);
      f.variants.value = p.variants.join(', ');
      f.min_qty.value = p.min_qty || 1;
      f.description.value = p.description;
      f.emoji.value = p.emoji || '';
      f.featured.checked = !!p.featured;
      f.active.checked = !!p.active;
      setPhotos(p.images.map(src => ({ src })));
    } else {
      f.stock.value = 10;
      f.min_qty.value = 1;
      f.active.checked = true;
      setPhotos([]);
    }
    $('product-dialog').showModal();
  }

  $('product-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const fd = new FormData(f);
    fd.set('featured', f.featured.checked);
    fd.set('active', f.active.checked);
    fd.delete('images');
    let n = 0;
    const order = photos.map(ph => {
      if (!ph.file) return ph.src;
      fd.append('images', ph.file);
      return `new:${n++}`;
    });
    fd.set('image_order', JSON.stringify(order));
    const btn = f.querySelector('.dlg-foot .btn-primary');
    btn.disabled = true;
    btn.textContent = n ? 'Uploading photos…' : 'Saving…';
    try {
      await call(editingProduct ? `/api/admin/products/${editingProduct.id}` : '/api/admin/products',
        { method: editingProduct ? 'PUT' : 'POST', body: fd });
      $('product-dialog').close();
      loadProducts();
    } catch (ex) {
      $('product-error').textContent = ex.message;
      $('product-error').classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save product';
    }
  });

  $('delete-product').addEventListener('click', async () => {
    if (!editingProduct || !confirm(`Delete “${editingProduct.name}”? This cannot be undone.\nTip: untick “Visible in store” to hide it instead.`)) return;
    await call('/api/admin/products/' + editingProduct.id, { method: 'DELETE' });
    $('product-dialog').close();
    loadProducts();
  });

  // ---------- Categories ----------
  async function loadCategories() {
    await loadCategoriesList();
    $('categories-table').innerHTML = `
      <thead><tr><th></th><th>Name</th><th>Description</th><th class="num">Products</th><th class="num">Order</th></tr></thead>
      <tbody>${categories.length ? categories.map(c => `
        <tr class="click" data-category="${c.id}">
          <td style="width:60px"><div class="thumb" style="background:${esc(c.color)}">${esc(c.emoji)}</div></td>
          <td><strong>${esc(c.name)}</strong><br><span class="muted">/shop?category=${esc(c.slug)}</span></td>
          <td class="muted">${esc(c.description)}</td>
          <td class="num">${c.product_count}</td>
          <td class="num">${c.sort_order}</td>
        </tr>`).join('') : '<tr><td colspan="5" class="empty-row">No categories yet.</td></tr>'}
      </tbody>`;
    $('categories-table').querySelectorAll('[data-category]').forEach(r =>
      r.addEventListener('click', () => openCategory(categories.find(c => c.id === Number(r.dataset.category)))));
  }

  let editingCategory = null;
  $('add-category').addEventListener('click', () => openCategory(null));

  function openCategory(c) {
    editingCategory = c;
    const f = $('category-form');
    f.reset();
    $('category-error').classList.add('hidden');
    $('category-title').textContent = c ? 'Edit category' : 'Add category';
    $('delete-category').classList.toggle('hidden', !c);
    if (c) {
      f.elements.name.value = c.name;
      f.emoji.value = c.emoji;
      f.color.value = c.color;
      f.description.value = c.description;
      f.sort_order.value = c.sort_order;
    } else {
      f.sort_order.value = categories.length;
    }
    $('category-dialog').showModal();
  }

  $('category-form').addEventListener('submit', async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    try {
      await call(editingCategory ? `/api/admin/categories/${editingCategory.id}` : '/api/admin/categories',
        { method: editingCategory ? 'PUT' : 'POST', body });
      $('category-dialog').close();
      loadCategories();
    } catch (ex) {
      $('category-error').textContent = ex.message;
      $('category-error').classList.remove('hidden');
    }
  });

  $('delete-category').addEventListener('click', async () => {
    if (!editingCategory) return;
    const n = editingCategory.product_count;
    if (!confirm(`Delete “${editingCategory.name}”?${n ? `\n${n} product(s) will become uncategorised (not deleted).` : ''}`)) return;
    await call('/api/admin/categories/' + editingCategory.id, { method: 'DELETE' });
    $('category-dialog').close();
    loadCategories();
  });

  boot();
})();

// ---------- Install as an app ----------
(function installApp() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).catch(() => {});

  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) return;

  const box = document.getElementById('install-box');
  const btn = document.getElementById('install-btn');
  const iosHint = document.getElementById('install-ios');
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (isIOS) {
    btn.classList.add('hidden');
    iosHint.classList.remove('hidden');
    box.classList.remove('hidden');
    return;
  }

  let deferred = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    box.classList.remove('hidden');
  });
  btn.addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    box.classList.add('hidden');
  });
  window.addEventListener('appinstalled', () => box.classList.add('hidden'));
})();

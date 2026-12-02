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
  const thumb = p => `<div class="thumb" style="background:${esc(GMI.bg(p))}">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji || '🎁')}</div>`;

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
    ({ dashboard: loadDashboard, orders: loadOrders, products: loadProducts, categories: loadCategories })[tab]();
  }
  document.querySelectorAll('.sidebar nav button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.goto)));
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

  // ---------- Dashboard ----------
  async function loadDashboard() {
    const s = await call('/api/admin/stats');
    $('todo-pill').textContent = s.toFulfil || '';
    $('stats').innerHTML = `
      <div class="stat accent"><span>Total revenue</span><strong>${money(s.revenue)}</strong></div>
      <div class="stat"><span>Orders to fulfil</span><strong>${s.toFulfil}</strong></div>
      <div class="stat"><span>Orders today</span><strong>${s.todayOrders}</strong></div>
      <div class="stat"><span>Paid orders / products</span><strong>${s.paidOrders} / ${s.products}</strong></div>`;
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
        <tbody>${o.items.map(i => `<tr><td>${esc(i.name)}</td><td class="num">${money(i.price)}</td><td class="num">${i.qty}</td><td class="num">${money(i.price * i.qty)}</td></tr>`).join('')}
          <tr><td colspan="3">Subtotal</td><td class="num">${money(o.subtotal)}</td></tr>
          <tr><td colspan="3">Shipping${o.gift_wrap ? ' + gift wrap 🎀' : ''}</td><td class="num">${money(o.shipping)}</td></tr>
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
    $('p-category').innerHTML = '<option value="">— No category —</option>' +
      categories.map(c => `<option value="${c.id}">${esc(c.emoji)} ${esc(c.name)}</option>`).join('');
  }

  async function loadProducts() {
    [products] = await Promise.all([call('/api/admin/products'), loadCategoriesList()]);
    renderProducts();
  }
  $('product-search').addEventListener('input', renderProducts);

  function renderProducts() {
    const term = $('product-search').value.trim().toLowerCase();
    const list = products.filter(p => !term || p.name.toLowerCase().includes(term));
    $('products-table').innerHTML = `
      <thead><tr><th></th><th>Product</th><th>Category</th><th class="num">Price</th><th class="num">Stock</th><th>Bestseller</th><th>Visible</th></tr></thead>
      <tbody>${list.length ? list.map(p => `
        <tr class="click" data-product="${p.id}">
          <td style="width:60px">${thumb(p)}</td>
          <td><strong>${esc(p.name)}</strong></td>
          <td>${esc(p.category_name || '—')}</td>
          <td class="num">${money(p.price)}${p.mrp > p.price ? `<br><span class="mrp">${money(p.mrp)}</span>` : ''}</td>
          <td class="num"><strong style="color:${p.stock === 0 ? 'var(--danger)' : p.stock <= 5 ? '#c77a00' : 'inherit'}">${p.stock}</strong></td>
          <td>${p.featured ? '<span class="yes">★ Yes</span>' : '<span class="no">—</span>'}</td>
          <td>${p.active ? '<span class="yes">● Live</span>' : '<span class="no">Hidden</span>'}</td>
        </tr>`).join('') : '<tr><td colspan="7" class="empty-row">No products yet. Click “Add product”.</td></tr>'}
      </tbody>`;
    $('products-table').querySelectorAll('[data-product]').forEach(r =>
      r.addEventListener('click', () => openProduct(products.find(p => p.id === Number(r.dataset.product)))));
  }

  let editingProduct = null;
  $('add-product').addEventListener('click', () => openProduct(null));

  function openProduct(p) {
    editingProduct = p;
    const f = $('product-form');
    f.reset();
    $('product-error').classList.add('hidden');
    $('product-title').textContent = p ? 'Edit product' : 'Add product';
    $('delete-product').classList.toggle('hidden', !p);
    $('current-image').innerHTML = '';
    if (p) {
      f.elements.name.value = p.name;
      f.price.value = p.price / 100;
      f.mrp.value = p.mrp ? p.mrp / 100 : '';
      f.category_id.value = p.category_id || '';
      f.stock.value = p.stock;
      f.description.value = p.description;
      f.emoji.value = p.emoji || '';
      f.featured.checked = !!p.featured;
      f.active.checked = !!p.active;
      if (p.image) {
        $('current-image').innerHTML = `<div style="display:flex;gap:12px;align-items:center">${thumb(p)}
          <label class="check"><input type="checkbox" name="remove_image"> Remove current image</label></div>`;
      }
    } else {
      f.stock.value = 10;
      f.active.checked = true;
    }
    $('product-dialog').showModal();
  }

  $('product-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const fd = new FormData(f);
    fd.set('featured', f.featured.checked);
    fd.set('active', f.active.checked);
    fd.set('remove_image', !!f.remove_image?.checked);
    if (!f.image.files.length) fd.delete('image');
    try {
      await call(editingProduct ? `/api/admin/products/${editingProduct.id}` : '/api/admin/products',
        { method: editingProduct ? 'PUT' : 'POST', body: fd });
      $('product-dialog').close();
      loadProducts();
    } catch (ex) {
      $('product-error').textContent = ex.message;
      $('product-error').classList.remove('hidden');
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

// Shared storefront helpers: header/footer, cart (localStorage), formatting, API.
const GMI = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = paise => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const discount = (price, mrp) => (mrp && mrp > price ? Math.round((1 - price / mrp) * 100) : 0);
  const PASTELS = ['#ffe3ec', '#e1f1ff', '#fff0d1', '#e8f5cf', '#f1e4ff', '#ffe6d8', '#daf5ee', '#fff6c2'];
  const bg = p => p.category_color || PASTELS[(p.id || 0) % PASTELS.length];

  async function api(url, opts = {}) {
    const isForm = opts.body instanceof FormData;
    const res = await fetch(url, {
      ...opts,
      headers: !opts.body || isForm ? {} : { 'Content-Type': 'application/json' },
      body: !opts.body || isForm ? opts.body : JSON.stringify(opts.body),
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: res.status });
    return data;
  }

  let configPromise;
  const config = () => (configPromise ||= api('/api/config').catch(() => ({ store: {}, freeShippingAbove: 49900, shippingFee: 4900, giftWrapFee: 3000 })));

  // ---------- Cart ----------
  const KEY = 'gmi_cart_v1';
  const cart = {
    get() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } },
    save(items) { localStorage.setItem(KEY, JSON.stringify(items)); updateCount(); },
    add(p, qty = 1) {
      const items = cart.get();
      const found = items.find(i => i.id === p.id);
      const max = Math.min(p.stock ?? 20, 20);
      if (found) found.qty = Math.min(found.qty + qty, max);
      else items.push({ id: p.id, slug: p.slug, name: p.name, price: p.price, image: p.image, emoji: p.emoji, color: bg(p), qty: Math.min(qty, max) });
      cart.save(items);
    },
    setQty(id, qty) { cart.save(cart.get().map(i => (i.id === id ? { ...i, qty } : i)).filter(i => i.qty > 0)); },
    remove(id) { cart.save(cart.get().filter(i => i.id !== id)); },
    clear() { cart.save([]); },
    count() { return cart.get().reduce((n, i) => n + i.qty, 0); },
  };

  function updateCount(bump) {
    const el = document.getElementById('cart-count');
    if (!el) return;
    const n = cart.count();
    el.textContent = n || '';
    el.dataset.n = n;
    if (bump) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
  }

  let toastTimer;
  function toast(html) {
    let t = document.querySelector('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.innerHTML = html;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  function addToCart(p, qty = 1) {
    if (p.stock <= 0) return toast('Sorry, this item is out of stock');
    cart.add(p, qty);
    updateCount(true);
    toast(`Added to cart 🎉 <a href="/cart">View cart →</a>`);
  }

  // ---------- Rendering ----------
  const media = (p, cls = 'emoji-art') => p.image
    ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy">`
    : `<span class="${cls}" aria-hidden="true">${esc(p.emoji || '🎁')}</span>`;

  function productCard(p) {
    const off = discount(p.price, p.mrp);
    const out = p.stock <= 0;
    return `<article class="card">
      <a class="card-media" href="/product?slug=${encodeURIComponent(p.slug)}" style="background:${esc(bg(p))}">
        ${media(p)}
        ${off ? `<span class="badge lime">${off}% OFF</span>` : ''}
        ${out ? '<span class="badge right">Sold out</span>' : p.stock <= 5 ? `<span class="badge right">Only ${p.stock} left</span>` : ''}
      </a>
      <div class="card-body">
        ${p.category_name ? `<span class="card-cat">${esc(p.category_name)}</span>` : ''}
        <a class="card-title" href="/product?slug=${encodeURIComponent(p.slug)}">${esc(p.name)}</a>
        <div class="price-row">
          <span class="price">${money(p.price)}</span>
          ${off ? `<span class="mrp">${money(p.mrp)}</span>` : ''}
        </div>
        <button class="btn btn-primary btn-sm btn-block" data-add="${p.id}" ${out ? 'disabled' : ''}>${out ? 'Sold out' : 'Add to cart'}</button>
      </div>
    </article>`;
  }

  function renderProducts(el, products) {
    el.innerHTML = products.map(productCard).join('');
    el.querySelectorAll('[data-add]').forEach(btn => {
      btn.addEventListener('click', () => addToCart(products.find(p => p.id === Number(btn.dataset.add))));
    });
  }

  const ICONS = {
    search: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    cart: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 7h12l-1 13H7L6 7Z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>',
    menu: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  };

  function renderChrome() {
    const path = location.pathname.replace(/\.html$/, '');
    const q = new URLSearchParams(location.search).get('q') || '';
    const header = document.getElementById('site-header');
    if (header) {
      header.className = 'site-header';
      header.innerHTML = `
        <div class="topbar" id="topbar">🎁 Gift wrapping available · Secure payments via Razorpay</div>
        <div class="container nav">
          <a class="brand" href="/" aria-label="GetMeIn home"><img src="/images/logo.png" alt="GetMeIn — Gift your memories with us!"></a>
          <form class="search" action="/shop" role="search">
            <input name="q" value="${esc(q)}" placeholder="Search toys & gifts…" aria-label="Search products">
            <button aria-label="Search">${ICONS.search}</button>
          </form>
          <nav class="nav-links" id="nav-links">
            <a href="/" class="${path === '/' || path === '/index' ? 'active' : ''}">Home</a>
            <a href="/shop" class="${path === '/shop' ? 'active' : ''}">Shop</a>
            <a href="/#categories">Categories</a>
            <a href="/track" class="${path === '/track' ? 'active' : ''}">Track order</a>
          </nav>
          <a class="cart-btn" href="/cart" aria-label="Cart">${ICONS.cart}<span class="cart-count" id="cart-count"></span></a>
          <button class="menu-toggle" aria-label="Menu" aria-expanded="false">${ICONS.menu}</button>
        </div>`;
      const toggle = header.querySelector('.menu-toggle');
      toggle.addEventListener('click', () => {
        const open = header.querySelector('#nav-links').classList.toggle('open');
        toggle.setAttribute('aria-expanded', open);
      });
    }

    const footer = document.getElementById('site-footer');
    if (footer) {
      footer.className = 'site-footer';
      footer.innerHTML = `
        <div class="container">
          <div class="footer-grid">
            <div>
              <a href="/" class="footer-logo"><img src="/images/logo.png" alt="GetMeIn"></a>
              <p>Toys and thoughtful gifts that turn everyday moments into memories. Gift your memories with us!</p>
            </div>
            <div><h4>Shop</h4><ul>
              <li><a href="/shop">All products</a></li>
              <li><a href="/shop?sort=newest">New arrivals</a></li>
              <li><a href="/#categories">Categories</a></li>
              <li><a href="/track">Track your order</a></li>
            </ul></div>
            <div><h4>Help</h4><ul>
              <li><a href="/policies#shipping">Shipping policy</a></li>
              <li><a href="/policies#refunds">Returns &amp; refunds</a></li>
              <li><a href="/policies#terms">Terms &amp; conditions</a></li>
              <li><a href="/policies#privacy">Privacy policy</a></li>
            </ul></div>
            <div><h4>Contact us</h4><ul id="footer-contact"><li><a href="/policies#contact">Contact details</a></li></ul></div>
          </div>
          <div class="footer-bottom">
            <span>© ${new Date().getFullYear()} GetMeIn · getmein.shop</span>
            <span class="pay-badges">Secure payments: <span>UPI</span><span>Cards</span><span>NetBanking</span><span>Wallets</span></span>
          </div>
        </div>`;
    }

    updateCount();
    config().then(cfg => {
      const tb = document.getElementById('topbar');
      if (tb && cfg.freeShippingAbove) tb.textContent = `🚚 Free shipping on orders above ${money(cfg.freeShippingAbove)} · 🎁 Gift wrapping available`;
      const fc = document.getElementById('footer-contact');
      if (fc && cfg.store) {
        const s = cfg.store;
        fc.innerHTML = [
          s.email && `<li><a href="mailto:${esc(s.email)}">✉️ ${esc(s.email)}</a></li>`,
          s.phone && `<li><a href="tel:${esc(s.phone)}">📞 ${esc(s.phone)}</a></li>`,
          s.address && `<li>📍 ${esc(s.address)}</li>`,
        ].filter(Boolean).join('');
      }
    });
  }

  window.addEventListener('storage', e => e.key === KEY && updateCount());
  document.addEventListener('DOMContentLoaded', renderChrome);

  return { esc, money, discount, bg, api, config, cart, toast, addToCart, media, productCard, renderProducts, updateCount };
})();

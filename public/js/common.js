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
  const config = () => (configPromise ||= api('/api/config').catch(() => ({ store: {}, freeShippingAbove: 0, shippingFee: 4900, giftWrapFee: 1000 })));

  // ---------- Cart ----------
  const KEY = 'gmi_cart_v1';
  const MAX_QTY = 50; // same as the server's per-line limit
  // Each cart line is one product + one option (colour/size), identified by `key`.
  const lineKey = (id, variant) => `${id}|${variant || ''}`;
  const cart = {
    get() {
      try { return (JSON.parse(localStorage.getItem(KEY)) || []).map(i => ({ ...i, variant: i.variant || '', key: lineKey(i.id, i.variant) })); }
      catch { return []; }
    },
    save(items) { localStorage.setItem(KEY, JSON.stringify(items)); updateCount(); },
    add(p, qty = 1, variant = '') {
      const items = cart.get();
      const key = lineKey(p.id, variant);
      const found = items.find(i => i.key === key);
      const inCart = items.filter(i => i.id === p.id && i.key !== key).reduce((n, i) => n + i.qty, 0);
      const max = Math.max(0, Math.min((p.stock ?? MAX_QTY) - inCart, MAX_QTY));
      const min = p.min_qty || 1;
      if (found) found.qty = Math.min(found.qty + qty, max);
      else if (max >= min) items.push({ id: p.id, key, variant, slug: p.slug, name: p.name, price: p.price, image: p.image, emoji: p.emoji, color: bg(p), min_qty: min, qty: Math.min(Math.max(qty, min), max) });
      cart.save(items);
    },
    setQty(key, qty) { cart.save(cart.get().map(i => (i.key === key ? { ...i, qty } : i)).filter(i => i.qty > 0)); },
    remove(key) { cart.save(cart.get().filter(i => i.key !== key)); },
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

  function addToCart(p, qty = p.min_qty || 1, variant = '') {
    if (p.stock <= 0 || p.stock < (p.min_qty || 1)) return toast('Sorry, this item is out of stock');
    cart.add(p, qty, variant);
    updateCount(true);
    toast(`Added to cart <a href="/cart">View cart</a>`);
  }

  // ---------- Rendering ----------
  const media = (p, cls = 'emoji-art') => p.image
    ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy">`
    : `<span class="${cls}" aria-hidden="true">${esc(p.emoji || '🎁')}</span>`;

  function productCard(p) {
    const off = discount(p.price, p.mrp);
    const out = p.stock <= 0;
    const url = `/product?slug=${encodeURIComponent(p.slug)}`;
    const alt = p.images?.[1];
    return `<article class="card">
      <a class="card-media" href="${url}">
        ${media(p)}
        ${alt ? `<img class="alt" src="${esc(alt)}" alt="" loading="lazy">` : ''}
        ${off ? `<span class="badge lime">${off}% off</span>` : ''}
        ${out ? '<span class="badge right">Sold out</span>' : p.stock <= 5 ? `<span class="badge right">Only ${p.stock} left</span>` : ''}
      </a>
      ${out ? '' : `<div class="quick-add">${p.variants?.length
        ? `<a class="btn" href="${url}">Choose option</a>`
        : `<button class="btn" data-add="${p.id}" aria-label="Add ${esc(p.name)} to cart">Add to cart</button>`}</div>`}
      <div class="card-body">
        ${p.category_name ? `<span class="card-cat">${esc(p.category_name)}</span>` : ''}
        <a class="card-title" href="${url}">${esc(p.name)}</a>
        <div class="price-row">
          <span class="price">${money(p.price)}</span>
          ${off ? `<span class="mrp">${money(p.mrp)}</span>` : ''}
        </div>
      </div>
    </article>`;
  }

  function renderProducts(el, products) {
    el.innerHTML = products.map(productCard).join('');
    el.querySelectorAll('[data-add]').forEach(btn => {
      btn.addEventListener('click', () => addToCart(products.find(p => p.id === Number(btn.dataset.add))));
    });
  }

  // Line icons (24px, stroke = currentColor)
  const svg = (d, size = 22) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
    cart: svg('<path d="M5 8h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'),
    menu: svg('<path d="M4 7h16M4 12h16M4 17h10"/>', 26),
    truck: svg('<path d="M3 6h11v10H3zM14 9h4l3 3v4h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>'),
    gift: svg('<path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13"/><path d="M12 7S10.5 3 8 3.5 7.5 7 12 7Zm0 0s1.5-4 4-3.5S16.5 7 12 7Z"/>'),
    lock: svg('<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),
    heart: svg('<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10Z"/>'),
    chat: svg('<path d="M4 5h16v11H9l-5 4z"/><path d="M8 10h8M8 13h5"/>'),
    pen: svg('<path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z"/><path d="M14 6l3 3"/>'),
    sparkle: svg('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>'),
  };

  function renderChrome() {
    const path = location.pathname.replace(/\.html$/, '');
    const q = new URLSearchParams(location.search).get('q') || '';
    const header = document.getElementById('site-header');
    if (header) {
      header.className = 'site-header';
      header.innerHTML = `
        <div class="topbar" id="topbar">Gift wrapping available &nbsp;·&nbsp; Secure payments via Razorpay</div>
        <div class="container nav">
          <button class="icon-btn menu-toggle" aria-label="Menu" aria-expanded="false">${ICONS.menu}</button>
          <nav class="nav-links" id="nav-links">
            <a href="/shop" class="${path === '/shop' ? 'active' : ''}">Shop all</a>
            <a href="/shop?category=gift-hampers">Hampers</a>
            <a href="/#categories">Collections</a>
            <a href="/track" class="${path === '/track' ? 'active' : ''}">Track order</a>
          </nav>
          <a class="brand" href="/" aria-label="GetMeIn home"><img src="/images/logo.png" alt="GetMeIn — Gift your memories with us!"></a>
          <div class="nav-actions">
            <button class="icon-btn" id="search-toggle" aria-label="Search" aria-expanded="${q ? 'true' : 'false'}">${ICONS.search}</button>
            <a class="cart-btn" href="/cart" aria-label="Cart">${ICONS.cart}<span class="cart-count" id="cart-count"></span></a>
          </div>
        </div>
        <div class="search-panel ${q ? 'open' : ''}" id="search-panel">
          <div class="container">
            <form class="search" action="/shop" role="search">
              <input name="q" value="${esc(q)}" placeholder="Search for teddies, lamps, hampers…" aria-label="Search products">
              <button aria-label="Search">${ICONS.search}</button>
            </form>
          </div>
        </div>`;
      const toggle = header.querySelector('.menu-toggle');
      toggle.addEventListener('click', () => {
        const open = header.querySelector('#nav-links').classList.toggle('open');
        toggle.setAttribute('aria-expanded', open);
      });
      const st = header.querySelector('#search-toggle');
      st.addEventListener('click', () => {
        const open = header.querySelector('#search-panel').classList.toggle('open');
        st.setAttribute('aria-expanded', open);
        if (open) header.querySelector('.search input').focus();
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
              <p class="footer-tag">Gift your memories with us.</p>
              <p style="max-width:320px;margin:0">Handpicked toys, glowing lamps, keychains and hampers — wrapped with care and delivered across India.</p>
            </div>
            <div><h4>Shop</h4><ul>
              <li><a href="/shop">All products</a></li>
              <li><a href="/shop?category=gift-hampers">Gift hampers</a></li>
              <li><a href="/shop?sort=newest">New arrivals</a></li>
              <li><a href="/#categories">Collections</a></li>
            </ul></div>
            <div><h4>Help</h4><ul>
              <li><a href="/track">Track your order</a></li>
              <li><a href="/policies#shipping">Shipping policy</a></li>
              <li><a href="/policies#refunds">Returns &amp; refunds</a></li>
              <li><a href="/policies#terms">Terms &amp; conditions</a></li>
              <li><a href="/policies#privacy">Privacy policy</a></li>
            </ul></div>
            <div><h4>Contact</h4><ul id="footer-contact"><li><a href="/policies#contact">Contact details</a></li></ul></div>
          </div>
          <div class="footer-bottom">
            <span>© ${new Date().getFullYear()} GetMeIn · getmein.shop</span>
            <span class="pay-badges">Secure payments <span>UPI</span><span>Cards</span><span>NetBanking</span><span>Wallets</span></span>
          </div>
        </div>`;
    }

    updateCount();
    config().then(cfg => {
      const tb = document.getElementById('topbar');
      if (tb && cfg.freeShippingAbove > 0) tb.innerHTML = `Free shipping on orders above ${money(cfg.freeShippingAbove)} &nbsp;·&nbsp; Gift wrapping available`;
      const fc = document.getElementById('footer-contact');
      if (fc && cfg.store) {
        const s = cfg.store;
        const items = [
          s.email && `<li><a href="mailto:${esc(s.email)}">${esc(s.email)}</a></li>`,
          s.phone && `<li><a href="tel:${esc(s.phone)}">${esc(s.phone)}</a></li>`,
          s.address && `<li>${esc(s.address)}</li>`,
        ].filter(Boolean);
        if (items.length) fc.innerHTML = items.join('');
      }
    });
  }

  // Fade elements with .reveal in as they scroll into view
  function reveal(root = document) {
    const els = root.querySelectorAll('.reveal:not(.in)');
    if (!('IntersectionObserver' in window)) return els.forEach(e => e.classList.add('in'));
    const io = new IntersectionObserver(entries => entries.forEach(en => {
      if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
    }), { rootMargin: '0px 0px -8% 0px' });
    els.forEach(e => io.observe(e));
  }

  window.addEventListener('storage', e => e.key === KEY && updateCount());
  document.addEventListener('DOMContentLoaded', () => { renderChrome(); reveal(); });

  return { esc, money, discount, bg, api, config, cart, toast, addToCart, media, productCard, renderProducts, updateCount, ICONS, reveal, MAX_QTY };
})();

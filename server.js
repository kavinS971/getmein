require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const Razorpay = require('razorpay');
const { db, tx, slugify } = require('./db');

// ---------------- Config ----------------
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const RZP_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RZP_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const RZP_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@getmein.shop').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const rupees = (v, d) => Math.round(Number(v ?? d) * 100);
const FREE_SHIPPING_ABOVE = rupees(process.env.FREE_SHIPPING_ABOVE, 2499);
const MAX_QTY = 50; // per cart line
const SHIPPING_FEE = rupees(process.env.SHIPPING_FEE, 49);
const GIFT_WRAP_FEE = rupees(process.env.GIFT_WRAP_FEE, 30);
const STORE = {
  name: process.env.STORE_NAME || 'GetMeIn',
  email: process.env.STORE_EMAIL || 'support@getmein.shop',
  phone: process.env.STORE_PHONE || '',
  address: process.env.STORE_ADDRESS || '',
};

const razorpay = RZP_KEY_ID && RZP_KEY_SECRET
  ? new Razorpay({ key_id: RZP_KEY_ID, key_secret: RZP_KEY_SECRET })
  : null;

if (!razorpay) console.warn('⚠  Razorpay keys missing — set RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET in .env to accept payments.');
if (!ADMIN_PASSWORD) console.warn('⚠  ADMIN_PASSWORD not set — admin login is disabled.');
if (!process.env.SESSION_SECRET) console.warn('⚠  SESSION_SECRET not set — admin sessions will reset on every restart.');

const app = express();
app.disable('x-powered-by');
if (IS_PROD) app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// ---------------- Helpers ----------------
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

// One parcel per order: charge the highest shipping cost among the items in the cart.
// Free above FREE_SHIPPING_ABOVE (set it to 0 in .env to always charge shipping).
function calcShipping(lines, subtotal) {
  if (FREE_SHIPPING_ABOVE > 0 && subtotal >= FREE_SHIPPING_ABOVE) return 0;
  return lines.reduce((max, l) => Math.max(max, l.shipping), 0);
}

const parseList = s => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

// Shape a product row for the storefront: decode JSON columns and apply store defaults.
function shapeProduct(p) {
  if (!p) return p;
  const images = parseList(p.images);
  return {
    ...p,
    images,
    image: images[0] || null,
    variants: parseList(p.variants),
    shipping: p.shipping ?? SHIPPING_FEE,
    gift_wrap: p.gift_wrap ?? GIFT_WRAP_FEE,
    min_qty: Math.max(1, p.min_qty || 1),
    drive_ids: undefined,
  };
}

function newOrderNumber() {
  const d = new Date();
  const ymd = d.toISOString().slice(2, 10).replace(/-/g, '');
  return `GMI${ymd}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function uniqueSlug(table, base, excludeId = 0) {
  let slug = slugify(base);
  let i = 2;
  while (db.prepare(`SELECT id FROM ${table} WHERE slug = ? AND id != ?`).get(slug, excludeId)) {
    slug = `${slugify(base)}-${i++}`;
  }
  return slug;
}

function orderWithItems(order) {
  if (!order) return null;
  order.items = db.prepare('SELECT product_id, name, variant, price, qty FROM order_items WHERE order_id = ?').all(order.id);
  return order;
}

function markPaid(orderId, paymentId) {
  return tx(() => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order || order.payment_status === 'paid') return order;
    db.prepare(`UPDATE orders SET payment_status = 'paid',
                status = CASE WHEN status = 'pending_payment' THEN 'paid' ELSE status END,
                razorpay_payment_id = ?, updated_at = datetime('now') WHERE id = ?`).run(paymentId, orderId);
    const items = db.prepare('SELECT product_id, qty FROM order_items WHERE order_id = ?').all(orderId);
    const dec = db.prepare('UPDATE products SET stock = MAX(stock - ?, 0) WHERE id = ?');
    for (const it of items) if (it.product_id) dec.run(it.qty, it.product_id);
    return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  });
}

// Ask Razorpay whether an order was really paid. This catches payments whose browser
// confirmation never reached us (UPI app switch, lost connection, closed tab).
async function syncPayment(order) {
  if (!razorpay || !order?.razorpay_order_id || order.payment_status === 'paid') return order;
  const { items = [] } = await razorpay.orders.fetchPayments(order.razorpay_order_id);
  const payment = items.find(p => p.status === 'captured' && p.currency === 'INR'
    && Number(p.amount) >= order.total && !Number(p.amount_refunded));
  if (!payment) return order;
  console.log(`Payment ${payment.id} confirmed with Razorpay for order ${order.order_number}`);
  return markPaid(order.id, payment.id);
}

let syncing = false;
async function syncUnpaidOrders(days) {
  if (!razorpay || syncing) return;
  syncing = true;
  try {
    const orders = db.prepare(`SELECT * FROM orders WHERE payment_status != 'paid' AND razorpay_order_id IS NOT NULL
      AND created_at > datetime('now', ?) ORDER BY id DESC`).all(`-${days} days`);
    for (const order of orders) {
      try { await syncPayment(order); }
      catch (err) { console.error(`Payment check failed for ${order.order_number}:`, err?.error || err); }
    }
  } finally { syncing = false; }
}

const receipt = o => ({
  orderNumber: o.order_number, total: o.total, subtotal: o.subtotal, shipping: o.shipping,
  giftWrap: o.gift_wrap_fee, name: o.customer_name, email: o.email, items: o.items,
});

// ---------------- Razorpay webhook (needs raw body, so it comes before express.json) ----------------
app.post('/api/razorpay/webhook', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  if (!RZP_WEBHOOK_SECRET) return res.status(503).json({ error: 'Webhook secret not configured' });
  const signature = req.get('x-razorpay-signature') || '';
  if (!safeEqual(signature, hmac(RZP_WEBHOOK_SECRET, req.body))) return res.status(400).json({ error: 'Bad signature' });

  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).end(); }

  const payment = event.payload?.payment?.entity;
  const rzpOrderId = payment?.order_id || event.payload?.order?.entity?.id;
  const order = rzpOrderId && db.prepare('SELECT * FROM orders WHERE razorpay_order_id = ?').get(rzpOrderId);
  if (order) {
    if ((event.event === 'payment.captured' || event.event === 'order.paid') && payment && payment.amount >= order.total) {
      markPaid(order.id, payment.id);
    } else if (event.event === 'payment.failed' && order.payment_status !== 'paid') {
      db.prepare(`UPDATE orders SET payment_status = 'failed', updated_at = datetime('now') WHERE id = ?`).run(order.id);
    }
  }
  res.json({ ok: true });
});

app.use(express.json({ limit: '100kb' }));

// ---------------- Public API ----------------
app.get('/api/config', (req, res) => {
  res.json({
    store: STORE,
    freeShippingAbove: FREE_SHIPPING_ABOVE,
    shippingFee: SHIPPING_FEE,
    giftWrapFee: GIFT_WRAP_FEE,
    paymentsEnabled: !!razorpay,
    maxQty: MAX_QTY,
  });
});

app.get('/api/categories', (req, res) => {
  res.json(db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.active = 1) AS product_count,
      (SELECT json_extract(p.images, '$[0]') FROM products p WHERE p.category_id = c.id AND p.active = 1 AND p.images != '[]'
        ORDER BY p.featured DESC, p.id LIMIT 1) AS cover
    FROM categories c ORDER BY c.sort_order, c.name`).all());
});

const SORTS = {
  newest: 'p.id DESC',
  price_asc: 'p.price ASC',
  price_desc: 'p.price DESC',
  popular: 'p.featured DESC, p.id DESC',
};

app.get('/api/products', (req, res) => {
  const where = ['p.active = 1'];
  const params = [];
  const { category, q, featured, ids, sort } = req.query;
  if (category) { where.push('c.slug = ?'); params.push(String(category)); }
  if (q) { where.push('(p.name LIKE ? OR p.description LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  if (featured === '1') where.push('p.featured = 1');
  if (ids) {
    const list = String(ids).split(',').map(Number).filter(Number.isInteger).slice(0, 100);
    if (!list.length) return res.json([]);
    where.push(`p.id IN (${list.map(() => '?').join(',')})`);
    params.push(...list);
  }
  const limit = Math.min(Number(req.query.limit) || 60, 200);
  const rows = db.prepare(`
    SELECT p.id, p.name, p.slug, p.description, p.price, p.mrp, p.images, p.emoji, p.stock, p.featured,
           p.variants, p.shipping, p.gift_wrap, p.min_qty,
           c.name AS category_name, c.slug AS category_slug, c.color AS category_color
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE ${where.join(' AND ')} ORDER BY ${SORTS[sort] || SORTS.popular} LIMIT ?`).all(...params, limit);
  res.json(rows.map(shapeProduct));
});

app.get('/api/products/:slug', (req, res) => {
  const p = db.prepare(`
    SELECT p.*, c.name AS category_name, c.slug AS category_slug, c.color AS category_color
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.slug = ? AND p.active = 1`).get(req.params.slug);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  res.json(shapeProduct(p));
});

// Create order + Razorpay order
app.post('/api/checkout', async (req, res) => {
  if (!razorpay) return res.status(503).json({ error: 'Online payments are not configured yet. Please try again later.' });
  const { customer = {}, items = [], giftWrap = false } = req.body || {};

  const c = {
    name: String(customer.name || '').trim().slice(0, 100),
    email: String(customer.email || '').trim().toLowerCase().slice(0, 120),
    phone: String(customer.phone || '').replace(/\D/g, '').slice(-10),
    address: String(customer.address || '').trim().slice(0, 400),
    city: String(customer.city || '').trim().slice(0, 80),
    state: String(customer.state || '').trim().slice(0, 80),
    pincode: String(customer.pincode || '').trim(),
    notes: String(customer.notes || '').trim().slice(0, 1000),
  };
  if (c.name.length < 2) return res.status(400).json({ error: 'Please enter your full name.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) return res.status(400).json({ error: 'Please enter a valid email.' });
  if (!/^[6-9]\d{9}$/.test(c.phone)) return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
  if (c.address.length < 5 || !c.city || !c.state) return res.status(400).json({ error: 'Please enter your complete address.' });
  if (!/^\d{6}$/.test(c.pincode)) return res.status(400).json({ error: 'Please enter a valid 6-digit pincode.' });

  if (!Array.isArray(items) || !items.length || items.length > 50) return res.status(400).json({ error: 'Your cart is empty.' });

  // Re-price everything on the server — never trust client prices.
  const lines = [];
  const perProduct = new Map(); // product id -> total qty across colour options
  const getProduct = db.prepare('SELECT id, name, price, stock, variants, shipping, gift_wrap, min_qty FROM products WHERE id = ? AND active = 1');
  for (const it of items) {
    const qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return res.status(400).json({ error: 'Invalid quantity.' });
    const p = shapeProduct(getProduct.get(Number(it.id)));
    if (!p) return res.status(400).json({ error: 'An item in your cart is no longer available.' });
    const variant = String(it.variant || '').trim();
    if (p.variants.length && !p.variants.includes(variant)) return res.status(400).json({ error: `Please choose an option for “${p.name}”.` });
    if (!p.variants.length && variant) return res.status(400).json({ error: `“${p.name}” has no options to choose.` });
    const totalQty = (perProduct.get(p.id) || 0) + qty;
    if (p.stock < totalQty) return res.status(400).json({ error: `Only ${p.stock} left of “${p.name}”.` });
    perProduct.set(p.id, totalQty);
    lines.push({ ...p, variant, qty });
  }
  for (const l of lines) {
    if (perProduct.get(l.id) < l.min_qty) return res.status(400).json({ error: `Minimum order for “${l.name}” is ${l.min_qty}.` });
  }
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const shipping = calcShipping(lines, subtotal);
  const wrap = giftWrap ? lines.reduce((s, l) => s + l.gift_wrap * l.qty, 0) : 0;
  const total = subtotal + shipping + wrap;

  const orderNumber = newOrderNumber();
  const orderId = tx(() => {
    const id = db.prepare(`INSERT INTO orders (order_number, customer_name, email, phone, address, city, state, pincode, notes,
        gift_wrap, gift_wrap_fee, subtotal, shipping, total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(orderNumber, c.name, c.email, c.phone, c.address, c.city, c.state, c.pincode, c.notes,
        giftWrap ? 1 : 0, wrap, subtotal, shipping, total).lastInsertRowid;
    const ins = db.prepare('INSERT INTO order_items (order_id, product_id, name, variant, price, qty) VALUES (?, ?, ?, ?, ?, ?)');
    for (const l of lines) ins.run(id, l.id, l.name, l.variant, l.price, l.qty);
    return id;
  });

  try {
    const rzpOrder = await razorpay.orders.create({
      amount: total,
      currency: 'INR',
      receipt: orderNumber,
      notes: { order_number: orderNumber },
    });
    db.prepare('UPDATE orders SET razorpay_order_id = ? WHERE id = ?').run(rzpOrder.id, orderId);
    res.json({
      key: RZP_KEY_ID,
      amount: total,
      currency: 'INR',
      razorpayOrderId: rzpOrder.id,
      orderNumber,
      customer: { name: c.name, email: c.email, phone: c.phone },
    });
  } catch (err) {
    console.error('Razorpay order creation failed:', err?.error || err);
    db.prepare(`UPDATE orders SET payment_status = 'failed', status = 'cancelled' WHERE id = ?`).run(orderId);
    res.status(502).json({ error: 'Could not start payment. Please try again.' });
  }
});

// Verify payment signature from Razorpay Checkout
app.post('/api/checkout/verify', (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) return res.status(400).json({ error: 'Missing payment details.' });
  const expected = hmac(RZP_KEY_SECRET, `${razorpay_order_id}|${razorpay_payment_id}`);
  if (!safeEqual(expected, razorpay_signature)) {
    console.error(`Payment signature mismatch for ${String(razorpay_order_id).slice(0, 40)}`);
    return res.status(400).json({ error: 'Payment verification failed.' });
  }

  const order = db.prepare('SELECT id FROM orders WHERE razorpay_order_id = ?').get(String(razorpay_order_id));
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const paid = orderWithItems(markPaid(order.id, String(razorpay_payment_id)));
  res.json(receipt(paid));
});

// Fallback when the browser could not verify: check the order's payment with Razorpay.
app.post('/api/checkout/confirm', async (req, res) => {
  const { orderNumber, razorpayOrderId } = req.body || {};
  const order = db.prepare('SELECT * FROM orders WHERE order_number = ? AND razorpay_order_id = ?')
    .get(String(orderNumber || ''), String(razorpayOrderId || ''));
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  try {
    const current = await syncPayment(order);
    if (current.payment_status !== 'paid') return res.json({ paid: false });
    res.json({ paid: true, ...receipt(orderWithItems(current)) });
  } catch (err) {
    console.error(`Payment check failed for ${order.order_number}:`, err?.error || err);
    res.status(502).json({ error: 'Could not check the payment yet.' });
  }
});

// Customer order tracking (order number + phone)
app.get('/api/orders/track', (req, res) => {
  const number = String(req.query.number || '').trim().toUpperCase();
  const phone = String(req.query.phone || '').replace(/\D/g, '').slice(-10);
  const order = db.prepare(`SELECT id, order_number, customer_name, status, payment_status, subtotal, shipping, gift_wrap_fee, total,
      tracking_number, courier, city, created_at, updated_at FROM orders WHERE order_number = ? AND phone = ?`).get(number, phone);
  if (!order) return res.status(404).json({ error: 'No order found with those details.' });
  const result = orderWithItems(order);
  delete result.id;
  res.json(result);
});

// ---------------- Admin auth ----------------
const COOKIE = 'gmi_admin';
const SESSION_HOURS = 12;

function signSession() {
  const payload = Buffer.from(JSON.stringify({ sub: ADMIN_EMAIL, exp: Date.now() + SESSION_HOURS * 3600e3 })).toString('base64url');
  return `${payload}.${hmac(SESSION_SECRET, payload)}`;
}
function readSession(req) {
  const raw = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [payload, sig] = decodeURIComponent(raw.slice(COOKIE.length + 1)).split('.');
  if (!payload || !sig || !safeEqual(sig, hmac(SESSION_SECRET, payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch { return null; }
}
function requireAdmin(req, res, next) {
  if (!readSession(req)) return res.status(401).json({ error: 'Please log in.' });
  next();
}

const loginAttempts = new Map(); // ip -> { count, until }
app.post('/api/admin/login', (req, res) => {
  const ip = req.get('cf-connecting-ip') || req.ip; // real visitor IP behind Cloudflare
  const rec = loginAttempts.get(ip) || { count: 0, until: 0 };
  if (rec.until > Date.now()) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Admin password is not configured on the server.' });

  const { email = '', password = '' } = req.body || {};
  const sha = s => crypto.createHash('sha256').update(String(s)).digest();
  const ok = String(email).trim().toLowerCase() === ADMIN_EMAIL && crypto.timingSafeEqual(sha(password), sha(ADMIN_PASSWORD));
  if (!ok) {
    rec.count += 1;
    if (rec.count >= 5) { rec.until = Date.now() + 10 * 60e3; rec.count = 0; }
    loginAttempts.set(ip, rec);
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  loginAttempts.delete(ip);
  res.cookie(COOKIE, signSession(), {
    httpOnly: true, sameSite: 'strict', secure: IS_PROD, maxAge: SESSION_HOURS * 3600e3, path: '/',
  });
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ email: ADMIN_EMAIL }));

// ---------------- Admin: dashboard ----------------
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const one = sql => db.prepare(sql).get();
  res.json({
    revenue: one(`SELECT COALESCE(SUM(total),0) AS v FROM orders WHERE payment_status='paid' AND status!='cancelled'`).v,
    paidOrders: one(`SELECT COUNT(*) AS v FROM orders WHERE payment_status='paid'`).v,
    toFulfil: one(`SELECT COUNT(*) AS v FROM orders WHERE status IN ('paid','processing')`).v,
    todayOrders: one(`SELECT COUNT(*) AS v FROM orders WHERE payment_status='paid' AND date(created_at,'+330 minutes') = date('now','+330 minutes')`).v,
    products: one(`SELECT COUNT(*) AS v FROM products WHERE active=1`).v,
    lowStock: db.prepare(`SELECT id, name, stock FROM products WHERE active=1 AND stock <= 5 ORDER BY stock LIMIT 10`).all(),
    recent: db.prepare(`SELECT id, order_number, customer_name, total, status, payment_status, created_at
                        FROM orders WHERE payment_status='paid' ORDER BY id DESC LIMIT 8`).all(),
  });
});

// ---------------- Admin: orders ----------------
const ORDER_STATUSES = ['pending_payment', 'paid', 'processing', 'shipped', 'delivered', 'cancelled'];

function adminOrderQuery(req) {
  const where = [];
  const params = [];
  const { status, q } = req.query;
  if (status === 'unpaid') where.push(`payment_status != 'paid'`);
  else if (ORDER_STATUSES.includes(status)) { where.push('status = ?'); params.push(status); }
  else where.push(`payment_status = 'paid'`); // default: real (paid) orders
  if (q) {
    where.push('(order_number LIKE ? OR customer_name LIKE ? OR phone LIKE ? OR email LIKE ?)');
    params.push(...Array(4).fill(`%${q}%`));
  }
  return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

app.get('/api/admin/orders', requireAdmin, (req, res) => {
  const { where, params } = adminOrderQuery(req);
  res.json(db.prepare(`SELECT o.*, (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS item_count
                       FROM orders o ${where} ORDER BY o.id DESC LIMIT 500`).all(...params));
});

app.get('/api/admin/orders.csv', requireAdmin, (req, res) => {
  const { where, params } = adminOrderQuery(req);
  const rows = db.prepare(`SELECT * FROM orders ${where} ORDER BY id DESC`).all(...params);
  const itemsOf = db.prepare('SELECT name, variant, qty FROM order_items WHERE order_id = ?');
  for (const r of rows) r.items = itemsOf.all(r.id).map(i => `${i.name}${i.variant ? ` (${i.variant})` : ''} x${i.qty}`).join('; ');
  const cols = ['order_number', 'created_at', 'customer_name', 'email', 'phone', 'address', 'city', 'state', 'pincode',
    'items', 'subtotal', 'shipping', 'gift_wrap_fee', 'total', 'status', 'payment_status', 'razorpay_payment_id', 'courier', 'tracking_number', 'notes'];
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = "'" + s; // prevent spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const money = new Set(['subtotal', 'shipping', 'gift_wrap_fee', 'total']);
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => cell(money.has(c) ? (r[c] / 100).toFixed(2) : r[c])).join(','))].join('\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="getmein-orders-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('﻿' + csv);
});

app.get('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const order = orderWithItems(db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.id)));
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json(order);
});

app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const { status, tracking_number, courier, admin_note } = req.body || {};
  if (status !== undefined && !ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  db.prepare(`UPDATE orders SET status = ?, tracking_number = ?, courier = ?, admin_note = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(status ?? order.status,
      String(tracking_number ?? order.tracking_number).slice(0, 100),
      String(courier ?? order.courier).slice(0, 100),
      String(admin_note ?? order.admin_note).slice(0, 2000), id);
  res.json(orderWithItems(db.prepare('SELECT * FROM orders WHERE id = ?').get(id)));
});

// ---------------- Admin: products ----------------
const uploadDir = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const MAX_IMAGES = 8;
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + IMAGE_TYPES[file.mimetype]),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: MAX_IMAGES },
  fileFilter: (req, file, cb) => IMAGE_TYPES[file.mimetype]
    ? cb(null, true)
    : cb(Object.assign(new Error('Only JPG, PNG, WEBP or GIF images are allowed.'), { status: 400 })),
});
const uploadImages = upload.array('images', MAX_IMAGES);

function removeUpload(imagePath) {
  if (imagePath && imagePath.startsWith('/uploads/')) {
    fs.unlink(path.join(uploadDir, path.basename(imagePath)), () => {});
  }
}
const uploadedPaths = req => (req.files || []).map(f => '/uploads/' + f.filename);

// Final photo list from the admin form. `order` is a JSON array whose entries are existing photo paths or
// "new:N" (the N-th uploaded file). Existing photos left out are dropped; uploads left out go at the end.
function orderImages(order, existing, added) {
  if (order === undefined) return [...existing, ...added];
  const result = [];
  for (const entry of parseList(order)) {
    const m = /^new:(\d+)$/.exec(String(entry));
    const img = m ? added[Number(m[1])] : existing.includes(entry) ? entry : null;
    if (img && !result.includes(img)) result.push(img);
  }
  return [...result, ...added.filter(a => !result.includes(a))];
}

function productFields(body) {
  const optionalRupees = v => (v === '' || v == null ? null : rupees(v, NaN));
  const price = rupees(body.price, NaN);
  const mrp = optionalRupees(body.mrp);
  const shipping = optionalRupees(body.shipping);
  const giftWrap = optionalRupees(body.gift_wrap);
  const stock = Number(body.stock ?? 0);
  const minQty = body.min_qty === '' || body.min_qty == null ? 1 : Number(body.min_qty);
  if (!String(body.name || '').trim()) throw new Error('Product name is required.');
  if (!Number.isInteger(minQty) || minQty < 1 || minQty > MAX_QTY) throw new Error(`Minimum quantity must be a whole number from 1 to ${MAX_QTY}.`);
  if (!Number.isFinite(price) || price <= 0) throw new Error('Enter a valid price.');
  if (mrp !== null && (!Number.isFinite(mrp) || mrp < 0)) throw new Error('Enter a valid MRP.');
  if (shipping !== null && (!Number.isFinite(shipping) || shipping < 0)) throw new Error('Enter a valid shipping cost.');
  if (giftWrap !== null && (!Number.isFinite(giftWrap) || giftWrap < 0)) throw new Error('Enter a valid gift wrap price.');
  if (!Number.isInteger(stock) || stock < 0) throw new Error('Stock must be a whole number.');
  const variants = [...new Set(String(body.variants || '').split(',').map(v => v.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
  return {
    name: String(body.name).trim().slice(0, 150),
    description: String(body.description || '').slice(0, 5000),
    price, mrp, stock, shipping, gift_wrap: giftWrap, min_qty: minQty,
    variants: JSON.stringify(variants),
    category_id: body.category_id ? Number(body.category_id) : null,
    emoji: String(body.emoji || '🎁').slice(0, 8),
    featured: body.featured === 'true' || body.featured === '1' || body.featured === true ? 1 : 0,
    active: body.active === 'false' || body.active === '0' || body.active === false ? 0 : 1,
  };
}

const adminProduct = id => {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  return p && { ...p, images: parseList(p.images), variants: parseList(p.variants) };
};

app.get('/api/admin/products', requireAdmin, (req, res) => {
  res.json(db.prepare(`SELECT p.*, c.name AS category_name FROM products p
                       LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.id DESC`).all()
    .map(p => ({ ...p, images: parseList(p.images), variants: parseList(p.variants) })));
});

app.post('/api/admin/products', requireAdmin, uploadImages, (req, res) => {
  const added = uploadedPaths(req);
  try {
    const f = productFields(req.body);
    const images = orderImages(req.body.image_order, [], added);
    const id = db.prepare(`INSERT INTO products (name, slug, description, price, mrp, category_id, image, images, emoji, stock, featured, active,
        shipping, gift_wrap, variants, min_qty) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(f.name, uniqueSlug('products', f.name), f.description, f.price, f.mrp, f.category_id, images[0] || null, JSON.stringify(images),
        f.emoji, f.stock, f.featured, f.active, f.shipping, f.gift_wrap, f.variants, f.min_qty).lastInsertRowid;
    res.json(adminProduct(id));
  } catch (err) {
    added.forEach(removeUpload);
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/products/:id', requireAdmin, uploadImages, (req, res) => {
  const added = uploadedPaths(req);
  const id = Number(req.params.id);
  const existing = adminProduct(id);
  if (!existing) { added.forEach(removeUpload); return res.status(404).json({ error: 'Product not found' }); }
  try {
    const f = productFields(req.body);
    const images = orderImages(req.body.image_order, existing.images, added);
    if (images.length > MAX_IMAGES) throw new Error(`A product can have at most ${MAX_IMAGES} photos.`);
    const slug = f.name === existing.name ? existing.slug : uniqueSlug('products', f.name, id);
    db.prepare(`UPDATE products SET name=?, slug=?, description=?, price=?, mrp=?, category_id=?, image=?, images=?, emoji=?, stock=?,
        featured=?, active=?, shipping=?, gift_wrap=?, variants=?, min_qty=? WHERE id=?`)
      .run(f.name, slug, f.description, f.price, f.mrp, f.category_id, images[0] || null, JSON.stringify(images), f.emoji, f.stock,
        f.featured, f.active, f.shipping, f.gift_wrap, f.variants, f.min_qty, id);
    existing.images.filter(img => !images.includes(img)).forEach(removeUpload);
    res.json(adminProduct(id));
  } catch (err) {
    added.forEach(removeUpload);
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const p = adminProduct(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Product not found' });
  db.prepare('DELETE FROM products WHERE id = ?').run(p.id);
  p.images.forEach(removeUpload);
  res.json({ ok: true });
});

// ---------------- Admin: categories ----------------
app.get('/api/admin/categories', requireAdmin, (req, res) => {
  res.json(db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count
                       FROM categories c ORDER BY sort_order, name`).all());
});

function categoryFields(body) {
  const name = String(body.name || '').trim().slice(0, 80);
  if (!name) throw new Error('Category name is required.');
  const color = /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : '#fff1d6';
  return {
    name, color,
    emoji: String(body.emoji || '🎁').slice(0, 8),
    description: String(body.description || '').slice(0, 300),
    sort_order: Number.isInteger(Number(body.sort_order)) ? Number(body.sort_order) : 0,
  };
}

app.post('/api/admin/categories', requireAdmin, (req, res) => {
  try {
    const f = categoryFields(req.body || {});
    const id = db.prepare('INSERT INTO categories (name, slug, emoji, color, description, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
      .run(f.name, uniqueSlug('categories', f.name), f.emoji, f.color, f.description, f.sort_order).lastInsertRowid;
    res.json(db.prepare('SELECT * FROM categories WHERE id = ?').get(id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.put('/api/admin/categories/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Category not found' });
  try {
    const f = categoryFields(req.body || {});
    const slug = f.name === existing.name ? existing.slug : uniqueSlug('categories', f.name, id);
    db.prepare('UPDATE categories SET name=?, slug=?, emoji=?, color=?, description=?, sort_order=? WHERE id=?')
      .run(f.name, slug, f.emoji, f.color, f.description, f.sort_order, id);
    res.json(db.prepare('SELECT * FROM categories WHERE id = ?').get(id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.delete('/api/admin/categories/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM categories WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------------- Static site ----------------
// Pages, CSS and JS are revalidated on every visit so updates show at once; images may be cached for an hour.
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  maxAge: IS_PROD ? '1h' : 0,
  setHeaders(res, file) {
    if (/\.(html|css|js)$/i.test(file)) res.setHeader('Cache-Control', 'no-cache');
  },
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));

// Error handler (multer errors, JSON parse errors, etc.)
app.use((err, req, res, next) => {
  const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong.' : err.message });
});

app.listen(PORT, () => console.log(`GetMeIn store running at http://localhost:${PORT}  (admin: /admin)`));

// Recover paid orders we missed: the last 30 days at startup, then recent ones every 2 minutes.
syncUnpaidOrders(30);
setInterval(() => syncUnpaidOrders(2), 2 * 60e3).unref();

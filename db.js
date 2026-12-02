// Database layer — uses Node's built-in SQLite (no native modules to compile).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(process.env.DB_PATH || path.join(dataDir, 'getmein.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  emoji TEXT DEFAULT '🎁',
  color TEXT DEFAULT '#fff1d6',
  description TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT '',
  price INTEGER NOT NULL,            -- in paise
  mrp INTEGER,                       -- in paise (optional, for strike-through)
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  image TEXT,
  emoji TEXT DEFAULT '🎁',
  stock INTEGER NOT NULL DEFAULT 0,
  featured INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  pincode TEXT NOT NULL,
  notes TEXT DEFAULT '',
  gift_wrap INTEGER NOT NULL DEFAULT 0,
  subtotal INTEGER NOT NULL,
  shipping INTEGER NOT NULL,
  total INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_payment',
  payment_status TEXT NOT NULL DEFAULT 'pending',
  razorpay_order_id TEXT UNIQUE,
  razorpay_payment_id TEXT,
  tracking_number TEXT DEFAULT '',
  courier TEXT DEFAULT '',
  admin_note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  qty INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function slugify(text) {
  return String(text).toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
}

// ---------- Seed sample data on first run ----------
const { n } = db.prepare('SELECT COUNT(*) AS n FROM categories').get();
if (n === 0) {
  const categories = [
    ['Soft Toys', '🧸', '#ffe3ec', 'Cuddly plushies for every age'],
    ['Educational Toys', '🧩', '#e1f1ff', 'Learn while you play'],
    ['Personalized Gifts', '💝', '#fff0d1', 'Made just for them'],
    ['Photo & Memory Gifts', '📸', '#e8f5cf', 'Turn moments into keepsakes'],
    ['Birthday Gifts', '🎂', '#f1e4ff', 'Make their day extra special'],
    ['Gift Hampers', '🎁', '#ffe6d8', 'Curated boxes of joy'],
    ['Baby & Toddler', '🍼', '#daf5ee', 'Safe, gentle and fun'],
    ['Return Gifts', '🎈', '#fff6c2', 'Party favours they’ll love'],
  ];
  const insCat = db.prepare('INSERT INTO categories (name, slug, emoji, color, description, sort_order) VALUES (?, ?, ?, ?, ?, ?)');
  const catIds = {};
  tx(() => {
    categories.forEach(([name, emoji, color, desc], i) => {
      catIds[name] = insCat.run(name, slugify(name), emoji, color, desc, i).lastInsertRowid;
    });
  });

  // name, category, price ₹, mrp ₹, emoji, stock, featured, description
  const products = [
    ['Cuddly Panda Plush (30 cm)', 'Soft Toys', 599, 899, '🐼', 40, 1, 'Super-soft panda plush with embroidered eyes — safe for kids and perfect for hugs.'],
    ['Teddy Bear with Heart', 'Soft Toys', 749, 999, '🧸', 30, 1, 'Classic brown teddy holding a red heart. A timeless gift for someone special.'],
    ['Unicorn Plush Pillow', 'Soft Toys', 899, 1199, '🦄', 25, 0, 'Rainbow-maned unicorn that doubles as a comfy pillow.'],
    ['Wooden Alphabet Puzzle', 'Educational Toys', 449, 599, '🔤', 50, 1, 'Chunky wooden A–Z puzzle that builds early literacy and motor skills.'],
    ['STEM Building Blocks (120 pcs)', 'Educational Toys', 1299, 1699, '🧱', 20, 0, 'Colourful interlocking blocks to spark creativity and engineering minds.'],
    ['Kids Science Kit', 'Educational Toys', 999, 1399, '🔬', 15, 0, '20 safe, fun experiments with step-by-step guide.'],
    ['Custom Name Wooden Plaque', 'Personalized Gifts', 699, 999, '🪵', 60, 1, 'Laser-engraved wooden plaque with any name or message. Add your text in order notes.'],
    ['Personalised Coffee Mug', 'Personalized Gifts', 349, 499, '☕', 80, 0, 'Ceramic mug printed with your name, quote or photo. Mention details in order notes.'],
    ['Photo Collage Frame', 'Photo & Memory Gifts', 899, 1299, '🖼️', 35, 1, 'Holds 6 photos — a beautiful way to relive your favourite memories.'],
    ['Memory Scrapbook Kit', 'Photo & Memory Gifts', 1099, 1499, '📒', 20, 0, 'DIY scrapbook with stickers, washi tape and 40 kraft pages.'],
    ['Polaroid-Style Photo Prints (20)', 'Photo & Memory Gifts', 399, 599, '📸', 100, 0, 'Retro-style prints of your photos with mini pegs and string lights.'],
    ['Birthday Surprise Box', 'Birthday Gifts', 1499, 1999, '🎂', 15, 1, 'Balloons, a mini cake topper, chocolates and a handwritten card.'],
    ['Chocolate Lovers Hamper', 'Gift Hampers', 1799, 2299, '🍫', 12, 1, 'Premium chocolates, cookies and a plush toy in a keepsake basket.'],
    ['Baby Rattle Set (4 pcs)', 'Baby & Toddler', 499, 699, '🪇', 40, 0, 'BPA-free colourful rattles, gentle on little hands.'],
    ['Stacking Rainbow Rings', 'Baby & Toddler', 549, 749, '🌈', 30, 1, 'Classic stacking toy for colour and size recognition.'],
    ['Party Return Gift Pack (10)', 'Return Gifts', 999, 1399, '🎈', 25, 0, '10 mini gift packs with stationery and small toys — perfect for birthday parties.'],
  ];
  const insProd = db.prepare(`INSERT INTO products (name, slug, description, price, mrp, category_id, emoji, stock, featured)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  tx(() => {
    for (const [name, cat, price, mrp, emoji, stock, featured, desc] of products) {
      insProd.run(name, slugify(name), desc, price * 100, mrp * 100, catIds[cat], emoji, stock, featured);
    }
  });
  console.log('Seeded sample categories and products.');
}

module.exports = { db, tx, slugify };

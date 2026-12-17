// Database layer — uses Node's built-in SQLite (no native modules to compile).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(process.env.DB_PATH || path.join(dataDir, 'getmein.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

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

// ---------- Migrations (safe to run on every start) ----------
function addColumn(table, column, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
}
addColumn('products', 'images', "TEXT NOT NULL DEFAULT '[]'");   // JSON array of /uploads/... paths, first = cover
addColumn('products', 'variants', "TEXT NOT NULL DEFAULT '[]'"); // JSON array of option names (colours, sizes)
addColumn('products', 'shipping', 'INTEGER');                   // paise; NULL = store default
addColumn('products', 'gift_wrap', 'INTEGER');                  // paise; NULL = store default
addColumn('products', 'min_qty', 'INTEGER NOT NULL DEFAULT 1');     // smallest quantity a customer can order
addColumn('products', 'drive_ids', "TEXT NOT NULL DEFAULT '[]'"); // Google Drive photo ids already downloaded
addColumn('order_items', 'variant', "TEXT NOT NULL DEFAULT ''");
addColumn('orders', 'gift_wrap_fee', 'INTEGER NOT NULL DEFAULT 0');
// Older rows kept a single image in `image`; copy it into `images`.
db.exec(`UPDATE products SET images = json_array(image) WHERE image IS NOT NULL AND image != '' AND images = '[]'`);

// ---------- Seed the real catalogue (seed/products.csv) on first run ----------
const { n } = db.prepare('SELECT COUNT(*) AS n FROM categories').get();
if (n === 0) {
  const seedFile = path.join(__dirname, 'seed', 'products.csv');
  if (fs.existsSync(seedFile)) {
    const { importCatalog } = require('./scripts/import-products');
    const r = importCatalog({ db, tx, slugify }, fs.readFileSync(seedFile, 'utf8'));
    console.log(`Seeded ${r.categories} categories and ${r.created} products from seed/products.csv.`);
  }
}

module.exports = { db, tx, slugify };

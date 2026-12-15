// Import categories + products from the product sheet (CSV export of the Google Sheet).
//
//   node scripts/import-products.js                 # uses seed/products.csv
//   node scripts/import-products.js sheet.csv       # a downloaded CSV
//   node scripts/import-products.js <google-sheet-url>
//   add --reset to delete every product/category that is NOT in the sheet (e.g. old sample data)
//
// Products are matched by name. Re-importing updates name, description, price, category,
// shipping, gift wrap and colours. Photos, stock, "Bestseller" and "Visible" set in the admin
// panel are never overwritten (stock is only taken from the sheet for new products).

// Sheet category -> store category (keys are lower-case, trimmed).
const CATEGORY_ALIASES = {
  'light toys': 'Light Toys',
  'panda collections': 'Panda Collection',
  'panda collection': 'Panda Collection',
  'shinchan collections': 'Shinchan Collection',
  'shinchan collection': 'Shinchan Collection',
  'toys': 'Toys',
  'keychain': 'Keychains',
  'keychains': 'Keychains',
  'soft toys': 'Soft Toys',
  'breathing teddy varieties': 'Breathing Teddies',
  'frame': 'Photo Frames',
  'frames': 'Photo Frames',
  'hamper': 'Gift Hampers',
  'hampers': 'Gift Hampers',
  'plushie collection': 'Plushie Collection',
};

// Rows with an empty category in the sheet (lower-case product name -> category).
const CATEGORY_FOR_BLANK = {
  'thiruchendur gopuram': 'Home Decor',
  'full moon crystal ball': 'Home Decor',
  'fairytale crystal ball': 'Home Decor',
  'fur period bag': 'Self Care',
  'electric period bag': 'Self Care',
  'cartoon glass bottles (500ml)': 'Bottles',
  'bouquet net (3mtr)': 'Gifting Essentials',
  'string light with aa battery (8mtr)': 'Gifting Essentials',
};
const FALLBACK_CATEGORY = 'More Gifts';

// Look of each category (only used when the category is first created; edit later in admin).
const CATEGORY_STYLE = {
  'Gift Hampers': ['🎁', '#ffe6d8', 'Curated hamper boxes for every occasion', 0],
  'Breathing Teddies': ['🧸', '#ffe3ec', 'Soft teddies that gently “breathe”', 1],
  'Light Toys': ['💡', '#fff6c2', 'Cute lamps & night lights for every room', 2],
  'Panda Collection': ['🐼', '#e8f5cf', 'Wind-up pandas, panda lamps & more', 3],
  'Shinchan Collection': ['🖍️', '#ffe3ec', 'Fun Shinchan toys and lights', 4],
  'Plushie Collection': ['🐻', '#f1e4ff', 'Huggable plushies', 5],
  'Toys': ['🎀', '#e1f1ff', 'Cute toys & little surprises', 6],
  'Keychains': ['🔑', '#daf5ee', 'Keychains for keys, bags & gifting', 7],
  'Photo Frames': ['🖼️', '#fff0d1', 'Frames printed with your photos', 8],
  'Soft Toys': ['🧶', '#ffe3ec', 'Soft & cosy accessories', 9],
  'Home Decor': ['🏮', '#fff1d6', 'Showpieces, crystal balls & decor', 10],
  'Self Care': ['💗', '#ffe3ec', 'Comfort essentials', 11],
  'Bottles': ['🧃', '#e1f1ff', 'Cute everyday bottles', 12],
  'Gifting Essentials': ['💐', '#e8f5cf', 'Bouquet nets, lights & gift add-ons', 13],
  'More Gifts': ['🎁', '#fff1d6', 'More lovely gifts', 14],
};

// Product names tidied up (lower-case sheet name -> display name).
const NAME_FIXES = {
  '2 pcs mini rabbit': 'Mini Rabbit (Set of 2)',
  'pull back carkeychain': 'Pull Back Car Keychain',
  'gurdian bell': 'Guardian Bell Keychain',
  'i love you - hello kitty': 'I Love You – Hello Kitty',
  'i love you - kuromi': 'I Love You – Kuromi',
  'shinchan face changing keychain': 'Shinchan Face Changing Keychain',
  'mini message tin box': 'Mini Message Tin Box',
  'shinchan crawling (red)': 'Shinchan Crawling Toy',
  '7 colour change panda': '7-Colour Change Panda',
  '3- colour panda': '3-Colour Panda',
  '7- colour changing baby panda': '7-Colour Changing Baby Panda',
};

// Spelling fixes in descriptions.
const TEXT_FIXES = [[/\baslo\b/g, 'also'], [/\bSpilles\b/g, 'spills'], [/\bBoquet\b/g, 'Bouquet'], [/\bu\b/g, 'you'], [/\bwhatsapp\b/gi, 'WhatsApp']];

// Shown under "Bestsellers" on the home page when first imported.
const FEATURED = new Set(['breathing teddy', 'breathing teddy hamper', 'panda hamper', '7-colour change panda',
  'heart panda', 'skating panda', 'i love you – hello kitty', 'glass frame (6*4)']); // lower-case

const DEFAULT_STOCK = 10; // used when the sheet's stock cell is empty

// ---------------- CSV ----------------
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const titleWord = w => w.charAt(0).toUpperCase() + w.slice(1);

function parseVariants(s) {
  const list = clean(s).replace(/[()]/g, '').split(/[\/,]/).map(v => clean(v)).filter(Boolean)
    .map(v => v.split(' ').map(titleWord).join(' '));
  return [...new Set(list)].slice(0, 20);
}

function rowsToProducts(csvText) {
  const rows = parseCsv(csvText);
  const header = rows.shift().map(h => clean(h).toLowerCase());
  const col = label => header.findIndex(h => h.startsWith(label));
  const C = {
    cat: col('category'), name: col('product name'), price: col('product price'), desc: col('product description'),
    ship: col('shipping'), wrap: col('gift wrap'), variants: col('product variants'), stock: col('stock'),
  };
  if (C.name < 0 || C.price < 0) throw new Error('CSV must have "Product Name" and "Product Price" columns.');

  const products = [];
  const warnings = [];
  for (const r of rows) {
    const rawName = clean(r[C.name]);
    if (!rawName) continue;
    const name = NAME_FIXES[rawName.toLowerCase()] || rawName.split(' ').map(titleWord).join(' ');
    const price = Number(clean(r[C.price]).replace(/[₹,]/g, ''));
    if (!Number.isFinite(price) || price <= 0) { warnings.push(`Skipped “${name}”: no valid price`); continue; }

    const rawCat = clean(r[C.cat]);
    const category = rawCat
      ? CATEGORY_ALIASES[rawCat.toLowerCase()] || rawCat.split(' ').map(titleWord).join(' ')
      : CATEGORY_FOR_BLANK[rawName.toLowerCase()] || FALLBACK_CATEGORY;

    let description = clean(r[C.desc]);
    for (const [re, to] of TEXT_FIXES) description = description.replace(re, to);
    description = description.replace(/([,.])(?=[A-Za-z])/g, '$1 ');

    const num = i => { const v = clean(r[i]); return v === '' || i < 0 ? null : Number(v); };
    const stock = num(C.stock);
    products.push({
      name, category, description,
      price: Math.round(price * 100),
      shipping: num(C.ship) != null ? Math.round(num(C.ship) * 100) : null,
      gift_wrap: num(C.wrap) != null ? Math.round(num(C.wrap) * 100) : null,
      variants: C.variants >= 0 ? parseVariants(r[C.variants]) : [],
      stock: Number.isInteger(stock) && stock >= 0 ? stock : DEFAULT_STOCK,
      driveIds: header.map((h, i) => (h.startsWith('product images') ? r[i] : null))
        .map(v => (/\/d\/([\w-]{10,})|[?&]id=([\w-]{10,})/.exec(String(v || '')) || []).slice(1).find(Boolean))
        .filter(Boolean),
      featured: FEATURED.has(name.toLowerCase()) ? 1 : 0,
    });
    if (stock == null) warnings.push(`“${name}”: no stock in sheet, using ${DEFAULT_STOCK}`);
    if (!rawCat) warnings.push(`“${name}”: no category in sheet, put in “${category}”`);
  }
  return { products, warnings };
}

// ---------------- Import ----------------
function importCatalog({ db, tx, slugify }, csvText, { reset = false } = {}) {
  const { products, warnings } = rowsToProducts(csvText);
  const result = { created: 0, updated: 0, removed: 0, categories: 0, warnings };

  tx(() => {
    const catIds = {};
    const findCat = db.prepare('SELECT id FROM categories WHERE slug = ?');
    const insCat = db.prepare('INSERT INTO categories (name, slug, emoji, color, description, sort_order) VALUES (?, ?, ?, ?, ?, ?)');
    for (const name of [...new Set(products.map(p => p.category))]) {
      const slug = slugify(name);
      const found = findCat.get(slug);
      const [emoji, color, desc, order] = CATEGORY_STYLE[name] || ['🎁', '#fff1d6', '', 50];
      if (found) {
        catIds[name] = found.id;
        if (reset && CATEGORY_STYLE[name]) {
          db.prepare('UPDATE categories SET name=?, emoji=?, color=?, description=?, sort_order=? WHERE id=?').run(name, emoji, color, desc, order, found.id);
        }
        continue;
      }
      catIds[name] = insCat.run(name, slug, emoji, color, desc, order).lastInsertRowid;
      result.categories++;
    }
    const emojiOf = name => (CATEGORY_STYLE[name] || ['🎁'])[0];

    const findProd = db.prepare('SELECT id FROM products WHERE slug = ? OR lower(name) = lower(?)');
    const upd = db.prepare(`UPDATE products SET name=?, description=?, price=?, category_id=?, shipping=?, gift_wrap=?, variants=? WHERE id=?`);
    const ins = db.prepare(`INSERT INTO products (name, slug, description, price, category_id, emoji, stock, featured, shipping, gift_wrap, variants)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const keep = new Set();
    for (const p of products) {
      const slug = slugify(p.name);
      const existing = findProd.get(slug, p.name);
      const variants = JSON.stringify(p.variants);
      if (existing) {
        upd.run(p.name, p.description, p.price, catIds[p.category], p.shipping, p.gift_wrap, variants, existing.id);
        keep.add(existing.id);
        result.updated++;
      } else {
        let s = slug, i = 2;
        while (db.prepare('SELECT 1 FROM products WHERE slug = ?').get(s)) s = `${slug}-${i++}`;
        keep.add(Number(ins.run(p.name, s, p.description, p.price, catIds[p.category], emojiOf(p.category),
          p.stock, p.featured, p.shipping, p.gift_wrap, variants).lastInsertRowid));
        result.created++;
      }
    }

    if (reset) {
      for (const { id, images } of db.prepare('SELECT id, images FROM products').all()) {
        if (keep.has(id)) continue;
        db.prepare('DELETE FROM products WHERE id = ?').run(id);
        result.removed++;
        result.removedImages = [...(result.removedImages || []), ...JSON.parse(images || '[]')];
      }
      const used = new Set(Object.values(catIds).map(Number));
      for (const { id } of db.prepare('SELECT id FROM categories').all()) {
        if (!used.has(id)) db.prepare('DELETE FROM categories WHERE id = ?').run(id);
      }
    }
  });
  return result;
}

module.exports = { importCatalog, parseCsv, rowsToProducts };

// ---------------- CLI ----------------
if (require.main === module) {
  (async () => {
    const path = require('path');
    const fs = require('fs');
    const args = process.argv.slice(2);
    const reset = args.includes('--reset');
    const src = args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', 'seed', 'products.csv');

    let csv;
    const sheet = src.match(/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/);
    if (sheet) {
      const gid = (src.match(/[#&?]gid=(\d+)/) || [])[1] || '0';
      const res = await fetch(`https://docs.google.com/spreadsheets/d/${sheet[1]}/export?format=csv&gid=${gid}`);
      if (!res.ok) throw new Error(`Could not download the sheet (HTTP ${res.status}). Is it shared as "Anyone with the link"?`);
      csv = await res.text();
    } else {
      csv = fs.readFileSync(src, 'utf8');
    }

    const { db, tx, slugify } = require('../db');
    const r = importCatalog({ db, tx, slugify }, csv, { reset });
    for (const img of r.removedImages || []) {
      if (img.startsWith('/uploads/')) fs.rm(path.join(__dirname, '..', 'public', 'uploads', path.basename(img)), { force: true }, () => {});
    }
    r.warnings.forEach(w => console.log('  ! ' + w));
    console.log(`Done: ${r.created} added, ${r.updated} updated, ${r.removed} removed, ${r.categories} new categories.`);
  })().catch(err => { console.error(err.message); process.exit(1); });
}

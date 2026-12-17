// Download product photos from the Google Drive links in the product sheet and attach them to products.
//
//   node scripts/fetch-drive-images.js                       # links from seed/products.csv
//   node scripts/fetch-drive-images.js <google-sheet-url>    # links from the live sheet
//   add --force to replace all photos with the sheet's photos
//
// Only Drive photos a product doesn't have yet are downloaded and added after its existing photos,
// so running it again after adding a 2nd/3rd photo link in the sheet just adds the new ones.
// Photos uploaded in admin are kept (unless --force). Drive files must be shared as "Anyone with the link".
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { rowsToProducts } = require('./import-products');

const UPLOADS = path.join(__dirname, '..', 'public', 'uploads');
const SIZE = 1400; // longest side in px — Drive resizes for us
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

async function download(id) {
  for (const url of [`https://drive.google.com/thumbnail?id=${id}&sz=w${SIZE}`, `https://drive.google.com/uc?export=download&id=${id}`]) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (!res.ok || !TYPES[type]) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 2000) continue;
      const name = crypto.randomBytes(12).toString('hex') + TYPES[type];
      fs.writeFileSync(path.join(UPLOADS, name), buf);
      return '/uploads/' + name;
    } catch { /* try next url */ }
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const src = args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', 'seed', 'products.csv');

  let csv;
  const sheet = src.match(/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/);
  if (sheet) {
    const gid = (src.match(/[#&?]gid=(\d+)/) || [])[1] || '0';
    const res = await fetch(`https://docs.google.com/spreadsheets/d/${sheet[1]}/export?format=csv&gid=${gid}`);
    if (!res.ok) throw new Error(`Could not download the sheet (HTTP ${res.status}).`);
    csv = await res.text();
  } else csv = fs.readFileSync(src, 'utf8');

  const { db } = require('../db');
  fs.mkdirSync(UPLOADS, { recursive: true });
  const { products } = rowsToProducts(csv);
  const find = db.prepare('SELECT id, name, images, drive_ids FROM products WHERE lower(name) = lower(?)');
  const save = db.prepare('UPDATE products SET images = ?, image = ?, drive_ids = ? WHERE id = ?');
  const list = s => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

  const jobs = [];
  for (const p of products) {
    const row = find.get(p.name);
    if (!row || !p.driveIds.length) continue;
    const images = list(row.images);
    let done = list(row.drive_ids);
    // Photos downloaded before drive_ids existed: assume the first N links are already there.
    if (!done.length && images.length) done = p.driveIds.slice(0, images.length);
    const todo = force ? p.driveIds : p.driveIds.filter(id => !done.includes(id));
    if (todo.length) jobs.push({ p, row, images: force ? [] : images, done: force ? [] : done, todo });
  }
  console.log(`Downloading ${jobs.reduce((n, j) => n + j.todo.length, 0)} photo(s) for ${jobs.length} product(s)…`);

  let done = 0, failed = 0;
  const queue = [...jobs];
  async function worker() {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const imgs = [];
      const ids = [];
      for (const id of job.todo) {
        if (job.images.length + imgs.length >= 8) break; // max photos per product
        const img = await download(id);
        if (img) { imgs.push(img); ids.push(id); } else failed++;
      }
      if (!imgs.length) { console.log(`  ! ${job.p.name}: no photo could be downloaded`); continue; }
      const all = [...job.images, ...imgs];
      save.run(JSON.stringify(all), all[0], JSON.stringify([...job.done, ...ids]), job.row.id);
      if (force) list(job.row.images).forEach(o => o.startsWith('/uploads/') && fs.rm(path.join(UPLOADS, path.basename(o)), { force: true }, () => {}));
      done++;
      console.log(`  ✓ ${job.p.name} (+${imgs.length})`);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log(`Done: ${done} product(s) got new photos${failed ? `, ${failed} photo(s) failed` : ''}.`);
}

main().catch(err => { console.error(err.message); process.exit(1); });

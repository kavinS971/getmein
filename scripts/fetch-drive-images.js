// Download product photos from the Google Drive links in the product sheet and attach them to products.
//
//   node scripts/fetch-drive-images.js                       # links from seed/products.csv
//   node scripts/fetch-drive-images.js <google-sheet-url>    # links from the live sheet
//   add --force to replace photos on products that already have some
//
// Products that already have photos (e.g. uploaded in admin) are skipped unless --force is given.
// The Drive files must be shared as "Anyone with the link".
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
  const find = db.prepare('SELECT id, name, images FROM products WHERE lower(name) = lower(?)');
  const save = db.prepare('UPDATE products SET images = ?, image = ? WHERE id = ?');

  const jobs = products.map(p => ({ p, row: find.get(p.name) }))
    .filter(({ p, row }) => row && p.driveIds.length && (force || JSON.parse(row.images || '[]').length === 0));
  console.log(`Downloading photos for ${jobs.length} product(s)…`);

  let done = 0, failed = 0;
  const queue = [...jobs];
  async function worker() {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const imgs = [];
      for (const id of job.p.driveIds) {
        const img = await download(id);
        if (img) imgs.push(img); else failed++;
      }
      if (!imgs.length) { console.log(`  ! ${job.p.name}: no photo could be downloaded`); continue; }
      const old = JSON.parse(job.row.images || '[]');
      save.run(JSON.stringify(imgs), imgs[0], job.row.id);
      if (force) old.forEach(o => o.startsWith('/uploads/') && fs.rm(path.join(UPLOADS, path.basename(o)), { force: true }, () => {}));
      done++;
      console.log(`  ✓ ${job.p.name} (${imgs.length})`);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log(`Done: ${done} product(s) got photos${failed ? `, ${failed} photo(s) failed` : ''}.`);
}

main().catch(err => { console.error(err.message); process.exit(1); });

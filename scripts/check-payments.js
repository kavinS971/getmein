// Shows what Razorpay says about every unpaid order. Read-only:  npm run payments
require('dotenv').config();
const Razorpay = require('razorpay');
const { db } = require('../db');

(async () => {
  const { RAZORPAY_KEY_ID: key_id, RAZORPAY_KEY_SECRET: key_secret } = process.env;
  if (!key_id || !key_secret) throw new Error('Razorpay keys missing in .env');
  const rzp = new Razorpay({ key_id, key_secret });
  const orders = db.prepare(`SELECT order_number, total, razorpay_order_id FROM orders
    WHERE payment_status != 'paid' AND razorpay_order_id IS NOT NULL ORDER BY id DESC LIMIT 100`).all();
  console.log(`${orders.length} unpaid order(s)`);
  for (const o of orders) {
    let info;
    try {
      const { items = [] } = await rzp.orders.fetchPayments(o.razorpay_order_id);
      info = items.map(p => `${p.status.toUpperCase()} ₹${p.amount / 100} ${p.id}${p.error_description ? ` (${p.error_description})` : ''}`).join(' | ') || 'no payment made';
    } catch (err) { info = 'could not check: ' + (err?.error?.description || err.message); }
    console.log(`${o.order_number}  ₹${o.total / 100}  ${info}`);
  }
})().catch(err => { console.error(err.message); process.exit(1); });

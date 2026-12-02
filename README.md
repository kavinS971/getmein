# GetMeIn — getmein.shop

Toys & gifts e-commerce store: storefront, Razorpay payments and an admin panel.
Built with Node.js + Express and Node's built-in SQLite, so there are no native modules and no separate database server.

## Run locally

```bash
npm install
npm start            # or: npm run dev  (auto-restart on changes)
```

- Store: http://localhost:3000
- Admin: http://localhost:3000/admin (email and password are in `.env`)

Requires Node.js 22.13 or newer. The database is created at `data/getmein.db` and seeded with sample categories and products on the first run.

## Configure (`.env`)

Copy `.env.example` to `.env` and fill in:

| Key | What |
|---|---|
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay Dashboard → Account & Settings → API Keys. Use `rzp_test_…` keys while testing. |
| `RAZORPAY_WEBHOOK_SECRET` | Dashboard → Webhooks → add `https://getmein.shop/api/razorpay/webhook` with events `payment.captured`, `payment.failed`, `order.paid`. The webhook confirms orders even if the customer closes the browser right after paying. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `SESSION_SECRET` | Admin login. Use a long random `SESSION_SECRET`. |
| `STORE_EMAIL` / `STORE_PHONE` / `STORE_ADDRESS` | Shown in the footer and on the policies page. |
| `FREE_SHIPPING_ABOVE` / `SHIPPING_FEE` / `GIFT_WRAP_FEE` | In rupees. |

## How payments work

1. The customer fills in delivery details on `/cart` and clicks **Pay**.
2. The server re-prices the cart from the database, saves an order as `pending_payment`, and creates a Razorpay order.
3. Razorpay Checkout opens (UPI, cards, netbanking, wallets).
4. On success, the server verifies the Razorpay HMAC signature, marks the order **paid** and reduces stock. The webhook does the same thing as a backup, and paying twice can never reduce stock twice.

Refunds are issued from the Razorpay dashboard. Mark the order **Cancelled** in admin afterwards.

## Admin panel (`/admin`)

- **Dashboard**: revenue, orders to fulfil, today's orders, low stock, recent orders.
- **Orders**: filter by status, search, open an order to see address/notes/items, update status (New → Processing → Shipped → Delivered / Cancelled), add courier + tracking number (customers see it on `/track`), internal notes, export CSV.
- **Products**: add/edit/hide/delete, image upload, price/MRP, stock, "Bestseller" flag.
- **Categories**: name, emoji icon, card colour, order.

## Going live on getmein.shop

1. Host on a server with a **persistent disk** (VPS such as Hostinger/DigitalOcean/Lightsail, or Render/Railway with a volume). `data/` and `public/uploads/` must survive redeploys.
2. Set `NODE_ENV=production` and run behind HTTPS (Nginx/Caddy reverse proxy, or the host's built-in SSL). Use `pm2 start server.js --name getmein` to keep it running.
3. Point the `getmein.shop` DNS A record to the server.
4. Fill in `public/policies.html` (the `[bracketed]` placeholders). Razorpay needs these pages to activate your account.
5. Switch to `rzp_live_…` keys and set up the webhook.
6. Back up `data/getmein.db` regularly.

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

Requires Node.js 22.13 or newer. The database is created at `data/getmein.db`. On the first run it is filled with the real catalogue from `seed/products.csv` (a copy of the product Google Sheet).

## Products from the Google Sheet

```bash
npm run import -- "https://docs.google.com/spreadsheets/d/<sheet-id>/edit"   # live sheet ("Anyone with the link" can view)
npm run import -- seed/products.csv                                          # or a CSV file
npm run import -- seed/products.csv --reset                                  # also delete products/categories not in the sheet
```

- Products are matched by name. Re-importing updates name, description, price, category, shipping cost, gift wrap price and colour options.
- **Photos, stock, Bestseller and Visible are never overwritten** by an import, so photos added in the admin panel are safe. Stock from the sheet is only used for new products.
- Category names are tidied (e.g. `keychain` → Keychains, `Hamper` → Gift Hampers). Rows with an empty category get one from the list in `scripts/import-products.js`. Edit `CATEGORY_ALIASES`, `CATEGORY_FOR_BLANK` and `CATEGORY_STYLE` there to change this.
- Rows without a stock number get 25 (made-to-order photo items get more; see `STOCK_FOR_BLANK`).
- Product descriptions written in `DESCRIPTIONS` (in the script) are used instead of the sheet's text; an empty description cell never wipes an existing one.
- Minimum order quantity (e.g. Photo Polaroid = 5) is set in `MIN_QTY`, or per product in admin.

### Product photos from Google Drive

```bash
npm run images                                   # photos for products that have none yet (links from seed/products.csv)
npm run images -- "<google-sheet-url>"           # use the links in the live sheet
npm run images -- --force                        # replace existing photos with the sheet's photos
```

Downloads each product's Drive photos (resized to 1400px by Google) into `public/uploads/` and attaches them. It only fetches photos a product doesn't have yet, so after adding a 2nd or 3rd photo link in the sheet, running it again just adds the new ones. The Drive files must be shared as "Anyone with the link". Photos uploaded in admin are kept unless you pass `--force`. `public/uploads/` is not in git, so **run this once on the server** after importing.

## Shipping, gift wrap and options

- Each product has its own **shipping cost** and **gift wrap price** (blank = the defaults in `.env`).
- An order pays **one** shipping charge: the highest shipping cost among its items. Orders at or above `FREE_SHIPPING_ABOVE` ship free (set it to `0` to always charge shipping).
- Gift wrap is a checkbox at checkout and costs each item's gift wrap price × quantity.
- **Options / colours** (e.g. `Pink, Blue, Yellow`): the customer must pick one. It's shown on the order in admin and on the CSV export. Stock is shared across options.

## Configure (`.env`)

Copy `.env.example` to `.env` and fill in:

| Key | What |
|---|---|
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay Dashboard → Account & Settings → API Keys. Use `rzp_test_…` keys while testing. |
| `RAZORPAY_WEBHOOK_SECRET` | Dashboard → Webhooks → add `https://getmein.shop/api/razorpay/webhook` with events `payment.captured`, `payment.failed`, `order.paid`. The webhook confirms orders even if the customer closes the browser right after paying. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `SESSION_SECRET` | Admin login. Use a long random `SESSION_SECRET`. |
| `STORE_EMAIL` / `STORE_PHONE` / `STORE_ADDRESS` | Shown in the footer and on the policies page. |
| `FREE_SHIPPING_ABOVE` / `SHIPPING_FEE` / `GIFT_WRAP_FEE` | In rupees. `FREE_SHIPPING_ABOVE=0` turns free shipping off. The other two are defaults for products without their own value. |

## How payments work

1. The customer fills in delivery details on `/cart` and clicks **Pay**.
2. The server re-prices the cart from the database, saves an order as `pending_payment`, and creates a Razorpay order.
3. Razorpay Checkout opens (UPI, cards, netbanking, wallets).
4. On success, the server verifies the Razorpay HMAC signature, marks the order **paid** and reduces stock. The webhook does the same thing as a backup, and paying twice can never reduce stock twice.

Refunds are issued from the Razorpay dashboard. Mark the order **Cancelled** in admin afterwards.

## Admin panel (`/admin`)

- **Dashboard**: revenue, orders to fulfil, today's orders, low stock, recent orders.
- **Orders**: filter by status, search, open an order to see address/notes/items (with chosen colour), update status (New → Processing → Shipped → Delivered / Cancelled), add courier + tracking number (customers see it on `/track`), internal notes, export CSV.
- **Products**: add/edit/hide/delete, up to 8 photos each (first = cover; reorder or remove in the editor), price/MRP, stock, shipping cost, gift wrap price, colour options, "Bestseller" flag. Tick **Needs photos** to list products that have no photo yet.
- **Categories**: name, emoji icon, card colour, order.

## Going live on getmein.shop

1. Host on a server with a **persistent disk** (VPS such as Hostinger/DigitalOcean/Lightsail, or Render/Railway with a volume). `data/` and `public/uploads/` must survive redeploys.
2. Set `NODE_ENV=production` and run behind HTTPS (Nginx/Caddy reverse proxy, or the host's built-in SSL). Use `pm2 start server.js --name getmein` to keep it running.
3. Point the `getmein.shop` DNS A record to the server.
4. Fill in `public/policies.html` (the `[bracketed]` placeholders). Razorpay needs these pages to activate your account.
5. Switch to `rzp_live_…` keys and set up the webhook.
6. Back up `data/getmein.db` regularly.

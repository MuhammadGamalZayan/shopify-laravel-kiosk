# Shopify × Laravel self-ordering kiosk

A **self-ordering kiosk** for a Shopify store: customers build their order on a touch
screen, pay **cash at the cashier** or **by card on a Paymob card machine**, and get a
printed 80 mm receipt, while cashier and kitchen screens take the order from there.
Every order lands in Shopify.

The browser never holds a key, a price it can change, or a way to create an order directly.
Shopify's **App Proxy** signs each request, and Laravel decides everything else.

## One repository, two parts

| Part | Where | Runs on | Does |
| --- | --- | --- | --- |
| **Laravel API** | repository root (`app/`, `routes/`, `config/`…) | any PHP 8.3 host (built for shared hosting) | prices, stock, coupons, orders, card machine, SMS, roles, cashier and kitchen logic |
| **Shopify theme files** | [`shopify-theme/`](shopify-theme/README.md) | the store's theme (`kiosk-*` files added to it) | the screens: menu, checkout, success page and receipt, login, cashier, kitchen |

They meet in one place: the theme calls **`/apps/kiosk/...` on the store's own domain**.
Shopify's App Proxy forwards the call to Laravel (`/api/kiosk/v1/...`) and adds the shop,
a timestamp, the signed-in customer's id and an HMAC signature. Laravel accepts a request
only if the signature is valid and the customer is a registered account (kiosk, cashier
or kitchen). So the theme stores no URL of the server, no key and no secret.

```mermaid
sequenceDiagram
    participant K as Kiosk page (Shopify theme)
    participant S as Shopify App Proxy
    participant L as Laravel (this repository)
    participant P as Paymob card machine
    participant A as Shopify Admin API

    K->>S: POST /apps/kiosk/checkouts (cart, name, phone, method)
    S->>L: + shop, timestamp, logged_in_customer_id, HMAC signature
    L->>L: verify signature → shop → timestamp → kiosk account
    L->>A: price & stock of each variant (never the browser's)
    alt cash
        L->>A: orderCreate (PENDING) → waits at the cashier
    else card
        L->>P: send amount to this kiosk's terminal
        K->>L: poll status every 3 s (through the proxy)
        L->>P: transaction inquiry
        L->>A: orderCreate (PAID + transaction) → kitchen
    end
    L-->>K: order number → success page + receipt, cart cleared
```

### The screens and who sees them

Each screen signs in to Shopify with its own customer account; Laravel knows each account's
**role** and **branch**.

| Account | Screens (theme pages) | What happens |
| --- | --- | --- |
| kiosk | menu → checkout → order placed | builds the order, pays by card or chooses cash, prints the receipt |
| cashier | cashier, cashier history | takes the cash for new orders, cancels or refunds, sees why an order is waiting |
| kitchen | kitchen board | New → In progress → Ready → Completed (Completed marks paid and fulfils on Shopify) |

## Highlights

- **Request authentication without secrets in the browser:** App Proxy HMAC-SHA256
  verified from the raw query string (checked against Shopify's documented example),
  shop check, ±5 min timestamp window, allow-listed accounts, generic errors to the caller
  and the real reason in the log. Signed requests are rate-limited per account; the IP
  limit only counts requests that fail the signature, because every screen reaches the API
  through Shopify's shared addresses. See `app/Http/Middleware/VerifyShopifyAppProxy.php`.
- **Money can't be tampered with:** prices and stock come from the Shopify Admin GraphQL
  API; the browser's total is only compared. Money is stored as integer minor units.
- **Idempotent and race-safe:** idempotency keys (unique per kiosk) and cache locks, so a
  double tap, a retried request or two tabs end on the same checkout. Shopify orders carry
  the checkout id as `sourceIdentifier` and are looked up before any retry. When Shopify
  times out on a cash order, the checkout is `placing` (never "try again"): the scheduler
  adopts the order Shopify may have created, or creates it.
- **No paid order gets lost, none is charged twice:** a card payment with Shopify down
  stays `paid` and is retried; payments are still picked up for 15 minutes after the
  window. A payment that arrives after the customer was told to pay at the cashier, or one
  Paymob doesn't confirm the amount of, becomes an order **held at the cashier** (refund or
  send to kitchen) instead of going to the kitchen.
- **Coupons and discounts decided by Shopify:** the cart is priced through a server-side
  Storefront API cart, so discount codes, automatic discounts and discount apps work exactly
  as online. Codes can be typed or scanned (USB barcode / QR); usage limits hold across
  kiosks; wrong codes are rate-limited.
- **Cashier and kitchen screens:** the cashier takes the cash (the order joins a
  four-column kitchen board) or cancels it; the kitchen's last column marks cash orders paid
  and fulfils every order (`orderMarkAsPaid`, `fulfillmentCreate`). The kitchen can send an
  order back; the cashier returns it, cancels it, or refunds a card order (`orderCancel`
  with restock and refund). Each action runs once, under a lock per order. Plus a read-only
  history by date, payment, status or order number.
- **Touch menu page:** collections sidebar, products loaded 24 at a time through the
  Section Rendering API, and a pop-up to tick several variants with their own quantities,
  added in one `/cart/add.js` call.
- **Built for shared hosting:** no queue daemon; work happens during page polls, after the
  response, and from a one-minute cron (`kiosk:retry`).
- **API-only surface:** one route group, everything else is a JSON 404, CORS off, no
  sessions, cookies or file serving.

## Tests

```bash
php artisan test
```

116 Pest tests cover the signature rules (forged, replayed, wrong shop, wrong secret,
unknown or disabled account, rate limits), roles and branches, pricing and stock conflicts,
coupons and discounts, idempotency, cash and card flows, declined, expired, late and
unconfirmed payments, Shopify timeouts, the cashier and kitchen actions and SMS retries,
with every external service faked. GitHub Actions runs Pint, `composer audit` and the tests.

## Project map

| Path | What |
| --- | --- |
| `app/Http/Middleware/VerifyShopifyAppProxy.php` | The only way in |
| `app/Services/Shopify/` | App Proxy signature, Admin and Storefront GraphQL clients |
| `app/Services/Checkout/` | Pricing, coupons, idempotent checkout, card payment, Shopify order creation |
| `app/Services/Paymob/` | Card machine (POS terminal) client |
| `app/Services/Staff/` | Cashier desk and kitchen board |
| `app/Console/Commands/` | `kiosk:add`, `kiosk:list`, `kiosk:retry` |
| `docs/kiosk-checkout-api.md` | API contract and security rules |
| `shopify-theme/` | Theme sections, snippets, assets and templates, with [their own guide](shopify-theme/README.md) |

## Setup

### 1. Laravel

```bash
composer install
cp .env.example .env    # DB_*, SHOPIFY_*, PAYMOB_API_KEY, SMS_* (optional)
php artisan key:generate
php artisan migrate
php artisan kiosk:add <shopify-customer-id> --name="Kiosk 1" --branch="Downtown" --terminal=<paymob-terminal-id>
php artisan kiosk:add <shopify-customer-id> --role=cashier --branch="Downtown"
php artisan kiosk:add <shopify-customer-id> --role=kitchen --branch="Downtown"
```

Cron: `* * * * * php artisan schedule:run`.

### 2. Shopify app (Dev Dashboard)

- Scopes: `write_orders, read_products, read_inventory, read_customers, read_discounts,
  write_app_proxy, read_merchant_managed_fulfillment_orders,
  write_merchant_managed_fulfillment_orders, unauthenticated_read_product_listings,
  unauthenticated_read_checkouts, unauthenticated_write_checkouts`.
- App proxy: prefix `apps`, subpath `kiosk`, URL `https://<laravel host>/api/kiosk/v1`.
- Its client id and secret go in Laravel's `.env` (`SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`).

### 3. Theme

Upload the `kiosk-*` files from `shopify-theme/` into the store's theme, create the pages
(menu, checkout, order placed, login, cashier, cashier history, kitchen) with their
templates, and set the texts in Customize. Step by step:
[`shopify-theme/README.md`](shopify-theme/README.md).

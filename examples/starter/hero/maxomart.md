# MaxoMart guest store

The demo store accepts fictional data only. Its mock card format is DEMO followed by a hyphen and four digits. Expiry uses MM/YY and the test security code is three zeros.

| Page | Controls |
| --- | --- |
| Books | Eco Handbook link `[data-testid="product-card-eco-handbook"] a:not([aria-hidden])` |
| Product | Title `h1` is Eco Handbook. Photo `img[alt="Eco Handbook"]`. Add button `[data-testid="add-to-cart"]`. |
| Cart | Ready link `[data-testid="nav-cart"][aria-label="Cart, 1 items"]`, subtotal `[data-testid="cart-subtotal"]`, checkout `a[href="/checkout"]`. |
| Shipping | `#checkout-full-name`, `#checkout-address`, `#checkout-city`, `#checkout-postal`, `#checkout-country` (two-letter code). |
| Payment | `#checkout-card`, `#checkout-expiry`, `#checkout-cvv`. Shipping and payment both advance with `[data-testid="checkout-next"]`. |
| Review | `h2` reads Review your order. Submit once via `[data-testid="checkout-place-order"]`. |
| Confirmation | Order ID `[data-testid="order-id"]`. Heading `[data-testid="order-confirmation"] h1` reads Order Confirmed! |

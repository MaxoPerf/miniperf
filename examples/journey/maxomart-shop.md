# MaxoMart store pages

The demo store accepts fictional data only. Its search, cart and catalog work for anyone. Sign-in takes the demo account that the sign-in page lists.

| Page | Controls |
| --- | --- |
| Header | Search box `[data-testid="search-input"]`, press Enter to search. Cart link `[data-testid="nav-cart"]`. Sign-in link `[data-testid="nav-login"]`. After sign-in the header shows `[data-testid="nav-logout"]` instead. |
| Results | Heading `h1` reads All Products — search: “term”. Product cards `[data-testid^="product-card-"]`. The first product link is `[data-testid^="product-card-"]:first-child a:not([aria-hidden])`. |
| Catalog | Category buttons are named like Books (26). Sort menu `select[aria-label="Sort products"]` has options Price: Low to High (`price_asc`), Price: High to Low, Top Rated. Heading `h1` shows the category. Product cards and links work as in Results. |
| Product | Title `h1`. Add button `[data-testid="add-to-cart"]`. |
| Cart | Rows `[data-testid^="cart-item-"]`. Buttons `[aria-label="Increase quantity"]`, `[aria-label="Decrease quantity"]` and `[aria-label^="Remove"]`. Quantity is `[data-testid^="cart-item-"] span.text-center`. Subtotal `[data-testid="cart-subtotal"]`. An empty cart shows `main p` reading Your cart is empty. |
| Sign in | Form fields `input[data-testid^="login-"]` in order: email, then the second field. Submit `[data-testid="login-submit"]`. |

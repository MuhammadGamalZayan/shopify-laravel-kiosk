/**
 * Kiosk menu — collections sidebar, products grid, pick-several pop-up.
 *
 * Speed:
 *  - The first collection's first 24 products come with the page (Liquid).
 *  - Other collections and next pages are fetched as HTML from the kiosk-menu-grid
 *    section (Section Rendering API) only when needed, and each collection keeps its
 *    own panel in the page, so going back to it is instant.
 *  - Product details (/products/{handle}.js) are fetched only when a product is tapped
 *    and kept in memory.
 *  - Adding uses /cart/add.js with all the ticked variants in one request.
 *  - Add-ons (the product's custom.addons metafield, written on its card by Liquid) are
 *    chosen per piece: each ticked piece (Small, Small #2, Medium…) gets its own add-ons
 *    block under its row. A piece with add-ons is added as its own line (quantity 1) with
 *    its add-ons as Shopify nested cart lines (parent_id): they sit under it in the cart and
 *    are removed with it. The piece and its add-ons also share a hidden _kiosk_group
 *    property, so the kitchen and receipt can tell which add-ons go with what; add-ons also
 *    carry _kiosk_addon_for.
 */
(() => {
  if (window.KioskMenuLoaded) return;
  window.KioskMenuLoaded = true;

  const shopRoot = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
  const GRID_SECTION = 'kiosk-menu-grid';
  const MAX_PER_ROW = 20;
  const REQUEST_TIMEOUT_MS = 15000;

  async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, { credentials: 'same-origin', ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Formats cents with the shop's money format, e.g. "{{amount_no_decimals}} EGP". */
  function formatMoney(cents, format) {
    const value = Number(cents) / 100;
    const number = (decimals, thousands, decimal) => {
      const [whole, fraction] = value.toFixed(decimals).split('.');
      const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
      return fraction ? `${grouped}${decimal}${fraction}` : grouped;
    };
    return (format || '{{amount}}').replace(/\{\{\s*(\w+)\s*\}\}/, (match, key) => {
      switch (key) {
        case 'amount_no_decimals':
          return number(0, ',', '.');
        case 'amount_with_comma_separator':
          return number(2, '.', ',');
        case 'amount_no_decimals_with_comma_separator':
          return number(0, '.', ',');
        default:
          return number(2, ',', '.');
      }
    });
  }

  /** Shopify CDN image URL at a given width. */
  function sizedImage(url, width) {
    if (!url) return null;
    const absolute = url.startsWith('//') ? `https:${url}` : url;
    return `${absolute}${absolute.includes('?') ? '&' : '?'}width=${width}`;
  }

  /*
   * Refreshing the theme's minicart (Glozin) exactly the way the theme does it in
   * cart-components.js (CartNotification.updateQuantity), without changing theme files:
   *  - only the INNER HTML of the existing <div id="minicart-form"> is replaced, so every
   *    element the theme keeps a reference to (countdown, free-shipping bar…) stays;
   *  - counts: ".cart-count-drawer" → "(n)", other ".cart-count" → n ("~" above 100);
   *  - then the theme's own helpers: header-total-price.updateTotal(cart),
   *    free-ship-progress-bar.init(subtotal), cart-notification.cartAction() to re-bind
   *    the drawer buttons, and BlsLazyloadImg.init() for the images.
   * The theme asks for the section "minicart-form"; "mini-form" is a fallback name.
   */
  const THEME_CART_SECTIONS = ['minicart-form', 'mini-form'];

  async function refreshThemeCart(sections) {
    try {
      const pick = (data) => data && (data['minicart-form'] || data['mini-form']);
      let html = pick(sections);
      if (!html) {
        const response = await fetchWithTimeout(`${shopRoot}?sections=${THEME_CART_SECTIONS.join(',')}`, {
          headers: { Accept: 'application/json' },
        });
        html = response.ok ? pick(await response.json()) : null;
      }

      const target = document.getElementById('minicart-form');
      const fresh = html && new DOMParser().parseFromString(html, 'text/html').querySelector('#minicart-form');
      if (target && fresh) target.innerHTML = fresh.innerHTML;

      const cart = await (await fetchWithTimeout(`${shopRoot}cart.js`, { headers: { Accept: 'application/json' } })).json();
      document.querySelectorAll('.cart-count').forEach((node) => {
        node.innerHTML = node.classList.contains('cart-count-drawer')
          ? `(${cart.item_count})`
          : cart.item_count > 100 ? '~' : String(cart.item_count);
      });

      const headerTotal = document.querySelector('header-total-price');
      if (headerTotal && typeof headerTotal.updateTotal === 'function') headerTotal.updateTotal(cart);

      const freeShipping = document.querySelector('free-ship-progress-bar');
      if (freeShipping && typeof freeShipping.init === 'function') freeShipping.init(cart.items_subtotal_price);

      const drawer = document.querySelector('cart-notification');
      if (drawer && typeof drawer.cartAction === 'function') drawer.cartAction();

      // The theme declares BlsLazyloadImg as a global class (not on window).
      // eslint-disable-next-line no-undef
      if (typeof BlsLazyloadImg !== 'undefined' && typeof BlsLazyloadImg.init === 'function') BlsLazyloadImg.init();
    } catch (error) {
      // The items are in the cart either way; the drawer shows them after the next page load.
    }
  }

  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  /* ------------------------------------------------------------------ */
  /* Pick-several pop-up                                                 */
  /* ------------------------------------------------------------------ */

  class PickDialog {
    constructor(dialog, labels) {
      this.dialog = dialog;
      this.labels = labels;
      this.products = new Map();
      this.picked = new Map(); // variant id → quantity
      this.addons = []; // [{ id, title, price, available, image }] from the card
      this.pickedAddons = new Map(); // "variantId:piece" → Map(add-on variant id → quantity)
      this.busy = false;

      this.mediaEl = dialog.querySelector('[data-kiosk-pick-media]');
      this.titleEl = dialog.querySelector('[data-kiosk-pick-title]');
      this.bodyEl = dialog.querySelector('[data-kiosk-pick-body]');
      this.descriptionEl = dialog.querySelector('[data-kiosk-pick-description]');
      this.subtitleEl = dialog.querySelector('[data-kiosk-pick-subtitle]');
      this.errorEl = dialog.querySelector('[data-kiosk-pick-error]');
      this.addButton = dialog.querySelector('[data-kiosk-pick-add]');

      dialog.querySelectorAll('[data-kiosk-pick-close]').forEach((button) =>
        button.addEventListener('click', () => this.close())
      );
      dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        this.close();
      });
      // Tap on the backdrop closes too.
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) this.close();
      });
      this.bodyEl.addEventListener('click', (event) => this.onBodyClick(event));
      this.addButton.addEventListener('click', () => this.add());
    }

    async open(handle, returnFocus) {
      this.returnFocus = returnFocus;
      this.picked = new Map();
      this.pickedAddons = new Map();
      this.addons = this.readAddons(returnFocus);
      this.product = null;
      this.showError('');
      this.titleEl.textContent = returnFocus ? returnFocus.querySelector('.kiosk-menu-card__title')?.textContent || '' : '';
      this.mediaEl.replaceChildren();
      this.renderDescription('');
      this.renderSubtitle('');
      this.bodyEl.replaceChildren(element('span', 'kiosk-spinner'));
      this.renderAddButton();
      if (!this.dialog.open) this.dialog.showModal();

      try {
        this.product = await this.load(handle);
      } catch (error) {
        this.bodyEl.replaceChildren();
        this.showError(this.labels.loadError);
        return;
      }

      // Products without options: one row, ticked with quantity 1.
      if (this.isSingle()) this.picked.set(this.product.variants[0].id, 1);
      this.render();
      this.bodyEl.querySelector('button:not(:disabled)')?.focus();
    }

    async load(handle) {
      if (this.products.has(handle)) return this.products.get(handle);
      const response = await fetchWithTimeout(`${shopRoot}products/${encodeURIComponent(handle)}.js`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const product = await response.json();
      this.products.set(handle, product);
      return product;
    }

    /** The add-ons Liquid wrote on the card (<script data-kiosk-addons>), or none. */
    readAddons(card) {
      const script = card?.closest('.kiosk-menu-card-wrap')?.querySelector('script[data-kiosk-addons]');
      if (!script) return [];
      try {
        const list = JSON.parse(script.textContent);
        return Array.isArray(list) ? list.filter((addon) => addon && addon.id) : [];
      } catch (error) {
        return [];
      }
    }

    close() {
      if (this.busy) return;
      if (this.dialog.open) this.dialog.close();
      if (this.returnFocus && this.returnFocus.isConnected) this.returnFocus.focus();
    }

    /**
     * The product description (HTML from the product admin) under the heading, and the
     * metafield(s) under the title. Both are parsed off-page,
     * so nothing in it runs; scripts, frames, forms, inline handlers and javascript: links are dropped.
     */
    renderDescription(html) {
      this.fillHtml(this.descriptionEl, html);
    }

    renderSubtitle(html) {
      this.fillHtml(this.subtitleEl, html);
    }

    /** Puts cleaned-up HTML into target, and hides target when there's nothing to show. */
    fillHtml(target, html) {
      if (!target) return;
      const doc = new DOMParser().parseFromString(html || '', 'text/html');
      doc.body.querySelectorAll('script, style, iframe, object, embed, form, input, button, link, meta').forEach((node) => node.remove());
      doc.body.querySelectorAll('*').forEach((node) => {
        [...node.attributes].forEach((attribute) => {
          const name = attribute.name.toLowerCase();
          const value = attribute.value.trim().toLowerCase();
          if (name.startsWith('on') || name === 'style' || ((name === 'href' || name === 'src') && value.startsWith('javascript:'))) {
            node.removeAttribute(attribute.name);
          }
        });
        if (node.tagName === 'A') node.removeAttribute('href'); // a kiosk shouldn't leave the menu
      });
      const empty = !doc.body.textContent.trim() && !doc.body.querySelector('img');
      target.replaceChildren(...(empty ? [] : doc.body.childNodes));
      target.hidden = empty;
    }

    isSingle() {
      const variants = this.product.variants || [];
      return variants.length === 1 && (variants[0].title === 'Default Title' || !(this.product.options || []).length);
    }

    /** Rows grouped by the first option when there are two or more options. */
    groups() {
      const variants = this.product.variants || [];
      const optionNames = (this.product.options || []).map((option) => (typeof option === 'string' ? option : option.name));

      if (this.isSingle()) {
        return [{ title: null, rows: [{ variant: variants[0], label: this.labels.quantity }] }];
      }

      if (optionNames.length < 2) {
        return [{ title: null, rows: variants.map((variant) => ({ variant, label: variant.option1 || variant.title })) }];
      }

      const groups = new Map();
      variants.forEach((variant) => {
        const key = variant.option1;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({
          variant,
          label: [variant.option2, variant.option3].filter(Boolean).join(' / '),
        });
      });

      return [...groups.entries()].map(([title, rows]) => ({ title: `${optionNames[0]}: ${title}`, rows }));
    }

    render() {
      const product = this.product;
      const format = this.labels.moneyFormat;

      this.titleEl.textContent = product.title;
      this.renderDescription(product.description);
      // The metafield(s) under the title, from the card's <template>.
      this.renderSubtitle(
        this.returnFocus?.closest('.kiosk-menu-card-wrap')?.querySelector('template[data-kiosk-subtitle]')?.innerHTML || ''
      );
      this.mediaEl.replaceChildren();
      const image = sizedImage(product.featured_image, 240);
      if (image) {
        const img = element('img');
        img.src = image;
        img.alt = '';
        img.width = 120;
        img.height = 120;
        this.mediaEl.append(img);
      }

      const fragment = document.createDocumentFragment();
      this.groups().forEach((group) => {
        const section = element('section', 'kiosk-pick__group');
        if (group.title) section.append(element('h3', 'kiosk-pick__group-title', group.title));

        group.rows.forEach(({ variant, label }) => {
          const quantity = this.picked.get(variant.id) || 0;
          const soldOut = !variant.available;
          const row = element('div', 'kiosk-pick__row');
          row.classList.toggle('is-single', this.isSingle());
          row.classList.toggle('is-picked', quantity > 0);
          row.classList.toggle('is-sold-out', soldOut);

          const check = element('button', 'kiosk-pick__check');
          check.type = 'button';
          check.setAttribute('role', 'checkbox');
          check.setAttribute('aria-checked', String(quantity > 0));
          check.setAttribute('aria-label', label || product.title);
          check.dataset.variant = String(variant.id);
          check.dataset.action = 'toggle';
          check.disabled = soldOut;
          // A product without options is always "ticked": only the quantity matters.
          check.hidden = this.isSingle();
          check.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>';

          // The variant's own picture next to it; the section's placeholder (or an icon) without one.
          const thumb = this.isSingle() ? null : this.variantThumb(variant);

          const text = element('div', 'kiosk-pick__label');
          text.append(element('span', 'kiosk-pick__name', label));
          if (soldOut) text.append(element('span', 'kiosk-pick__sold-out', this.labels.soldOut));

          const price = element('span', 'kiosk-pick__price', formatMoney(variant.price, format));
          const stepperSlot = element('div', 'kiosk-pick__qty');

          if (quantity > 0) {
            const stepper = element('div', 'kiosk-stepper');
            stepper.setAttribute('role', 'group');
            stepper.setAttribute('aria-label', `${this.labels.quantity}: ${label || product.title}`);
            const minus = element('button', 'kiosk-stepper__button', '−');
            minus.type = 'button';
            minus.dataset.variant = String(variant.id);
            minus.dataset.action = 'minus';
            minus.setAttribute('aria-label', 'Decrease quantity');
            const value = element('output', 'kiosk-stepper__value', String(quantity));
            const plus = element('button', 'kiosk-stepper__button', '+');
            plus.type = 'button';
            plus.dataset.variant = String(variant.id);
            plus.dataset.action = 'plus';
            plus.setAttribute('aria-label', 'Increase quantity');
            plus.disabled = quantity >= MAX_PER_ROW;
            stepper.append(minus, value, plus);
            stepperSlot.append(stepper);
          }

          row.append(...[check, thumb, text, price, stepperSlot].filter(Boolean));
          section.append(row);

          // Add-ons, one block per piece of this variant, right under its row.
          if (this.addons.length && quantity > 0 && !soldOut) {
            for (let piece = 1; piece <= quantity; piece += 1) {
              section.append(this.renderPiece(variant, piece, quantity));
            }
          }
        });

        fragment.append(section);
      });

      this.bodyEl.replaceChildren(fragment);
      this.renderAddButton();
    }

    /** The picture next to a size / flavour. */
    variantThumb(variant) {
      const thumb = element('span', 'kiosk-pick__thumb');
      thumb.setAttribute('aria-hidden', 'true');
      const own = variant.featured_image && (variant.featured_image.src || variant.featured_image);
      const src = typeof own === 'string' && own ? sizedImage(own, 160) : this.labels.variantPlaceholder;
      if (src) {
        const img = element('img');
        img.src = src;
        img.alt = '';
        img.width = 64;
        img.height = 64;
        img.loading = 'lazy';
        thumb.append(img);
      } else {
        thumb.classList.add('is-empty');
        thumb.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.8"/><path d="M21 15l-5-5L5 21"/></svg>';
      }
      return thumb;
    }

    /** "Small" (or "Small / Cone"); the product's title when it has no options. */
    variantName(variant) {
      return !variant.title || variant.title === 'Default Title' ? this.product.title : variant.title;
    }

    /** The add-ons chosen for one piece: Map(add-on variant id → quantity). */
    pieceAddons(key) {
      if (!this.pickedAddons.has(key)) this.pickedAddons.set(key, new Map());
      return this.pickedAddons.get(key);
    }

    /** Forgets the add-ons of pieces that are no longer there (quantity lowered or unticked). */
    prunePieces(variantId, quantity) {
      [...this.pickedAddons.keys()].forEach((key) => {
        const [id, piece] = key.split(':').map(Number);
        if (id === variantId && piece > quantity) this.pickedAddons.delete(key);
      });
    }

    /** Add-ons of one piece: a title ("Add-ons · Small #2") and a tile per add-on. */
    renderPiece(variant, piece, quantity) {
      const format = this.labels.moneyFormat;
      const key = `${variant.id}:${piece}`;
      const chosen = this.pickedAddons.get(key) || new Map();
      const name = `${this.variantName(variant)}${quantity > 1 ? ` #${piece}` : ''}`;

      const block = element('div', 'kiosk-pick__addons');
      block.append(element('h4', 'kiosk-pick__addons-title', `${this.labels.addons} · ${name}`));
      const list = element('div', 'kiosk-pick__addon-list');

      this.addons.forEach((addon) => {
        const count = chosen.get(addon.id) || 0;
        const soldOut = !addon.available;
        const tile = element('div', 'kiosk-pick__addon');
        tile.classList.toggle('is-picked', count > 0);
        tile.classList.toggle('is-sold-out', soldOut);

        const media = element('div', 'kiosk-pick__addon-media');
        if (addon.image) {
          const img = element('img');
          img.src = addon.image;
          img.alt = '';
          img.width = 120;
          img.height = 120;
          img.loading = 'lazy';
          media.append(img);
        }

        const title = element('span', 'kiosk-pick__addon-name', addon.title);
        const price = element('span', 'kiosk-pick__addon-price', soldOut ? this.labels.soldOut : `+${formatMoney(addon.price, format)}`);

        const stepper = element('div', 'kiosk-stepper');
        stepper.setAttribute('role', 'group');
        stepper.setAttribute('aria-label', `${addon.title} (${name})`);
        const button = (action, text, label, disabled) => {
          const node = element('button', 'kiosk-stepper__button', text);
          node.type = 'button';
          node.dataset.addon = String(addon.id);
          node.dataset.piece = key;
          node.dataset.action = action;
          node.setAttribute('aria-label', label);
          node.disabled = disabled;
          return node;
        };
        stepper.append(
          button('addon-minus', '−', `Remove one ${addon.title}`, soldOut || count === 0),
          element('output', 'kiosk-stepper__value', String(count)),
          button('addon-plus', '+', `Add one ${addon.title}`, soldOut || count >= MAX_PER_ROW)
        );

        tile.append(media, title, price, stepper);
        list.append(tile);
      });

      block.append(list);
      return block;
    }

    onAddonClick(button) {
      const id = Number(button.dataset.addon);
      const key = button.dataset.piece;
      const chosen = this.pieceAddons(key);
      const current = chosen.get(id) || 0;
      const next = button.dataset.action === 'addon-plus' ? Math.min(MAX_PER_ROW, current + 1) : Math.max(0, current - 1);

      if (next > 0) chosen.set(id, next);
      else chosen.delete(id);

      this.showError('');
      this.render();
      const selector = (action) => `[data-addon="${id}"][data-piece="${key}"][data-action="${action}"]`;
      const again = this.bodyEl.querySelector(selector(button.dataset.action));
      (again && !again.disabled ? again : this.bodyEl.querySelector(selector('addon-plus')))?.focus();
    }

    onBodyClick(event) {
      const button = event.target.closest('[data-action]');
      if (!button || button.disabled || this.busy) return;
      if (button.dataset.addon) {
        this.onAddonClick(button);
        return;
      }

      const id = Number(button.dataset.variant);
      const current = this.picked.get(id) || 0;
      const single = this.isSingle();
      let next = current;

      if (button.dataset.action === 'toggle') next = current > 0 ? 0 : 1;
      if (button.dataset.action === 'plus') next = Math.min(MAX_PER_ROW, current + 1);
      if (button.dataset.action === 'minus') next = single ? Math.max(1, current - 1) : current - 1;

      if (next > 0) this.picked.set(id, next);
      else this.picked.delete(id);
      this.prunePieces(id, next);

      this.showError('');
      this.render();
      this.bodyEl.querySelector(`[data-variant="${id}"][data-action="${button.dataset.action}"]`)?.focus()
        || this.bodyEl.querySelector(`[data-variant="${id}"][data-action="toggle"]`)?.focus();
    }

    /** Price of an add-on of this product, by its variant id. */
    addonPrice(id) {
      const addon = this.addons.find((entry) => entry.id === id);
      return addon ? addon.price : 0;
    }

    totals() {
      let count = 0;
      let total = 0;
      (this.product ? this.product.variants : []).forEach((variant) => {
        const quantity = this.picked.get(variant.id) || 0;
        count += quantity;
        total += quantity * variant.price;
      });
      // Add-ons only count with at least one product ticked: they can't be added alone.
      const items = count;
      this.pickedAddons.forEach((chosen) => {
        chosen.forEach((quantity, id) => {
          count += quantity;
          total += quantity * this.addonPrice(id);
        });
      });
      return { items, count, total };
    }

    renderAddButton() {
      const { items, count, total } = this.totals();
      this.addButton.disabled = this.busy || items === 0;
      if (this.busy) {
        this.addButton.textContent = this.labels.adding;
      } else if (items === 0) {
        this.addButton.textContent = this.labels.none;
      } else {
        this.addButton.textContent = this.labels.add
          .replace('[count]', String(count))
          .replace('[total]', formatMoney(total, this.labels.moneyFormat));
      }
    }

    /**
     * What to send to /cart/add.js, as a list of requests:
     *  - first, every piece without add-ons, in one request (same variants merge, as before);
     *  - then each piece with add-ons on its own: the piece (quantity 1) and its add-ons as
     *    nested lines (parent_id), all with the same hidden _kiosk_group. One request per piece,
     *    because parent_id points at a variant, and two pieces of the same variant in one
     *    request would be ambiguous.
     */
    cartRequests() {
      const plain = [];
      const pieces = [];

      this.product.variants.forEach((variant) => {
        const quantity = this.picked.get(variant.id) || 0;
        if (!quantity) return;

        let withoutAddons = 0;
        for (let piece = 1; piece <= quantity; piece += 1) {
          const chosen = [...(this.pickedAddons.get(`${variant.id}:${piece}`) || new Map())].filter(([, count]) => count > 0);
          if (!chosen.length) {
            withoutAddons += 1;
            continue;
          }

          const group = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
          const forText = `${this.product.title}${this.variantName(variant) !== this.product.title ? ` (${this.variantName(variant)})` : ''}`;
          pieces.push([
            { id: variant.id, quantity: 1, properties: { _kiosk_group: group } },
            ...chosen.map(([id, count]) => ({
              id,
              quantity: count,
              parent_id: variant.id,
              properties: { _kiosk_group: group, _kiosk_addon_for: forText },
            })),
          ]);
        }

        if (withoutAddons) plain.push({ id: variant.id, quantity: withoutAddons });
      });

      return [...(plain.length ? [plain] : []), ...pieces];
    }

    async add() {
      if (this.busy || this.picked.size === 0 || !this.product) return;
      const requests = this.cartRequests();
      if (!requests.length) return;

      this.busy = true;
      this.renderAddButton();
      this.showError('');

      let added = 0;
      let sections = null;
      let lastData = null;

      try {
        for (let index = 0; index < requests.length; index += 1) {
          const last = index === requests.length - 1;
          const response = await fetchWithTimeout(`${shopRoot}cart/add.js`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            // The last request also asks for the theme's fresh minicart (Section Rendering API).
            body: JSON.stringify(
              last
                ? { items: requests[index], sections: THEME_CART_SECTIONS, sections_url: window.location.pathname }
                : { items: requests[index] }
            ),
          });
          const data = await response.json().catch(() => null);

          if (!response.ok) {
            // e.g. 422 "You can only add 2 of this item to your cart." — this request added nothing.
            this.showError((data && (data.description || data.message)) || this.labels.addError);
            if (added) await refreshThemeCart(null); // the earlier pieces are in the cart
            return;
          }

          added += 1;
          lastData = data;
          if (last) sections = data && data.sections;
        }

        this.busy = false;
        this.close();
        await refreshThemeCart(sections);
        document.dispatchEvent(new CustomEvent('kiosk:cart-updated', { detail: { added: lastData } }));
      } catch (error) {
        this.showError(this.labels.addError);
        if (added) await refreshThemeCart(null);
      } finally {
        this.busy = false;
        this.renderAddButton();
      }
    }

    showError(message) {
      this.errorEl.textContent = message;
      this.errorEl.hidden = !message;
    }
  }

  /* ------------------------------------------------------------------ */
  /* <kiosk-menu>                                                        */
  /* ------------------------------------------------------------------ */

  class KioskMenu extends HTMLElement {
    connectedCallback() {
      if (this.initialised) return;
      this.initialised = true;

      this.main = this.querySelector('[data-kiosk-menu-main]');
      this.links = [...this.querySelectorAll('[data-kiosk-collection]')];
      this.loading = new Map(); // handle → promise

      const dialog = this.querySelector('[data-kiosk-pick-dialog]');
      this.picker = dialog
        ? new PickDialog(dialog, {
            moneyFormat: this.dataset.moneyFormat,
            add: this.dataset.labelAdd || 'Add [count] to cart · [total]',
            none: this.dataset.labelNone || 'Tick at least one item',
            adding: this.dataset.labelAdding || 'Adding…',
            soldOut: this.dataset.labelSoldOut || 'Sold out',
            quantity: this.dataset.labelQuantity || 'Quantity',
            addons: this.dataset.labelAddons || 'Add-ons',
            variantPlaceholder: this.dataset.variantPlaceholder || '',
            loadError: this.dataset.msgLoadError,
            addError: this.dataset.msgAddError,
          })
        : null;

      this.observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) this.loadMore(entry.target);
        });
      }, { root: null, rootMargin: '600px 0px' });
      this.querySelectorAll('[data-kiosk-more]').forEach((sentinel) => this.observer.observe(sentinel));

      this.links.forEach((link) =>
        link.addEventListener('click', (event) => {
          event.preventDefault();
          this.select(link.dataset.kioskCollection);
        })
      );

      this.main.addEventListener('click', (event) => {
        const card = event.target.closest('[data-kiosk-product]');
        if (card && !card.disabled && this.picker) this.picker.open(card.dataset.kioskProduct, card);

        const retry = event.target.closest('[data-kiosk-retry]');
        if (retry) this.select(retry.dataset.kioskRetry, true);
      });

      // Open the collection named in the URL (?c=handle), e.g. after a refresh.
      const wanted = new URLSearchParams(window.location.search).get('c');
      if (wanted && this.links.some((link) => link.dataset.kioskCollection === wanted)) this.select(wanted);
    }

    panel(handle) {
      return this.main.querySelector(`[data-kiosk-panel="${CSS.escape(handle)}"]`);
    }

    async select(handle, retry = false) {
      this.links.forEach((link) => {
        if (link.dataset.kioskCollection === handle) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });

      const url = new URL(window.location.href);
      url.searchParams.set('c', handle);
      window.history.replaceState(null, '', url);

      let panel = this.panel(handle);
      if (panel && retry) {
        panel.remove();
        panel = null;
      }
      this.main.querySelectorAll('[data-kiosk-panel]').forEach((other) => {
        other.hidden = other !== panel;
      });
      this.main.scrollTop = 0;
      window.scrollTo({ top: Math.min(window.scrollY, this.offsetTop), behavior: 'auto' });

      if (panel) return;

      panel = element('div', 'kiosk-menu__panel');
      panel.dataset.kioskPanel = handle;
      panel.setAttribute('aria-busy', 'true');
      panel.append(element('span', 'kiosk-spinner'));
      this.main.append(panel);

      try {
        const html = await this.fetchPage(handle, 1);
        panel.replaceChildren(...html.childNodes);
        panel.querySelectorAll('[data-kiosk-more]').forEach((sentinel) => this.observer.observe(sentinel));
      } catch (error) {
        const message = element('div', 'kiosk-menu__error');
        message.append(element('p', null, this.dataset.msgLoadError));
        const button = element('button', 'kiosk-button kiosk-button--primary', 'Try again');
        button.type = 'button';
        button.dataset.kioskRetry = handle;
        message.append(button);
        panel.replaceChildren(message);
      } finally {
        panel.removeAttribute('aria-busy');
      }
    }

    /** Returns the grid section's content for one page of a collection. */
    async fetchPage(handle, page) {
      const key = `${handle}:${page}`;
      if (!this.loading.has(key)) {
        const url = `${shopRoot}collections/${encodeURIComponent(handle)}?section_id=${GRID_SECTION}&page=${page}`;
        this.loading.set(key, fetchWithTimeout(url, { headers: { Accept: 'text/html' } }).then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
          return doc.getElementById(`shopify-section-${GRID_SECTION}`) || doc.body;
        }));
      }

      try {
        return await this.loading.get(key);
      } catch (error) {
        this.loading.delete(key);
        throw error;
      }
    }

    async loadMore(sentinel) {
      if (sentinel.dataset.loading) return;
      sentinel.dataset.loading = 'true';

      const handle = sentinel.dataset.collection;
      const page = Number(sentinel.dataset.nextPage);
      const panel = sentinel.closest('[data-kiosk-panel]');
      const grid = panel && panel.querySelector('[data-kiosk-grid]');

      try {
        const html = await this.fetchPage(handle, page);
        const items = html.querySelectorAll('[data-kiosk-grid] > li');
        if (grid) grid.append(...items);

        const next = html.querySelector('[data-kiosk-more]');
        this.observer.unobserve(sentinel);
        if (next) {
          sentinel.replaceWith(next);
          this.observer.observe(next);
        } else {
          sentinel.remove();
        }
      } catch (error) {
        // Keep the sentinel and try again shortly (observing again re-checks visibility).
        delete sentinel.dataset.loading;
        setTimeout(() => {
          if (!sentinel.isConnected) return;
          this.observer.unobserve(sentinel);
          this.observer.observe(sentinel);
        }, 3000);
      }
    }
  }

  if (!customElements.get('kiosk-menu')) customElements.define('kiosk-menu', KioskMenu);
})();

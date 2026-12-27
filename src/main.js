import './styles.css';
import {
  BUNDLES,
  COLORS,
  DEFAULT_BUNDLE,
  DEFAULT_COLOR,
  DEFAULT_FINISH_VIEW,
  GALLERY,
  POLICIES,
  PRODUCT,
} from './data.js';
import {
  addToCart,
  cartCount,
  cartDetails,
  clearCart,
  loadCart,
  money,
  orderTotals,
  removeItem,
  saveCart,
  updateQty,
} from './store.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const icon = (name) =>
  `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;

const escapeHtml = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const state = {
  colorId: DEFAULT_COLOR,
  bundleId: DEFAULT_BUNDLE,
  galleryId: DEFAULT_FINISH_VIEW,
  cart: loadCart(),
  config: {
    paymentsMode: 'loading',
    stripeLive: false,
    taxEnabled: false,
    promotionsEnabled: false,
    supportEmail: 'hello@luma.example',
  },
  submitting: false,
};

const DEFAULT_CONFIG = { ...state.config };

const bundleById = (id) => BUNDLES.find((bundle) => bundle.id === id);
const galleryIndex = (id) => GALLERY.findIndex((item) => item.id === id);

/* ---------- Elements ---------- */
const siteHeader = $('#site-header');
const menuButton = $('#menu-button');
const mobileMenu = $('#mobile-menu');
const cartLayer = $('#cart-layer');
const checkoutLayer = $('#checkout-layer');
const infoLayer = $('#info-layer');
const toastEl = $('#toast');
const srStatus = $('#sr-status');

/* ---------- Toast ---------- */
let toastTimer;
function toast(message) {
  window.clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  toastTimer = window.setTimeout(() => toastEl.classList.remove('is-visible'), 3200);
}

/* ---------- Header and mobile menu ---------- */
function setMenu(open) {
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  mobileMenu.classList.toggle('is-open', open);
}

menuButton.addEventListener('click', () => {
  setMenu(menuButton.getAttribute('aria-expanded') !== 'true');
});

const desktopQuery = window.matchMedia('(min-width: 901px)');
const closeMenuOnDesktop = (event) => {
  if (event.matches) setMenu(false);
};
if (desktopQuery.addEventListener) desktopQuery.addEventListener('change', closeMenuOnDesktop);
else if (desktopQuery.addListener) desktopQuery.addListener(closeMenuOnDesktop);

$$('#mobile-menu a').forEach((link) => link.addEventListener('click', () => setMenu(false)));

document.addEventListener('click', (event) => {
  if (menuButton.getAttribute('aria-expanded') !== 'true') return;
  if (!siteHeader.contains(event.target)) setMenu(false);
});

const onScroll = () => siteHeader.classList.toggle('is-scrolled', window.scrollY > 10);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

/* ---------- Layers (drawer, checkout, info) ---------- */
const layerStack = [];
const lastFocus = new WeakMap();

function focusableIn(layer) {
  return $$(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    layer,
  ).filter((el) => el.getClientRects().length > 0);
}

function openLayer(layer, { returnFocus = document.activeElement } = {}) {
  if (layerStack.includes(layer)) return;
  lastFocus.set(layer, returnFocus);
  layer.hidden = false;
  layerStack.push(layer);
  document.documentElement.classList.add('no-scroll');
  // Force layout so the opening transition always runs.
  void layer.offsetWidth;
  layer.classList.add('is-open');
  window.setTimeout(() => {
    if (!layerStack.includes(layer)) return;
    const target = layer.querySelector('.drawer, .checkout, .info-modal') || layer;
    target.focus({ preventScroll: true });
  }, 50);
}

function closeLayer(layer, { restoreFocus = true } = {}) {
  const stackIndex = layerStack.indexOf(layer);
  if (stackIndex === -1) return;
  layerStack.splice(stackIndex, 1);
  layer.classList.remove('is-open');
  if (!layerStack.length) document.documentElement.classList.remove('no-scroll');

  window.setTimeout(() => {
    if (layerStack.includes(layer)) return;
    layer.hidden = true;
    layer.dispatchEvent(new CustomEvent('layer:hidden'));
  }, 340);

  if (restoreFocus) {
    const target = lastFocus.get(layer);
    if (target && document.contains(target) && target.getClientRects().length > 0) {
      target.focus({ preventScroll: true });
    }
  }
}

document.addEventListener('keydown', (event) => {
  if (layerStack.length) {
    const topLayer = layerStack[layerStack.length - 1];

    if (event.key === 'Escape') {
      event.preventDefault();
      closeLayer(topLayer);
      return;
    }

    if (event.key === 'Tab') {
      const items = focusableIn(topLayer);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const activeIndex = items.indexOf(document.activeElement);

      if (event.shiftKey) {
        if (activeIndex <= 0) {
          event.preventDefault();
          last.focus();
        }
      } else if (activeIndex === -1 || activeIndex === items.length - 1) {
        event.preventDefault();
        first.focus();
      }
    }
    return;
  }

  if (event.key === 'Escape' && menuButton.getAttribute('aria-expanded') === 'true') {
    setMenu(false);
    menuButton.focus();
  }
});

document.addEventListener('click', (event) => {
  const policyTrigger = event.target.closest('[data-policy]');
  if (policyTrigger) {
    openPolicy(policyTrigger.dataset.policy);
    return;
  }

  const opener = event.target.closest('[data-open-cart]');
  if (opener) {
    event.preventDefault();
    setMenu(false);
    renderCart();
    openLayer(cartLayer);
    return;
  }

  const closer = event.target.closest('[data-close-layer]');
  if (closer) {
    const layer = closer.closest('.layer');
    if (!layer) return;
    closeLayer(layer);
    if (closer.hasAttribute('data-scroll-shop')) {
      window.requestAnimationFrame(() => {
        $('#shop').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      });
    }
  }
});

/* ---------- Product gallery ---------- */
const galleryMain = $('#gallery-main');
const galleryIndexEl = $('#gallery-index');
const galleryCaption = $('#gallery-caption');
const galleryThumbs = $('#gallery-thumbs');
const finishSwatches = $('#finish-swatches');
const finishLabel = $('#finish-label');
const bundleOptions = $('#bundle-options');
const productPrice = $('#product-price');
const productCompare = $('#product-compare');
const productSave = $('#product-save');
const addToBagPrice = $('#add-to-bag-price');
const productMicrocopy = $('#product-microcopy');
const addToBagBtn = $('#add-to-bag');
const buyNowBtn = $('#buy-now');

let gallerySwapTimer;

function galleryImageFor(id) {
  const color = COLORS[state.colorId];
  if (id === 'finish') {
    return {
      src: color.image,
      alt: `${PRODUCT.name} portable sunset lamp in ${color.name} on a travertine plinth`,
    };
  }
  const item = GALLERY.find((entry) => entry.id === id) || GALLERY[0];
  const alt =
    item.id === 'detail'
      ? 'Close-up of the Luma Arc sunset lens glowing amber and rose'
      : 'Luma Arc glowing on a side table beside a linen sofa at dusk';
  return { src: item.image, alt };
}

function galleryThumbSource(id) {
  return id === 'finish' ? COLORS[state.colorId].image : galleryImageFor(id).src;
}

function renderGalleryThumbs() {
  galleryThumbs.innerHTML = GALLERY.map(
    (item) => `
      <button
        class="gallery-thumb"
        type="button"
        data-gallery="${item.id}"
        aria-label="Show ${item.id === 'finish' ? `${COLORS[state.colorId].name} finish` : item.label} photo"
        aria-pressed="${state.galleryId === item.id}"
      >
        <img src="${galleryThumbSource(item.id)}" alt="" width="86" height="86" />
      </button>`,
  ).join('');
}

function updateGalleryUI({ animate = true } = {}) {
  const item = GALLERY.find((entry) => entry.id === state.galleryId) || GALLERY[0];
  const { src, alt } = galleryImageFor(item.id);
  const index = galleryIndex(item.id);

  galleryIndexEl.textContent = `${index + 1} / ${GALLERY.length}`;
  galleryCaption.textContent = item.caption;

  $$('.gallery-thumb', galleryThumbs).forEach((thumb) => {
    thumb.setAttribute('aria-pressed', String(thumb.dataset.gallery === item.id));
  });

  window.clearTimeout(gallerySwapTimer);
  if (!animate || galleryMain.getAttribute('src') === src) {
    galleryMain.src = src;
    galleryMain.alt = alt;
    galleryMain.classList.remove('is-switching');
    return;
  }

  galleryMain.classList.add('is-switching');
  gallerySwapTimer = window.setTimeout(() => {
    galleryMain.src = src;
    galleryMain.alt = alt;
    galleryMain.classList.remove('is-switching');
  }, 170);
}

function setGallery(id, options = {}) {
  if (!GALLERY.some((item) => item.id === id)) return;
  state.galleryId = id;
  updateGalleryUI(options);
}

function stepGallery(direction) {
  const index = galleryIndex(state.galleryId);
  const nextIndex = (index + direction + GALLERY.length) % GALLERY.length;
  setGallery(GALLERY[nextIndex].id);
}

galleryThumbs.addEventListener('click', (event) => {
  const thumb = event.target.closest('[data-gallery]');
  if (thumb) setGallery(thumb.dataset.gallery);
});

$('#gallery-prev').addEventListener('click', () => stepGallery(-1));
$('#gallery-next').addEventListener('click', () => stepGallery(1));
$('#gallery-tilt-chip').addEventListener('click', () => setGallery('detail'));

/* ---------- Product options ---------- */
function renderSwatches() {
  finishSwatches.innerHTML = Object.entries(COLORS)
    .map(
      ([id, color]) => `
        <label class="swatch">
          <input type="radio" name="finish" value="${id}" aria-label="${color.name} finish" ${state.colorId === id ? 'checked' : ''} />
          <span class="swatch__dot" style="--swatch: ${color.hex}"></span>
          <span class="swatch__name">${color.name}</span>
        </label>`,
    )
    .join('');
}

function renderBundles() {
  bundleOptions.innerHTML = BUNDLES.map(
    (bundle) => `
      <label class="bundle">
        <input type="radio" name="bundle" value="${bundle.id}" ${state.bundleId === bundle.id ? 'checked' : ''} />
        <span class="bundle__box">
          <span class="bundle__radio" aria-hidden="true"></span>
          <span class="bundle__body">
            <span class="bundle__name-row">
              <span class="bundle__name">${bundle.name}</span>
              ${bundle.badge ? `<span class="bundle__badge">${bundle.badge}</span>` : ''}
            </span>
            <span class="bundle__includes">${bundle.includes}</span>
          </span>
          <span class="bundle__price">
            <strong>${money(bundle.price)}</strong>
            <s>${money(bundle.compareAt)}</s>
          </span>
        </span>
      </label>`,
  ).join('');
}

function renderPricing() {
  const bundle = bundleById(state.bundleId);
  const color = COLORS[state.colorId];
  const savePercent = Math.round((1 - bundle.price / bundle.compareAt) * 100);
  const remaining = Math.max(0, PRODUCT.freeShippingThreshold - bundle.price);
  const unlocked = remaining === 0;

  productPrice.textContent = money(bundle.price);
  productCompare.textContent = money(bundle.compareAt);
  productSave.textContent = `Save ${savePercent}%`;
  addToBagPrice.textContent = money(bundle.price);
  finishLabel.textContent = `${color.name} — ${color.blurb}`;

  productMicrocopy.classList.toggle('is-free', unlocked);
  productMicrocopy.innerHTML = unlocked
    ? `${icon('truck')}<span>Free shipping unlocked. Your glow ships in 1–2 business days.</span>`
    : `${icon('truck')}<span>Add ${money(remaining)} more to unlock free shipping.</span>`;
}

function syncProduct() {
  renderPricing();
  renderGalleryThumbs();
  updateGalleryUI({ animate: false });
}

finishSwatches.addEventListener('change', (event) => {
  const input = event.target.closest('input[name="finish"]');
  if (!input) return;
  state.colorId = input.value;
  state.galleryId = DEFAULT_FINISH_VIEW;
  syncProduct();
});

bundleOptions.addEventListener('change', (event) => {
  const input = event.target.closest('input[name="bundle"]');
  if (!input) return;
  state.bundleId = input.value;
  renderPricing();
});

/* ---------- Runtime config ---------- */
async function loadConfig() {
  let next = { ...DEFAULT_CONFIG, paymentsMode: 'unavailable' };
  try {
    const response = await fetch('/api/config', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Config request failed (${response.status})`);
    const data = await response.json();
    next = { ...next, ...data };
  } catch {
    // Keep checkout unavailable when the API cannot be reached.
  }
  state.config = next;
  document.documentElement.dataset.checkoutMode = next.paymentsMode;
  applyConfigUi();
  renderCheckoutSummary();
  return next;
}

function payLabelForMode() {
  const mode = state.config.paymentsMode;
  if (mode === 'stripe') return 'Pay securely with Stripe';
  if (mode === 'demo') return 'Place demo order';
  if (mode === 'loading') return 'Checking checkout…';
  return 'Checkout unavailable';
}

function applyConfigUi() {
  const mode = state.config.paymentsMode;
  const support = state.config.supportEmail || 'hello@luma.example';

  $$('[data-support-email]').forEach((el) => {
    el.textContent = support;
    if (el.tagName === 'A') el.setAttribute('href', `mailto:${support}`);
  });

  const banner = $('#checkout-banner');
  const bannerTitle = $('#checkout-banner-title');
  const bannerText = $('#checkout-banner-text');
  const pill = $('#checkout-mode-pill');
  const payLabel = $('#checkout-pay-label');
  const handoff = $('#checkout-handoff-copy');
  const demoNote = $('#co-demo-note');
  const footerNote = $('#footer-mode-note');
  const cartSecure = $('#cart-secure-text');
  const terms = $('#checkout-terms');
  const taxRow = $('#co-tax-row');
  const discountNote = $('#co-discount-note');

  if (mode === 'stripe') {
    banner.hidden = true;
    pill.textContent = state.config.stripeLive ? 'Stripe · Live' : 'Stripe · Test mode';
    payLabel.textContent = 'Pay securely with Stripe';
    handoff.textContent =
      "Enter your email and shipping address on Stripe's secure checkout page. You will see your full total and delivery estimate there before you pay.";
    demoNote.textContent =
      'Secure payment powered by Stripe. You will finish on Stripe’s secure checkout page.';
    footerNote.textContent = state.config.stripeLive
      ? 'Secure checkout · Powered by Stripe'
      : 'Stripe test mode · No real cards are charged';
    cartSecure.innerHTML = `${icon('lock')}<span>Secure checkout with Stripe</span>`;
    terms.innerHTML =
      'By continuing you agree to our <button type="button" data-policy="returns">30-night trial terms</button> and <button type="button" data-policy="privacy">privacy policy</button>. Payment is taken securely by Stripe.';
    taxRow.hidden = !state.config.taxEnabled;
    discountNote.hidden = !state.config.promotionsEnabled;
  } else if (mode === 'demo') {
    banner.hidden = false;
    bannerTitle.textContent = 'Preview mode · Demo checkout';
    bannerText.textContent =
      'No payment is taken and nothing ships. Placing a demo order saves it in your local order dashboard so you can try the whole flow.';
    pill.textContent = 'Demo · No charge';
    payLabel.textContent = 'Place demo order';
    handoff.textContent =
      'No address or card details are needed in preview mode. When the store goes live, Stripe collects your email and shipping address securely.';
    demoNote.textContent =
      'This is a preview order. Nothing will be charged or shipped, and no email receipt is sent.';
    footerNote.textContent = 'Preview mode · Checkout is a demo. No payment is taken.';
    cartSecure.innerHTML = `${icon('lock')}<span>Preview checkout · No payment is taken</span>`;
    terms.innerHTML =
      'By placing this demo order you agree to our <button type="button" data-policy="returns">30-night trial terms</button> and <button type="button" data-policy="privacy">privacy policy</button>. No money will be taken.';
    taxRow.hidden = true;
    discountNote.hidden = true;
  } else if (mode === 'unavailable') {
    banner.hidden = false;
    bannerTitle.textContent = 'Checkout is not open yet';
    bannerText.textContent =
      'Payments are not configured on this server yet. Please check back soon, or email us and we will help you order.';
    pill.textContent = 'Unavailable';
    payLabel.textContent = 'Checkout unavailable';
    handoff.textContent =
      'Online checkout is temporarily closed. Send us an email and we will let you know as soon as ordering opens.';
    demoNote.textContent = 'Online ordering is not available right now.';
    footerNote.textContent = 'Checkout is not open yet.';
    cartSecure.innerHTML = `${icon('info')}<span>Checkout is not open yet</span>`;
    terms.innerHTML =
      'Online ordering is not available right now. Email <span data-support-email></span> for help with an order.';
    terms.querySelector('[data-support-email]').textContent = support;
    taxRow.hidden = true;
    discountNote.hidden = true;
  } else {
    banner.hidden = true;
    pill.textContent = 'Checkout';
    payLabel.textContent = 'Checking checkout…';
    footerNote.textContent = 'Checking checkout status…';
    taxRow.hidden = true;
    discountNote.hidden = true;
  }

  if (!state.submitting) payLabel.textContent = payLabelForMode();
  updatePayButtonState();
}

/* ---------- Cart ---------- */
const cartEmpty = $('#cart-empty');
const cartItems = $('#cart-items');
const cartFoot = $('#cart-foot');
const cartSubtotal = $('#cart-subtotal');
const cartShipSummary = $('#cart-ship-summary');
const shipMeter = $('#ship-meter');
const shipProgress = $('#ship-progress');
const shipProgressFill = $('#ship-progress-fill');
const shipProgressText = $('#ship-progress-text');
const cartCheckoutBtn = $('#cart-checkout-btn');

function updateCartCount(bump = false) {
  const count = cartCount(state.cart);
  $$('.js-cart-count').forEach((el) => {
    el.textContent = count;
    if (bump && el.classList.contains('cart-count')) {
      el.classList.remove('is-bumped');
      void el.offsetWidth;
      el.classList.add('is-bumped');
    }
  });
}

function renderCart({ bump = false } = {}) {
  const details = cartDetails(state.cart);
  const hasItems = details.lines.length > 0;

  updateCartCount(bump);
  cartEmpty.hidden = hasItems;
  cartItems.hidden = !hasItems;
  cartFoot.hidden = !hasItems;
  shipMeter.hidden = !hasItems;

  if (!hasItems) {
    cartItems.innerHTML = '';
    return;
  }

  const unlocked = details.remainingForFreeShipping === 0;
  shipProgressText.innerHTML = unlocked
    ? '<strong>Free shipping unlocked.</strong> Your glow is ready for checkout.'
    : `Add <strong>${money(details.remainingForFreeShipping)}</strong> more to unlock free shipping.`;
  shipProgressFill.style.width = `${details.freeShippingProgress}%`;
  shipProgress.setAttribute('aria-valuenow', String(details.freeShippingProgress));

  cartItems.innerHTML = details.lines
    .map((line) => {
      const label = `${PRODUCT.name} in ${line.color.name}, ${line.bundle.name}`;
      return `
        <li class="cart-item" data-key="${line.key}">
          <img src="${line.color.image}" alt="" width="82" height="100" />
          <div class="cart-item__main">
            <div class="cart-item__top">
              <div>
                <h3>${PRODUCT.name}</h3>
                <p class="cart-item__meta">${line.color.name} · ${line.bundle.name}</p>
                <p class="cart-item__includes">${line.bundle.includes}</p>
              </div>
              <button class="cart-item__remove" type="button" data-cart-action="remove" data-key="${line.key}" aria-label="Remove ${label} from bag">Remove</button>
            </div>
            <div class="cart-item__bottom">
              <div class="qty" role="group" aria-label="Quantity for ${label}">
                <button type="button" data-cart-action="dec" data-key="${line.key}" aria-label="Decrease quantity of ${label}" ${line.qty <= 1 ? 'disabled' : ''}>${icon('minus')}</button>
                <span aria-live="polite">${line.qty}</span>
                <button type="button" data-cart-action="inc" data-key="${line.key}" aria-label="Increase quantity of ${label}" ${line.qty >= 20 ? 'disabled' : ''}>${icon('plus')}</button>
              </div>
              <span class="cart-item__total">${money(line.lineTotal)}</span>
            </div>
          </div>
        </li>`;
    })
    .join('');

  cartSubtotal.textContent = money(details.subtotal);
  cartShipSummary.textContent = unlocked
    ? 'Standard shipping is free on this order.'
    : `Shipping from ${money(PRODUCT.flatShipping)} at checkout. Free over ${money(PRODUCT.freeShippingThreshold)}.`;
}

function commitCart(nextCart, { bump = false, focusAfter = false } = {}) {
  state.cart = nextCart;
  saveCart(state.cart);
  renderCart({ bump });
  renderCheckoutSummary();

  if (focusAfter) {
    if (state.cart.length) {
      const target = $('#cart-checkout-btn');
      if (target && !cartFoot.hidden) target.focus({ preventScroll: true });
    } else {
      const target = $('.cart-empty .btn');
      if (target) target.focus({ preventScroll: true });
    }
  }
}

cartItems.addEventListener('click', (event) => {
  const button = event.target.closest('[data-cart-action]');
  if (!button) return;
  const { cartAction, key } = button.dataset;
  const before = cartCount(state.cart);
  let next = state.cart;

  if (cartAction === 'inc') next = updateQty(state.cart, key, 1);
  if (cartAction === 'dec') next = updateQty(state.cart, key, -1);
  if (cartAction === 'remove') next = removeItem(state.cart, key);

  const after = cartCount(next);
  commitCart(next, { bump: after > before, focusAfter: true });
  srStatus.textContent = cartAction === 'remove' ? 'Item removed from your bag.' : 'Bag updated.';
});

function addSelection({ openCheckout = false } = {}) {
  const color = COLORS[state.colorId];
  const bundle = bundleById(state.bundleId);
  const returnFocus = document.activeElement || (openCheckout ? buyNowBtn : addToBagBtn);

  commitCart(addToCart(state.cart, state.colorId, state.bundleId, 1), { bump: true });
  srStatus.textContent = `${PRODUCT.name} in ${color.name}, ${bundle.name}, added to your bag.`;

  if (openCheckout) {
    goToCheckout(returnFocus);
  } else {
    renderCart();
    openLayer(cartLayer, { returnFocus });
  }
}

addToBagBtn.addEventListener('click', () => addSelection({ openCheckout: false }));
buyNowBtn.addEventListener('click', () => addSelection({ openCheckout: true }));
cartCheckoutBtn.addEventListener('click', () => goToCheckout(lastFocus.get(cartLayer) || addToBagBtn));

/* ---------- Checkout review modal ---------- */
const deliveryOptions = $('#delivery-options');
const checkoutItems = $('#checkout-items');
const coSubtotal = $('#co-subtotal');
const coShipping = $('#co-shipping');
const coTotal = $('#co-total');
const checkoutBtnTotal = $('#checkout-btn-total');
const standardShipPrice = $('#standard-ship-price');
const deliveryNote = $('#delivery-note');
const checkoutPayBtn = $('#checkout-pay-btn');
const checkoutPayLabel = $('#checkout-pay-label');
const checkoutError = $('#checkout-error');

function currentDelivery() {
  return deliveryOptions.querySelector('input[name="delivery"]:checked')?.value || 'standard';
}

function etaRange(delivery) {
  const [minDays, maxDays] = delivery === 'express' ? [3, 6] : [6, 10];
  const addBusinessDays = (days) => {
    const date = new Date();
    date.setHours(12, 0, 0, 0);
    let added = 0;
    while (added < days) {
      date.setDate(date.getDate() + 1);
      const day = date.getDay();
      if (day !== 0 && day !== 6) added += 1;
    }
    return date;
  };
  const format = (date) =>
    date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${format(addBusinessDays(minDays))} – ${format(addBusinessDays(maxDays))}`;
}

function updatePayButtonState() {
  const mode = state.config.paymentsMode;
  const hasItems = state.cart.length > 0;
  const canPay = hasItems && !state.submitting && (mode === 'stripe' || mode === 'demo');
  checkoutPayBtn.disabled = !canPay;
  checkoutPayBtn.classList.toggle('is-loading', state.submitting);
}

function setSubmitting(value) {
  state.submitting = value;
  if (value) {
    checkoutPayBtn.disabled = true;
    checkoutPayLabel.textContent =
      state.config.paymentsMode === 'stripe' ? 'Opening Stripe checkout…' : 'Placing demo order…';
    checkoutPayBtn.classList.add('is-loading');
  } else {
    checkoutPayLabel.textContent = payLabelForMode();
    checkoutPayBtn.classList.remove('is-loading');
    updatePayButtonState();
  }
}

function showCheckoutError(message) {
  if (!message) {
    checkoutError.hidden = true;
    checkoutError.textContent = '';
    return;
  }
  checkoutError.textContent = message;
  checkoutError.hidden = false;
}

function renderCheckoutSummary() {
  const method = currentDelivery();
  const totals = orderTotals(state.cart, method);
  const hasItems = totals.lines.length > 0;

  checkoutItems.innerHTML = totals.lines
    .map(
      (line) => `
        <li class="co-item">
          <img src="${line.color.image}" alt="" width="58" height="70" />
          <div class="co-item__info">
            <strong>${PRODUCT.name}</strong>
            <span>${line.color.name} · ${line.bundle.name}</span>
            <span>Qty ${line.qty}${line.bundle.units > 1 ? ` · ${line.bundle.units * line.qty} lamps` : ''}</span>
          </div>
          <span class="co-item__price">${money(line.lineTotal)}</span>
        </li>`,
    )
    .join('');

  coSubtotal.textContent = hasItems ? money(totals.subtotal) : '—';
  coShipping.textContent = !hasItems ? '—' : totals.shipping === 0 ? 'Free' : money(totals.shipping);
  coTotal.textContent = hasItems ? money(totals.total) : '$0';
  checkoutBtnTotal.textContent = hasItems ? money(totals.total) : '$0';
  standardShipPrice.textContent =
    totals.subtotal >= PRODUCT.freeShippingThreshold ? 'Free' : money(PRODUCT.flatShipping);
  deliveryNote.textContent = hasItems
    ? `Estimated arrival ${etaRange(method)} (includes 1–2 business days for dispatch).`
    : 'Choose a delivery method at checkout.';

  updatePayButtonState();
}

deliveryOptions.addEventListener('change', () => {
  showCheckoutError('');
  renderCheckoutSummary();
});

function goToCheckout(returnFocus) {
  if (!state.cart.length) {
    renderCart();
    openLayer(cartLayer);
    return;
  }

  showCheckoutError('');
  if (!state.submitting) checkoutPayLabel.textContent = payLabelForMode();
  renderCheckoutSummary();

  const focusTarget =
    returnFocus ||
    lastFocus.get(cartLayer) ||
    lastFocus.get(checkoutLayer) ||
    document.activeElement ||
    addToBagBtn;

  if (layerStack.includes(cartLayer)) closeLayer(cartLayer, { restoreFocus: false });
  openLayer(checkoutLayer, { returnFocus: focusTarget });
}

async function apiRequest(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      ...options,
    });
  } catch {
    throw new Error('We could not reach the checkout server. Check your connection and try again.');
  }
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message =
      body?.error ||
      (response.status === 429
        ? 'Too many attempts. Please wait a few minutes and try again.'
        : 'Something went wrong. Please try again.');
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function handlePay() {
  if (state.submitting) return;
  const mode = state.config.paymentsMode;
  if (mode !== 'stripe' && mode !== 'demo') return;
  if (!state.cart.length) {
    showCheckoutError('Your bag is empty. Add a Luma first.');
    return;
  }

  const delivery = currentDelivery();
  const items = state.cart.map(({ colorId, bundleId, qty }) => ({ colorId, bundleId, qty }));

  showCheckoutError('');
  setSubmitting(true);

  try {
    if (mode === 'stripe') {
      const data = await apiRequest('/api/checkout-session', {
        method: 'POST',
        body: JSON.stringify({ items, delivery }),
      });
      if (!data?.url) throw new Error('Stripe did not return a checkout link. Please try again.');
      checkoutPayLabel.textContent = 'Redirecting to Stripe…';
      srStatus.textContent = 'Opening secure Stripe checkout.';
      window.location.assign(data.url);
      // If the browser blocks the redirect for some reason, let the buyer try again.
      window.setTimeout(() => {
        if (document.visibilityState === 'visible' && state.submitting) {
          setSubmitting(false);
          showCheckoutError('The Stripe checkout page did not open. Please try again.');
        }
      }, 9000);
      return;
    }

    const data = await apiRequest('/api/demo-orders', {
      method: 'POST',
      body: JSON.stringify({ items, delivery }),
    });
    const order = data?.order;
    if (!order?.orderNumber) throw new Error('The demo order was not saved. Please try again.');
    state.cart = [];
    saveCart([]);
    clearCart();
    renderCart({ bump: true });
    srStatus.textContent = `Demo order ${order.orderNumber} placed. No payment was taken.`;
    window.location.assign(`/order/success?demo=${encodeURIComponent(order.orderNumber)}`);
  } catch (error) {
    setSubmitting(false);
    showCheckoutError(error.message);
    checkoutPayBtn.focus({ preventScroll: true });
  }
}

checkoutPayBtn.addEventListener('click', handlePay);

// Returning from Stripe with the browser Back button can restore this page from bfcache.
window.addEventListener('pageshow', (event) => {
  if (event.persisted && state.submitting) setSubmitting(false);
});

checkoutLayer.addEventListener('layer:hidden', () => {
  if (state.submitting) return;
  showCheckoutError('');
  checkoutPayLabel.textContent = payLabelForMode();
  updatePayButtonState();
});

$('.checkout__brand a').addEventListener('click', (event) => {
  event.preventDefault();
  closeLayer(checkoutLayer);
  window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
});

/* ---------- Info modal ---------- */
const infoTitle = $('#info-title');
const infoBody = $('#info-body');

function openPolicy(key) {
  const policy = POLICIES[key];
  if (!policy) return;
  const support = escapeHtml(state.config.supportEmail || 'hello@luma.example');
  infoTitle.textContent = policy.title;
  infoBody.innerHTML = policy.html.replaceAll('{{SUPPORT_EMAIL}}', support);
  openLayer(infoLayer);
}

infoLayer.addEventListener('layer:hidden', () => {
  infoBody.innerHTML = '';
});

/* ---------- Order success page ---------- */
const storefront = $('#storefront');
const successPage = $('#order-success-page');
const successContent = $('#order-success-content');
const success = {
  sessionId: null,
  demoNumber: null,
  attempts: 0,
  timer: null,
  settled: false,
};

function setSuccessContent(html) {
  successContent.innerHTML = html;
}

function renderSuccessLoading(title, message) {
  setSuccessContent(`
    <div class="success-card success-card--loading">
      <span class="success-spinner" aria-hidden="true"></span>
      <p class="eyebrow">Order status</p>
      <h1>${escapeHtml(title)}</h1>
      <p class="success-lede">${escapeHtml(message)}</p>
    </div>`);
}

function renderSuccessError(title, message, { retry = null } = {}) {
  const support = escapeHtml(state.config.supportEmail || 'hello@luma.example');
  setSuccessContent(`
    <div class="success-card success-card--error">
      <span class="success-mark success-mark--error" aria-hidden="true">
        <svg class="icon"><use href="#i-info"></use></svg>
      </span>
      <p class="eyebrow">Order status</p>
      <h1>${escapeHtml(title)}</h1>
      <p class="success-lede">${escapeHtml(message)}</p>
      <div class="success-actions">
        ${retry ? '<button class="btn btn--primary" type="button" id="success-retry">Check again</button>' : ''}
        <a class="btn btn--ghost" href="/#shop">Back to the shop</a>
      </div>
      <p class="success-help">
        Need help? Email <a href="mailto:${support}" data-support-email>${support}</a> with any questions.
      </p>
    </div>`);
  const retryBtn = $('#success-retry');
  if (retryBtn && retry) retryBtn.addEventListener('click', retry);
}

function renderSuccessOrder(order) {
  const isDemo = order.paymentMode === 'demo';
  const support = escapeHtml(state.config.supportEmail || 'hello@luma.example');
  const cur = order.currency || 'usd';
  const fmt = (cents) => money((Number(cents) || 0) / 100);

  const itemsHtml = (order.items || [])
    .map((item) => {
      const color = Object.values(COLORS).find((entry) => entry.name === item.colorName);
      return `
        <li class="success-item">
          ${
            color
              ? `<img src="${color.image}" alt="" width="54" height="64" />`
              : '<span class="success-item__blank" aria-hidden="true"></span>'
          }
          <div class="success-item__info">
            <strong>${escapeHtml(item.name)}</strong>
            <span>${escapeHtml(item.colorName)} · ${escapeHtml(item.bundleName)} · Qty ${Number(item.quantity)}</span>
          </div>
          <span class="success-item__price">${fmt(item.totalCents)}</span>
        </li>`;
    })
    .join('');

  const totalRows = [
    ['Subtotal', fmt(order.subtotalCents)],
    ['Shipping', order.shippingCents === 0 ? 'Free' : fmt(order.shippingCents)],
  ];
  if (order.discountCents > 0) totalRows.push(['Discount', `−${fmt(order.discountCents)}`]);
  if (order.taxCents > 0) totalRows.push(['Tax', fmt(order.taxCents)]);

  const infoRows = [];
  infoRows.push([
    'Delivery',
    order.deliveryMethod === 'express'
      ? 'Express · 2–4 business days after dispatch'
      : 'Standard · 5–8 business days after dispatch',
  ]);
  const receiptStatus = order.emails?.confirmation || null;
  const emailUpdates = Boolean(order.emailConfigured);
  if (!isDemo && order.email) {
    if (receiptStatus === 'sent') {
      infoRows.push(['Receipt', `Emailed to ${escapeHtml(order.email)}`]);
    } else if (receiptStatus === 'queued') {
      infoRows.push(['Receipt', `Sending to ${escapeHtml(order.email)}`]);
    } else {
      infoRows.push(['Receipt', 'Not sent by email']);
    }
  }
  if (!isDemo && order.shippingTo) infoRows.push(['Ships to', escapeHtml(order.shippingTo)]);

  const tracking = order.tracking;
  const trackingHtml =
    tracking && tracking.number
      ? `<div class="success-tracking">
          <div>
            <span>Tracking${tracking.carrier ? ` · ${escapeHtml(tracking.carrier)}` : ''}</span>
            <strong>${escapeHtml(tracking.number)}</strong>
          </div>
          ${
            tracking.url
              ? `<a class="btn btn--secondary btn--small" href="${escapeHtml(tracking.url)}" target="_blank" rel="noopener noreferrer">Track parcel</a>`
              : ''
          }
        </div>`
      : '';

  const headline = isDemo ? 'Your demo order is confirmed.' : 'Your golden hour is on its way.';
  let lede;
  if (isDemo) {
    lede =
      'Thanks for trying the preview. No payment was taken and nothing will ship. This order is saved in the local owner dashboard so you can test the fulfilment flow.';
  } else if (receiptStatus === 'sent' || receiptStatus === 'queued') {
    const receiptLine =
      receiptStatus === 'sent' ? 'We emailed your receipt to' : 'Your receipt is being emailed to';
    const trackingLine = emailUpdates
      ? ', and we will email your tracking link as soon as your Luma ships.'
      : '.';
    lede = `Payment received. ${receiptLine} <strong>${escapeHtml(order.email || 'your inbox')}</strong>${trackingLine}`;
  } else {
    // Never promise an email that was skipped, failed, or never queued.
    lede =
      'Payment received. Your order is confirmed below. Please keep your order number for your records, or email us if you need a receipt.';
  }

  setSuccessContent(`
    <section class="success-card">
      <span class="success-mark" aria-hidden="true"><svg class="icon"><use href="#i-check"></use></svg></span>
      <p class="eyebrow">${isDemo ? 'Demo order · No charge' : 'Order confirmed'}</p>
      <h1>${headline}</h1>
      <p class="success-lede">${lede}</p>

      <div class="success-meta">
        <div>
          <span>Order number</span>
          <strong>${escapeHtml(order.orderNumber)}</strong>
        </div>
        <div>
          <span>Estimated arrival</span>
          <strong>${escapeHtml(order.eta)}</strong>
        </div>
        <div>
          <span>${isDemo ? 'Total (not charged)' : 'Total paid'}</span>
          <strong>${fmt(order.totalCents)}</strong>
        </div>
      </div>

      ${trackingHtml}

      <div class="success-block">
        <h2>Your order</h2>
        <ul class="success-items">${itemsHtml}</ul>
        <div class="success-totals">
          ${totalRows
            .map(
              ([label, value]) =>
                `<div><span>${label}</span><span>${value}</span></div>`,
            )
            .join('')}
          <div class="success-totals__grand">
            <span>Total <small>${escapeHtml(String(cur).toUpperCase())}</small></span>
            <strong>${fmt(order.totalCents)}</strong>
          </div>
        </div>
      </div>

      <div class="success-block success-block--info">
        ${infoRows
          .map(
            ([label, value]) =>
              `<div class="success-info-row"><span>${label}</span><strong>${value}</strong></div>`,
          )
          .join('')}
      </div>

      ${
        isDemo
          ? '<p class="success-note">This was a preview order. No money was taken, no emails were sent, and no supplier was contacted.</p>'
          : '<p class="success-note">You have 30 nights to try Luma at home. If it is not your glow, email us with your order number for a prepaid return and a full refund.</p>'
      }

      <div class="success-actions">
        <a class="btn btn--primary" href="/#shop">Continue shopping ${icon('arrow-right')}</a>
        <a class="btn btn--ghost" href="/#faq">Shipping &amp; returns</a>
      </div>
      <p class="success-help">
        Questions about this order? Email <a href="mailto:${support}" data-support-email>${support}</a> and mention <strong>${escapeHtml(order.orderNumber)}</strong>.
      </p>
    </section>`);

  document.title = `Order ${order.orderNumber} · Luma`;
  srStatus.textContent = isDemo
    ? `Demo order ${order.orderNumber} confirmed. No payment was taken.`
    : `Order ${order.orderNumber} confirmed. Thank you for your payment.`;
}

function settleSuccess(order) {
  if (success.settled) return;
  success.settled = true;
  window.clearTimeout(success.timer);
  state.cart = [];
  clearCart();
  renderCart();
  renderSuccessOrder(order);
  window.scrollTo({ top: 0, behavior: 'auto' });
}

async function fetchSessionOrder() {
  success.attempts += 1;
  try {
    const response = await fetch(`/api/orders/session/${encodeURIComponent(success.sessionId)}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const body = await response.json().catch(() => null);

    if (response.status === 202) {
      if (success.attempts <= 12) {
        renderSuccessLoading(
          'Confirming your payment…',
          'This usually takes a few seconds. Please keep this page open while Stripe confirms your order.',
        );
        success.timer = window.setTimeout(fetchSessionOrder, 1500);
      } else {
        renderSuccessError(
          'Your payment is still processing',
          'Stripe has not confirmed the payment yet. If you completed checkout, check your email for a receipt, then press “Check again” in a moment.',
          { retry: () => startSessionLookup() },
        );
      }
      return;
    }

    if (!response.ok || !body?.order) {
      renderSuccessError(
        'We could not find that order',
        response.status === 404
          ? 'This order link has expired or does not exist. If you were charged, check your email for your receipt or contact us with the charge date.'
          : body?.error || 'We could not load your order right now. Please try again in a moment.',
        { retry: () => startSessionLookup() },
      );
      return;
    }

    settleSuccess(body.order);
  } catch {
    if (success.attempts < 4) {
      success.timer = window.setTimeout(fetchSessionOrder, 1500);
    } else {
      renderSuccessError(
        'Connection problem',
        'We could not reach the store to confirm your order. Check your connection and press “Check again”.',
        { retry: () => startSessionLookup() },
      );
    }
  }
}

function startSessionLookup() {
  success.settled = false;
  success.attempts = 0;
  window.clearTimeout(success.timer);
  renderSuccessLoading('Confirming your order…', 'Hang tight while we check your payment with Stripe.');
  fetchSessionOrder();
}

async function fetchDemoOrder() {
  try {
    const response = await fetch(
      `/api/orders/demo/${encodeURIComponent(success.demoNumber)}`,
      { headers: { Accept: 'application/json' }, cache: 'no-store' },
    );
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.order) {
      renderSuccessError(
        'We could not find that demo order',
        'The demo order may have been removed. Go back to the shop to place another one.',
      );
      return;
    }
    settleSuccess(body.order);
  } catch {
    renderSuccessError(
      'Connection problem',
      'We could not reach the store to load your demo order. Check your connection and reload this page.',
    );
  }
}

async function initSuccessPage() {
  document.body.classList.add('is-success');
  storefront.hidden = true;
  successPage.hidden = false;
  try {
    window.scrollTo({ top: 0, behavior: 'auto' });
  } catch {
    // Ignore scroll errors in older browsers.
  }

  await configPromise;

  if (success.demoNumber) {
    document.title = 'Demo order · Luma';
    fetchDemoOrder();
  } else if (success.sessionId) {
    document.title = 'Order confirmed · Luma';
    if (!/^cs_(test|live)_[A-Za-z0-9_]{4,220}$/.test(success.sessionId)) {
      renderSuccessError(
        'We could not find that order',
        'This order link is missing a valid Stripe reference. Check your receipt email or contact us for help.',
      );
      return;
    }
    fetchSessionOrder();
  } else {
    renderSuccessError(
      'Missing order reference',
      'This link does not include an order. If you just paid, check your email for your receipt, or contact us and we will find your order.',
    );
  }
}

/* ---------- Init ---------- */
$('#year').textContent = String(new Date().getFullYear());
$('#success-year').textContent = String(new Date().getFullYear());

renderSwatches();
renderBundles();
syncProduct();
renderCart();
renderCheckoutSummary();

// Warm up the two non-critical gallery images so switching feels instant.
['/images/detail.jpg', '/images/lifestyle-dusk.jpg'].forEach((src) => {
  const preload = new Image();
  preload.src = src;
});

const isSuccessRoute = window.location.pathname.replace(/\/+$/, '') === '/order/success';
const successParams = new URLSearchParams(window.location.search);
success.sessionId = successParams.get('session_id');
success.demoNumber = successParams.get('demo');

const configPromise = loadConfig();

if (isSuccessRoute) {
  initSuccessPage();
} else {
  configPromise.then(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('checkout') === 'cancelled') {
      url.searchParams.delete('checkout');
      const query = url.searchParams.toString();
      window.history.replaceState(null, '', `${url.pathname}${query ? `?${query}` : ''}${url.hash}`);
      toast('Payment cancelled. Your bag is still saved.');
      if (url.hash === '#shop') {
        window.requestAnimationFrame(() => {
          $('#shop').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
        });
      }
    }
  });
}

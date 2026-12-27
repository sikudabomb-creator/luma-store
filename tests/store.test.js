import test from 'node:test';
import assert from 'node:assert/strict';
import { csvCell } from '../server/app.js';
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  RESEND_KEY,
  SUPPLIER_SECRET,
  WEBHOOK_SECRET,
  adminAuthHeader,
  delay,
  jsonRequest,
  paidSession,
  postWebhook,
  signStripePayload,
  startResendMock,
  startStore,
  startStripeMock,
  startSupplierMock,
  waitFor,
  webhookEvent,
} from './helpers.js';

function stripeEnv(stripe, extra = {}) {
  return {
    STRIPE_SECRET_KEY: 'sk_test_luma_mock_key',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_API_HOST: '127.0.0.1',
    STRIPE_API_PORT: String(stripe.port),
    STRIPE_API_PROTOCOL: 'http',
    ...extra,
  };
}

async function adminOrder(store, id) {
  return jsonRequest(`${store.baseUrl}/api/admin/orders/${id}`, {
    headers: { Authorization: adminAuthHeader },
  });
}

test('demo mode: config, demo order, lookup, admin auth, demo fulfilment and CSV', async (t) => {
  const store = await startStore({
    STRIPE_SECRET_KEY: '',
    STRIPE_WEBHOOK_SECRET: '',
    RESEND_API_KEY: '',
    OWNER_EMAIL: '',
  });
  t.after(() => store.close());

  const config = await jsonRequest(`${store.baseUrl}/api/config`);
  assert.equal(config.status, 200);
  assert.equal(config.json.paymentsMode, 'demo');
  assert.equal(config.json.supportEmail, 'help@luma.test');
  assert.equal(config.json.freeShippingThreshold, 4500);
  assert.ok(!config.text.includes('sk_'));
  assert.ok(!config.text.includes('re_'));

  assert.equal((await jsonRequest(`${store.baseUrl}/api/health`)).json.ok, true);

  const created = await jsonRequest(`${store.baseUrl}/api/demo-orders`, {
    method: 'POST',
    body: {
      items: [{ colorId: 'olive', bundleId: 'pair', qty: 1 }],
      delivery: 'standard',
      totalCents: 1,
      price: 1,
    },
  });
  assert.equal(created.status, 201);
  const order = created.json.order;
  assert.match(order.orderNumber, /^LUM-[A-Z0-9]{7}$/);
  assert.equal(order.paymentMode, 'demo');
  assert.equal(order.status, 'demo');
  assert.equal(order.subtotalCents, 7200);
  assert.equal(order.shippingCents, 0);
  assert.equal(order.totalCents, 7200);
  assert.equal(order.email, null);
  assert.equal(order.customerName, null);
  assert.equal(order.items.length, 1);
  assert.equal(order.items[0].bundleName, 'Two Lumas');
  assert.equal(order.items[0].colorName, 'Olive');
  assert.ok(order.eta.includes('–'));

  const lookup = await jsonRequest(`${store.baseUrl}/api/orders/demo/${order.orderNumber}`);
  assert.equal(lookup.status, 200);
  assert.equal(lookup.json.order.orderNumber, order.orderNumber);
  assert.equal(lookup.json.order.totalCents, 7200);

  assert.equal((await jsonRequest(`${store.baseUrl}/api/orders/demo/LUM-ZZZZZZZ`)).status, 404);
  assert.equal((await jsonRequest(`${store.baseUrl}/api/orders/demo/NOT-AN-ORDER`)).status, 400);
  assert.equal((await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_demo_1234`)).status, 404);

  const invalidDemo = await jsonRequest(`${store.baseUrl}/api/demo-orders`, {
    method: 'POST',
    body: { items: [{ colorId: 'terracotta', bundleId: 'not-real', qty: 1 }] },
  });
  assert.equal(invalidDemo.status, 400);

  // The Vite dev proxy adds X-Forwarded-For from loopback; rate limiting must accept it without errors.
  const rateLimitErrors = [];
  const originalConsoleError = console.error;
  console.error = (...args) => rateLimitErrors.push(args.map(String).join(' '));
  try {
    await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_proxy_check`, {
      headers: { 'X-Forwarded-For': '203.0.113.25' },
    });
  } finally {
    console.error = originalConsoleError;
  }
  assert.ok(!rateLimitErrors.some((line) => line.includes('ERR_ERL_UNEXPECTED_X_FORWARDED_FOR')));

  // Admin auth
  const noAuth = await fetch(`${store.baseUrl}/api/admin/orders`);
  assert.equal(noAuth.status, 401);
  assert.match(noAuth.headers.get('www-authenticate'), /^Basic realm="Luma Orders"/);
  const wrongAuth = await fetch(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${ADMIN_USER}:wrong`).toString('base64') },
  });
  assert.equal(wrongAuth.status, 401);
  const wrongUser = await fetch(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: 'Basic ' + Buffer.from(`nobody:${ADMIN_PASSWORD}`).toString('base64') },
  });
  assert.equal(wrongUser.status, 401);

  const adminHtml = await fetch(`${store.baseUrl}/admin`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(adminHtml.status, 200);
  assert.match(adminHtml.headers.get('content-type'), /text\/html/);
  assert.ok((await adminHtml.text()).includes('Owner dashboard'));

  // Cross-origin browser POSTs to admin routes are rejected; same-origin requests work.
  const orderId = (await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: adminAuthHeader },
  })).json.orders[0].id;
  const crossOrigin = await fetch(`${store.baseUrl}/api/admin/orders/${orderId}/retry-emails`, {
    method: 'POST',
    headers: { Authorization: adminAuthHeader, Origin: 'https://evil.example' },
  });
  assert.equal(crossOrigin.status, 403);
  const sameOrigin = await fetch(`${store.baseUrl}/api/admin/orders/${orderId}/retry-emails`, {
    method: 'POST',
    headers: { Authorization: adminAuthHeader, Origin: store.baseUrl },
  });
  assert.equal(sameOrigin.status, 200);

  const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(list.status, 200);
  assert.equal(list.json.setup.paymentsMode, 'demo');
  assert.equal(list.json.setup.emailConfigured, false);
  assert.equal(list.json.setup.supplierConfigured, false);
  assert.equal(list.json.orders.length, 1);
  assert.equal(list.json.stats.demoOrders, 1);
  assert.equal(list.json.stats.paidOrders, 0);

  const admin = await adminOrder(store, list.json.orders[0].id);
  assert.equal(admin.status, 200);
  assert.deepEqual(
    admin.json.order.events.map((event) => event.type),
    ['order.demo'],
  );
  assert.equal(admin.json.order.emails.length, 0);

  // Demo order can be marked fulfilled without tracking, and queues no email.
  const fulfilled = await jsonRequest(
    `${store.baseUrl}/api/admin/orders/${list.json.orders[0].id}/fulfill`,
    { method: 'POST', body: {}, headers: { Authorization: adminAuthHeader } },
  );
  assert.equal(fulfilled.status, 200);
  assert.equal(fulfilled.json.order.status, 'fulfilled');
  assert.equal(fulfilled.json.order.fulfillmentStatus, 'fulfilled');
  assert.equal(fulfilled.json.order.emails.length, 0);
  assert.equal(fulfilled.json.order.trackingNumber, null);

  const fulfilAgain = await jsonRequest(
    `${store.baseUrl}/api/admin/orders/${list.json.orders[0].id}/fulfill`,
    { method: 'POST', body: {}, headers: { Authorization: adminAuthHeader } },
  );
  assert.equal(fulfilAgain.status, 409);

  const csv = await fetch(`${store.baseUrl}/api/admin/export.csv`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /attachment; filename="luma-orders-\d{4}-\d{2}-\d{2}\.csv"/);
  const csvText = await csv.text();
  assert.ok(csvText.includes(order.orderNumber));
  assert.ok(csvText.includes('1 x Luma Arc (Olive, Two Lumas)'));
  assert.ok(csvText.includes('demo'));
  assert.ok(csvText.includes('72.00'));
});

test('production without keys: checkout unavailable and admin disabled without a password', async (t) => {
  const store = await startStore({
    NODE_ENV: 'production',
    APP_URL: 'https://luma.test',
    STRIPE_SECRET_KEY: '',
    STRIPE_WEBHOOK_SECRET: '',
    RESEND_API_KEY: '',
    ADMIN_PASSWORD: '',
  });
  t.after(() => store.close());

  const config = await jsonRequest(`${store.baseUrl}/api/config`);
  assert.equal(config.status, 200);
  assert.equal(config.json.paymentsMode, 'unavailable');

  const checkout = await jsonRequest(`${store.baseUrl}/api/checkout-session`, {
    method: 'POST',
    body: { items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 1 }] },
  });
  assert.equal(checkout.status, 503);

  const demo = await jsonRequest(`${store.baseUrl}/api/demo-orders`, {
    method: 'POST',
    body: { items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 1 }] },
  });
  assert.equal(demo.status, 403);

  const admin = await fetch(`${store.baseUrl}/admin`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(admin.status, 503);
  assert.match(await admin.text(), /ADMIN_PASSWORD/);

  const adminApi = await fetch(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(adminApi.status, 503);

  const webhook = await postWebhook(store.baseUrl, webhookEvent('evt_no_stripe', 'checkout.session.completed', paidSession()));
  assert.equal(webhook.status, 503);
});

test('Stripe checkout session: server-side prices, delivery, metadata and validation', async (t) => {
  const stripe = await startStripeMock();
  const resend = await startResendMock();
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: RESEND_KEY,
      RESEND_API_BASE: resend.url,
      STRIPE_PUBLISHABLE_KEY: 'pk_test_public',
    }),
  );
  t.after(() => store.close());
  t.after(() => resend.close());
  t.after(() => stripe.close());

  const config = await jsonRequest(`${store.baseUrl}/api/config`);
  assert.equal(config.json.paymentsMode, 'stripe');
  assert.equal(config.json.stripeLive, false);
  assert.equal(config.json.webhookConfigured, true);
  assert.ok(!config.text.includes('sk_test'));
  assert.ok(!config.text.includes(RESEND_KEY));

  const demo = await jsonRequest(`${store.baseUrl}/api/demo-orders`, {
    method: 'POST',
    body: { items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 1 }] },
  });
  assert.equal(demo.status, 403);

  // Client-sent prices are ignored.
  const express = await jsonRequest(`${store.baseUrl}/api/checkout-session`, {
    method: 'POST',
    body: {
      items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 2, price: 1, unitAmount: 1 }],
      delivery: 'express',
      totalCents: 1,
      price: 1,
    },
  });
  assert.equal(express.status, 200);
  assert.match(express.json.id, /^cs_test_created_/);
  assert.ok(express.json.url.startsWith('https://checkout.stripe.test/c/pay/'));

  const creates = () => stripe.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');
  assert.equal(creates().length, 1);
  const first = creates()[0].params;
  assert.equal(first.mode, 'payment');
  assert.equal(first['line_items[0][price_data][currency]'], 'usd');
  assert.equal(first['line_items[0][price_data][unit_amount]'], '3900');
  assert.equal(first['line_items[0][price_data][product_data][name]'], 'Luma Arc — Terracotta');
  assert.equal(first['line_items[0][quantity]'], '2');
  assert.equal(first['shipping_options[0][shipping_rate_data][type]'], 'fixed_amount');
  assert.equal(first['shipping_options[0][shipping_rate_data][fixed_amount][amount]'], '1200');
  assert.equal(first['shipping_options[0][shipping_rate_data][delivery_estimate][minimum][value]'], '2');
  assert.equal(first['metadata[delivery_method]'], 'express');
  assert.equal(first['metadata[items]'], '[["terracotta","solo",2]]');
  assert.equal(first['payment_intent_data[metadata][delivery_method]'], 'express');
  assert.equal(first['phone_number_collection[enabled]'], 'true');
  assert.equal(first['shipping_address_collection[allowed_countries][0]'], 'US');
  assert.equal(first['shipping_address_collection[allowed_countries][1]'], 'CA');
  assert.equal(
    first.success_url,
    'http://127.0.0.1:5173/order/success?session_id={CHECKOUT_SESSION_ID}',
  );
  assert.equal(first.cancel_url, 'http://127.0.0.1:5173/?checkout=cancelled#shop');
  assert.equal(first['automatic_tax[enabled]'], 'false');
  assert.equal(first['allow_promotion_codes'], 'false');
  assert.equal(first['shipping_options[0][shipping_rate_data][fixed_amount][amount]'], '1200');

  // Standard shipping is free once the subtotal reaches $45.
  const standard = await jsonRequest(`${store.baseUrl}/api/checkout-session`, {
    method: 'POST',
    body: {
      items: [
        { colorId: 'terracotta', bundleId: 'pair', qty: 1 },
        { colorId: 'oat', bundleId: 'solo', qty: 2 },
      ],
      delivery: 'standard',
    },
  });
  assert.equal(standard.status, 200);
  const second = creates()[1].params;
  assert.equal(second['line_items[0][price_data][unit_amount]'], '7200');
  assert.equal(second['line_items[0][quantity]'], '1');
  assert.equal(second['line_items[1][price_data][unit_amount]'], '3900');
  assert.equal(second['line_items[1][price_data][product_data][name]'], 'Luma Arc — Oat');
  assert.equal(second['line_items[1][quantity]'], '2');
  assert.equal(second['shipping_options[0][shipping_rate_data][fixed_amount][amount]'], '0');
  assert.equal(second['metadata[delivery_method]'], 'standard');
  assert.equal(second['metadata[items]'], '[["terracotta","pair",1],["oat","solo",2]]');

  const badPayloads = [
    {},
    { items: [] },
    { items: [{ colorId: 'terracotta', bundleId: 'ghost', qty: 1 }] },
    { items: [{ colorId: 'ghost', bundleId: 'solo', qty: 1 }] },
    { items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 0 }] },
    { items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 21 }] },
    { items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 1.5 }] },
    {
      items: [
        { colorId: 'terracotta', bundleId: 'pair', qty: 20 },
        { colorId: 'oat', bundleId: 'pair', qty: 11 },
      ],
    },
  ];
  for (const payload of badPayloads) {
    const result = await jsonRequest(`${store.baseUrl}/api/checkout-session`, {
      method: 'POST',
      body: payload,
    });
    assert.equal(result.status, 400, `Expected 400 for ${JSON.stringify(payload)}`);
  }
  assert.equal(creates().length, 2, 'Invalid payloads must not create Stripe sessions');
});

test('Stripe webhook: signature check, idempotency, order record, supplier dispatch and emails', async (t) => {
  const stripe = await startStripeMock();
  const resend = await startResendMock();
  const supplier = await startSupplierMock();
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: RESEND_KEY,
      RESEND_API_BASE: resend.url,
      SUPPLIER_WEBHOOK_URL: `${supplier.url}/orders`,
      SUPPLIER_WEBHOOK_SECRET: SUPPLIER_SECRET,
      SUPPLIER_NAME: 'Test Fulfilment Co',
    }),
  );
  t.after(() => store.close());
  t.after(() => supplier.close());
  t.after(() => resend.close());
  t.after(() => stripe.close());

  const session = paidSession({
    id: 'cs_test_webhook_1',
    payment_intent: 'pi_test_webhook_1',
    customer_details: {
      email: 'buyer@example.com',
      name: 'Jane <b>Buyer</b>',
      phone: '+15551234567',
    },
    collected_information: {
      shipping_details: {
        name: 'Jane <b>Buyer</b>',
        address: {
          line1: '1 Test Street',
          line2: 'Apt 2',
          city: 'Portland',
          state: 'OR',
          postal_code: '97205',
          country: 'US',
        },
      },
    },
    amount_subtotal: 3900,
    amount_total: 4595,
    total_details: { amount_shipping: 495, amount_tax: 300, amount_discount: 100 },
  });
  const event = webhookEvent('evt_paid_1', 'checkout.session.completed', session);

  const badSignature = await postWebhook(store.baseUrl, event, {
    signature: 't=123,v1=deadbeef',
  });
  assert.equal(badSignature.status, 400);
  assert.equal(resend.requests.length, 0);

  const good = await postWebhook(store.baseUrl, event);
  assert.equal(good.status, 200);
  assert.deepEqual(await good.json(), { received: true });

  const list = await waitFor(
    async () => {
      const response = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
        headers: { Authorization: adminAuthHeader },
      });
      return response.json.orders.length === 1 ? response : null;
    },
    { label: 'order list' },
  );
  assert.equal(list.json.orders.length, 1);
  assert.equal(list.json.setup.supplierConfigured, true);
  assert.equal(list.json.setup.supplierName, 'Test Fulfilment Co');
  assert.equal(list.json.stats.paidOrders, 1);
  assert.equal(list.json.stats.revenueCents, 4595);
  assert.equal(list.json.stats.processingOrders, 1);
  const orderId = list.json.orders[0].id;
  const orderNumber = list.json.orders[0].orderNumber;
  assert.match(orderNumber, /^LUM-[A-Z0-9]{7}$/);

  const full = await waitFor(
    async () => {
      const response = await adminOrder(store, orderId);
      const order = response.json.order;
      const emailsDone = order.emails.length === 2 && order.emails.every((email) => email.status === 'sent');
      return order.supplierStatus === 'submitted' && emailsDone ? order : null;
    },
    { label: 'emails and supplier dispatch' },
  );

  assert.equal(full.paymentMode, 'stripe');
  assert.equal(full.paymentStatus, 'paid');
  assert.equal(full.status, 'processing');
  assert.equal(full.email, 'buyer@example.com');
  assert.equal(full.customerName, 'Jane <b>Buyer</b>');
  assert.equal(full.phone, '+15551234567');
  assert.equal(full.shipping.line1, '1 Test Street');
  assert.equal(full.shipping.postalCode, '97205');
  assert.equal(full.stripeSessionId, 'cs_test_webhook_1');
  assert.equal(full.stripePaymentIntentId, 'pi_test_webhook_1');
  assert.equal(full.subtotalCents, 3900);
  assert.equal(full.shippingCents, 495);
  assert.equal(full.taxCents, 300);
  assert.equal(full.discountCents, 100);
  assert.equal(full.totalCents, 4595);
  assert.equal(full.items.length, 1);
  assert.equal(full.items[0].sku, 'terracotta_solo');
  assert.equal(full.items[0].bundleName, 'One Luma');
  assert.equal(full.items[0].unitCents, 3900);
  assert.equal(full.items[0].totalCents, 3900);
  assert.equal(full.supplierStatus, 'submitted');
  assert.equal(full.supplierReference, 'SUP-4242');
  assert.equal(full.supplierStatus === 'submitted' ? full.emails.every((e) => e.providerId) : false, true);
  const eventTypes = full.events.map((entry) => entry.type);
  assert.ok(eventTypes.includes('order.paid'));
  assert.ok(eventTypes.includes('supplier'));
  assert.match(full.events[0].message, /Payment confirmed by Stripe/);

  // Emails: customer confirmation + owner alert.
  assert.equal(resend.requests.length, 2);
  const customerEmail = resend.requests.find((request) => request.body.to[0] === 'buyer@example.com');
  const ownerEmail = resend.requests.find((request) => request.body.to[0] === 'owner@luma.test');
  assert.ok(customerEmail, 'customer confirmation email was sent');
  assert.ok(ownerEmail, 'owner notification email was sent');
  assert.equal(customerEmail.body.from, 'Luma <orders@luma.test>');
  assert.equal(customerEmail.body.reply_to, 'help@luma.test');
  assert.ok(customerEmail.body.subject.includes(orderNumber));
  assert.ok(customerEmail.body.subject.toLowerCase().includes('confirmed'));
  assert.ok(customerEmail.body.html.includes('Jane &lt;b&gt;Buyer&lt;/b&gt;'));
  assert.ok(!customerEmail.body.html.includes('<b>Buyer</b>'), 'customer name is HTML-escaped');
  assert.ok(customerEmail.body.html.includes('1 Test Street'));
  assert.ok(customerEmail.body.html.includes('$45.95'));
  assert.ok(customerEmail.body.html.includes('$3.00'));
  assert.ok(customerEmail.body.html.includes('$1.00'));
  assert.ok(customerEmail.body.text.includes(orderNumber));
  assert.ok(ownerEmail.body.subject.includes(`New Luma order ${orderNumber}`));
  assert.ok(ownerEmail.body.html.includes('/admin'));
  assert.ok(ownerEmail.body.html.includes('Jane &lt;b&gt;Buyer&lt;/b&gt;'));
  assert.ok(!ownerEmail.body.html.includes('<b>Buyer</b>'));
  assert.ok(ownerEmail.body.text.includes('Test Fulfilment Co') === false); // owner email has order data, not supplier config

  // Supplier webhook payload and HMAC signature.
  assert.equal(supplier.requests.length, 1);
  const supplierRequest = supplier.requests[0];
  assert.equal(supplierRequest.signatureValid, true);
  assert.equal(supplierRequest.headers['x-luma-event'], 'order.paid');
  assert.equal(supplierRequest.body.event, 'order.paid');
  assert.equal(supplierRequest.body.order.orderNumber, orderNumber);
  assert.equal(supplierRequest.body.order.customer.email, 'buyer@example.com');
  assert.equal(supplierRequest.body.order.shipping.postalCode, '97205');
  assert.equal(supplierRequest.body.order.deliveryMethod, 'standard');
  assert.equal(supplierRequest.body.order.totalCents, 4595);
  assert.deepEqual(supplierRequest.body.order.items[0], {
    sku: 'terracotta_solo',
    name: 'Luma Arc',
    color: 'Terracotta',
    bundle: 'One Luma',
    includes: '1 × Luma Arc · USB-C cable · linen pouch',
    quantity: 1,
  });

  // Replayed event ID is acknowledged but not processed again.
  const replay = await postWebhook(store.baseUrl, event);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { received: true, duplicate: true });

  // A different event for the same session is also idempotent (no duplicate order/emails/supplier call).
  const sameSession = await postWebhook(
    store.baseUrl,
    webhookEvent('evt_paid_1_other', 'checkout.session.completed', session),
  );
  assert.equal(sameSession.status, 200);
  await delay(150);

  // Unpaid completed sessions (async payment pending) create no order.
  const unpaid = await postWebhook(
    store.baseUrl,
    webhookEvent('evt_unpaid_1', 'checkout.session.completed', {
      ...session,
      id: 'cs_test_async_unpaid_1',
      payment_status: 'unpaid',
    }),
  );
  assert.equal(unpaid.status, 200);
  await delay(100);

  const after = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(after.json.orders.length, 1);
  assert.equal(resend.requests.length, 2);
  assert.equal(supplier.requests.length, 1);

  // Public success-page lookup masks PII.
  const publicOrder = await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_webhook_1`);
  assert.equal(publicOrder.status, 200);
  assert.equal(publicOrder.json.order.orderNumber, orderNumber);
  assert.equal(publicOrder.json.order.email, 'b***@example.com');
  assert.equal(publicOrder.json.order.shippingTo, 'Portland, OR, US');
  assert.equal(publicOrder.json.order.totalCents, 4595);
  assert.ok(publicOrder.json.order.eta.includes('–'));
  assert.equal(publicOrder.json.order.emailConfigured, true);
  assert.equal(publicOrder.json.order.emails.confirmation, 'sent');
  assert.equal(publicOrder.json.order.emails.shipping, null);
  assert.ok(!publicOrder.text.includes('buyer@example.com'));
  assert.ok(!publicOrder.text.includes('1 Test Street'));
  assert.ok(!publicOrder.text.includes('97205'));

  // Stored customer data stays intact in the database for the owner.
  const stored = await adminOrder(store, orderId);
  assert.equal(stored.json.order.email, 'buyer@example.com');
});

test('success-page reconciliation: retrieves pending/paid sessions, falls back to computed totals, dedupes', async (t) => {
  const stripe = await startStripeMock();
  const resend = await startResendMock();
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: RESEND_KEY,
      RESEND_API_BASE: resend.url,
    }),
  );
  t.after(() => store.close());
  t.after(() => resend.close());
  t.after(() => stripe.close());

  const computedSession = paidSession({
    id: 'cs_test_reconcile_1',
    payment_intent: 'pi_test_reconcile_1',
    metadata: { delivery_method: 'express', items: '[["oat","pair",1]]' },
  });
  delete computedSession.amount_subtotal;
  delete computedSession.amount_total;
  delete computedSession.total_details;
  stripe.putSession(computedSession);

  const reconciled = await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_reconcile_1`);
  assert.equal(reconciled.status, 200);
  const order = reconciled.json.order;
  assert.equal(order.paymentMode, 'stripe');
  assert.equal(order.subtotalCents, 7200);
  assert.equal(order.shippingCents, 1200);
  assert.equal(order.totalCents, 8400);
  assert.equal(order.items[0].colorName, 'Oat');
  assert.equal(order.items[0].bundleName, 'Two Lumas');
  assert.equal(order.items[0].quantity, 1);
  assert.equal(order.email, 'b***@example.com');
  assert.equal(order.deliveryMethod, 'express');

  const retrieves = () =>
    stripe.requests.filter((request) => request.method === 'GET' && request.path === '/v1/checkout/sessions/cs_test_reconcile_1').length;
  assert.equal(retrieves(), 1);

  const again = await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_reconcile_1`);
  assert.equal(again.status, 200);
  assert.equal(again.json.order.orderNumber, order.orderNumber);
  assert.equal(retrieves(), 1, 'The second lookup is served from the database');

  const paidOrderId = await waitFor(
    async () => {
      const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
        headers: { Authorization: adminAuthHeader },
      });
      const row = list.json.orders[0];
      if (!row) return null;
      const full = await adminOrder(store, row.id);
      return full.json.order.emails.length === 2 && full.json.order.emails.every((e) => e.status === 'sent')
        ? full.json.order.id
        : null;
    },
    { label: 'reconciled order emails' },
  );
  assert.ok(paidOrderId);

  // A completed event arriving after reconciliation must not duplicate the order.
  const event = webhookEvent('evt_reconcile_late', 'checkout.session.completed', computedSession);
  assert.equal((await postWebhook(store.baseUrl, event)).status, 200);
  await delay(120);

  stripe.putSession(
    paidSession({
      id: 'cs_test_pending_1',
      payment_status: 'unpaid',
      status: 'open',
      metadata: { delivery_method: 'standard', items: '[["terracotta","solo",1]]' },
    }),
  );
  const pending = await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_pending_1`);
  assert.equal(pending.status, 202);
  assert.deepEqual(pending.json, { status: 'pending' });

  assert.equal((await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_does_not_exist`)).status, 404);
  assert.equal((await jsonRequest(`${store.baseUrl}/api/orders/session/not-a-session`)).status, 400);

  const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(list.json.orders.length, 1);
  assert.equal(list.json.stats.paidOrders, 1);
  assert.equal(list.json.stats.revenueCents, 8400);
  assert.equal(resend.requests.length, 2);
});

test('fulfilment: tracking rules, shipping email, CSV export and refund handling', async (t) => {
  const stripe = await startStripeMock();
  const resend = await startResendMock();
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: RESEND_KEY,
      RESEND_API_BASE: resend.url,
    }),
  );
  t.after(() => store.close());
  t.after(() => resend.close());
  t.after(() => stripe.close());

  const session = paidSession({
    id: 'cs_test_fulfil_1',
    payment_intent: 'pi_test_fulfil_1',
    amount_subtotal: 3900,
    amount_total: 4395,
    total_details: { amount_shipping: 495, amount_tax: 0, amount_discount: 0 },
  });
  const paid = await postWebhook(store.baseUrl, webhookEvent('evt_fulfil_paid', 'checkout.session.completed', session));
  assert.equal(paid.status, 200);

  const getOrder = async () => {
    const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
      headers: { Authorization: adminAuthHeader },
    });
    const row = list.json.orders[0];
    if (!row) return null;
    return (await adminOrder(store, row.id)).json.order;
  };
  const before = await waitFor(
    async () => {
      const order = await getOrder();
      return order && order.emails.length === 2 && order.emails.every((e) => e.status === 'sent') ? order : null;
    },
    { label: 'paid order emails' },
  );
  const orderId = before.id;
  const orderNumber = before.orderNumber;
  const fulfilUrl = `${store.baseUrl}/api/admin/orders/${orderId}/fulfill`;
  const auth = { Authorization: adminAuthHeader };

  assert.equal((await jsonRequest(fulfilUrl, { method: 'POST', body: {}, headers: auth })).status, 400);
  assert.equal(
    (await jsonRequest(fulfilUrl, { method: 'POST', body: { trackingNumber: 'abc' }, headers: auth })).status,
    400,
  );
  assert.equal(
    (
      await jsonRequest(fulfilUrl, {
        method: 'POST',
        body: { trackingNumber: '9400111899223344556677', trackingUrl: 'javascript:alert(1)' },
        headers: auth,
      })
    ).status,
    400,
  );
  assert.equal((await jsonRequest(`${store.baseUrl}/api/admin/orders/does-not-exist/fulfill`, { method: 'POST', body: { trackingNumber: '12345' }, headers: auth })).status, 404);

  const fulfil = await jsonRequest(fulfilUrl, {
    method: 'POST',
    body: { trackingNumber: '9400111899223344556677', trackingCarrier: 'USPS' },
    headers: auth,
  });
  assert.equal(fulfil.status, 200);
  const fulfilled = fulfil.json.order;
  assert.equal(fulfilled.status, 'fulfilled');
  assert.equal(fulfilled.fulfillmentStatus, 'fulfilled');
  assert.equal(fulfilled.trackingNumber, '9400111899223344556677');
  assert.equal(fulfilled.trackingCarrier, 'USPS');
  assert.equal(
    fulfilled.trackingUrl,
    'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223344556677',
  );
  assert.ok(fulfilled.fulfilledAt);
  assert.ok(fulfilled.emails.some((email) => email.kind === 'shipping_confirmation'));

  const afterFulfil = await waitFor(
    async () => {
      const order = await getOrder();
      return order.emails.length === 3 && order.emails.every((e) => e.status === 'sent') ? order : null;
    },
    { label: 'shipping email' },
  );
  assert.equal(afterFulfil.emails.filter((e) => e.kind === 'shipping_confirmation').length, 1);
  assert.equal(resend.requests.length, 3);
  const shippingEmail = resend.requests.find((request) => request.body.subject.includes('has shipped'));
  assert.ok(shippingEmail);
  assert.deepEqual(shippingEmail.body.to, ['buyer@example.com']);
  assert.ok(shippingEmail.body.subject.includes(orderNumber));
  assert.ok(shippingEmail.body.html.includes('9400111899223344556677'));
  assert.ok(shippingEmail.body.html.includes('tools.usps.com'));
  assert.ok(shippingEmail.body.html.includes('USPS'));
  assert.ok(shippingEmail.body.text.includes('9400111899223344556677'));

  const secondFulfil = await jsonRequest(fulfilUrl, {
    method: 'POST',
    body: { trackingNumber: '9999999999' },
    headers: auth,
  });
  assert.equal(secondFulfil.status, 409);

  const csv = await fetch(`${store.baseUrl}/api/admin/export.csv`, { headers: auth });
  assert.equal(csv.status, 200);
  const csvText = await csv.text();
  const lines = csvText.split('\r\n');
  assert.ok(lines[0].startsWith('Order number,Placed at,Status,Payment,Customer,Email,Phone,Shipping address'));
  assert.ok(csvText.includes(orderNumber));
  assert.ok(csvText.includes('buyer@example.com'));
  assert.ok(csvText.includes('"Jane Buyer, 1 Test Street, Apt 2, Portland, OR, 97205, US"'));
  assert.ok(csvText.includes('1 x Luma Arc (Terracotta, One Luma)'));
  assert.ok(csvText.includes('39.00,4.95,0.00,0.00,43.95,0.00,USD'));
  assert.ok(csvText.includes('9400111899223344556677'));
  assert.ok(csvText.includes('tools.usps.com'));

  // Tracking can be corrected after fulfilment; a new shipping email is queued and sent.
  const trackingUpdate = await jsonRequest(`${store.baseUrl}/api/admin/orders/${orderId}/tracking`, {
    method: 'POST',
    body: { trackingNumber: '1Z999AA10123456784', trackingCarrier: 'UPS' },
    headers: auth,
  });
  assert.equal(trackingUpdate.status, 200);
  assert.equal(trackingUpdate.json.order.trackingNumber, '1Z999AA10123456784');
  assert.equal(trackingUpdate.json.order.trackingCarrier, 'UPS');
  assert.equal(
    trackingUpdate.json.order.trackingUrl,
    'https://www.ups.com/track?tracknum=1Z999AA10123456784',
  );
  assert.equal(trackingUpdate.json.order.status, 'fulfilled');
  assert.ok(trackingUpdate.json.order.events.some((event) => event.type === 'tracking_updated'));
  assert.equal(
    (
      await jsonRequest(`${store.baseUrl}/api/admin/orders/${orderId}/tracking`, {
        method: 'POST',
        body: { trackingNumber: 'abc' },
        headers: auth,
      })
    ).status,
    400,
  );
  const afterTracking = await waitFor(
    async () => {
      const order = await getOrder();
      return order.emails.length === 4 && order.emails.every((email) => email.status === 'sent')
        ? order
        : null;
    },
    { label: 'corrected tracking email' },
  );
  assert.equal(afterTracking.emails.filter((email) => email.kind === 'shipping_confirmation').length, 2);
  assert.ok(resend.requests.some((request) => request.body.html.includes('1Z999AA10123456784')));

  // Refund webhook marks the order refunded and blocks fulfilment.
  const refund = await postWebhook(
    store.baseUrl,
    webhookEvent('evt_refund_1', 'charge.refunded', {
      id: 'ch_test_refund_1',
      object: 'charge',
      payment_intent: 'pi_test_fulfil_1',
      refunded: true,
      amount: 4395,
    }),
  );
  assert.equal(refund.status, 200);
  const refunded = await getOrder();
  assert.equal(refunded.status, 'refunded');
  assert.equal(refunded.paymentStatus, 'refunded');
  assert.ok(refunded.events.some((entry) => entry.type === 'refunded'));

  const blocked = await jsonRequest(fulfilUrl, {
    method: 'POST',
    body: { trackingNumber: '123456' },
    headers: auth,
  });
  assert.equal(blocked.status, 400);
  assert.match(blocked.json.error, /Refunded/);

  const stats = await jsonRequest(`${store.baseUrl}/api/admin/orders`, { headers: auth });
  assert.equal(stats.json.stats.paidOrders, 0);
  assert.equal(stats.json.stats.revenueCents, 0);
  assert.equal(stats.json.orders[0].status, 'refunded');

  const refundedCsv = await (await fetch(`${store.baseUrl}/api/admin/export.csv`, { headers: auth })).text();
  assert.ok(refundedCsv.includes(',refunded,refunded,'));
});

test('failed supplier dispatch and failed emails can be retried from the dashboard', async (t) => {
  const stripe = await startStripeMock();
  const resend = await startResendMock({ failFirst: 2 });
  const supplier = await startSupplierMock({ failFirst: 1 });
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: RESEND_KEY,
      RESEND_API_BASE: resend.url,
      SUPPLIER_WEBHOOK_URL: `${supplier.url}/orders`,
      SUPPLIER_WEBHOOK_SECRET: SUPPLIER_SECRET,
    }),
  );
  t.after(() => store.close());
  t.after(() => supplier.close());
  t.after(() => resend.close());
  t.after(() => stripe.close());

  const session = paidSession({
    id: 'cs_test_retry_1',
    payment_intent: 'pi_test_retry_1',
    metadata: { delivery_method: 'standard', items: '[["terracotta","case",1]]' },
  });
  const webhook = await postWebhook(store.baseUrl, webhookEvent('evt_retry_paid', 'checkout.session.completed', session));
  assert.equal(webhook.status, 200);

  const failed = await waitFor(
    async () => {
      const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
        headers: { Authorization: adminAuthHeader },
      });
      const row = list.json.orders[0];
      if (!row) return null;
      const full = (await adminOrder(store, row.id)).json.order;
      const emailsFailed = full.emails.length === 2 && full.emails.every((e) => e.status === 'failed');
      return full.supplierStatus === 'failed' && emailsFailed ? full : null;
    },
    { label: 'failed dispatch attempts' },
  );
  assert.ok(failed.emails.every((email) => /Temporary Resend failure/.test(email.error)));
  assert.ok(failed.events.some((event) => /Supplier dispatch failed/.test(event.message)));
  assert.equal(resend.requests.length, 2);
  assert.equal(supplier.requests.length, 1);

  const auth = { Authorization: adminAuthHeader };

  const supplierRetry = await jsonRequest(`${store.baseUrl}/api/admin/orders/${failed.id}/retry-supplier`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(supplierRetry.status, 200);
  assert.equal(supplierRetry.json.order.supplierStatus, 'submitted');
  assert.equal(supplierRetry.json.order.supplierReference, 'SUP-4242');
  assert.equal(supplier.requests.length, 2);
  assert.equal(supplier.requests[1].signatureValid, true);

  assert.equal(
    (await jsonRequest(`${store.baseUrl}/api/admin/orders/${failed.id}/retry-supplier`, { method: 'POST', headers: auth })).status,
    200,
  );
  assert.equal(supplier.requests.length, 3, 'Send again posts the order once more');

  const emailsRetry = await jsonRequest(`${store.baseUrl}/api/admin/orders/${failed.id}/retry-emails`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(emailsRetry.status, 200);
  assert.equal(emailsRetry.json.order.emails.length, 2);
  assert.ok(emailsRetry.json.order.emails.every((email) => email.status === 'sent'));
  assert.ok(emailsRetry.json.order.emails.every((email) => email.providerId && email.error === null));
  assert.equal(resend.requests.length, 4);

  // Nothing left to retry: requeue finds no failed/skipped rows.
  const secondEmailRetry = await jsonRequest(`${store.baseUrl}/api/admin/orders/${failed.id}/retry-emails`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(secondEmailRetry.status, 200);
  assert.equal(resend.requests.length, 4);
});

test('emails are kept as skipped when Resend is not configured', async (t) => {
  const stripe = await startStripeMock();
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: '',
      RESEND_API_BASE: 'http://127.0.0.1:1',
    }),
  );
  t.after(() => store.close());
  t.after(() => stripe.close());

  const session = paidSession({
    id: 'cs_test_no_resend_1',
    payment_intent: 'pi_test_no_resend_1',
  });
  const webhook = await postWebhook(store.baseUrl, webhookEvent('evt_no_resend', 'checkout.session.completed', session));
  assert.equal(webhook.status, 200);

  const order = await waitFor(
    async () => {
      const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
        headers: { Authorization: adminAuthHeader },
      });
      const row = list.json.orders[0];
      if (!row) return null;
      const full = (await adminOrder(store, row.id)).json.order;
      return full.emails.length === 2 && full.emails.every((e) => e.status === 'skipped') ? full : null;
    },
    { label: 'skipped emails' },
  );
  assert.ok(order.emails.every((email) => /RESEND_API_KEY/.test(email.error)));

  const retry = await jsonRequest(`${store.baseUrl}/api/admin/orders/${order.id}/retry-emails`, {
    method: 'POST',
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(retry.status, 200);
  assert.ok(retry.json.order.emails.every((email) => email.status === 'skipped'));

  const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
    headers: { Authorization: adminAuthHeader },
  });
  assert.equal(list.json.setup.emailConfigured, false);

  const publicOrder = await jsonRequest(`${store.baseUrl}/api/orders/session/cs_test_no_resend_1`);
  assert.equal(publicOrder.status, 200);
  assert.equal(publicOrder.json.order.emailConfigured, false);
  assert.equal(publicOrder.json.order.emails.confirmation, 'skipped');
  assert.equal(publicOrder.json.order.emails.shipping, null);
});

test('launch readiness: checkout needs keys, webhook secret and https APP_URL in production', async (t) => {
  const solo = { items: [{ colorId: 'terracotta', bundleId: 'solo', qty: 1 }] };

  // Development with a key but no webhook secret falls back to demo checkout.
  const dev = await startStore({
    STRIPE_SECRET_KEY: 'sk_test_ready_key',
    STRIPE_WEBHOOK_SECRET: '',
    ADMIN_PASSWORD: 'pw',
  });
  t.after(() => dev.close());
  const devConfig = await jsonRequest(`${dev.baseUrl}/api/config`);
  assert.equal(devConfig.json.paymentsMode, 'demo');
  assert.equal(
    (await jsonRequest(`${dev.baseUrl}/api/checkout-session`, { method: 'POST', body: solo })).status,
    503,
  );
  const devAdmin = await jsonRequest(`${dev.baseUrl}/api/admin/orders`, {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:pw').toString('base64') },
  });
  assert.equal(devAdmin.status, 200);
  assert.ok(devAdmin.json.setup.stripeBlockers.some((text) => text.includes('STRIPE_WEBHOOK_SECRET')));

  // Restricted sandbox keys (rkcs_test_...) work for local test checkout in development.
  const sandbox = await startStore({
    STRIPE_SECRET_KEY: 'rkcs_test_sandbox_key',
    STRIPE_WEBHOOK_SECRET: 'whsec_sandbox',
    STRIPE_SANDBOX_EXPIRES_AT: '2027-01-03',
    ADMIN_PASSWORD: 'pw',
  });
  t.after(() => sandbox.close());
  assert.equal(sandbox.config.paymentsMode, 'stripe');
  assert.equal(sandbox.config.stripeLive, false);
  assert.equal(sandbox.config.stripeKeyKind, 'sandbox');
  assert.equal(sandbox.config.stripeSandbox, true);
  assert.equal(sandbox.config.stripeBlockers.length, 0);
  const sandboxConfig = await jsonRequest(`${sandbox.baseUrl}/api/config`);
  assert.equal(sandboxConfig.json.paymentsMode, 'stripe');
  assert.equal(sandboxConfig.json.stripeLive, false);
  const sandboxAdmin = await jsonRequest(`${sandbox.baseUrl}/api/admin/orders`, {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:pw').toString('base64') },
  });
  assert.equal(sandboxAdmin.json.setup.stripeSandbox, true);
  assert.equal(sandboxAdmin.json.setup.stripeSandboxExpiresAt, '2027-01-03');

  // Malformed keys never turn checkout on, even when a webhook secret is present.
  for (const badKey of [
    'sk_test_',
    'sk_test_bad key with spaces',
    'rkcs_live_fake_key_12345678',
    'pk_test_12345678',
  ]) {
    const bad = await startStore({
      STRIPE_SECRET_KEY: badKey,
      STRIPE_WEBHOOK_SECRET: 'whsec_ready',
      ADMIN_PASSWORD: 'pw',
    });
    t.after(() => bad.close());
    assert.equal(bad.config.paymentsMode, 'demo', badKey);
    assert.equal(bad.config.stripeKeyFormatOk, false, badKey);
    assert.ok(bad.config.stripeBlockers.some((text) => text.includes('valid Stripe secret key')));
    assert.equal(bad.stripe, null, badKey);
  }

  // Production refuses Stripe checkout without an https APP_URL and with a test key.
  const prod = await startStore({
    NODE_ENV: 'production',
    APP_URL: 'http://luma.test',
    STRIPE_SECRET_KEY: 'sk_test_ready_key',
    STRIPE_WEBHOOK_SECRET: 'whsec_ready',
    ADMIN_PASSWORD: 'pw',
  });
  t.after(() => prod.close());
  const prodConfig = await jsonRequest(`${prod.baseUrl}/api/config`);
  assert.equal(prodConfig.json.paymentsMode, 'unavailable');
  assert.equal(
    (await jsonRequest(`${prod.baseUrl}/api/checkout-session`, { method: 'POST', body: solo })).status,
    503,
  );
  const prodAdmin = await jsonRequest(`${prod.baseUrl}/api/admin/orders`, {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:pw').toString('base64') },
  });
  assert.ok(prodAdmin.json.setup.stripeBlockers.some((text) => text.includes('https://')));
  assert.ok(prodAdmin.json.setup.stripeBlockers.some((text) => text.includes('live key')));
  assert.equal(prod.stripe, null, 'no Stripe client when checkout is unavailable');
  const blockedWebhook = await postWebhook(
    prod.baseUrl,
    webhookEvent('evt_prod_test_key', 'checkout.session.completed', paidSession()),
    { secret: 'whsec_ready' },
  );
  assert.equal(blockedWebhook.status, 503, 'webhooks are off when checkout is unavailable');

  // Production rejects temporary sandbox keys too.
  const prodSandbox = await startStore({
    NODE_ENV: 'production',
    APP_URL: 'https://luma.test',
    STRIPE_SECRET_KEY: 'rkcs_test_sandbox_key',
    STRIPE_WEBHOOK_SECRET: 'whsec_ready',
    ADMIN_PASSWORD: 'pw',
  });
  t.after(() => prodSandbox.close());
  assert.equal(prodSandbox.config.paymentsMode, 'unavailable');
  assert.equal(prodSandbox.config.stripeSandbox, true);
  assert.ok(prodSandbox.config.stripeBlockers.some((text) => text.includes('live key')));
  assert.equal(prodSandbox.stripe, null);

  // Production rejects malformed, placeholder, path-bearing and localhost APP_URL values even with live keys.
  for (const [badUrl, expected] of [
    ['https://', 'valid URL'],
    ['https://localhost:8787', 'not localhost'],
    ['https://YOUR-DOMAIN', 'placeholder'],
    ['https://shop.example.com', 'placeholder'],
    ['https://lumalampstore.com/shop', 'origin only'],
    ['https://lumalampstore.com/?x=1', 'origin only'],
    ['https://luma', 'public domain'],
  ]) {
    const badUrlStore = await startStore({
      NODE_ENV: 'production',
      APP_URL: badUrl,
      STRIPE_SECRET_KEY: 'sk_live_ready_key',
      STRIPE_WEBHOOK_SECRET: 'whsec_ready',
      ADMIN_PASSWORD: 'pw',
    });
    t.after(() => badUrlStore.close());
    assert.equal(badUrlStore.config.paymentsMode, 'unavailable', badUrl);
    assert.ok(
      badUrlStore.config.stripeBlockers.some((text) => text.includes(expected)),
      `${badUrl} should report ${expected}`,
    );
  }

  // Production with a live key, https APP_URL and webhook secret is ready.
  const live = await startStore({
    NODE_ENV: 'production',
    APP_URL: 'https://luma.test',
    STRIPE_SECRET_KEY: 'sk_live_ready_key',
    STRIPE_WEBHOOK_SECRET: 'whsec_ready',
    ADMIN_PASSWORD: 'pw',
  });
  t.after(() => live.close());
  assert.equal(live.config.paymentsMode, 'stripe');
  assert.equal(live.config.stripeLive, true);
  assert.equal(live.config.stripeKeyKind, 'live');
  assert.equal(live.config.stripeBlockers.length, 0);

  // Restricted live keys (rk_live_...) are also accepted in production.
  const restrictedLive = await startStore({
    NODE_ENV: 'production',
    APP_URL: 'https://luma.test',
    STRIPE_SECRET_KEY: 'rk_live_ready_key',
    STRIPE_WEBHOOK_SECRET: 'whsec_ready',
    ADMIN_PASSWORD: 'pw',
  });
  t.after(() => restrictedLive.close());
  assert.equal(restrictedLive.config.paymentsMode, 'stripe');
  assert.equal(restrictedLive.config.stripeLive, true);
  assert.equal(restrictedLive.config.stripeKeyKind, 'live');

  // A supplier URL without a signing secret does not enable dispatch.
  const supplier = await startStore({
    ADMIN_PASSWORD: 'pw',
    SUPPLIER_WEBHOOK_URL: 'https://supplier.test/hook',
    SUPPLIER_WEBHOOK_SECRET: '',
  });
  t.after(() => supplier.close());
  const supplierAdmin = await jsonRequest(`${supplier.baseUrl}/api/admin/orders`, {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:pw').toString('base64') },
  });
  assert.equal(supplierAdmin.json.setup.supplierConfigured, false);
  assert.equal(supplierAdmin.json.setup.supplierUrlConfigured, true);
  await assert.rejects(
    () => supplier.orders.dispatchSupplier('any-order'),
    (error) => error.status === 400 && /SUPPLIER_WEBHOOK_SECRET/.test(error.message),
  );
});

test('partial refunds, full refunds and safe CSV cells', async (t) => {
  const stripe = await startStripeMock();
  const resend = await startResendMock();
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: RESEND_KEY,
      RESEND_API_BASE: resend.url,
    }),
  );
  t.after(() => store.close());
  t.after(() => resend.close());
  t.after(() => stripe.close());
  const auth = { Authorization: adminAuthHeader };

  // Spreadsheet formula neutralization and text-safe phone numbers.
  assert.equal(csvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(csvCell('+15550100'), "'+15550100");
  assert.equal(csvCell('-2+3'), "'-2+3");
  assert.equal(csvCell('@cmd'), "'@cmd");
  assert.equal(csvCell('hello, world'), '"hello, world"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell(42), '42');

  const session = paidSession({
    id: 'cs_test_partial_1',
    payment_intent: 'pi_test_partial_1',
    customer_details: { email: 'partial@example.com', name: '=SUM(A1:A2)', phone: '+15550199999' },
    collected_information: {
      shipping_details: {
        name: '=SUM(A1:A2)',
        address: {
          line1: '2 Test Avenue',
          line2: '',
          city: 'Denver',
          state: 'CO',
          postal_code: '80202',
          country: 'US',
        },
      },
    },
    amount_subtotal: 3900,
    amount_total: 4395,
    total_details: { amount_shipping: 495, amount_tax: 0, amount_discount: 0 },
  });
  assert.equal(
    (await postWebhook(store.baseUrl, webhookEvent('evt_partial_paid', 'checkout.session.completed', session))).status,
    200,
  );
  const created = await waitFor(
    async () => {
      const list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, { headers: auth });
      const row = list.json.orders[0];
      if (!row) return null;
      const full = (await adminOrder(store, row.id)).json.order;
      return full.emails.length === 2 && full.emails.every((email) => email.status === 'sent') ? full : null;
    },
    { label: 'partial refund order' },
  );

  // CSV export prefixes buyer-controlled formula cells with an apostrophe.
  const csv = await (await fetch(`${store.baseUrl}/api/admin/export.csv`, { headers: auth })).text();
  assert.ok(csv.includes("'=SUM(A1:A2)"), 'formula in customer name is neutralized');
  assert.ok(csv.includes("'+15550199999"), 'phone number stays text');

  // Partial refund: revenue drops, order stays fulfillable.
  const partial = await postWebhook(
    store.baseUrl,
    webhookEvent('evt_partial_refund', 'charge.refunded', {
      id: 'ch_test_partial_1',
      object: 'charge',
      payment_intent: 'pi_test_partial_1',
      refunded: false,
      amount_refunded: 1000,
      amount: 4395,
    }),
  );
  assert.equal(partial.status, 200);
  let order = (await adminOrder(store, created.id)).json.order;
  assert.equal(order.paymentStatus, 'partially_refunded');
  assert.equal(order.status, 'processing');
  assert.equal(order.refundedCents, 1000);
  assert.ok(order.events.some((event) => event.type === 'partial_refund'));
  let list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, { headers: auth });
  assert.equal(list.json.stats.paidOrders, 1);
  assert.equal(list.json.stats.revenueCents, 3395);

  const fulfil = await jsonRequest(`${store.baseUrl}/api/admin/orders/${created.id}/fulfill`, {
    method: 'POST',
    body: { trackingNumber: 'PK1234567890', trackingCarrier: 'DHL' },
    headers: auth,
  });
  assert.equal(fulfil.status, 200);
  assert.equal(fulfil.json.order.status, 'fulfilled');
  assert.equal(fulfil.json.order.trackingUrl, 'https://www.dhl.com/us-en/home/tracking.html?tracking-id=PK1234567890');

  // Second partial refund accumulates; a later full refund marks the order refunded.
  assert.equal(
    (
      await postWebhook(
        store.baseUrl,
        webhookEvent('evt_partial_refund_2', 'charge.refunded', {
          id: 'ch_test_partial_1',
          object: 'charge',
          payment_intent: 'pi_test_partial_1',
          refunded: false,
          amount_refunded: 1500,
          amount: 4395,
        }),
      )
    ).status,
    200,
  );
  order = (await adminOrder(store, created.id)).json.order;
  assert.equal(order.refundedCents, 1500);
  list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, { headers: auth });
  assert.equal(list.json.stats.revenueCents, 2895);

  assert.equal(
    (
      await postWebhook(
        store.baseUrl,
        webhookEvent('evt_partial_full', 'charge.refunded', {
          id: 'ch_test_partial_1',
          object: 'charge',
          payment_intent: 'pi_test_partial_1',
          refunded: true,
          amount_refunded: 4395,
          amount: 4395,
        }),
      )
    ).status,
    200,
  );
  order = (await adminOrder(store, created.id)).json.order;
  assert.equal(order.status, 'refunded');
  assert.equal(order.paymentStatus, 'refunded');
  assert.equal(order.refundedCents, 4395);
  list = await jsonRequest(`${store.baseUrl}/api/admin/orders`, { headers: auth });
  assert.equal(list.json.stats.paidOrders, 0);
  assert.equal(list.json.stats.revenueCents, 0);

  const csvAfter = await (await fetch(`${store.baseUrl}/api/admin/export.csv`, { headers: auth })).text();
  assert.ok(csvAfter.includes('43.95,43.95,USD'));
  assert.ok(csvAfter.includes(',refunded,refunded,'));
});

test('webhook verifies the signature against the raw request body', async (t) => {
  const stripe = await startStripeMock();
  const resend = await startResendMock();
  const store = await startStore(
    stripeEnv(stripe, {
      RESEND_API_KEY: RESEND_KEY,
      RESEND_API_BASE: resend.url,
    }),
  );
  t.after(() => store.close());
  t.after(() => resend.close());
  t.after(() => stripe.close());

  const session = paidSession({ id: 'cs_test_raw_body_1', payment_intent: 'pi_test_raw_body_1' });
  const event = webhookEvent('evt_raw_body_1', 'checkout.session.completed', session);
  // Pretty-printed JSON with extra whitespace: the signature covers these exact bytes.
  const rawBody = `${JSON.stringify(event, null, 2)}\n`;
  const response = await postWebhook(store.baseUrl, event, { rawBody });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true });

  const list = await waitFor(
    async () => {
      const result = await jsonRequest(`${store.baseUrl}/api/admin/orders`, {
        headers: { Authorization: adminAuthHeader },
      });
      return result.json.orders.length === 1 ? result : null;
    },
    { label: 'raw-body webhook order' },
  );
  assert.equal(list.json.orders[0].paymentMode, 'stripe');
  assert.equal(list.json.orders[0].email, 'buyer@example.com');
});

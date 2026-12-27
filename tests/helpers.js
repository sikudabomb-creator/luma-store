import crypto from 'node:crypto';
import http from 'node:http';
import { loadConfig } from '../server/config.js';
import { createApp, createStripeClient } from '../server/app.js';
import { openDatabase } from '../server/db.js';

export const silentLogger = { info() {}, warn() {}, error() {} };

export const ADMIN_PASSWORD = 'test-admin-password';
export const ADMIN_USER = 'admin';
export const WEBHOOK_SECRET = 'whsec_test_luma_secret';
export const SUPPLIER_SECRET = 'sup_test_secret';
export const RESEND_KEY = 're_test_luma_key';

export const adminAuthHeader =
  'Basic ' + Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startHttp(handler) {
  const server = http.createServer(async (req, res) => {
    try {
      const raw = await readBody(req);
      await handler({ req, res, raw });
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

export async function startStripeMock() {
  const sessions = new Map();
  const requests = [];
  let counter = 0;

  const mock = await startHttp(async ({ req, res, raw }) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const params = Object.fromEntries(new URLSearchParams(raw));
    requests.push({ method: req.method, path: url.pathname, raw, params });

    if (req.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      counter += 1;
      let subtotal = 0;
      let shipping = 0;
      for (const [key, value] of Object.entries(params)) {
        const lineMatch = key.match(/^line_items\[(\d+)\]\[price_data\]\[unit_amount\]$/);
        if (lineMatch) {
          const index = lineMatch[1];
          const qty = Number(params[`line_items[${index}][quantity]`] || '1');
          subtotal += Number(value) * qty;
        }
        if (key === 'shipping_options[0][shipping_rate_data][fixed_amount][amount]') {
          shipping = Number(value);
        }
      }
      const metadata = {};
      for (const [key, value] of Object.entries(params)) {
        const metaMatch = key.match(/^metadata\[([^\]]+)\]$/);
        if (metaMatch) metadata[metaMatch[1]] = value;
      }
      const id = `cs_test_created_${counter}`;
      const session = {
        id,
        object: 'checkout.session',
        mode: 'payment',
        status: 'open',
        payment_status: 'unpaid',
        currency: params.currency || 'usd',
        amount_subtotal: subtotal,
        amount_total: subtotal + shipping,
        total_details: { amount_shipping: shipping, amount_tax: 0, amount_discount: 0 },
        metadata,
        url: `https://checkout.stripe.test/c/pay/${id}`,
        created: Math.floor(Date.now() / 1000),
        livemode: false,
      };
      sessions.set(id, session);
      return sendJson(res, 200, session);
    }

    if (req.method === 'GET' && url.pathname.startsWith('/v1/checkout/sessions/')) {
      const id = decodeURIComponent(url.pathname.slice('/v1/checkout/sessions/'.length));
      const session = sessions.get(id);
      if (!session) {
        return sendJson(res, 404, {
          error: {
            type: 'invalid_request_error',
            code: 'resource_missing',
            message: `No such checkout.session: ${id}`,
          },
        });
      }
      return sendJson(res, 200, session);
    }

    return sendJson(res, 404, {
      error: { type: 'invalid_request_error', message: `Unhandled mock route ${req.method} ${url.pathname}` },
    });
  });

  return {
    ...mock,
    sessions,
    requests,
    putSession(session) {
      sessions.set(session.id, session);
    },
  };
}

export async function startResendMock({ failFirst = 0 } = {}) {
  const requests = [];
  let counter = 0;
  const mock = await startHttp(async ({ req, res, raw }) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'POST' || url.pathname !== '/emails') {
      return sendJson(res, 404, { message: 'Not found' });
    }
    if (req.headers.authorization !== `Bearer ${RESEND_KEY}`) {
      return sendJson(res, 401, { message: 'Invalid API key' });
    }
    const body = JSON.parse(raw || '{}');
    requests.push({ headers: req.headers, body });
    counter += 1;
    if (counter <= failFirst) {
      return sendJson(res, 500, { message: 'Temporary Resend failure' });
    }
    return sendJson(res, 200, { id: `email_mock_${counter}` });
  });
  return { ...mock, requests };
}

export async function startSupplierMock({ failFirst = 0, secret = SUPPLIER_SECRET } = {}) {
  const requests = [];
  let counter = 0;
  const mock = await startHttp(async ({ req, res, raw }) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'POST' || url.pathname !== '/orders') {
      return sendJson(res, 404, { error: 'Not found' });
    }
    const expected =
      'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const signatureValid = req.headers['x-luma-signature'] === expected;
    requests.push({
      headers: req.headers,
      raw,
      body: JSON.parse(raw || '{}'),
      signatureValid,
    });
    counter += 1;
    if (!signatureValid) return sendJson(res, 401, { error: 'Bad signature' });
    if (counter <= failFirst) return sendJson(res, 502, { error: 'Supplier unavailable' });
    return sendJson(res, 200, { reference: 'SUP-4242' });
  });
  return { ...mock, requests };
}

export function paidSession(overrides = {}) {
  return {
    id: 'cs_test_paid_1',
    object: 'checkout.session',
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    currency: 'usd',
    amount_subtotal: 3900,
    amount_total: 4395,
    total_details: { amount_shipping: 495, amount_tax: 0, amount_discount: 0 },
    payment_intent: 'pi_test_1',
    customer: 'cus_test_1',
    customer_details: {
      email: 'buyer@example.com',
      name: 'Jane Buyer',
      phone: '+15551234567',
    },
    collected_information: {
      shipping_details: {
        name: 'Jane Buyer',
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
    metadata: {
      delivery_method: 'standard',
      items: '[["terracotta","solo",1]]',
    },
    ...overrides,
  };
}

export function webhookEvent(id, type, object) {
  return {
    id,
    object: 'event',
    api_version: '2026-12-16.endive',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  };
}

export function signStripePayload(payload, secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

export async function postWebhook(baseUrl, event, { signature, secret = WEBHOOK_SECRET, rawBody } = {}) {
  const payload = rawBody ?? JSON.stringify(event);
  const header = signature ?? signStripePayload(payload, secret);
  return fetch(`${baseUrl}/api/stripe/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': header },
    body: payload,
  });
}

export async function waitFor(check, { timeout = 4000, interval = 25, label = 'condition' } = {}) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startStore(overrides = {}, options = {}) {
  const env = {
    NODE_ENV: 'test',
    APP_URL: 'http://127.0.0.1:5173',
    ADMIN_USER,
    ADMIN_PASSWORD,
    SUPPORT_EMAIL: 'help@luma.test',
    OWNER_EMAIL: 'owner@luma.test',
    EMAIL_FROM: 'Luma <orders@luma.test>',
    SHIPPING_COUNTRIES: 'US,CA,GB,AU',
    ...overrides,
  };
  const config = loadConfig(env);
  const db = options.db || openDatabase(':memory:');
  const stripe = options.stripe !== undefined ? options.stripe : createStripeClient(config);
  const { app, orders, mailer } = createApp({
    config,
    db,
    stripe,
    logger: silentLogger,
  });

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    baseUrl,
    config,
    db,
    orders,
    mailer,
    stripe,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      try {
        db.close();
      } catch {
        // Already closed.
      }
    },
  };
}

export async function jsonRequest(url, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, status: response.status, json, text };
}

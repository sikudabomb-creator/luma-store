import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import Stripe from 'stripe';
import { PRODUCT } from '../src/data.js';
import { orderTotals, sanitizeItems } from '../src/pricing.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { createMailer } from './emails.js';
import { createOrderService } from './orders.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createStripeClient(config) {
  if (!config.stripeReady) return null;
  const options = { maxNetworkRetries: 1 };
  if (config.stripeApi.host) options.host = config.stripeApi.host;
  if (config.stripeApi.port) options.port = config.stripeApi.port;
  if (config.stripeApi.protocol) options.protocol = config.stripeApi.protocol;
  return new Stripe(config.stripeSecretKey, options);
}

function safeCompare(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}

export function csvCell(value) {
  let text = String(value ?? '');
  // Prevent spreadsheet formula injection and keep phone numbers as text.
  if (/^[=+\-@\t\r]/.test(text) || /^\s+[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function buildOrdersCsv(orders) {
  const headers = [
    'Order number',
    'Placed at',
    'Status',
    'Payment',
    'Customer',
    'Email',
    'Phone',
    'Shipping address',
    'Delivery method',
    'Items',
    'Subtotal',
    'Shipping',
    'Tax',
    'Discount',
    'Total',
    'Refunded',
    'Currency',
    'Supplier status',
    'Supplier reference',
    'Tracking carrier',
    'Tracking number',
    'Tracking URL',
  ];
  const rows = orders.map((order) => {
    const address = order.shipping
      ? [
          order.shipping.name,
          order.shipping.line1,
          order.shipping.line2,
          order.shipping.city,
          order.shipping.state,
          order.shipping.postalCode,
          order.shipping.country,
        ]
          .filter(Boolean)
          .join(', ')
      : '';
    const items = order.items
      .map(
        (item) =>
          `${item.quantity} x ${item.name} (${item.colorName}, ${item.bundleName})`,
      )
      .join('; ');
    const dollars = (cents) => ((Number(cents) || 0) / 100).toFixed(2);
    return [
      order.orderNumber,
      order.createdAt,
      order.status,
      order.paymentStatus,
      order.customerName || '',
      order.email || '',
      order.phone || '',
      address,
      order.deliveryMethod,
      items,
      dollars(order.subtotalCents),
      dollars(order.shippingCents),
      dollars(order.taxCents),
      dollars(order.discountCents),
      dollars(order.totalCents),
      dollars(order.refundedCents),
      (order.currency || 'usd').toUpperCase(),
      order.supplierStatus,
      order.supplierReference || '',
      order.trackingCarrier || '',
      order.trackingNumber || '',
      order.trackingUrl || '',
    ];
  });
  return [headers, ...rows]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
}

export function createApp(options = {}) {
  const config = options.config || loadConfig();
  const logger = options.logger || console;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const db =
    options.db ||
    openDatabase(
      config.dataDir === ':memory:' ? ':memory:' : path.join(config.dataDir, 'luma.sqlite'),
    );
  const stripe = options.stripe !== undefined ? options.stripe : createStripeClient(config);
  const mailer =
    options.mailer || createMailer({ config, db, fetchImpl, logger });
  const orders = createOrderService({ config, db, stripe, mailer, fetchImpl, logger });

  const app = express();
  app.disable('x-powered-by');
  // Production runs behind one HTTPS proxy. In development Vite proxies /api from loopback
  // and adds X-Forwarded-For, so trust only loopback there to keep rate limits keyed by client.
  app.set('trust proxy', config.isProduction ? 1 : 'loopback');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  const checkoutLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 40,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many checkout attempts. Please wait a few minutes and try again.' },
  });
  const publicOrderLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 180,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests. Please wait a moment and try again.' },
  });
  const adminAuthLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many failed sign-in attempts. Please wait 15 minutes and try again.' },
  });

  /* ---------- Stripe webhook (must receive the raw body) ---------- */
  app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    if (!stripe || !config.stripeReady || !config.stripeWebhookSecret) {
      return res.status(503).json({ error: 'Stripe webhook is not configured.' });
    }
    const signature = req.headers['stripe-signature'];
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, config.stripeWebhookSecret);
    } catch (error) {
      logger.warn?.('Stripe webhook signature check failed:', error.message);
      return res.status(400).json({ error: 'Invalid signature.' });
    }

    try {
      if (db.hasWebhookEvent(event.id)) return res.json({ received: true, duplicate: true });

      if (
        event.type === 'checkout.session.completed' ||
        event.type === 'checkout.session.async_payment_succeeded'
      ) {
        const session = event.data.object;
        if (['paid', 'no_payment_required'].includes(session.payment_status)) {
          const order = await orders.finalizePaidSession(session);
          logger.info?.('Stripe order recorded:', order?.orderNumber, event.type);
        }
      } else if (event.type === 'charge.refunded') {
        const charge = event.data.object;
        if (charge?.refunded || Number(charge?.amount_refunded) > 0) {
          const paymentIntentId =
            typeof charge.payment_intent === 'string'
              ? charge.payment_intent
              : charge.payment_intent?.id;
          const refunded = orders.handleRefund(paymentIntentId, charge);
          logger.info?.('Stripe refund recorded for', refunded.length, 'order(s)');
        }
      } else if (event.type === 'checkout.session.async_payment_failed') {
        logger.warn?.('Stripe async payment failed for session', event.data.object?.id);
      }

      db.recordWebhookEvent(event.id, event.type);
      return res.json({ received: true });
    } catch (error) {
      logger.error?.('Stripe webhook processing failed:', event.id, error.message);
      return res.status(500).json({ error: 'Webhook processing failed.' });
    }
  });

  app.use(express.json({ limit: '30kb' }));

  /* ---------- Public config & health ---------- */
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, paymentsMode: config.paymentsMode });
  });

  app.get('/api/config', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      paymentsMode: config.paymentsMode,
      stripeLive: config.stripeLive,
      taxEnabled: config.automaticTax,
      promotionsEnabled: config.allowPromotionCodes,
      supportEmail: config.supportEmail,
      currency: 'usd',
      shippingCountries: config.shippingCountries,
      freeShippingThreshold: PRODUCT.freeShippingThreshold * 100,
      webhookConfigured: config.webhookConfigured,
    });
  });

  /* ---------- Checkout ---------- */
  app.post('/api/checkout-session', checkoutLimiter, async (req, res, next) => {
    try {
      if (!stripe || config.paymentsMode !== 'stripe') {
        return res.status(503).json({
          error:
            config.paymentsMode === 'demo'
              ? 'Stripe is not configured yet. Use the preview checkout to place a demo order.'
              : 'Payments are not configured yet. Please try again soon.',
        });
      }

      const items = sanitizeItems(req.body?.items);
      if (!items) {
        return res.status(400).json({ error: 'Your bag contains an invalid item. Please refresh and try again.' });
      }

      const delivery = req.body?.delivery === 'express' ? 'express' : 'standard';
      const totals = orderTotals(items, delivery);
      const shippingCents = Math.round(totals.shipping * 100);
      const window = delivery === 'express' ? { min: 2, max: 4 } : { min: 5, max: 8 };

      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        line_items: totals.lines.map((line) => ({
          quantity: line.qty,
          price_data: {
            currency: 'usd',
            unit_amount: Math.round(line.bundle.price * 100),
            product_data: {
              name: `Luma Arc — ${line.color.name}`,
              description: line.bundle.includes,
            },
          },
        })),
        shipping_options: [
          {
            shipping_rate_data: {
              type: 'fixed_amount',
              display_name:
                delivery === 'express'
                  ? 'Express shipping (2–4 business days)'
                  : 'Standard shipping (5–8 business days)',
              fixed_amount: { amount: shippingCents, currency: 'usd' },
              delivery_estimate: {
                minimum: { unit: 'business_day', value: window.min },
                maximum: { unit: 'business_day', value: window.max },
              },
            },
          },
        ],
        shipping_address_collection: { allowed_countries: config.shippingCountries },
        phone_number_collection: { enabled: true },
        billing_address_collection: 'auto',
        allow_promotion_codes: config.allowPromotionCodes,
        automatic_tax: { enabled: config.automaticTax },
        success_url: `${config.appUrl}/order/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${config.appUrl}/?checkout=cancelled#shop`,
        metadata: {
          delivery_method: delivery,
          items: JSON.stringify(items.map((item) => [item.colorId, item.bundleId, item.qty])),
        },
        payment_intent_data: {
          metadata: { delivery_method: delivery, source: 'luma-store' },
        },
        locale: 'auto',
      });

      if (!session?.url) throw new Error('Stripe did not return a checkout URL.');
      return res.json({ id: session.id, url: session.url });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/demo-orders', checkoutLimiter, (req, res, next) => {
    try {
      if (config.paymentsMode !== 'demo') {
        return res.status(403).json({
          error:
            config.paymentsMode === 'stripe'
              ? 'Demo checkout is disabled while Stripe is active.'
              : 'Checkout is not available right now.',
        });
      }
      const full = orders.createDemoOrder({
        rawItems: req.body?.items,
        delivery: req.body?.delivery,
        ip: req.ip,
      });
      return res.status(201).json({ order: orders.toPublic(full) });
    } catch (error) {
      return next(error);
    }
  });

  /* ---------- Public order lookup for the success page ---------- */
  app.get('/api/orders/session/:sessionId', publicOrderLimiter, async (req, res, next) => {
    try {
      const sessionId = String(req.params.sessionId || '');
      if (!/^cs_(test|live)_[A-Za-z0-9_]{4,220}$/.test(sessionId)) {
        return res.status(400).json({ error: 'Invalid order reference.' });
      }

      let full = db.getOrderFullBySessionId(sessionId);
      if (!full) {
        if (!stripe) return res.status(404).json({ error: 'Order not found.' });
        let session;
        try {
          session = await stripe.checkout.sessions.retrieve(sessionId);
        } catch (error) {
          if (error?.statusCode === 404 || error?.code === 'resource_missing') {
            return res.status(404).json({ error: 'Order not found.' });
          }
          throw error;
        }
        if (!session) return res.status(404).json({ error: 'Order not found.' });
        if (!['paid', 'no_payment_required'].includes(session.payment_status)) {
          return res.status(202).json({ status: 'pending' });
        }
        full = await orders.finalizePaidSession(session);
      }
      if (!full) return res.status(202).json({ status: 'pending' });
      res.set('Cache-Control', 'no-store');
      return res.json({ order: orders.toPublic(full) });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/orders/demo/:orderNumber', publicOrderLimiter, (req, res) => {
    const orderNumber = String(req.params.orderNumber || '').toUpperCase();
    if (!/^LUM-[A-Z0-9]{7}$/.test(orderNumber)) {
      return res.status(400).json({ error: 'Invalid order reference.' });
    }
    const full = db.getOrderFullByNumber(orderNumber);
    if (!full || full.paymentMode !== 'demo') {
      return res.status(404).json({ error: 'Order not found.' });
    }
    res.set('Cache-Control', 'no-store');
    return res.json({ order: orders.toPublic(full) });
  });

  /* ---------- Owner admin auth ---------- */
  function adminAuth(req, res, next) {
    if (!config.adminPassword) {
      return res
        .status(503)
        .type('text/plain')
        .send('The order dashboard is disabled. Set ADMIN_PASSWORD in luma-store/.env, then restart the server.');
    }
    const header = req.headers.authorization || '';
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      if (separator >= 0) {
        const user = decoded.slice(0, separator);
        const password = decoded.slice(separator + 1);
        if (safeCompare(user, config.adminUser) && safeCompare(password, config.adminPassword)) {
          return next();
        }
      }
    }
    res.set('WWW-Authenticate', 'Basic realm="Luma Orders", charset="UTF-8"');
    return res.status(401).type('text/plain').send('Authentication required.');
  }

  function sameOriginOnly(req, res, next) {
    const origin = req.headers.origin;
    if (!origin) return next();
    let originHost = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
    let appHost = null;
    try {
      appHost = new URL(config.appUrl).host;
    } catch {
      appHost = null;
    }
    if (originHost && (originHost === req.get('host') || originHost === appHost)) return next();
    return res.status(403).json({ error: 'Cross-origin admin requests are not allowed.' });
  }

  const sendAdminPage = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile('admin.html', { root: __dirname }, (error) => {
      if (error) next(error);
    });
  };
  app.get('/admin', adminAuthLimiter, adminAuth, sendAdminPage);
  app.get('/admin/', adminAuthLimiter, adminAuth, sendAdminPage);

  app.get('/api/admin/orders', adminAuthLimiter, adminAuth, (req, res) => {
    const allowedFilters = ['all', 'processing', 'fulfilled', 'demo', 'refunded'];
    const filter = allowedFilters.includes(req.query.filter) ? req.query.filter : 'all';
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    res.set('Cache-Control', 'no-store');
    res.json({
      orders: db.listOrders({ filter, query }),
      stats: db.getStats(),
      setup: {
        paymentsMode: config.paymentsMode,
        stripeLive: config.stripeLive,
        stripeSandbox: config.stripeSandbox,
        stripeSandboxExpiresAt: config.stripeSandboxExpiresAt,
        stripeBlockers: config.stripeBlockers,
        webhookConfigured: config.webhookConfigured,
        emailConfigured: config.emailConfigured,
        emailFrom: config.emailFrom,
        ownerEmailConfigured: Boolean(config.ownerEmail),
        ownerEmail: config.ownerEmail || null,
        supportEmail: config.supportEmail,
        supplierConfigured: config.supplierConfigured,
        supplierUrlConfigured: config.supplierUrlConfigured,
        supplierName: config.supplierName || null,
        automaticTax: config.automaticTax,
        allowPromotionCodes: config.allowPromotionCodes,
        shippingCountries: config.shippingCountries,
      },
    });
  });

  app.get('/api/admin/orders/:id', adminAuthLimiter, adminAuth, (req, res) => {
    const order = db.getOrderFull(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    return res.json({ order });
  });

  app.post('/api/admin/orders/:id/fulfill', adminAuthLimiter, sameOriginOnly, adminAuth, (req, res, next) => {
    try {
      const order = orders.fulfillOrder(req.params.id, req.body || {});
      return res.json({ order });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/admin/orders/:id/tracking', adminAuthLimiter, sameOriginOnly, adminAuth, (req, res, next) => {
    try {
      const order = orders.updateOrderTracking(req.params.id, req.body || {});
      return res.json({ order });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/admin/orders/:id/retry-supplier', adminAuthLimiter, sameOriginOnly, adminAuth, async (req, res, next) => {
    try {
      if (!db.getOrderFull(req.params.id)) return res.status(404).json({ error: 'Order not found.' });
      await orders.dispatchSupplier(req.params.id, { force: true });
      return res.json({ order: db.getOrderFull(req.params.id) });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/admin/orders/:id/retry-emails', adminAuthLimiter, sameOriginOnly, adminAuth, async (req, res, next) => {
    try {
      if (!db.getOrderFull(req.params.id)) return res.status(404).json({ error: 'Order not found.' });
      db.requeueEmailsForOrder(req.params.id);
      await mailer.dispatchPending();
      return res.json({ order: db.getOrderFull(req.params.id) });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/admin/export.csv', adminAuthLimiter, adminAuth, (req, res) => {
    const summaries = db.listOrders({ filter: 'all', limit: null });
    const fullOrders = summaries.map((order) => db.getOrderFull(order.id)).filter(Boolean);
    const csv = buildOrdersCsv(fullOrders);
    const date = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="luma-orders-${date}.csv"`);
    res.send(csv);
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  /* ---------- Built storefront (production and single-server preview) ---------- */
  const distDir = path.join(config.rootDir, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false, maxAge: config.isProduction ? '1h' : 0 }));
    app.use((req, res, next) => {
      if (
        req.method === 'GET' &&
        !req.path.startsWith('/api') &&
        !req.path.startsWith('/admin')
      ) {
        return res.sendFile('index.html', { root: distDir }, (error) => {
          if (error) next(error);
        });
      }
      return next();
    });
  }

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) {
      logger.error?.('API error:', req.method, req.originalUrl, error.message);
    }
    return res.status(status).json({
      error: status >= 500 ? 'Something went wrong. Please try again.' : error.message,
    });
  });

  return { app, config, db, stripe, mailer, orders };
}

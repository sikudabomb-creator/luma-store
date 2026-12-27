import crypto from 'node:crypto';
import { orderTotals, sanitizeItems } from '../src/pricing.js';
import {
  buildOrderConfirmation,
  buildOwnerNotification,
  buildShippingConfirmation,
} from './emails.js';

const ORDER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cleanText(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeDelivery(value) {
  return value === 'express' ? 'express' : 'standard';
}

function compactItems(items) {
  return JSON.stringify(items.map((item) => [item.colorId, item.bundleId, item.qty]));
}

function itemsFromCompact(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return sanitizeItems(
      parsed.map((entry) =>
        Array.isArray(entry) ? { colorId: entry[0], bundleId: entry[1], qty: entry[2] } : null,
      ),
    );
  } catch {
    return null;
  }
}

function newOrderNumber() {
  let suffix = '';
  const bytes = crypto.randomBytes(7);
  for (let i = 0; i < 7; i += 1) suffix += ORDER_ALPHABET[bytes[i] % ORDER_ALPHABET.length];
  return `LUM-${suffix}`;
}

function maskEmail(email) {
  const value = String(email || '');
  const at = value.indexOf('@');
  if (at < 1) return '';
  return `${value[0]}***${value.slice(at)}`;
}

function addBusinessDays(from, days) {
  const date = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 12));
  let added = 0;
  while (added < days) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) added += 1;
  }
  return date;
}

/** Estimated arrival window. Includes 1–2 business days for dispatch. */
export function etaFor(delivery, from = new Date()) {
  const [minDays, maxDays] = normalizeDelivery(delivery) === 'express' ? [3, 6] : [6, 10];
  const format = (date) =>
    date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${format(addBusinessDays(from, minDays))} – ${format(addBusinessDays(from, maxDays))}`;
}

function buildOrderItems(lines) {
  return lines.map((line) => ({
    sku: `${line.colorId}_${line.bundleId}`,
    name: 'Luma Arc',
    colorId: line.colorId,
    colorName: line.color.name,
    bundleId: line.bundleId,
    bundleName: line.bundle.name,
    includes: line.bundle.includes,
    quantity: line.qty,
    unitCents: Math.round(line.bundle.price * 100),
    totalCents: Math.round(line.lineTotal * 100),
  }));
}

function autoTrackingUrl(carrier, trackingNumber) {
  const n = encodeURIComponent(trackingNumber);
  switch (String(carrier || '').toLowerCase()) {
    case 'usps':
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
    case 'ups':
      return `https://www.ups.com/track?tracknum=${n}`;
    case 'fedex':
      return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
    case 'dhl':
      return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${n}`;
    default:
      return null;
  }
}

export function createOrderService({ config, db, stripe = null, mailer, fetchImpl = globalThis.fetch, logger = console }) {
  function kickBackground(orderId, { supplier = false } = {}) {
    setImmediate(() => {
      mailer
        .dispatchPending()
        .catch((error) => logger.error?.('Background email dispatch failed:', error.message));
      if (supplier && config.supplierConfigured) {
        dispatchSupplier(orderId).catch((error) =>
          logger.error?.('Supplier dispatch failed for', orderId, error.message),
        );
      }
    });
  }

  async function finalizePaidSession(session) {
    if (!session || !['paid', 'no_payment_required'].includes(session.payment_status)) return null;

    const existing = db.getOrderFullBySessionId(session.id);
    if (existing) return existing;

    const items = itemsFromCompact(session.metadata?.items);
    if (!items) throw httpError(422, 'Checkout session has invalid cart metadata.');

    const delivery = normalizeDelivery(session.metadata?.delivery_method);
    const computed = orderTotals(items, delivery);
    const customer = session.customer_details || {};
    const collected = session.collected_information || {};
    const shipDetails = collected.shipping_details || session.shipping_details || null;
    const address = shipDetails?.address || {};

    const shipping = {
      name: shipDetails?.name || collected.individual_name || customer.name || '',
      line1: address.line1 || '',
      line2: address.line2 || '',
      city: address.city || '',
      state: address.state || '',
      postalCode: address.postal_code || '',
      country: address.country || '',
    };

    const subtotalCents = Number.isFinite(session.amount_subtotal)
      ? session.amount_subtotal
      : Math.round(computed.subtotal * 100);
    const shippingCents = Number.isFinite(session.total_details?.amount_shipping)
      ? session.total_details.amount_shipping
      : Math.round(computed.shipping * 100);
    const taxCents = Number.isFinite(session.total_details?.amount_tax)
      ? session.total_details.amount_tax
      : 0;
    const discountCents = Number.isFinite(session.total_details?.amount_discount)
      ? session.total_details.amount_discount
      : 0;
    const totalCents = Number.isFinite(session.amount_total)
      ? session.amount_total
      : Math.max(0, subtotalCents + shippingCents + taxCents - discountCents);

    const now = new Date().toISOString();
    const order = {
      id: crypto.randomUUID(),
      orderNumber: newOrderNumber(),
      stripeSessionId: session.id,
      stripePaymentIntentId:
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id || null,
      stripeCustomerId:
        typeof session.customer === 'string' ? session.customer : session.customer?.id || null,
      paymentMode: 'stripe',
      paymentStatus: 'paid',
      status: 'processing',
      fulfillmentStatus: 'pending',
      supplierStatus: config.supplierConfigured ? 'pending' : 'not_configured',
      email: customer.email || session.customer_email || '',
      customerName: shipping.name || customer.name || '',
      phone: customer.phone || shipDetails?.phone || '',
      shipping,
      deliveryMethod: delivery,
      currency: session.currency || 'usd',
      subtotalCents,
      shippingCents,
      taxCents,
      discountCents,
      totalCents,
      createdAt: now,
      updatedAt: now,
      paidAt: now,
    };

    const orderItems = buildOrderItems(computed.lines);
    const eta = etaFor(delivery, new Date(now));
    const emails = [];
    if (order.email) {
      emails.push({
        ...buildOrderConfirmation({
          order: { ...order, items: orderItems },
          items: orderItems,
          config,
          eta,
        }),
        orderId: order.id,
      });
    }
    if (config.ownerEmail) {
      emails.push({
        ...buildOwnerNotification({
          order: { ...order, items: orderItems },
          items: orderItems,
          config,
          eta,
        }),
        orderId: order.id,
      });
    }

    try {
      const created = db.insertOrder({
        order,
        items: orderItems,
        event: {
          type: 'order.paid',
          message: `Payment confirmed by Stripe (${session.payment_status === 'no_payment_required' ? 'no payment required' : 'paid'}).`,
          createdAt: now,
        },
        emails,
      });
      kickBackground(created.id, { supplier: true });
      return created;
    } catch (error) {
      if (String(error.message).includes('UNIQUE') && String(error.message).includes('stripe_session_id')) {
        const raced = db.getOrderFullBySessionId(session.id);
        if (raced) return raced;
      }
      throw error;
    }
  }

  function createDemoOrder({ rawItems, delivery: deliveryRaw, ip = null }) {
    if (config.paymentsMode !== 'demo') {
      throw httpError(403, 'Demo checkout is not enabled on this server.');
    }
    const items = sanitizeItems(rawItems);
    if (!items) throw httpError(400, 'Your bag has an invalid item. Please refresh and try again.');
    const delivery = normalizeDelivery(deliveryRaw);
    const computed = orderTotals(items, delivery);
    const now = new Date().toISOString();
    const order = {
      id: crypto.randomUUID(),
      orderNumber: newOrderNumber(),
      paymentMode: 'demo',
      paymentStatus: 'demo',
      status: 'demo',
      fulfillmentStatus: 'pending',
      supplierStatus: 'not_configured',
      deliveryMethod: delivery,
      currency: 'usd',
      shipping: null,
      subtotalCents: Math.round(computed.subtotal * 100),
      shippingCents: Math.round(computed.shipping * 100),
      taxCents: 0,
      discountCents: 0,
      totalCents: Math.round(computed.total * 100),
      createdAt: now,
      updatedAt: now,
      paidAt: null,
    };
    const orderItems = buildOrderItems(computed.lines);
    const created = db.insertOrder({
      order,
      items: orderItems,
      event: {
        type: 'order.demo',
        message: `Demo order placed from ${ip || 'local preview'}. No payment was taken.`,
        createdAt: now,
      },
    });
    return created;
  }

  async function reconcileSession(sessionId) {
    const existing = db.getOrderFullBySessionId(sessionId);
    if (existing) return existing;
    if (!stripe) return null;
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session && ['paid', 'no_payment_required'].includes(session.payment_status)) {
      return finalizePaidSession(session);
    }
    return null;
  }

  async function dispatchSupplier(orderId, { force = false } = {}) {
    if (!config.supplierWebhookUrl || !config.supplierWebhookSecret) {
      throw httpError(
        400,
        'Supplier dispatch needs both SUPPLIER_WEBHOOK_URL and SUPPLIER_WEBHOOK_SECRET. Add both to .env and restart, or fulfil manually.',
      );
    }
    const order = db.getOrderFull(orderId);
    if (!order) throw httpError(404, 'Order not found.');
    if (order.paymentMode !== 'stripe' || order.paymentStatus !== 'paid') {
      throw httpError(400, 'Only paid Stripe orders can be sent to the supplier.');
    }
    if (order.supplierStatus === 'submitted' && !force) return order;

    db.setSupplierStatus({
      orderId,
      status: 'sending',
      eventMessage: force ? 'Retrying supplier dispatch.' : 'Sending order to fulfilment partner.',
    });

    const payload = JSON.stringify({
      event: 'order.paid',
      sentAt: new Date().toISOString(),
      order: {
        orderNumber: order.orderNumber,
        createdAt: order.createdAt,
        currency: order.currency,
        deliveryMethod: order.deliveryMethod,
        eta: etaFor(order.deliveryMethod, new Date(order.createdAt)),
        customer: {
          name: order.customerName,
          email: order.email,
          phone: order.phone,
        },
        shipping: order.shipping,
        items: order.items.map((item) => ({
          sku: item.sku,
          name: item.name,
          color: item.colorName,
          bundle: item.bundleName,
          includes: item.includes,
          quantity: item.quantity,
        })),
        subtotalCents: order.subtotalCents,
        shippingCents: order.shippingCents,
        taxCents: order.taxCents,
        discountCents: order.discountCents,
        totalCents: order.totalCents,
      },
    });

    const signature = crypto
      .createHmac('sha256', config.supplierWebhookSecret || '')
      .update(payload)
      .digest('hex');

    try {
      const response = await fetchImpl(config.supplierWebhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'LumaStore/1.0',
          'X-Luma-Event': 'order.paid',
          'X-Luma-Signature': `sha256=${signature}`,
        },
        body: payload,
        signal: AbortSignal.timeout(12000),
      });
      const text = await response.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // Some suppliers answer with plain text.
      }
      if (!response.ok) {
        throw new Error(`Supplier webhook returned ${response.status}`);
      }
      const reference =
        typeof body?.reference === 'string'
          ? body.reference
          : typeof body?.id === 'string'
            ? body.id
            : null;
      return db.setSupplierStatus({
        orderId,
        status: 'submitted',
        reference,
        eventMessage: `Sent to fulfilment partner${reference ? ` (ref ${reference})` : ''}.`,
      });
    } catch (error) {
      db.setSupplierStatus({
        orderId,
        status: 'failed',
        eventMessage: `Supplier dispatch failed: ${error.message}`,
      });
      throw error;
    }
  }

  function fulfillOrder(orderId, payload = {}) {
    const order = db.getOrderFull(orderId);
    if (!order) throw httpError(404, 'Order not found.');
    if (order.status === 'refunded') {
      throw httpError(400, 'Refunded orders cannot be fulfilled.');
    }
    if (order.fulfillmentStatus === 'fulfilled') {
      throw httpError(409, 'This order is already marked as fulfilled.');
    }

    const trackingNumber = cleanText(payload.trackingNumber, 80);
    const trackingCarrier = cleanText(payload.trackingCarrier, 60);
    const providedUrl = cleanText(payload.trackingUrl, 400);
    if (providedUrl && !/^https?:\/\//i.test(providedUrl)) {
      throw httpError(400, 'Tracking URL must start with http:// or https://.');
    }
    if (order.paymentMode === 'stripe' && trackingNumber.length < 4) {
      throw httpError(400, 'Enter a tracking number with at least 4 characters.');
    }
    const trackingUrl =
      providedUrl || (trackingNumber ? autoTrackingUrl(trackingCarrier, trackingNumber) : null);

    const eta = etaFor(order.deliveryMethod, new Date());
    const shippingEmail =
      order.paymentMode === 'stripe' && order.email && trackingNumber
        ? buildShippingConfirmation({
            order,
            items: order.items,
            config,
            tracking: { number: trackingNumber || null, carrier: trackingCarrier || null, url: trackingUrl },
            eta,
          })
        : null;

    const updated = db.completeFulfillment({
      orderId,
      trackingNumber: trackingNumber || null,
      trackingCarrier: trackingCarrier || null,
      trackingUrl: trackingUrl || null,
      shippingEmail,
      eventMessage:
        order.paymentMode === 'demo'
          ? 'Demo order marked as fulfilled.'
          : `Marked as fulfilled${trackingNumber ? ` · ${trackingNumber}` : ''}.`,
    });
    kickBackground(orderId, { supplier: false });
    return updated;
  }

  function updateOrderTracking(orderId, payload = {}) {
    const order = db.getOrderFull(orderId);
    if (!order) throw httpError(404, 'Order not found.');
    if (order.fulfillmentStatus !== 'fulfilled') {
      throw httpError(400, 'Mark this order as fulfilled before updating its tracking details.');
    }

    const trackingNumber = cleanText(payload.trackingNumber, 80);
    const trackingCarrier = cleanText(payload.trackingCarrier, 60);
    const providedUrl = cleanText(payload.trackingUrl, 400);
    if (providedUrl && !/^https?:\/\//i.test(providedUrl)) {
      throw httpError(400, 'Tracking URL must start with http:// or https://.');
    }
    if (order.paymentMode === 'stripe' && trackingNumber.length < 4) {
      throw httpError(400, 'Enter a tracking number with at least 4 characters.');
    }
    const trackingUrl =
      providedUrl || (trackingNumber ? autoTrackingUrl(trackingCarrier, trackingNumber) : null);

    const eta = etaFor(order.deliveryMethod, new Date());
    const shippingEmail =
      order.paymentMode === 'stripe' && order.email && trackingNumber
        ? buildShippingConfirmation({
            order,
            items: order.items,
            config,
            tracking: { number: trackingNumber, carrier: trackingCarrier || null, url: trackingUrl },
            eta,
          })
        : null;

    const updated = db.updateTracking({
      orderId,
      trackingNumber: trackingNumber || null,
      trackingCarrier: trackingCarrier || null,
      trackingUrl: trackingUrl || null,
      shippingEmail,
      eventMessage: `Tracking details updated${trackingNumber ? ` · ${trackingNumber}` : ''}.`,
    });
    kickBackground(orderId, { supplier: false });
    return updated;
  }

  function handleRefund(paymentIntentId, charge = {}) {
    if (!paymentIntentId) return [];
    const refundedAmountCents = Number.isFinite(charge.amount_refunded)
      ? charge.amount_refunded
      : 0;
    const full = charge.refunded === true;
    if (!full && refundedAmountCents <= 0) return [];
    return db.updateRefundByPaymentIntent(paymentIntentId, { refundedAmountCents, full });
  }

  function toPublic(order) {
    const isDemo = order.paymentMode === 'demo';
    const shipCity = order.shipping
      ? [order.shipping.city, order.shipping.state, order.shipping.country].filter(Boolean).join(', ')
      : null;
    const emailStatuses = {};
    for (const email of order.emails || []) emailStatuses[email.kind] = email.status;
    return {
      orderNumber: order.orderNumber,
      paymentMode: order.paymentMode,
      status: order.status,
      paymentStatus: order.paymentStatus,
      deliveryMethod: order.deliveryMethod,
      eta: etaFor(order.deliveryMethod, new Date(order.createdAt)),
      currency: order.currency || 'usd',
      subtotalCents: order.subtotalCents,
      shippingCents: order.shippingCents,
      taxCents: order.taxCents,
      discountCents: order.discountCents,
      totalCents: order.totalCents,
      email: isDemo ? null : maskEmail(order.email),
      customerName: isDemo ? null : order.customerName || '',
      shippingTo: shipCity || null,
      items: order.items.map((item) => ({
        name: item.name,
        colorName: item.colorName,
        bundleName: item.bundleName,
        quantity: item.quantity,
        totalCents: item.totalCents,
      })),
      // Email delivery state lets the success page avoid promising an email that did not send.
      emailConfigured: Boolean(config.emailConfigured),
      emails: {
        confirmation: emailStatuses.order_confirmation || null,
        shipping: emailStatuses.shipping_confirmation || null,
      },
      tracking: order.trackingNumber
        ? {
            number: order.trackingNumber,
            carrier: order.trackingCarrier,
            url: order.trackingUrl,
          }
        : null,
    };
  }

  return {
    finalizePaidSession,
    createDemoOrder,
    reconcileSession,
    dispatchSupplier,
    fulfillOrder,
    updateOrderTracking,
    handleRefund,
    toPublic,
  };
}

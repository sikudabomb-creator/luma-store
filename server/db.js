import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    order_number TEXT NOT NULL UNIQUE,
    stripe_session_id TEXT UNIQUE,
    stripe_payment_intent_id TEXT,
    stripe_customer_id TEXT,
    payment_mode TEXT NOT NULL DEFAULT 'stripe',
    payment_status TEXT NOT NULL DEFAULT 'pending',
    status TEXT NOT NULL DEFAULT 'processing',
    fulfillment_status TEXT NOT NULL DEFAULT 'pending',
    supplier_status TEXT NOT NULL DEFAULT 'not_configured',
    supplier_reference TEXT,
    email TEXT,
    customer_name TEXT,
    phone TEXT,
    shipping_json TEXT,
    shipping_method TEXT NOT NULL DEFAULT 'standard',
    currency TEXT NOT NULL DEFAULT 'usd',
    subtotal_cents INTEGER NOT NULL DEFAULT 0,
    shipping_cents INTEGER NOT NULL DEFAULT 0,
    tax_cents INTEGER NOT NULL DEFAULT 0,
    discount_cents INTEGER NOT NULL DEFAULT 0,
    total_cents INTEGER NOT NULL DEFAULT 0,
    refunded_cents INTEGER NOT NULL DEFAULT 0,
    tracking_number TEXT,
    tracking_carrier TEXT,
    tracking_url TEXT,
    admin_note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    paid_at TEXT,
    fulfilled_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_orders_payment_intent ON orders(stripe_payment_intent_id);

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    sku TEXT NOT NULL,
    name TEXT NOT NULL,
    color_id TEXT,
    color_name TEXT,
    bundle_id TEXT,
    bundle_name TEXT,
    includes TEXT,
    quantity INTEGER NOT NULL,
    unit_cents INTEGER NOT NULL,
    total_cents INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

  CREATE TABLE IF NOT EXISTS order_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id);

  CREATE TABLE IF NOT EXISTS email_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT REFERENCES orders(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    to_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    html TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    provider_id TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    sent_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_email_outbox_status ON email_outbox(status);
  CREATE INDEX IF NOT EXISTS idx_email_outbox_order ON email_outbox(order_id);

  CREATE TABLE IF NOT EXISTS webhook_events (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    processed_at TEXT NOT NULL
  );
`;

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function mapOrder(row) {
  if (!row) return null;
  return {
    id: row.id,
    orderNumber: row.order_number,
    stripeSessionId: row.stripe_session_id,
    stripePaymentIntentId: row.stripe_payment_intent_id,
    paymentMode: row.payment_mode,
    paymentStatus: row.payment_status,
    status: row.status,
    fulfillmentStatus: row.fulfillment_status,
    supplierStatus: row.supplier_status,
    supplierReference: row.supplier_reference,
    email: row.email,
    customerName: row.customer_name,
    phone: row.phone,
    shipping: row.shipping_json ? safeJson(row.shipping_json) : null,
    deliveryMethod: row.shipping_method,
    currency: row.currency,
    subtotalCents: row.subtotal_cents,
    shippingCents: row.shipping_cents,
    taxCents: row.tax_cents,
    discountCents: row.discount_cents,
    totalCents: row.total_cents,
    refundedCents: row.refunded_cents || 0,
    trackingNumber: row.tracking_number,
    trackingCarrier: row.tracking_carrier,
    trackingUrl: row.tracking_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at,
    fulfilledAt: row.fulfilled_at,
    ...(row.item_count !== undefined ? { itemCount: row.item_count } : {}),
    ...(row.unit_count !== undefined ? { unitCount: row.unit_count } : {}),
  };
}

function mapItem(row) {
  return {
    sku: row.sku,
    name: row.name,
    colorId: row.color_id,
    colorName: row.color_name,
    bundleId: row.bundle_id,
    bundleName: row.bundle_name,
    includes: row.includes,
    quantity: row.quantity,
    unitCents: row.unit_cents,
    totalCents: row.total_cents,
  };
}

function mapEvent(row) {
  return { id: row.id, type: row.type, message: row.message, createdAt: row.created_at };
}

function mapEmail(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    kind: row.kind,
    toEmail: row.to_email,
    subject: row.subject,
    status: row.status,
    providerId: row.provider_id,
    error: row.error,
    createdAt: row.created_at,
    sentAt: row.sent_at,
  };
}

export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const get = (sql, ...params) => db.prepare(sql).get(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);

  // Add columns introduced after the first release to existing local databases.
  const orderColumns = all('PRAGMA table_info(orders)').map((column) => column.name);
  if (!orderColumns.includes('refunded_cents')) {
    db.exec('ALTER TABLE orders ADD COLUMN refunded_cents INTEGER NOT NULL DEFAULT 0');
  }

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function insertEmail(email) {
    const result = run(
      `INSERT INTO email_outbox (order_id, kind, to_email, subject, html, text, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)`,
      email.orderId || null,
      email.kind,
      email.toEmail,
      email.subject,
      email.html,
      email.text,
      email.createdAt || new Date().toISOString(),
    );
    return Number(result.lastInsertRowid);
  }

  const api = {
    transaction,

    getOrderBySessionId(sessionId) {
      return mapOrder(get('SELECT * FROM orders WHERE stripe_session_id = ?', sessionId));
    },

    getOrderFull(orderId) {
      const row = get('SELECT * FROM orders WHERE id = ?', orderId);
      if (!row) return null;
      return {
        ...mapOrder(row),
        items: all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', orderId).map(mapItem),
        events: all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id', orderId).map(mapEvent),
        emails: all(
          'SELECT id, order_id, kind, to_email, subject, status, provider_id, error, created_at, sent_at FROM email_outbox WHERE order_id = ? ORDER BY id',
          orderId,
        ).map(mapEmail),
      };
    },

    getOrderFullBySessionId(sessionId) {
      const row = get('SELECT id FROM orders WHERE stripe_session_id = ?', sessionId);
      return row ? api.getOrderFull(row.id) : null;
    },

    getOrderFullByNumber(orderNumber) {
      const row = get('SELECT id FROM orders WHERE order_number = ?', orderNumber);
      return row ? api.getOrderFull(row.id) : null;
    },

    insertOrder({ order, items, event, emails = [] }) {
      return transaction(() => {
        run(
          `INSERT INTO orders (
            id, order_number, stripe_session_id, stripe_payment_intent_id, stripe_customer_id,
            payment_mode, payment_status, status, fulfillment_status, supplier_status,
            email, customer_name, phone, shipping_json, shipping_method, currency,
            subtotal_cents, shipping_cents, tax_cents, discount_cents, total_cents,
            created_at, updated_at, paid_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          order.id,
          order.orderNumber,
          order.stripeSessionId || null,
          order.stripePaymentIntentId || null,
          order.stripeCustomerId || null,
          order.paymentMode || 'stripe',
          order.paymentStatus,
          order.status,
          order.fulfillmentStatus || 'pending',
          order.supplierStatus || 'not_configured',
          order.email || null,
          order.customerName || null,
          order.phone || null,
          order.shipping ? JSON.stringify(order.shipping) : null,
          order.deliveryMethod || 'standard',
          order.currency || 'usd',
          order.subtotalCents,
          order.shippingCents,
          order.taxCents || 0,
          order.discountCents || 0,
          order.totalCents,
          order.createdAt,
          order.updatedAt,
          order.paidAt || null,
        );

        for (const item of items) {
          run(
            `INSERT INTO order_items (
              order_id, sku, name, color_id, color_name, bundle_id, bundle_name, includes,
              quantity, unit_cents, total_cents
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            order.id,
            item.sku,
            item.name,
            item.colorId,
            item.colorName,
            item.bundleId,
            item.bundleName,
            item.includes,
            item.quantity,
            item.unitCents,
            item.totalCents,
          );
        }

        if (event) {
          run(
            'INSERT INTO order_events (order_id, type, message, created_at) VALUES (?, ?, ?, ?)',
            order.id,
            event.type,
            event.message,
            event.createdAt || order.createdAt,
          );
        }

        for (const email of emails) {
          insertEmail({ ...email, orderId: order.id });
        }

        return api.getOrderFull(order.id);
      });
    },

    addEvent(orderId, type, message, createdAt = new Date().toISOString()) {
      run(
        'INSERT INTO order_events (order_id, type, message, created_at) VALUES (?, ?, ?, ?)',
        orderId,
        type,
        message,
        createdAt,
      );
    },

    setSupplierStatus({ orderId, status, reference = null, eventMessage = null }) {
      transaction(() => {
        if (reference) {
          run(
            'UPDATE orders SET supplier_status = ?, supplier_reference = ?, updated_at = ? WHERE id = ?',
            status,
            reference,
            new Date().toISOString(),
            orderId,
          );
        } else {
          run(
            'UPDATE orders SET supplier_status = ?, updated_at = ? WHERE id = ?',
            status,
            new Date().toISOString(),
            orderId,
          );
        }
        if (eventMessage) api.addEvent(orderId, 'supplier', eventMessage);
      });
      return api.getOrderFull(orderId);
    },

    completeFulfillment({ orderId, trackingNumber, trackingCarrier, trackingUrl, shippingEmail = null, eventMessage }) {
      return transaction(() => {
        const now = new Date().toISOString();
        run(
          `UPDATE orders
           SET status = 'fulfilled', fulfillment_status = 'fulfilled',
               tracking_number = ?, tracking_carrier = ?, tracking_url = ?,
               fulfilled_at = ?, updated_at = ?
           WHERE id = ?`,
          trackingNumber || null,
          trackingCarrier || null,
          trackingUrl || null,
          now,
          now,
          orderId,
        );
        api.addEvent(orderId, 'fulfilled', eventMessage, now);
        if (shippingEmail) insertEmail({ ...shippingEmail, orderId });
        return api.getOrderFull(orderId);
      });
    },

    updateTracking({ orderId, trackingNumber, trackingCarrier, trackingUrl, shippingEmail = null, eventMessage }) {
      return transaction(() => {
        const now = new Date().toISOString();
        run(
          'UPDATE orders SET tracking_number = ?, tracking_carrier = ?, tracking_url = ?, updated_at = ? WHERE id = ?',
          trackingNumber || null,
          trackingCarrier || null,
          trackingUrl || null,
          now,
          orderId,
        );
        api.addEvent(orderId, 'tracking_updated', eventMessage, now);
        if (shippingEmail) insertEmail({ ...shippingEmail, orderId });
        return api.getOrderFull(orderId);
      });
    },

    updateRefundByPaymentIntent(paymentIntentId, { refundedAmountCents = 0, full = false } = {}) {
      const rows = all(
        "SELECT * FROM orders WHERE stripe_payment_intent_id = ? AND status != 'refunded'",
        paymentIntentId,
      );
      if (!rows.length) return [];
      const updatedIds = [];
      transaction(() => {
        const now = new Date().toISOString();
        for (const row of rows) {
          const total = Math.max(0, Number(row.total_cents) || 0);
          const already = Math.max(0, Number(row.refunded_cents) || 0);
          const nextRefunded = Math.max(already, Math.min(total, Math.max(0, Number(refundedAmountCents) || 0)));
          const isFull = Boolean(full) || nextRefunded >= total;
          const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

          if (isFull) {
            run(
              "UPDATE orders SET payment_status = 'refunded', status = 'refunded', refunded_cents = ?, updated_at = ? WHERE id = ?",
              total,
              now,
              row.id,
            );
            api.addEvent(row.id, 'refunded', `Payment fully refunded in Stripe (${dollars(total)}).`, now);
            updatedIds.push(row.id);
          } else if (nextRefunded > already) {
            run(
              "UPDATE orders SET payment_status = 'partially_refunded', refunded_cents = ?, updated_at = ? WHERE id = ?",
              nextRefunded,
              now,
              row.id,
            );
            api.addEvent(row.id, 'partial_refund', `Partial refund recorded in Stripe (${dollars(nextRefunded - already)}).`, now);
            updatedIds.push(row.id);
          }
        }
      });
      return updatedIds.map((id) => api.getOrderFull(id));
    },

    listOrders({ filter = 'all', query = '', limit = 300 } = {}) {
      const where = [];
      const params = [];
      if (filter === 'processing') where.push("o.payment_mode = 'stripe' AND o.status = 'processing'");
      if (filter === 'fulfilled') where.push("o.status = 'fulfilled'");
      if (filter === 'demo') where.push("o.payment_mode = 'demo'");
      if (filter === 'refunded') where.push("o.status = 'refunded'");
      if (query) {
        where.push('(o.order_number LIKE ? OR o.email LIKE ? OR o.customer_name LIKE ?)');
        const like = `%${query}%`;
        params.push(like, like, like);
      }
      const sql = `
        SELECT o.*,
          (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_count,
          (SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i WHERE i.order_id = o.id) AS unit_count
        FROM orders o
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY o.created_at DESC
        ${Number.isInteger(limit) && limit > 0 ? `LIMIT ${limit}` : ''}
      `;
      return all(sql, ...params).map(mapOrder);
    },

    getStats() {
      const paid = get(
        "SELECT COUNT(*) AS count, COALESCE(SUM(MAX(0, total_cents - refunded_cents)), 0) AS revenue FROM orders WHERE payment_mode = 'stripe' AND payment_status IN ('paid', 'partially_refunded') AND status != 'refunded'",
      );
      const processing = get(
        "SELECT COUNT(*) AS count FROM orders WHERE payment_mode = 'stripe' AND status = 'processing'",
      );
      const fulfilled = get("SELECT COUNT(*) AS count FROM orders WHERE status = 'fulfilled'");
      const demo = get("SELECT COUNT(*) AS count FROM orders WHERE payment_mode = 'demo'");
      return {
        paidOrders: Number(paid.count),
        revenueCents: Number(paid.revenue),
        processingOrders: Number(processing.count),
        fulfilledOrders: Number(fulfilled.count),
        demoOrders: Number(demo.count),
      };
    },

    hasWebhookEvent(eventId) {
      return Boolean(get('SELECT id FROM webhook_events WHERE id = ?', eventId));
    },

    recordWebhookEvent(eventId, type) {
      run(
        'INSERT OR IGNORE INTO webhook_events (id, type, processed_at) VALUES (?, ?, ?)',
        eventId,
        type,
        new Date().toISOString(),
      );
    },

    getPendingEmails(limit = 25) {
      return all(
        "SELECT * FROM email_outbox WHERE status = 'queued' ORDER BY id LIMIT ?",
        limit,
      ).map((row) => ({ ...row, ...mapEmail(row) }));
    },

    markEmailSent(id, providerId) {
      run(
        "UPDATE email_outbox SET status = 'sent', provider_id = ?, error = NULL, sent_at = ? WHERE id = ?",
        providerId || null,
        new Date().toISOString(),
        id,
      );
    },

    markEmailFailed(id, error) {
      run("UPDATE email_outbox SET status = 'failed', error = ? WHERE id = ?", String(error).slice(0, 500), id);
    },

    markEmailSkipped(id, reason) {
      run("UPDATE email_outbox SET status = 'skipped', error = ? WHERE id = ?", reason, id);
    },

    requeueEmailsForOrder(orderId) {
      const result = run(
        "UPDATE email_outbox SET status = 'queued', error = NULL, provider_id = NULL, sent_at = NULL WHERE order_id = ? AND status IN ('failed', 'skipped')",
        orderId,
      );
      return Number(result.changes);
    },

    close() {
      db.close();
    },
  };

  return api;
}

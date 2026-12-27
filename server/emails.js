const BRAND = {
  paper: '#f6f0e7',
  ink: '#211a15',
  muted: '#6b6056',
  clay: '#c1502a',
  line: '#e3d5c4',
  white: '#fffaf4',
};

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatCents(cents, currency = 'USD') {
  const amount = (Number(cents) || 0) / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: String(currency || 'USD').toUpperCase(),
  }).format(amount);
}

export function addressLines(shipping) {
  if (!shipping) return [];
  const cityLine = [shipping.city, shipping.state].filter(Boolean).join(', ');
  const lastLine = [cityLine, shipping.postalCode].filter(Boolean).join(' ');
  return [shipping.name, shipping.line1, shipping.line2, lastLine, shipping.country]
    .map((line) => String(line || '').trim())
    .filter(Boolean);
}

function safeUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
}

function itemRows(items, currency) {
  return items
    .map(
      (item) => `
        <tr>
          <td style="padding:10px 0;border-bottom:1px solid ${BRAND.line};color:${BRAND.ink};font-size:14px;line-height:1.45;">
            <strong>${escapeHtml(item.name)}</strong><br />
            <span style="color:${BRAND.muted};font-size:12px;">${escapeHtml(item.colorName)} · ${escapeHtml(item.bundleName)} · Qty ${Number(item.quantity)}</span>
          </td>
          <td align="right" style="padding:10px 0;border-bottom:1px solid ${BRAND.line};color:${BRAND.ink};font-size:14px;white-space:nowrap;">
            ${escapeHtml(formatCents(item.totalCents, currency))}
          </td>
        </tr>`,
    )
    .join('');
}

function layout({ preheader, title, intro, body, config }) {
  const support = escapeHtml(config.supportEmail);
  const storeUrl = safeUrl(config.appUrl) || '#';
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin:0;padding:0;background:${BRAND.paper};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:${BRAND.ink};">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.paper};padding:28px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${BRAND.white};border-radius:24px;overflow:hidden;border:1px solid ${BRAND.line};">
            <tr>
              <td style="padding:26px 32px 18px;background:${BRAND.ink};">
                <a href="${escapeHtml(storeUrl)}" style="color:${BRAND.paper};font-family:Georgia,'Times New Roman',serif;font-size:30px;font-weight:700;letter-spacing:-1.2px;text-decoration:none;">luma<span style="color:#f0945d;">.</span></a>
              </td>
            </tr>
            <tr>
              <td style="padding:30px 32px 8px;">
                <p style="margin:0 0 12px;color:${BRAND.clay};font-size:11px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;">${escapeHtml(intro)}</p>
                <h1 style="margin:0 0 16px;color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:32px;line-height:1.12;font-weight:500;letter-spacing:-0.6px;">${escapeHtml(title)}</h1>
                ${body}
              </td>
            </tr>
            <tr>
              <td style="padding:22px 32px 28px;border-top:1px solid ${BRAND.line};background:#fbf5ed;">
                <p style="margin:0 0 6px;color:${BRAND.muted};font-size:12px;line-height:1.6;">Questions? Reply to this email or write to <a href="mailto:${support}" style="color:${BRAND.clay};font-weight:600;">${support}</a>.</p>
                <p style="margin:0;color:${BRAND.muted};font-size:12px;line-height:1.6;">Luma Home Goods · Small lamps for slower evenings.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function totalsHtml(order) {
  const cur = order.currency || 'usd';
  const rows = [
    ['Subtotal', formatCents(order.subtotalCents, cur)],
    ['Shipping', order.shippingCents === 0 ? 'Free' : formatCents(order.shippingCents, cur)],
  ];
  if (order.discountCents > 0) rows.push(['Discount', `−${formatCents(order.discountCents, cur)}`]);
  if (order.taxCents > 0) rows.push(['Tax', formatCents(order.taxCents, cur)]);
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;">
      ${rows
        .map(
          ([label, value]) => `
        <tr>
          <td style="padding:4px 0;color:${BRAND.muted};font-size:13px;">${escapeHtml(label)}</td>
          <td align="right" style="padding:4px 0;color:${BRAND.ink};font-size:13px;">${escapeHtml(value)}</td>
        </tr>`,
        )
        .join('')}
      <tr>
        <td style="padding:12px 0 0;border-top:1px solid ${BRAND.line};color:${BRAND.ink};font-size:14px;font-weight:700;">Total</td>
        <td align="right" style="padding:12px 0 0;border-top:1px solid ${BRAND.line};color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;">${escapeHtml(formatCents(order.totalCents, cur))}</td>
      </tr>
    </table>`;
}

function itemsTable(order, items) {
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 12px;">
      ${itemRows(items, order.currency || 'usd')}
    </table>`;
}

export function buildOrderConfirmation({ order, items, config, eta }) {
  const firstName = String(order.customerName || '').trim().split(/\s+/)[0] || 'there';
  const address = addressLines(order.shipping);
  const body = `
    <p style="margin:0 0 14px;color:${BRAND.muted};font-size:15px;line-height:1.65;">Hi ${escapeHtml(firstName)},</p>
    <p style="margin:0 0 18px;color:${BRAND.muted};font-size:15px;line-height:1.65;">Your payment is confirmed and our studio is getting your order ready. We’ll email your tracking link as soon as your parcel leaves us.</p>
    <div style="margin:0 0 20px;padding:14px 16px;border-radius:14px;background:${BRAND.paper};border:1px solid ${BRAND.line};">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="color:${BRAND.muted};font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">Order number</td>
          <td align="right" style="color:${BRAND.muted};font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">Estimated arrival</td>
        </tr>
        <tr>
          <td style="padding-top:4px;color:${BRAND.ink};font-size:15px;font-weight:700;">${escapeHtml(order.orderNumber)}</td>
          <td align="right" style="padding-top:4px;color:${BRAND.ink};font-size:15px;font-weight:700;">${escapeHtml(eta)}</td>
        </tr>
      </table>
    </div>
    <h2 style="margin:0 0 6px;color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:500;">Your order</h2>
    ${itemsTable(order, items)}
    ${totalsHtml(order)}
    ${
      address.length
        ? `<h2 style="margin:0 0 6px;color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:500;">Shipping to</h2>
           <p style="margin:0 0 18px;color:${BRAND.muted};font-size:14px;line-height:1.65;">${address.map(escapeHtml).join('<br />')}</p>`
        : ''
    }
    <p style="margin:0 0 8px;color:${BRAND.muted};font-size:14px;line-height:1.65;">You have 30 nights to try Luma at home. If it isn’t your glow, just reply to this email for a prepaid return and a full refund.</p>
    <p style="margin:0;color:${BRAND.muted};font-size:14px;line-height:1.65;">Warm regards,<br /><strong style="color:${BRAND.ink};">The Luma studio</strong></p>`;

  const html = layout({
    preheader: `Order ${order.orderNumber} is confirmed. Estimated arrival ${eta}.`,
    intro: 'Order confirmed',
    title: 'Your golden hour is on its way.',
    body,
    config,
  });

  const text = [
    `Hi ${firstName},`,
    '',
    `Your Luma order ${order.orderNumber} is confirmed. Estimated arrival: ${eta}.`,
    '',
    ...items.map(
      (item) =>
        `${item.quantity} × ${item.name} (${item.colorName}, ${item.bundleName}) — ${formatCents(item.totalCents, order.currency)}`,
    ),
    '',
    `Subtotal: ${formatCents(order.subtotalCents, order.currency)}`,
    `Shipping: ${order.shippingCents === 0 ? 'Free' : formatCents(order.shippingCents, order.currency)}`,
    ...(order.discountCents > 0 ? [`Discount: -${formatCents(order.discountCents, order.currency)}`] : []),
    ...(order.taxCents > 0 ? [`Tax: ${formatCents(order.taxCents, order.currency)}`] : []),
    `Total: ${formatCents(order.totalCents, order.currency)}`,
    ...(address.length ? ['', 'Shipping to:', ...address] : []),
    '',
    `We'll email your tracking link when your order ships.`,
    `Questions? Email ${config.supportEmail}.`,
  ].join('\n');

  return {
    kind: 'order_confirmation',
    toEmail: order.email,
    subject: `Your Luma order ${order.orderNumber} is confirmed`,
    html,
    text,
  };
}

export function buildOwnerNotification({ order, items, config, eta }) {
  const address = addressLines(order.shipping);
  const adminUrl = `${config.appUrl}/admin`;
  const body = `
    <p style="margin:0 0 18px;padding:14px 16px;border-radius:14px;background:${BRAND.paper};border:1px solid ${BRAND.line};color:${BRAND.ink};font-size:15px;line-height:1.6;">
      <strong>${escapeHtml(order.orderNumber)}</strong> · ${escapeHtml(formatCents(order.totalCents, order.currency))} · ${escapeHtml(eta)} arrival<br />
      ${escapeHtml(order.deliveryMethod === 'express' ? 'Express delivery' : 'Standard delivery')}
    </p>
    <h2 style="margin:0 0 6px;color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:500;">Customer</h2>
    <p style="margin:0 0 16px;color:${BRAND.muted};font-size:14px;line-height:1.65;">
      ${escapeHtml(order.customerName || 'Name not provided')}<br />
      <a href="mailto:${escapeHtml(order.email)}" style="color:${BRAND.clay};">${escapeHtml(order.email || 'Email not provided')}</a>
      ${order.phone ? `<br />${escapeHtml(order.phone)}` : ''}
    </p>
    <h2 style="margin:0 0 6px;color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:500;">Ship to</h2>
    <p style="margin:0 0 16px;color:${BRAND.muted};font-size:14px;line-height:1.65;">${address.map(escapeHtml).join('<br />') || 'No shipping address'}</p>
    <h2 style="margin:0 0 6px;color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:500;">Items</h2>
    ${itemsTable(order, items)}
    ${totalsHtml(order)}
    <p style="margin:0 0 4px;"><a href="${escapeHtml(adminUrl)}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:${BRAND.clay};color:#fff9f2;font-size:14px;font-weight:700;text-decoration:none;">Open order dashboard</a></p>`;

  const html = layout({
    preheader: `New order ${order.orderNumber} for ${formatCents(order.totalCents, order.currency)}.`,
    intro: 'New paid order',
    title: `${order.orderNumber} needs your attention.`,
    body,
    config,
  });

  const text = [
    `New paid order ${order.orderNumber} — ${formatCents(order.totalCents, order.currency)}`,
    `Customer: ${order.customerName || '—'} <${order.email || '—'}> ${order.phone || ''}`,
    `Ship to: ${address.join(', ') || '—'}`,
    ...items.map(
      (item) => `- ${item.quantity} × ${item.name} (${item.colorName}, ${item.bundleName})`,
    ),
    `Delivery: ${order.deliveryMethod}. Estimated arrival: ${eta}.`,
    `Manage order: ${adminUrl}`,
  ].join('\n');

  return {
    kind: 'owner_notification',
    toEmail: config.ownerEmail,
    subject: `New Luma order ${order.orderNumber} — ${formatCents(order.totalCents, order.currency)}`,
    html,
    text,
  };
}

export function buildShippingConfirmation({ order, items, config, tracking, eta }) {
  const firstName = String(order.customerName || '').trim().split(/\s+/)[0] || 'there';
  const trackingUrl = safeUrl(tracking.url);
  const trackingBlock = tracking.number
    ? `<div style="margin:0 0 20px;padding:14px 16px;border-radius:14px;background:${BRAND.paper};border:1px solid ${BRAND.line};">
        <p style="margin:0 0 4px;color:${BRAND.muted};font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">Tracking${tracking.carrier ? ` · ${escapeHtml(tracking.carrier)}` : ''}</p>
        <p style="margin:0;color:${BRAND.ink};font-size:16px;font-weight:700;letter-spacing:0.4px;">${escapeHtml(tracking.number)}</p>
        ${
          trackingUrl
            ? `<p style="margin:10px 0 0;"><a href="${escapeHtml(trackingUrl)}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:${BRAND.clay};color:#fff9f2;font-size:13px;font-weight:700;text-decoration:none;">Track your parcel</a></p>`
            : ''
        }
      </div>`
    : '';

  const body = `
    <p style="margin:0 0 14px;color:${BRAND.muted};font-size:15px;line-height:1.65;">Hi ${escapeHtml(firstName)},</p>
    <p style="margin:0 0 18px;color:${BRAND.muted};font-size:15px;line-height:1.65;">Good news: your Luma is on its way. Estimated arrival is <strong style="color:${BRAND.ink};">${escapeHtml(eta)}</strong>.</p>
    ${trackingBlock}
    <h2 style="margin:0 0 6px;color:${BRAND.ink};font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:500;">In this parcel</h2>
    ${itemsTable(order, items)}
    <p style="margin:0 0 8px;color:${BRAND.muted};font-size:14px;line-height:1.65;">When Luma arrives, twist the head to pick Golden, Rose or Ember, then tilt the lens toward a wall and enjoy the glow.</p>
    <p style="margin:0;color:${BRAND.muted};font-size:14px;line-height:1.65;">Warm regards,<br /><strong style="color:${BRAND.ink};">The Luma studio</strong></p>`;

  const html = layout({
    preheader: `Order ${order.orderNumber} has shipped.${tracking.number ? ` Tracking ${tracking.number}.` : ''}`,
    intro: 'On its way',
    title: 'Your Luma has shipped.',
    body,
    config,
  });

  const lines = [
    `Hi ${firstName},`,
    '',
    `Good news: your Luma order ${order.orderNumber} has shipped. Estimated arrival: ${eta}.`,
  ];
  if (tracking.number) lines.push(`Tracking (${tracking.carrier || 'carrier'}): ${tracking.number}`);
  if (trackingUrl) lines.push(`Track here: ${trackingUrl}`);
  lines.push(
    '',
    ...items.map((item) => `${item.quantity} × ${item.name} (${item.colorName}, ${item.bundleName})`),
    '',
    `Questions? Email ${config.supportEmail}.`,
  );
  const text = lines.join('\n');

  return {
    kind: 'shipping_confirmation',
    toEmail: order.email,
    subject: `Your Luma order ${order.orderNumber} has shipped`,
    html,
    text,
  };
}

/**
 * Resend-backed email delivery with a persistent outbox.
 * Emails are queued in the database and delivered when a provider key is present.
 */
export function createMailer({ config, db, fetchImpl = globalThis.fetch, logger = console }) {
  let active = null;

  async function runDispatch() {
    const pending = db.getPendingEmails(25);
    if (!pending.length) return { sent: 0, skipped: 0, failed: 0 };

    if (!config.resendApiKey) {
      for (const row of pending) {
        db.markEmailSkipped(
          row.id,
          'RESEND_API_KEY is not set. Add your Resend key and retry from the order dashboard.',
        );
      }
      return { sent: 0, skipped: pending.length, failed: 0 };
    }

    let sent = 0;
    let failed = 0;
    let skipped = 0;
    for (const row of pending) {
      try {
        const payload = {
          from: config.emailFrom,
          to: [row.to_email],
          subject: row.subject,
          html: row.html,
          text: row.text,
        };
        if (config.supportEmail && !config.supportEmail.endsWith('.example')) {
          payload.reply_to = config.supportEmail;
        }

        const response = await fetchImpl(`${config.resendApiBase}/emails`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.resendApiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': 'LumaStore/1.0',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(12000),
        });
        const bodyText = await response.text();
        let body = null;
        try {
          body = JSON.parse(bodyText);
        } catch {
          // Keep the raw text for the error message.
        }
        if (!response.ok) {
          throw new Error(`Resend returned ${response.status}: ${(body?.message || bodyText || 'send failed').slice(0, 240)}`);
        }
        db.markEmailSent(row.id, body?.id || null);
        sent += 1;
      } catch (error) {
        db.markEmailFailed(row.id, error.message || 'Email send failed');
        failed += 1;
        logger.error?.('Email delivery failed for outbox row', row.id, error.message);
      }
    }
    return { sent, disabled: 0, skipped, failed };
  }

  function dispatchPending() {
    if (active) return active;
    active = runDispatch()
      .catch((error) => {
        logger.error?.('Email dispatch failed:', error.message);
        return { sent: 0, skipped: 0, failed: 0, error: error.message };
      })
      .finally(() => {
        active = null;
      });
    return active;
  }

  return { dispatchPending };
}

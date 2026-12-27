import { BUNDLES, COLORS, PRODUCT } from './data.js';

export const MAX_LINE_QTY = 20;
export const MAX_ORDER_UNITS = 40;

export const bundleById = (id) => BUNDLES.find((bundle) => bundle.id === id);
export const colorById = (id) => (Object.hasOwn(COLORS, id) ? COLORS[id] : undefined);

/**
 * Validate and merge untrusted cart items. Returns null when the payload is invalid.
 */
export function sanitizeItems(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 12) return null;

  const merged = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') return null;
    const bundle = bundleById(entry.bundleId);
    const color = colorById(entry.colorId);
    const qty = Number(entry.qty);
    if (!bundle || !color || !Number.isInteger(qty) || qty < 1 || qty > MAX_LINE_QTY) {
      return null;
    }

    const key = `${entry.colorId}::${entry.bundleId}`;
    const existing = merged.get(key);
    if (existing) existing.qty = Math.min(MAX_LINE_QTY, existing.qty + qty);
    else merged.set(key, { colorId: entry.colorId, bundleId: entry.bundleId, qty });
  }

  const items = [...merged.values()];
  const totalUnits = items.reduce(
    (total, item) => total + item.qty * bundleById(item.bundleId).units,
    0,
  );
  if (totalUnits > MAX_ORDER_UNITS) return null;
  return items;
}

export function cartDetails(items) {
  const lines = items.flatMap((item) => {
    const bundle = bundleById(item.bundleId);
    const color = colorById(item.colorId);
    if (!bundle || !color) return [];
    const qty = Math.min(MAX_LINE_QTY, Math.max(1, Number(item.qty) || 1));
    return [
      {
        ...item,
        key: `${item.colorId}::${item.bundleId}`,
        qty,
        bundle,
        color,
        lineTotal: bundle.price * qty,
      },
    ];
  });

  const subtotal = lines.reduce((total, line) => total + line.lineTotal, 0);
  const remainingForFreeShipping = Math.max(0, PRODUCT.freeShippingThreshold - subtotal);
  const freeShippingProgress = Math.min(
    100,
    Math.round((subtotal / PRODUCT.freeShippingThreshold) * 100),
  );

  return { lines, subtotal, remainingForFreeShipping, freeShippingProgress };
}

export function shippingFor(subtotal, method) {
  if (method === 'express') return PRODUCT.expressShipping;
  return subtotal >= PRODUCT.freeShippingThreshold ? 0 : PRODUCT.flatShipping;
}

export function orderTotals(items, method = 'standard') {
  const { lines, subtotal, remainingForFreeShipping, freeShippingProgress } = cartDetails(items);
  const shipping = shippingFor(subtotal, method);
  return {
    lines,
    subtotal,
    shipping,
    total: subtotal + shipping,
    remainingForFreeShipping,
    freeShippingProgress,
  };
}

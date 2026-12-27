import { BUNDLES, COLORS } from './data.js';
import {
  bundleById,
  cartDetails,
  colorById,
  orderTotals,
  shippingFor,
} from './pricing.js';

const STORAGE_KEY = 'luma-bag-v1';

export { cartDetails, orderTotals, shippingFor };

export const money = (value) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);

function cleanItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const bundle = bundleById(item.bundleId);
    const color = colorById(item.colorId);
    const qty = Math.min(20, Math.max(1, Number.parseInt(item.qty, 10) || 1));
    if (!bundle || !color) return [];
    return [{ key: `${item.colorId}::${item.bundleId}`, colorId: item.colorId, bundleId: item.bundleId, qty }];
  });
}

export function loadCart() {
  try {
    return cleanItems(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'));
  } catch {
    return [];
  }
}

export function saveCart(items) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Storage can be blocked. The cart still works for this session.
  }
}

export function clearCart() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore blocked storage.
  }
}

export function addToCart(items, colorId, bundleId, qty = 1) {
  const color = colorById(colorId);
  const bundle = bundleById(bundleId);
  if (!color || !bundle) return items;
  const key = `${colorId}::${bundleId}`;
  const existing = items.find((item) => item.key === key);
  if (existing) {
    return items.map((item) =>
      item.key === key ? { ...item, qty: Math.min(20, item.qty + qty) } : item,
    );
  }
  return [...items, { key, colorId, bundleId, qty }];
}

export function updateQty(items, key, delta) {
  return items.flatMap((item) => {
    if (item.key !== key) return [item];
    const qty = item.qty + delta;
    return qty <= 0 ? [] : [{ ...item, qty: Math.min(20, qty) }];
  });
}

export function removeItem(items, key) {
  return items.filter((item) => item.key !== key);
}

export function cartCount(items) {
  return items.reduce((total, item) => total + item.qty * (bundleById(item.bundleId)?.units || 1), 0);
}

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

export const STRIPE_KEY_HINT =
  'sk_test_..., sk_live_..., rk_test_..., rk_live_... or a temporary sandbox key (rkcs_test_...)';
/**
 * Classify a Stripe secret key in one place.
 * Returns 'live', 'test', 'sandbox', or null when the value is malformed.
 */
export function classifyStripeKey(key) {
  const value = String(key || '').trim();
  if (/^(?:sk|rk)_live_[A-Za-z0-9_]{8,}$/.test(value)) return 'live';
  if (/^(?:sk|rk)_test_[A-Za-z0-9_]{8,}$/.test(value)) return 'test';
  if (/^rkcs_test_[A-Za-z0-9_]{8,}$/.test(value)) return 'sandbox';
  return null;
}

/**
 * Build the runtime configuration from environment variables.
 * Secrets stay on the server and are never sent to the storefront.
 */
export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  // Some shells export PORT=0 as a placeholder; ignore invalid or zero ports.
  const portCandidate = Number(env.PORT);
  const port =
    Number.isInteger(portCandidate) && portCandidate > 0 && portCandidate <= 65535 ? portCandidate : 8787;

  const stripeSecretKey = (env.STRIPE_SECRET_KEY || '').trim();
  const stripePublishableKey = (env.STRIPE_PUBLISHABLE_KEY || '').trim();
  const stripeWebhookSecret = (env.STRIPE_WEBHOOK_SECRET || '').trim();
  // Accept standard secret keys, restricted keys and temporary claimable sandbox keys.
  const stripeKeyKind = classifyStripeKey(stripeSecretKey);
  const stripeKeyFormatOk = Boolean(stripeKeyKind);
  const stripeLiveKey = stripeKeyKind === 'live';
  const stripeSandbox = stripeKeyKind === 'sandbox';
  const webhookConfigured = Boolean(stripeWebhookSecret);
  const sandboxExpiresAtRaw = (env.STRIPE_SANDBOX_EXPIRES_AT || '').trim();
  const stripeSandboxExpiresAt = /^\d{4}-\d{2}-\d{2}$/.test(sandboxExpiresAtRaw) ? sandboxExpiresAtRaw : null;

  const countries = (env.SHIPPING_COUNTRIES || 'US,CA,GB,AU')
    .split(',')
    .map((code) => code.trim().toUpperCase())
    .filter((code) => /^[A-Z]{2}$/.test(code));

  const rawAppUrl = (
    env.APP_URL ||
    (isProduction ? `http://127.0.0.1:${port}` : 'http://127.0.0.1:5173')
  ).trim();
  const appUrl = rawAppUrl.replace(/\/+$/, '');
  const appUrlConfigured = Boolean((env.APP_URL || '').trim());
  let appUrlValid = false;
  let appUrlHttps = false;
  let appUrlIssue = null;
  try {
    const parsed = new URL(appUrl);
    appUrlValid = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
    appUrlHttps = appUrlValid && parsed.protocol === 'https:';
    const originOnly =
      appUrlValid &&
      parsed.pathname === '/' &&
      !parsed.search &&
      !parsed.hash &&
      !parsed.username &&
      !parsed.password;
    if (isProduction) {
      const host = parsed.hostname.toLowerCase();
      if (!appUrlConfigured) {
        appUrlIssue = 'APP_URL is not set. Set it to your public https:// storefront URL.';
      } else if (!appUrlValid) {
        appUrlIssue = 'APP_URL is not a valid URL. Use the full https:// address of your storefront.';
      } else if (!appUrlHttps) {
        appUrlIssue = 'APP_URL must start with https:// in production.';
      } else if (!originOnly) {
        appUrlIssue = 'APP_URL must be the site origin only, with no path, query or login details.';
      } else if (/^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])$/i.test(host)) {
        appUrlIssue = 'APP_URL must be your public domain in production, not localhost.';
      } else if (/(^|\.)example(\.|$)|your-domain/i.test(host)) {
        appUrlIssue = 'APP_URL still uses a placeholder. Set your real https:// domain.';
      } else if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) {
        appUrlIssue = 'APP_URL must be a public domain name in production.';
      }
    }
  } catch {
    appUrlValid = false;
    if (isProduction) {
      appUrlIssue = !appUrlConfigured
        ? 'APP_URL is not set. Set it to your public https:// storefront URL.'
        : 'APP_URL is not a valid URL. Use the full https:// address of your storefront.';
    }
  }

  // Checkout only opens when real orders can be recorded and the buyer can return to the store.
  const stripeBlockers = [];
  if (!stripeSecretKey) {
    stripeBlockers.push('STRIPE_SECRET_KEY is not set.');
  } else if (!stripeKeyFormatOk) {
    stripeBlockers.push(`STRIPE_SECRET_KEY is not a valid Stripe secret key. Expected ${STRIPE_KEY_HINT}.`);
  }
  if (!webhookConfigured) {
    stripeBlockers.push(
      'STRIPE_WEBHOOK_SECRET is not set. Add the signing secret from your Stripe webhook endpoint (or stripe listen in test mode).',
    );
  }
  if (isProduction && stripeKeyKind && !stripeLiveKey) {
    stripeBlockers.push(
      'STRIPE_SECRET_KEY must be a live key (sk_live_... or rk_live_...) in production. Test and sandbox keys cannot take real payments.',
    );
  }
  if (isProduction && appUrlIssue) {
    stripeBlockers.push(appUrlIssue);
  }

  const stripeReady = stripeBlockers.length === 0;
  const demoFlag = env.DEMO_CHECKOUT === undefined ? !isProduction : env.DEMO_CHECKOUT === 'true';
  const paymentsMode = stripeReady ? 'stripe' : !isProduction && demoFlag ? 'demo' : 'unavailable';

  const supplierWebhookUrl = (env.SUPPLIER_WEBHOOK_URL || '').trim();
  const supplierWebhookSecret = (env.SUPPLIER_WEBHOOK_SECRET || '').trim();
  const supplierConfigured = Boolean(supplierWebhookUrl && supplierWebhookSecret);

  return {
    nodeEnv,
    isProduction,
    rootDir: ROOT_DIR,
    host: env.HOST || '127.0.0.1',
    port,
    appUrl,
    appUrlConfigured,
    appUrlValid,
    appUrlHttps,
    appUrlIssue,

    paymentsMode,
    stripeReady,
    stripeKeyKind,
    stripeKeyFormatOk,
    stripeSandbox,
    stripeSandboxExpiresAt: stripeSandbox ? stripeSandboxExpiresAt : null,
    stripeLive: stripeLiveKey,
    stripeSecretKey,
    stripePublishableKey,
    stripeWebhookSecret,
    webhookConfigured,
    stripeBlockers,
    stripeApi: {
      host: env.STRIPE_API_HOST || undefined,
      port: env.STRIPE_API_PORT ? Number(env.STRIPE_API_PORT) : undefined,
      protocol: env.STRIPE_API_PROTOCOL || undefined,
    },
    allowPromotionCodes: env.ALLOW_PROMOTION_CODES === 'true',
    automaticTax: env.STRIPE_AUTOMATIC_TAX === 'true',
    shippingCountries: countries.length ? countries : ['US', 'CA', 'GB', 'AU'],
    demoCheckout: paymentsMode === 'demo',

    dataDir: env.DATA_DIR ? path.resolve(ROOT_DIR, env.DATA_DIR) : path.join(ROOT_DIR, 'data'),

    adminUser: env.ADMIN_USER || 'admin',
    adminPassword: (env.ADMIN_PASSWORD || '').trim(),

    supportEmail: (env.SUPPORT_EMAIL || 'hello@luma.example').trim(),
    ownerEmail: (env.OWNER_EMAIL || '').trim(),
    emailFrom: (env.EMAIL_FROM || 'Luma <onboarding@resend.dev>').trim(),
    resendApiKey: (env.RESEND_API_KEY || '').trim(),
    resendApiBase: (env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, ''),
    emailConfigured: Boolean((env.RESEND_API_KEY || '').trim()),

    supplierWebhookUrl,
    supplierWebhookSecret,
    supplierUrlConfigured: Boolean(supplierWebhookUrl),
    supplierConfigured,
    supplierName: (env.SUPPLIER_NAME || '').trim(),
  };
}

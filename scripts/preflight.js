import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { ROOT_DIR, loadConfig } from '../server/config.js';

// Existing process environment variables win over .env, so hosts can set real values.
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });
const config = loadConfig();

const results = [];
const add = (level, name, detail) => results.push({ level, name, detail });
const placeholderHost = /(^|\.)example(\.|$)|your-domain/i;

// Runtime
if (config.isProduction) {
  add('pass', 'NODE_ENV', 'production');
} else {
  add('fail', 'NODE_ENV', `is ${config.nodeEnv}; set NODE_ENV=production on the host`);
}
if (config.host === '0.0.0.0') {
  add('pass', 'HOST', '0.0.0.0');
} else {
  add('warn', 'HOST', `${config.host}; Render needs HOST=0.0.0.0`);
}

// Public HTTPS URL (validated once in server/config.js)
if (!config.isProduction) {
  add('warn', 'APP_URL', `not checked until NODE_ENV=production (current: ${config.nodeEnv})`);
} else if (config.appUrlIssue) {
  add('fail', 'APP_URL', config.appUrlIssue);
} else {
  add('pass', 'APP_URL', config.appUrl);
}

// Stripe (reports the readiness state from server/config.js)
if (!config.stripeSecretKey) {
  add('fail', 'Stripe secret key', 'STRIPE_SECRET_KEY is not set');
} else if (!config.stripeKeyFormatOk) {
  add('fail', 'Stripe secret key', 'invalid format; use sk_live_... or rk_live_...');
} else if (!config.stripeLive) {
  add('fail', 'Stripe secret key', `is a ${config.stripeKeyKind} key; production needs a live key (sk_live_... or rk_live_...)`);
} else {
  add('pass', 'Stripe secret key', 'live key format');
}
add(
  config.webhookConfigured ? 'pass' : 'fail',
  'Stripe webhook secret',
  config.webhookConfigured ? 'set' : 'STRIPE_WEBHOOK_SECRET is not set',
);
if (config.stripeReady) {
  add('pass', 'Checkout readiness', 'paymentsMode=stripe (live checkout enabled)');
} else {
  add('fail', 'Checkout readiness', `paymentsMode=${config.paymentsMode}; fix the failed Stripe or APP_URL items above`);
}

// Owner dashboard
if (config.adminPassword.length < 12) {
  add('fail', 'ADMIN_PASSWORD', 'set a random password with at least 12 characters');
} else {
  add('pass', 'ADMIN_PASSWORD', 'set (12+ characters)');
}
add('pass', 'ADMIN_USER', config.adminUser === 'admin' ? 'admin' : 'custom user');

// Build output and persistent data directory
if (fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html'))) {
  add('pass', 'Storefront build', 'dist/index.html exists');
} else {
  add('fail', 'Storefront build', 'dist/index.html is missing; run npm run build first');
}
try {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const probe = path.join(config.dataDir, `.preflight-${process.pid}`);
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);
  add('pass', 'Data directory', `${config.dataDir} is writable`);
} catch (error) {
  add('fail', 'Data directory', `${config.dataDir} is not writable (${error.code || error.message})`);
}

// Email (recommended, but checkout can run without it)
if (config.emailConfigured) {
  add('pass', 'Email (Resend)', 'RESEND_API_KEY is set');
} else {
  add('warn', 'Email (Resend)', 'RESEND_API_KEY is not set; order emails will be skipped');
}
if (/onboarding@resend\.dev/i.test(config.emailFrom)) {
  add('warn', 'EMAIL_FROM', 'uses the Resend test sender; verify your domain and use your own sender before launch');
} else {
  add('pass', 'EMAIL_FROM', 'custom sender set');
}
if (!config.ownerEmail) {
  add('warn', 'OWNER_EMAIL', 'not set; new-order alert emails are skipped');
} else if (placeholderHost.test(config.ownerEmail.split('@')[1] || '')) {
  add('warn', 'OWNER_EMAIL', 'uses a placeholder domain');
} else {
  add('pass', 'OWNER_EMAIL', 'set');
}
if (!config.supportEmail || placeholderHost.test(config.supportEmail.split('@')[1] || '')) {
  add('warn', 'SUPPORT_EMAIL', 'still uses the placeholder hello@luma.example address shown on policy pages');
} else {
  add('pass', 'SUPPORT_EMAIL', 'set');
}

// Optional supplier webhook
if (config.supplierConfigured) {
  add('pass', 'Supplier webhook', 'set');
} else {
  add('warn', 'Supplier webhook', 'not set; use CSV export in /admin or add SUPPLIER_WEBHOOK_URL and SUPPLIER_WEBHOOK_SECRET');
}

for (const result of results) {
  console.log(`[${result.level.toUpperCase()}] ${result.name}: ${result.detail}`);
}
const failures = results.filter((result) => result.level === 'fail').length;
const warnings = results.filter((result) => result.level === 'warn').length;
const passed = results.length - failures - warnings;
console.log(`\n${failures ? 'NOT READY' : 'READY'} - ${passed} passed, ${warnings} warning(s), ${failures} failure(s).`);
if (warnings) console.log('Warnings do not block checkout. Fix them before launch.');
process.exitCode = failures ? 1 : 0;

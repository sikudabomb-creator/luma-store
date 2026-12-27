import path from 'node:path';
import dotenv from 'dotenv';
import { ROOT_DIR, loadConfig } from './config.js';
import { createApp } from './app.js';

// Real environment variables win over .env (standard hosting behavior).
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const config = loadConfig();
const { app, db, mailer } = createApp({ config });

const server = app.listen(config.port, config.host, () => {
  console.log(`Luma API listening on http://${config.host}:${config.port}`);
  console.log(`Storefront URL: ${config.appUrl}`);
  console.log(`Order dashboard: ${config.appUrl}/admin (user: ${config.adminUser})`);

  if (config.paymentsMode === 'stripe') {
    console.log(`Payments: Stripe ${config.stripeLive ? 'LIVE' : 'test'} mode`);
  } else if (config.paymentsMode === 'demo') {
    console.log('Payments: DEMO mode. No money will be taken.');
  } else {
    console.warn('WARNING: Stripe checkout is unavailable.');
  }
  if (config.paymentsMode !== 'stripe') {
    for (const blocker of config.stripeBlockers) {
      console.warn(`  Payments setup: ${blocker}`);
    }
  }

  if (!config.adminPassword) {
    console.warn('WARNING: ADMIN_PASSWORD is not set. The /admin order dashboard is disabled.');
  }
  if (!config.resendApiKey) {
    console.log('Email: outbox only (RESEND_API_KEY is not set). Emails are saved for retry.');
  }
  if (!config.ownerEmail) {
    console.log('Email: OWNER_EMAIL is not set, so new-order alerts are off.');
  }
  if (config.supplierConfigured) {
    console.log(`Fulfilment: supplier webhook auto-dispatch${config.supplierName ? ` (${config.supplierName})` : ''}.`);
  } else if (config.supplierUrlConfigured) {
    console.warn(
      'WARNING: SUPPLIER_WEBHOOK_URL is set but SUPPLIER_WEBHOOK_SECRET is empty. Supplier dispatch is off; fulfil manually.',
    );
  } else {
    console.log('Fulfilment: manual dispatch (SUPPLIER_WEBHOOK_URL is not set). Export orders from /admin.');
  }

  void mailer.dispatchPending();
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received. Closing Luma server...`);
  server.close(() => {
    try {
      db.close();
    } catch {
      // Database may already be closed.
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 8000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

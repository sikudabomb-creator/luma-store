import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { DatabaseSync } from 'node:sqlite';
import { ROOT_DIR, loadConfig } from '../server/config.js';

dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });
const config = loadConfig();

const source = path.join(config.dataDir, 'luma.sqlite');
if (!fs.existsSync(source)) {
  console.error(`No database found at ${source}`);
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const target = process.argv[2]
  ? path.resolve(process.cwd(), process.argv[2])
  : path.join(config.dataDir, `backup-${stamp}.sqlite`);

if (fs.existsSync(target)) {
  console.error(`Backup target already exists: ${target}`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(target), { recursive: true });

// VACUUM INTO writes a complete, consistent snapshot even while the server is running in WAL mode.
const db = new DatabaseSync(source);
try {
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

console.log(`Backup written to ${target}`);

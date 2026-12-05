/* npm run seed -- --reset   wipe the database and start fresh */
import fs from 'node:fs';
import { loadConfig, loadDotEnv } from '../config';
import { openDb } from './client';
import { ensureConnectors } from './seed';
import { Store } from './store';

loadDotEnv(process.cwd());
const config = loadConfig();
if (process.argv.includes('--reset') && config.dbUrl.startsWith('file:')) {
  const file = config.dbUrl.slice(5);
  for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
}
const store = new Store(await openDb(config.dbUrl));
await ensureConnectors(store);
console.log(`[strata] ready: ${config.dbUrl}`);

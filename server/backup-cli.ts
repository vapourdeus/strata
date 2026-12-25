/* CLI for creating and restoring Strata workspace backups.
 * Usage:
 *   npm run backup -- [output.tar.gz]
 *   npm run restore -- <backup.tar.gz>
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, loadDotEnv } from './config';
import { openDb } from './db/client';
import { applyPendingRestore, createBackup, stageRestore } from './backup';

loadDotEnv(process.cwd());

const [cmd, arg] = process.argv.slice(2);
const config = loadConfig();

if (cmd === 'backup') {
  const db = await openDb(config.dbUrl);
  const { archive, manifest } = await createBackup({
    db,
    dataDir: config.dataDir,
    dbUrl: config.dbUrl,
    envSecret: config.env.STRATA_SECRET_KEY,
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outPath = path.resolve(arg || `strata-backup-${stamp}.tar.gz`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, archive);
  console.log(`[strata] Backup written to ${outPath} (${archive.length} bytes, ${manifest.files.length} files, secret key ${manifest.hasSecretKey ? 'included' : 'external'})`);
  process.exit(0);
}

if (cmd === 'restore') {
  if (!arg) {
    console.error('Usage: npm run restore -- <backup.tar.gz>');
    process.exit(1);
  }
  const inPath = path.resolve(arg);
  if (!fs.existsSync(inPath)) {
    console.error(`Backup file not found: ${inPath}`);
    process.exit(1);
  }
  const archive = fs.readFileSync(inPath);
  const { manifest } = stageRestore(archive, config.dataDir);
  const applied = applyPendingRestore(config.dataDir, config.dbUrl);
  if (!applied) {
    console.error('Failed to apply staged restore.');
    process.exit(1);
  }
  console.log(`[strata] Restored backup from ${manifest.createdAt} (${manifest.files.length} files). Start Strata to use the restored workspace.`);
  process.exit(0);
}

console.error('Usage: tsx server/backup-cli.ts <backup|restore> [path]');
process.exit(1);

/* Zero-dependency tar+gzip workspace backup and staged restore. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db } from './db/client';
import { clearKeyCache } from './crypto';

export interface TarEntry {
  name: string;
  data: Buffer;
  mode?: number;
  mtime?: number;
}

export interface BackupManifest {
  version: 1;
  createdAt: string;
  appVersion: string;
  hasSecretKey: boolean;
  files: { path: string; size: number }[];
}

export interface PendingRestore {
  stagingDir: string;
  createdAt: string;
  manifest: BackupManifest;
}

const BLOCK = 512;
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const PENDING_FILE = 'restore-pending.json';

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const str = Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, '0');
  buf.write(str.slice(-(length - 1)), offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function readOctal(buf: Buffer, offset: number, length: number): number {
  const raw = buf.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/, '').trim();
  if (!raw) return 0;
  const parsed = parseInt(raw, 8);
  if (Number.isNaN(parsed) || parsed < 0) throw new Error('Invalid tar octal field');
  return parsed;
}

function readString(buf: Buffer, offset: number, length: number): string {
  const slice = buf.subarray(offset, offset + length);
  const zero = slice.indexOf(0);
  return (zero >= 0 ? slice.subarray(0, zero) : slice).toString('utf8');
}

function splitTarPath(entryPath: string): { name: string; prefix: string } {
  const norm = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (Buffer.byteLength(norm, 'utf8') <= 100) return { name: norm, prefix: '' };
  const idx = norm.lastIndexOf('/');
  if (idx > 0) {
    const prefix = norm.slice(0, idx);
    const name = norm.slice(idx + 1);
    if (Buffer.byteLength(name, 'utf8') <= 100 && Buffer.byteLength(prefix, 'utf8') <= 155) {
      return { name, prefix };
    }
  }
  throw new Error(`Tar entry path too long: ${entryPath}`);
}

/** Encode a list of files into a POSIX ustar tar buffer. */
export function encodeTar(entries: TarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (const entry of entries) {
    const { name, prefix } = splitTarPath(entry.name);
    const header = Buffer.alloc(BLOCK, 0);
    header.write(name, 0, 100, 'utf8');
    writeOctal(header, 100, 8, entry.mode ?? 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, entry.data.length);
    writeOctal(header, 136, 12, entry.mtime ?? nowSec);
    // Checksum field filled with spaces while computing checksum.
    header.fill(0x20, 148, 156);
    header[156] = 0x30; // '0' regular file
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    if (prefix) header.write(prefix, 345, 155, 'utf8');

    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += header[i]!;
    const chk = sum.toString(8).padStart(6, '0');
    header.write(chk, 148, 6, 'ascii');
    header[154] = 0;
    header[155] = 0x20;

    chunks.push(header);
    if (entry.data.length > 0) {
      chunks.push(entry.data);
      const rem = entry.data.length % BLOCK;
      if (rem !== 0) chunks.push(Buffer.alloc(BLOCK - rem, 0));
    }
  }

  // Two 512-byte zero blocks mark end of archive.
  chunks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(chunks);
}

function isZeroBlock(buf: Buffer, offset: number): boolean {
  for (let i = 0; i < BLOCK; i++) {
    if (buf[offset + i] !== 0) return false;
  }
  return true;
}

function assertSafeEntryPath(name: string): string {
  const norm = name.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm || norm.startsWith('/') || norm.includes('\0')) {
    throw new Error(`Unsafe archive entry path: ${name}`);
  }
  const parts = norm.split('/');
  if (parts.some((p) => p === '..' || p === '')) {
    throw new Error(`Unsafe archive entry path: ${name}`);
  }
  return norm;
}

/** Decode a POSIX ustar tar buffer into regular file entries, verifying header checksums. */
export function decodeTar(buf: Buffer): TarEntry[] {
  if (buf.length < BLOCK || buf.length % BLOCK !== 0) {
    throw new Error('Invalid tar archive size');
  }
  const entries: TarEntry[] = [];
  let offset = 0;

  while (offset + BLOCK <= buf.length) {
    if (isZeroBlock(buf, offset)) break;

    const header = buf.subarray(offset, offset + BLOCK);
    const expectedSum = readOctal(header, 148, 8);
    let actualSum = 0;
    for (let i = 0; i < BLOCK; i++) {
      actualSum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    if (actualSum !== expectedSum) {
      throw new Error('Corrupted tar header checksum');
    }

    const rawName = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    const mode = readOctal(header, 100, 8);
    const size = readOctal(header, 124, 12);
    const mtime = readOctal(header, 136, 12);
    const typeFlag = header[156];

    offset += BLOCK;
    if (offset + size > buf.length) {
      throw new Error('Truncated tar archive');
    }

    const data = Buffer.from(buf.subarray(offset, offset + size));
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    offset += padded;

    // Regular file ('0' or NUL). Directories ('5') are skipped.
    if (typeFlag === 0x30 || typeFlag === 0) {
      entries.push({ name: assertSafeEntryPath(fullName), data, mode, mtime });
    }
  }

  return entries;
}

export function packTarGz(entries: TarEntry[]): Buffer {
  return gzipSync(encodeTar(entries));
}

export function unpackTarGz(archive: Buffer): TarEntry[] {
  let raw: Buffer;
  try {
    raw = gunzipSync(archive);
  } catch {
    throw new Error('Invalid gzip archive');
  }
  return decodeTar(raw);
}

function collectDir(rootDir: string, relPrefix: string, out: TarEntry[]): void {
  if (!fs.existsSync(rootDir)) return;
  const items = fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    const abs = path.join(rootDir, item.name);
    const rel = `${relPrefix}/${item.name}`;
    if (item.isDirectory()) {
      collectDir(abs, rel, out);
    } else if (item.isFile()) {
      const stat = fs.statSync(abs);
      out.push({
        name: rel,
        data: fs.readFileSync(abs),
        mode: stat.mode & 0o777,
        mtime: Math.floor(stat.mtimeMs / 1000),
      });
    }
  }
}

function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

/**
 * Create a consistent workspace backup (.tar.gz) containing:
 * - strata.db (consistent snapshot via VACUUM INTO)
 * - files/ and floorplans/
 * - .secret.key (only when STRATA_SECRET_KEY is not set)
 * - manifest.json
 */
export async function createBackup(opts: {
  db: Db;
  dataDir: string;
  dbUrl: string;
  envSecret?: string;
}): Promise<{ archive: Buffer; manifest: BackupManifest }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-backup-'));
  try {
    const snapPath = path.join(tmpDir, 'strata.db');
    const escaped = snapPath.replace(/'/g, "''");
    await opts.db.$client.execute(`VACUUM INTO '${escaped}'`);
    const dbData = fs.readFileSync(snapPath);

    const entries: TarEntry[] = [{ name: 'strata.db', data: dbData, mode: 0o600 }];
    collectDir(path.join(opts.dataDir, 'files'), 'files', entries);
    collectDir(path.join(opts.dataDir, 'floorplans'), 'floorplans', entries);

    const hasEnvSecret = Boolean((opts.envSecret ?? process.env.STRATA_SECRET_KEY ?? '').trim());
    const keyFile = path.join(opts.dataDir, '.secret.key');
    let hasSecretKey = false;
    if (!hasEnvSecret && fs.existsSync(keyFile) && fs.statSync(keyFile).isFile()) {
      entries.push({ name: '.secret.key', data: fs.readFileSync(keyFile), mode: 0o600 });
      hasSecretKey = true;
    }

    const manifest: BackupManifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      appVersion: readAppVersion(),
      hasSecretKey,
      files: entries.map((e) => ({ path: e.name, size: e.data.length })),
    };
    entries.unshift({
      name: 'manifest.json',
      data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
      mode: 0o644,
    });

    return { archive: packTarGz(entries), manifest };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const ALLOWED_TOP_LEVEL = new Set(['manifest.json', 'strata.db', '.secret.key']);

function isAllowedBackupPath(rel: string): boolean {
  if (ALLOWED_TOP_LEVEL.has(rel)) return true;
  if (rel.startsWith('files/') || rel.startsWith('floorplans/')) return true;
  return false;
}

/** Validate a backup archive, extract it to a staging directory, and record restore-pending.json. */
export function stageRestore(archive: Buffer, dataDir: string): { stagingDir: string; manifest: BackupManifest } {
  const entries = unpackTarGz(archive);
  const byName = new Map<string, TarEntry>();
  for (const entry of entries) {
    if (!isAllowedBackupPath(entry.name)) {
      throw new Error(`Unexpected file in backup archive: ${entry.name}`);
    }
    byName.set(entry.name, entry);
  }

  const manifestEntry = byName.get('manifest.json');
  if (!manifestEntry) throw new Error('Backup archive is missing manifest.json');
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8')) as BackupManifest;
  } catch {
    throw new Error('Backup manifest.json is not valid JSON');
  }
  if (!manifest || manifest.version !== 1 || typeof manifest.createdAt !== 'string' || !Array.isArray(manifest.files)) {
    throw new Error('Unsupported or malformed backup manifest');
  }

  const dbEntry = byName.get('strata.db');
  if (!dbEntry || dbEntry.data.length < SQLITE_MAGIC.length || !dbEntry.data.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) {
    throw new Error('Backup archive does not contain a valid SQLite database');
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const stagingName = `restore-staging-${Date.now()}`;
  const stagingDir = path.join(dataDir, stagingName);
  fs.mkdirSync(stagingDir, { recursive: true });

  const resolvedStaging = path.resolve(stagingDir);
  for (const entry of entries) {
    const dest = path.resolve(resolvedStaging, entry.name);
    if (!dest.startsWith(resolvedStaging + path.sep)) {
      throw new Error(`Unsafe backup entry destination: ${entry.name}`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.data, { mode: entry.mode ?? 0o644 });
  }

  const pending: PendingRestore = {
    stagingDir: stagingName,
    createdAt: new Date().toISOString(),
    manifest,
  };
  fs.writeFileSync(path.join(dataDir, PENDING_FILE), JSON.stringify(pending, null, 2) + '\n', 'utf8');
  return { stagingDir, manifest };
}

/**
 * Apply a staged restore if `restore-pending.json` exists in `dataDir`.
 * Must be called before opening SQLite in `createApp()`.
 */
export function applyPendingRestore(dataDir: string, dbUrl: string): boolean {
  const pendingPath = path.join(dataDir, PENDING_FILE);
  if (!fs.existsSync(pendingPath)) return false;

  let pending: PendingRestore;
  try {
    pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8')) as PendingRestore;
  } catch {
    fs.rmSync(pendingPath, { force: true });
    return false;
  }

  const resolvedData = path.resolve(dataDir);
  const stagingDir = path.resolve(resolvedData, pending.stagingDir);
  if (!stagingDir.startsWith(resolvedData + path.sep) || !fs.existsSync(stagingDir)) {
    fs.rmSync(pendingPath, { force: true });
    return false;
  }

  const stagedDb = path.join(stagingDir, 'strata.db');
  if (!fs.existsSync(stagedDb)) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.rmSync(pendingPath, { force: true });
    return false;
  }

  const targetDb = dbUrl.startsWith('file:') ? path.resolve(dbUrl.slice('file:'.length)) : path.join(resolvedData, 'strata.db');
  fs.mkdirSync(path.dirname(targetDb), { recursive: true });
  for (const suffix of ['-wal', '-shm']) {
    fs.rmSync(targetDb + suffix, { force: true });
  }
  fs.copyFileSync(stagedDb, targetDb);

  for (const sub of ['files', 'floorplans']) {
    const destDir = path.join(resolvedData, sub);
    const srcDir = path.join(stagingDir, sub);
    fs.rmSync(destDir, { recursive: true, force: true });
    if (fs.existsSync(srcDir)) {
      fs.cpSync(srcDir, destDir, { recursive: true });
    }
  }

  const stagedKey = path.join(stagingDir, '.secret.key');
  if (fs.existsSync(stagedKey)) {
    const destKey = path.join(resolvedData, '.secret.key');
    fs.copyFileSync(stagedKey, destKey);
    fs.chmodSync(destKey, 0o600);
    clearKeyCache();
  }

  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.rmSync(pendingPath, { force: true });
  return true;
}

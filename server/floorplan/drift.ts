export interface UnmappedDir {
  dir: string;
  fileCount: number;
}

export interface BlueprintDriftSummary {
  totalBlueprintPaths: number;
  mappedCount: number;
  missingCount: number;
  unmappedDirCount: number;
  totalRepoFiles: number;
  inSync: boolean;
}

export interface BlueprintDriftReport {
  missingPaths: string[];
  unmappedDirs: UnmappedDir[];
  summary: BlueprintDriftSummary;
}

const IGNORED_TOP_DIRS = new Set([
  '.git',
  '.github',
  '.vscode',
  '.idea',
  'node_modules',
  'dist',
  'build',
  'coverage',
  'vendor',
  'floorplan',
  '.next',
  '.cache',
]);

function normalizePath(p: string): string {
  return p
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

/** Check whether a normalized blueprint path or glob covers a normalized repo file path. */
function pathCoversFile(bpPath: string, repoFile: string): boolean {
  if (!bpPath) return false;
  if (bpPath === '*' || bpPath === '**') return true;
  if (bpPath.endsWith('/**')) {
    const prefix = bpPath.slice(0, -3);
    return repoFile === prefix || repoFile.startsWith(`${prefix}/`);
  }
  if (bpPath.endsWith('/*')) {
    const prefix = bpPath.slice(0, -2);
    if (!repoFile.startsWith(`${prefix}/`)) return false;
    const rest = repoFile.slice(prefix.length + 1);
    return !rest.includes('/');
  }
  if (repoFile === bpPath) return true;
  if (repoFile.startsWith(`${bpPath}/`)) return true;
  return false;
}

/**
 * Pure drift computation comparing blueprint component/file paths against repository files.
 * Reports missing blueprint paths, unmapped top-level source directories, and summary counts.
 */
export function computeBlueprintDrift(
  blueprintPaths: string[],
  repoFiles: string[]
): BlueprintDriftReport {
  const normFiles = Array.from(new Set(repoFiles.map(normalizePath).filter(Boolean)));
  const normBpPaths = Array.from(new Set(blueprintPaths.map(normalizePath).filter(Boolean)));

  const missingPaths: string[] = [];
  for (const bp of normBpPaths) {
    const matched = normFiles.some((f) => pathCoversFile(bp, f));
    if (!matched) {
      missingPaths.push(bp);
    }
  }

  // Group repo files by top-level directory
  const filesByTopDir = new Map<string, string[]>();
  for (const f of normFiles) {
    const slash = f.indexOf('/');
    if (slash <= 0) continue;
    const topDir = f.slice(0, slash);
    if (IGNORED_TOP_DIRS.has(topDir) || topDir.startsWith('.')) continue;
    const list = filesByTopDir.get(topDir) ?? [];
    list.push(f);
    filesByTopDir.set(topDir, list);
  }

  const unmappedDirs: UnmappedDir[] = [];
  for (const [dir, dirFiles] of filesByTopDir.entries()) {
    const covered = dirFiles.some((f) => normBpPaths.some((bp) => pathCoversFile(bp, f)));
    if (!covered) {
      unmappedDirs.push({ dir, fileCount: dirFiles.length });
    }
  }
  unmappedDirs.sort((a, b) => b.fileCount - a.fileCount || a.dir.localeCompare(b.dir));

  const missingCount = missingPaths.length;
  const totalBlueprintPaths = normBpPaths.length;
  const mappedCount = totalBlueprintPaths - missingCount;

  return {
    missingPaths,
    unmappedDirs,
    summary: {
      totalBlueprintPaths,
      mappedCount,
      missingCount,
      unmappedDirCount: unmappedDirs.length,
      totalRepoFiles: normFiles.length,
      inSync: missingCount === 0 && unmappedDirs.length === 0,
    },
  };
}

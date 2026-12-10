export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
  oldLine?: number;
  newLine?: number;
}

/**
 * Pure LCS (Longest Common Subsequence) line diff between `oldText` and `newText`.
 * Returns ordered lines marked as 'same', 'add', or 'del' with 1-based line numbers.
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText === '' ? [] : oldText.split(/\r?\n/);
  const newLines = newText === '' ? [] : newText.split(/\r?\n/);

  const m = oldLines.length;
  const n = newLines.length;

  if (m === 0 && n === 0) return [];
  if (m === 0) {
    return newLines.map((text, idx) => ({ kind: 'add', text, newLine: idx + 1 }));
  }
  if (n === 0) {
    return oldLines.map((text, idx) => ({ kind: 'del', text, oldLine: idx + 1 }));
  }

  // dp[i][j] = LCS length of oldLines[i..] and newLines[j..]
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        row[j] = nextRow[j + 1] + 1;
      } else {
        row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      out.push({ kind: 'same', text: oldLines[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: oldLines[i], oldLine: i + 1 });
      i++;
    } else {
      out.push({ kind: 'add', text: newLines[j], newLine: j + 1 });
      j++;
    }
  }
  while (i < m) {
    out.push({ kind: 'del', text: oldLines[i], oldLine: i + 1 });
    i++;
  }
  while (j < n) {
    out.push({ kind: 'add', text: newLines[j], newLine: j + 1 });
    j++;
  }

  return out;
}

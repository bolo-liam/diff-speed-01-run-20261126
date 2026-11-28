// Fast Diff — a faster drop-in for makefun-diff 1.0.0.
//
// Own implementation, written from the rule in the kit (prefix trim, suffix
// trim, Myers greedy search with deletion preferred on a tie, no edge pruning,
// snake over every run of equal lines, then the makefun-diff/1 patch format
// with 3 lines of context and hunks merged across at most 6 kept lines).
//
// Speed comes from three changes versus the reference's linked-list paths:
//  1. lines are interned to small integers once (Map<string, int>), so every
//     comparison inside the search is an int comparison, not a string one;
//  2. the search keeps only one flat Int32Array of furthest-x values, one
//     short row per edit depth d (row d starts at d*(d+1)/2), instead of
//     allocating a path object per diagonal per depth;
//  3. the edit script is recovered by walking that trace backwards, which
//     reproduces the reference's forward choices exactly (same candidates,
//     same gates, same tie-break), so the patch is identical.

const KEEP = 0;
const DEL = 1;
const INS = 2;

// Reused trace buffer: row d occupies trace[d*(d+1)/2 .. +d], entry j is the
// furthest old position + 1 on diagonal k = 2j - d (0 = old position -1,
// -1 = no path). Grown as needed; reused across cases. Pre-sized for the
// depths this generator draws (D lands near 3,500-4,000), so a run normally
// never reallocates; the pages are only touched as rows are written.
let trace = new Int32Array(((4201 * 4202) / 2) | 0);
let traceCapD = 4200;

function ensureTrace(d) {
  if (d <= traceCapD) return trace;
  let cap = traceCapD;
  while (cap < d) cap = cap * 2 + 1;
  const need = ((cap + 1) * (cap + 2)) / 2;
  const next = new Int32Array(need);
  next.set(trace.subarray(0, ((traceCapD + 1) * (traceCapD + 2)) / 2));
  trace = next;
  traceCapD = cap;
  return trace;
}

/** Split a text into its line parts; returns { parts, n, endsNL }. */
function splitLines(text) {
  const parts = text.split('\n');
  const endsNL = text.length === 0 ? false : text.charCodeAt(text.length - 1) === 10;
  let n;
  if (text.length === 0) n = 0;
  else if (endsNL) n = parts.length - 1;
  else n = parts.length;
  return { parts, n, endsNL };
}

/** Intern the lines of both texts to integer ids (terminated and bare lines live in separate id spaces). */
function intern(a, b) {
  const mapT = new Map();
  const mapB = new Map();
  const A = new Int32Array(a.n);
  const B = new Int32Array(b.n);
  let nextT = 0;
  let nextB = -1;
  for (let i = 0; i < a.n; i++) {
    const bare = !a.endsNL && i === a.n - 1;
    const p = a.parts[i];
    if (bare) {
      let id = mapB.get(p);
      if (id === undefined) { id = nextB--; mapB.set(p, id); }
      A[i] = id;
    } else {
      let id = mapT.get(p);
      if (id === undefined) { id = nextT++; mapT.set(p, id); }
      A[i] = id;
    }
  }
  for (let i = 0; i < b.n; i++) {
    const bare = !b.endsNL && i === b.n - 1;
    const p = b.parts[i];
    if (bare) {
      let id = mapB.get(p);
      if (id === undefined) { id = nextB--; mapB.set(p, id); }
      B[i] = id;
    } else {
      let id = mapT.get(p);
      if (id === undefined) { id = nextT++; mapT.set(p, id); }
      B[i] = id;
    }
  }
  return { A, B };
}

/**
 * The edit runs of the trimmed middle (A[0..n), B[0..m)) as [kind, count]
 * runs in order, recovered by backtracking the forward trace.
 */
function myersRuns(A, n, B, m) {
  if (n === 0 && m === 0) return [];
  if (n === 0) return [[INS, m]];
  if (m === 0) return [[DEL, n]];

  // Forward search, storing one row of furthest-x per depth.
  // T is the trace array, local so the hot loop never re-reads the module binding.
  let T = trace;
  let D = -1;
  let kFinal = 0;
  let done = false;
  // d = 0 (sentinels end the snake: A[n] and B[m] are distinct ids).
  let x = -1;
  let y = -1;
  while (A[x + 1] === B[y + 1]) { x++; y++; }
  T[0] = x + 1;
  if (x + 1 >= n && y + 1 >= m) { D = 0; done = true; }
  for (let d = 1; !done && d <= n + m; d++) {
    if (d > traceCapD) T = ensureTrace(d);
    const rowOff = (d * (d + 1)) / 2;
    const prevOff = ((d - 1) * d) / 2;
    const P = T.subarray(prevOff, prevOff + d);
    const R = T.subarray(rowOff, rowOff + d + 1);
    // j indexes the diagonal: k = 2j - d, j = 0..d.
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      // Removal candidate: row d-1, diagonal k-1, index j-1.
      // Insertion candidate: row d-1, diagonal k+1, index j.
      let xDel = -2;
      let xIns = -2;
      if (j - 1 >= 0) {
        const sR = P[j - 1];
        if (sR >= 0 && sR < n) xDel = sR; // oldPos+1 = sR
      }
      if (j <= d - 1) {
        const sA = P[j];
        if (sA >= 0 && sA - 1 - k < m) xIns = sA - 1; // oldPos of add path
      }
      if (xDel === -2 && xIns === -2) { R[j] = -1; continue; }
      let xx;
      if (xDel >= xIns) xx = xDel; // deletion wins ties, exactly as the reference
      else xx = xIns;
      let yy = xx - k;
      while (A[xx + 1] === B[yy + 1]) { xx++; yy++; }
      R[j] = xx + 1;
      if (xx + 1 >= n && yy + 1 >= m) { D = d; kFinal = k; done = true; break; }
    }
  }
  if (!done) throw new Error('fast-diff: search ended without reaching both ends');

  // Backtrack from (D, kFinal), rebuilding the op sequence in reverse.
  const rev = [];
  let k = kFinal;
  let xEnd = T[(D * (D + 1)) / 2 + ((kFinal + D) >> 1)] - 1;
  for (let d = D; d >= 1; d--) {
    const prevOff = ((d - 1) * d) / 2;
    const j = (k + d) >> 1;
    let xDel = -2;
    let xIns = -2;
    if (j - 1 >= 0) {
      const sR = T[prevOff + j - 1];
      if (sR >= 0 && sR < n) xDel = sR;
    }
    if (j <= d - 1) {
      const sA = T[prevOff + j];
      if (sA >= 0 && sA - 1 - k < m) xIns = sA - 1;
    }
    let x0;
    let kind;
    if (xDel >= xIns) { x0 = xDel; kind = DEL; k = k - 1; }
    else { x0 = xIns; kind = INS; k = k + 1; }
    const keep = xEnd - x0;
    if (keep > 0) rev.push([KEEP, keep]);
    rev.push([kind, 1]);
    xEnd = T[prevOff + ((k + d - 1) >> 1)] - 1;
  }
  // d = 0 snake from the start.
  const keep0 = xEnd + 1;
  if (keep0 > 0) rev.push([KEEP, keep0]);

  // Reverse and merge adjacent runs of the same kind.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const [kind, count] = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('fast-diff: the input is { old, new }, two strings');
  }
  const a = splitLines(input.old);
  const b = splitLines(input.new);
  const n = a.n;
  const m = b.n;
  const { A, B } = intern(a, b);

  // Common prefix, then common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  // The middle segment, copied into sentinel-terminated arrays so the
  // search's snake loop needs no bounds checks.
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;
  const A2 = new Int32Array(n2 + 1);
  const B2 = new Int32Array(m2 + 1);
  A2.set(A.subarray(prefix, n - suffix));
  B2.set(B.subarray(prefix, m - suffix));
  A2[n2] = 1073741824;
  B2[m2] = 1073741825;
  const mid = myersRuns(A2, n2, B2, m2);
  for (const r of mid) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push(r);
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === KEEP) last[1] += suffix;
    else runs.push([KEEP, suffix]);
  }

  // Change runs: stretches of deletions/insertions between kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) { o += count; p += count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) { c.dels += count; o += count; deleted += count; }
    else { c.ins += count; p += count; inserted += count; }
  }

  // Hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const aParts = a.parts;
  const bParts = b.parts;
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const term = at < n - 1 || a.endsNL;
        out.push(term ? `=${aParts[at]}\n` : `=${aParts[at]}\n%\n`);
      }
      for (let i = 0; i < c.dels; i++) {
        const idx = c.o + i;
        const term = idx < n - 1 || a.endsNL;
        out.push(term ? `-${aParts[idx]}\n` : `-${aParts[idx]}\n%\n`);
      }
      for (let i = 0; i < c.ins; i++) {
        const idx = c.p + i;
        const term = idx < m - 1 || b.endsNL;
        out.push(term ? `+${bParts[idx]}\n` : `+${bParts[idx]}\n%\n`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const term = at < n - 1 || a.endsNL;
      out.push(term ? `=${aParts[at]}\n` : `=${aParts[at]}\n%\n`);
    }
  }
  return out.join('');
}

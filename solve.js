// solve.js — a fast, from-scratch drop-in for makefun-diff 1.0.0.
//
// Answers { old, new } with make.fun's own patch of the two texts, as one
// JSON string. The rule, from the competition spec:
//
//   Lines: a text is cut after every "\n" (the only separator; "\r" is part
//   of its line); a last line with no "\n" is a line too. Two lines are
//   equal only when they are the same code units, newline or its absence
//   included.
//   Edit script: keep the common prefix lines, then the common suffix of
//   what is left; between them Myers's greedy search from the first lines,
//   keeping on each diagonal the path reaching furthest into the old text,
//   and when a deletion and an insertion reach the same point, the
//   deletion's path; never move past either text's end, prune no edge
//   diagonal, follow every run of equal lines as far as it goes; the first
//   path to reach both ends is the script.
//   Patch: header "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
//   then per hunk "@ os ol ns nl" plus one line per covered line ("=" kept,
//   "-" deleted, "+" inserted); each run of changes lists deletions before
//   insertions, shows up to 3 kept lines before/after, two runs at most 6
//   kept lines apart share a hunk. A line ending its text with no newline
//   is written with one and followed by a line "%". Identical texts give
//   the header line alone.
//
// Speed: lines are interned to integer ids (Map<string, number>) so every
// comparison in the search is an int compare; the Myers search runs over
// Int32Array V snapshots (one per edit depth, the exact history the
// backtrack needs), with prefix/suffix trimming and fast paths for empty
// and identical sides. Nothing is cached from one case to the next.

const KEEP = 0;
const DEL = 1;
const INS = 2;
const CONTEXT = 3;

/**
 * Split a text into its lines (each with its "\n", the last one without
 * when the text does not end in one) and intern each line to an integer
 * id shared with the other text, so equal lines get equal ids.
 * Returns the ids as an Int32Array; `byId` collects id -> line string.
 */
function internLines(text, map, byId) {
  const ids = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < text.length) {
        const line = text.slice(start);
        let id = map.get(line);
        if (id === undefined) {
          id = byId.length;
          map.set(line, id);
          byId.push(line);
        }
        ids.push(id);
      }
      break;
    }
    const line = text.slice(start, nl + 1);
    let id = map.get(line);
    if (id === undefined) {
      id = byId.length;
      map.set(line, id);
      byId.push(line);
    }
    ids.push(id);
    start = nl + 1;
  }
  return Int32Array.from(ids);
}

/**
 * Myers's greedy search on the middle regions A (length n) and B (length
 * m), both already prefix/suffix trimmed. Returns the edit ops for the
 * middle region as a Uint8Array slice (KEEP/DEL/INS), in order.
 *
 * The search keeps, for each edit depth d, the furthest x reached on each
 * diagonal k = x - y. A step to k comes from k-1 by a deletion (x+1) or
 * from k+1 by an insertion (y+1, same x); the further x wins, the
 * deletion on a tie; a step past either text's end is no candidate. After
 * the step the path follows equal lines as far as they go. The first path
 * to reach (n, m) is the script; the V snapshot of every depth is kept so
 * the backtrack replays the same choices.
 */
function myersOps(A, B, n, m) {
  if (n === 0) return new Uint8Array(m).fill(INS);
  if (m === 0) return new Uint8Array(n).fill(DEL);

  // Vs[d] is the V array of depth d: Vs[d][k + d] is the furthest x on
  // diagonal k after d edits and its snake.
  const Vs = [];
  let D = -1;

  // Depth 0: the snake from (0, 0).
  let V0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && A[x] === B[y]) {
    x++;
    y++;
  }
  V0[0] = x;
  Vs.push(V0);
  if (x === n && y === m) D = 0;

  for (let d = 1; D < 0; d++) {
    const Vd = new Int32Array(2 * d + 1);
    const Vp = Vs[d - 1];
    // Low edge k = -d: only an insertion can reach it (Vp[0] is k + 1).
    {
      const vi = Vp[0];
      if (vi < 0 || vi + d > m) {
        Vd[0] = -1;
      } else {
        let xx = vi;
        let yy = xx + d;
        while (xx < n && yy < m && A[xx] === B[yy]) {
          xx++;
          yy++;
        }
        Vd[0] = xx;
        if (xx === n && yy === m) {
          D = d;
          Vs.push(Vd);
          break;
        }
      }
    }
    // Middle diagonals: Vd[t] with t = k + d; predecessors Vp[t - 2]
    // (deletion from k - 1) and Vp[t] (insertion from k + 1).
    for (let t = 2; t < 2 * d; t += 2) {
      const k = t - d;
      const vd = Vp[t - 2];
      const vi = Vp[t];
      const delOk = vd >= 0 && vd + 1 <= n;
      const insOk = vi >= 0 && vi - k <= m;
      let xx;
      if (!delOk && !insOk) {
        Vd[t] = -1;
        continue;
      }
      // Further into the old text wins; the deletion wins a tie.
      xx = !insOk || (delOk && vd + 1 >= vi) ? vd + 1 : vi;
      let yy = xx - k;
      while (xx < n && yy < m && A[xx] === B[yy]) {
        xx++;
        yy++;
      }
      Vd[t] = xx;
      if (xx === n && yy === m) {
        D = d;
        Vs.push(Vd);
        break;
      }
    }
    if (D >= 0) break;
    // High edge k = d: only a deletion can reach it (Vp[2d - 2] is k - 1).
    {
      const vd = Vp[2 * d - 2];
      if (vd < 0 || vd + 1 > n) {
        Vd[2 * d] = -1;
      } else {
        let xx = vd + 1;
        let yy = xx - d;
        while (xx < n && yy < m && A[xx] === B[yy]) {
          xx++;
          yy++;
        }
        Vd[2 * d] = xx;
        if (xx === n && yy === m) D = d;
      }
    }
    Vs.push(Vd);
  }

  // Backtrack from (n, m), replaying each depth's choice, and fill the
  // ops from the end backwards.
  const ops = new Uint8Array(n + m);
  let oi = n + m;
  let xx = n;
  let yy = m;
  for (let d = D; d >= 1; d--) {
    const k = xx - yy;
    const Vp = Vs[d - 1];
    let prevK;
    if (k === -d) {
      prevK = k + 1;
    } else if (k === d) {
      prevK = k - 1;
    } else {
      const vd = Vp[k + d - 2];
      const vi = Vp[k + d];
      const delOk = vd >= 0 && vd + 1 <= n;
      const insOk = vi >= 0 && vi - k <= m;
      prevK = delOk && (!insOk || vd + 1 >= vi) ? k - 1 : k + 1;
    }
    const prevX = Vp[prevK + (d - 1)];
    const prevY = prevX - prevK;
    let postX;
    let postY;
    let op;
    if (prevK === k - 1) {
      postX = prevX + 1;
      postY = prevY;
      op = DEL;
    } else {
      postX = prevX;
      postY = prevY + 1;
      op = INS;
    }
    const keeps = xx - postX;
    for (let i = 0; i < keeps; i++) ops[--oi] = KEEP;
    ops[--oi] = op;
    xx = prevX;
    yy = prevY;
  }
  // The depth-0 snake: the keeps from (0, 0) to (xx, yy).
  for (let i = 0; i < xx; i++) ops[--oi] = KEEP;
  return ops.subarray(oi);
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  const oldText = input.old;
  const newText = input.new;

  const map = new Map();
  const byId = [];
  const A = internLines(oldText, map, byId);
  const B = internLines(newText, map, byId);
  const N = A.length;
  const M = B.length;

  // Common prefix, then common suffix of what is left.
  let p = 0;
  const minLen = N < M ? N : M;
  while (p < minLen && A[p] === B[p]) p++;
  let s = 0;
  while (s < minLen - p && A[N - 1 - s] === B[M - 1 - s]) s++;

  // The edit ops of the whole texts: prefix keeps, middle ops, suffix.
  const mid = myersOps(A.subarray(p, N - s), B.subarray(p, M - s), N - p - s, M - p - s);
  const ops = new Uint8Array(p + mid.length + s);
  ops.fill(KEEP, 0, p);
  ops.set(mid, p);
  ops.fill(KEEP, p + mid.length);

  // Change runs: maximal del/ins stretches between keeps.
  const runs = [];
  let oi = 0;
  let ni = 0;
  let totalDel = 0;
  let totalIns = 0;
  for (let i = 0; i < ops.length; ) {
    const op = ops[i];
    if (op === KEEP) {
      oi++;
      ni++;
      i++;
      continue;
    }
    const run = { op: i, oStart: oi, del: 0, nStart: ni, ins: 0 };
    while (i < ops.length && ops[i] !== KEEP) {
      if (ops[i] === DEL) {
        run.del++;
        oi++;
        totalDel++;
      } else {
        run.ins++;
        ni++;
        totalIns++;
      }
      i++;
    }
    run.len = run.del + run.ins;
    runs.push(run);
  }

  // Hunks: runs with at most 2 * CONTEXT kept lines between them share
  // one; each hunk shows up to CONTEXT kept lines before/after its runs.
  const hunks = [];
  for (let r = 0; r < runs.length; ) {
    let last = r;
    while (
      last + 1 < runs.length &&
      runs[last + 1].op - (runs[last].op + runs[last].len) <= 2 * CONTEXT
    ) {
      last++;
    }
    const first = runs[r];
    const lastRun = runs[last];
    const before = first.op < CONTEXT ? first.op : CONTEXT;
    const endOp = lastRun.op + lastRun.len;
    const after = ops.length - endOp < CONTEXT ? ops.length - endOp : CONTEXT;
    hunks.push({
      opStart: first.op - before,
      opEnd: endOp + after,
      oStart: first.oStart - before,
      oEnd: lastRun.oStart + lastRun.del + after,
      nStart: first.nStart - before,
      nEnd: lastRun.nStart + lastRun.ins + after,
    });
    r = last + 1;
  }

  const out = [`makefun-diff/1 old=${N} new=${M} hunks=${hunks.length} deleted=${totalDel} inserted=${totalIns}\n`];
  const dels = [];
  const inss = [];
  for (const h of hunks) {
    out.push(`@ ${h.oStart + 1} ${h.oEnd - h.oStart} ${h.nStart + 1} ${h.nEnd - h.nStart}\n`);
    let a = h.oStart;
    let b = h.nStart;
    for (let i = h.opStart; i < h.opEnd; ) {
      const op = ops[i];
      if (op === KEEP) {
        const line = byId[A[a]];
        out.push(line.charCodeAt(line.length - 1) === 10 ? `=${line}` : `=${line}\n%\n`);
        a++;
        b++;
        i++;
        continue;
      }
      // One change run: collect its lines, deletions before insertions.
      dels.length = 0;
      inss.length = 0;
      while (i < h.opEnd && ops[i] !== KEEP) {
        if (ops[i] === DEL) {
          dels.push(byId[A[a++]]);
        } else {
          inss.push(byId[B[b++]]);
        }
        i++;
      }
      for (let j = 0; j < dels.length; j++) {
        const line = dels[j];
        out.push(line.charCodeAt(line.length - 1) === 10 ? `-${line}` : `-${line}\n%\n`);
      }
      for (let j = 0; j < inss.length; j++) {
        const line = inss[j];
        out.push(line.charCodeAt(line.length - 1) === 10 ? `+${line}` : `+${line}\n%\n`);
      }
    }
  }
  return out.join('');
}

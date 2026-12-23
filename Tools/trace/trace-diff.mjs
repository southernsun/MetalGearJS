// Compares an emulator trace with a port trace and reports the FIRST frame where they disagree,
// plus how often each variable diverges. See docs/tools/differential-trace.md.
//
//   node Tools/trace/trace-diff.mjs <rom-trace.jsonl> <port-trace.jsonl> [--context 5]
//
// Exit code 0 = no divergence, 1 = divergence found, 2 = usage error.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRACE_VARS } from './vars.mjs';
import { readTrace } from './port-trace.mjs';

// Frame-by-frame comparison of the port frames against the emulator frames with the same `f`.
// Returns { first, counts, compared } — `first` is null when every frame agrees.
export function diffTraces(rom, port) {
  const byF = new Map(rom.map((r) => [r.f, r]));
  const vars = TRACE_VARS.filter((t) => t.port);           // inputs and info-only bytes are not diffed
  const counts = Object.fromEntries(vars.map((t) => [t.name, 0]));
  let first = null, compared = 0;
  for (const p of port) {
    const r = byF.get(p.f);
    if (!r) continue;
    compared++;
    // Phase window: the ROM reads the controls and runs its logic once per ITERATION (2 frames),
    // the port every tick, so the port may show a change one frame before or after the ROM. A value
    // counts as matching if it is within tolerance of the ROM at f-1, f or f+1. A real divergence
    // (a timer of the wrong length, a missing pause) outlasts the window and is still reported.
    const near = [byF.get(p.f - 1), r, byF.get(p.f + 1)].filter(Boolean);
    const bad = vars.filter((t) => r[t.name] != null && p[t.name] != null &&
      !near.some((q) => q[t.name] != null && Math.abs(q[t.name] - p[t.name]) <= (t.tol || 0)));
    for (const t of bad) counts[t.name]++;
    if (bad.length && !first)
      first = { f: p.f, vars: bad.map((t) => ({ name: t.name, rom: r[t.name], port: p[t.name] })) };
  }
  return { first, counts, compared };
}

// Segmented port traces (port-trace --sync rooms): the first divergence of EACH room segment.
export function diffSegments(rom, port) {
  const bySeg = new Map();
  for (const p of port) { if (!bySeg.has(p.seg)) bySeg.set(p.seg, []); bySeg.get(p.seg).push(p); }
  return [...bySeg.entries()].map(([seg, frames]) => ({
    seg, room: frames[0].room, freeze: frames[0].freeze, from: frames[0].f, to: frames[frames.length - 1].f, ...diffTraces(rom, frames) }));
}

export function formatSegments(rows) {
  const bad = rows.filter((r) => r.first);
  const lines = [`${rows.length} room segments, ${rows.length - bad.length} match the emulator, ${bad.length} diverge`, ''];
  lines.push('seg  room  entry-freeze  frames          first divergence');
  for (const r of rows)
    lines.push(`${String(r.seg).padStart(3)}  ${String(r.room).padStart(4)}  ${String(r.freeze ?? '-').padStart(12)}  ${String(r.from).padStart(6)}-${String(r.to).padEnd(6)}  ` +
      (r.first ? `f${r.first.f} (+${r.first.f - r.from}): ` + r.first.vars.map((v) => `${v.name} rom=${v.rom} port=${v.port}`).join(', ') : 'match'));
  const tally = {};
  for (const r of bad) for (const v of r.first.vars) tally[v.name] = (tally[v.name] || 0) + 1;
  lines.push('', 'segments whose first divergence involves each variable:');
  for (const [n, c] of Object.entries(tally).sort((a, b) => b[1] - a[1])) lines.push(`  ${n.padEnd(18)} ${c}`);
  return lines.join('\n');
}

export function formatReport({ first, counts, compared }, rom, port, context = 5) {
  const lines = [`compared ${compared} frames`];
  if (!first) { lines.push('NO DIVERGENCE — the port matches the emulator on every traced variable.'); return lines.join('\n'); }
  lines.push(`FIRST DIVERGENCE at emulator frame ${first.f}:`);
  for (const v of first.vars) lines.push(`  ${v.name}: rom=${v.rom} port=${v.port}`);
  lines.push('', `context (rom | port), frames ${first.f - context}..${first.f}:`);
  const names = first.vars.map((v) => v.name).concat(['Room', 'PlayerX', 'PlayerY', 'GameMode'])
    .filter((n, i, a) => a.indexOf(n) === i);
  const byF = (t) => new Map(t.map((r) => [r.f, r]));
  const R = byF(rom), P = byF(port);
  for (let f = first.f - context; f <= first.f; f++) {
    const r = R.get(f), p = P.get(f);
    if (!r || !p) continue;
    lines.push(`  f${String(f).padStart(6)} in=${String(r.ControlsHold).padStart(3)} st=${String(r.GameStatus ?? '-').padStart(2)}  ` +
      names.map((n) => `${n}=${r[n]}|${p[n]}`).join('  '));
  }
  lines.push('', 'frames diverging per variable:');
  for (const [n, c] of Object.entries(counts)) if (c) lines.push(`  ${n.padEnd(18)} ${c}`);
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const files = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1] || '').startsWith('--'));
  if (files.length < 2) { console.error('usage: trace-diff.mjs <rom-trace.jsonl> <port-trace.jsonl> [--context N]'); process.exit(2); }
  const ci = args.indexOf('--context');
  const rom = readTrace(files[0]), port = readTrace(files[1]);
  if (port.length && port[0].seg != null) {                // port-trace --sync rooms
    const rows = diffSegments(rom, port);
    console.log(formatSegments(rows));
    process.exit(rows.some((r) => r.first) ? 1 : 0);
  }
  const res = diffTraces(rom, port);
  console.log(formatReport(res, rom, port, ci >= 0 ? Number(args[ci + 1]) : 5));
  process.exit(res.first ? 1 : 0);
}

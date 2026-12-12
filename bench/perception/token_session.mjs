#!/usr/bin/env node
/**
 * Aggregate provider token usage from a DSH session log.
 *
 * DSH writes zstd-compressed JSONL frames. Node 24's zstdDecompressSync only
 * handles one frame, so split on the zstd magic and decode each frame.
 *
 * Usage:
 *   node bench/perception/token_session.mjs --session-id session-...
 *   node bench/perception/token_session.mjs --log path/to/session.v4.jsonl.zstd
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const KEYS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function findLog(sessionId) {
  const root = join(homedir(), '.dsh', 'sessions');
  for (const cwdDir of readdirSync(root)) {
    const candidate = join(root, cwdDir, sessionId, 'session.v4.jsonl.zstd');
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  throw new Error(`session log not found for ${sessionId}`);
}

function decodeFrames(buffer) {
  const starts = [];
  for (let index = 0; index <= buffer.length - MAGIC.length; index += 1) {
    if (buffer.subarray(index, index + MAGIC.length).equals(MAGIC)) starts.push(index);
  }
  const lines = [];
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : buffer.length;
    try {
      lines.push(...zstdDecompressSync(buffer.subarray(starts[index], end)).toString('utf8').split('\n').filter(Boolean));
    } catch {
      // truncated/last frame: keep whatever decoded
    }
  }
  return lines;
}

const sessionId = arg('--session-id');
const logPath = arg('--log') ?? (sessionId ? findLog(sessionId) : undefined);
if (!logPath) {
  console.error('usage: token_session.mjs --session-id <id> | --log <path>');
  process.exit(2);
}

const totals = Object.fromEntries(KEYS.map((key) => [key, 0]));
let records = 0;
for (const line of decodeFrames(readFileSync(logPath))) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    continue;
  }
  const usage = event?.usage ?? event?.data?.usage;
  if (!usage || typeof usage !== 'object') continue;
  for (const key of KEYS) {
    if (typeof usage[key] === 'number') totals[key] += usage[key];
  }
  records += 1;
}

console.log(JSON.stringify({
  session_id: sessionId ?? null,
  log: logPath,
  usage_records: records,
  parts: totals,
  tokens_total: Object.values(totals).reduce((sum, value) => sum + value, 0),
}, null, 2));

/**
 * @file engine-install.test.mjs — pure-Node ZIP + download installer tests.
 *
 * Fixtures are synthesized locally; no network or third-party zip library.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';

import {
  downloadToFile,
  ENGINE_VERSION,
  explainDownloadError,
  extractZip,
  installEngine,
  parseZipEntries,
  proxyForUrl,
  readInstalledEngineVersion,
} from '../../scripts/engine-install.mjs';

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data ?? '');
    const method = entry.method ?? 0;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const flags = 0x800;
    const externalAttrs = entry.externalAttrs ?? 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuffer, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIG, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt32LE(externalAttrs, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + compressed.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuffer, eocd]);
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'vhcu-engine-'));
}

function engineMarkerEntry() {
  return { name: 'dist/vhcu-daemon/engine-version.txt', data: ENGINE_VERSION };
}

test('engine zip: store and deflate entries are unpacked, other trees ignored', async () => {
  const dir = tempDir();
  const zip = join(dir, 'engine.zip');
  try {
    writeFileSync(zip, buildZip([
      { name: 'dist/vhcu-daemon/vhcu-daemon.exe', data: 'EXE' },
      { name: 'dist/vhcu-daemon/_internal/a.txt', data: 'hello', method: 8 },
      { name: 'dist/vhcu-daemon/empty.txt', data: '' },
      { name: 'lib/index.js', data: 'should-not-be-extracted' },
    ]));
    const out = join(dir, 'out');
    await extractZip(zip, out);
    assert.equal(readFileSync(join(out, 'dist/vhcu-daemon/vhcu-daemon.exe'), 'utf8'), 'EXE');
    assert.equal(readFileSync(join(out, 'dist/vhcu-daemon/_internal/a.txt'), 'utf8'), 'hello');
    assert.equal(existsSync(join(out, 'lib/index.js')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('engine zip: full.zip dsh-vhcu/dist prefix is stripped', async () => {
  const dir = tempDir();
  const zip = join(dir, 'full.zip');
  try {
    writeFileSync(zip, buildZip([{ name: 'dsh-vhcu/dist/vhcu-daemon/x.txt', data: 'x' }]));
    const out = join(dir, 'out');
    await extractZip(zip, out);
    assert.equal(readFileSync(join(out, 'dist/vhcu-daemon/x.txt'), 'utf8'), 'x');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('engine zip: backslash directory entries are directories, not empty files', async () => {
  const dir = tempDir();
  const zip = join(dir, 'backslash.zip');
  try {
    writeFileSync(zip, buildZip([
      { name: 'dist\\vhcu-daemon\\_internal\\numpy\\', data: '' },
      { name: 'dist\\vhcu-daemon\\_internal\\numpy\\fft\\x.txt', data: 'x' },
    ]));
    const out = join(dir, 'out');
    await extractZip(zip, out);
    assert.equal(readFileSync(join(out, 'dist/vhcu-daemon/_internal/numpy/fft/x.txt'), 'utf8'), 'x');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('engine zip: path traversal is rejected before any write', async () => {
  const dir = tempDir();
  const zip = join(dir, 'evil.zip');
  try {
    writeFileSync(zip, buildZip([{ name: 'dist/../../evil.txt', data: 'pwn' }]));
    await assert.rejects(() => extractZip(zip, join(dir, 'out')), /escapes|unsafe/);
    assert.equal(existsSync(join(dir, 'evil.txt')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('engine zip: absolute paths and symlinks are rejected', async () => {
  const dir = tempDir();
  try {
    const absolute = join(dir, 'absolute.zip');
    writeFileSync(absolute, buildZip([{ name: 'C:/evil.txt', data: 'pwn' }]));
    await assert.rejects(() => extractZip(absolute, join(dir, 'out1')), /unsafe/);

    const symlink = join(dir, 'symlink.zip');
    writeFileSync(symlink, buildZip([
      { name: 'dist/link', data: 'target', externalAttrs: (0o120777 << 16) >>> 0 },
    ]));
    await assert.rejects(() => extractZip(symlink, join(dir, 'out2')), /symbolic/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('engine zip: unsupported compression and truncated archives fail', async () => {
  const dir = tempDir();
  try {
    const unsupported = join(dir, 'bzip.zip');
    writeFileSync(unsupported, buildZip([{ name: 'dist/x', data: 'x', method: 12 }]));
    assert.throws(() => parseZipEntries(unsupported), /unsupported zip compression/);

    const truncated = join(dir, 'trunc.zip');
    writeFileSync(truncated, buildZip([{ name: 'dist/x', data: 'x' }]).subarray(0, 30));
    assert.throws(() => parseZipEntries(truncated), /EOCD|not a zip/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('download: follows HTTP and reports progress', async () => {
  const dir = tempDir();
  const payload = Buffer.from('engine-bytes');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-length': String(payload.length) });
    res.end(payload);
  });
  try {
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    const destination = join(dir, 'download.zip');
    const progress = [];
    const result = await downloadToFile(`http://127.0.0.1:${port}/e.zip`, destination, {
      onProgress: (done, total) => progress.push({ done, total }),
    });
    assert.equal(result.bytes, payload.length);
    assert.equal(readFileSync(destination).toString(), 'engine-bytes');
    assert.ok(progress.length >= 1);
    assert.equal(progress.at(-1).done, payload.length);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('download: follows a redirect to the final asset', async () => {
  const dir = tempDir();
  const payload = Buffer.from('redirected');
  const server = createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { location: '/final' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-length': String(payload.length) });
    res.end(payload);
  });
  try {
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    const destination = join(dir, 'redirect.zip');
    await downloadToFile(`http://127.0.0.1:${port}/start`, destination);
    assert.equal(readFileSync(destination).toString(), 'redirected');
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('installEngine: a zip without the engine executable is rejected', async () => {
  const dir = tempDir();
  const zip = buildZip([{ name: 'dist/vhcu-daemon/readme.txt', data: 'no exe' }]);
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-length': String(zip.length) });
    res.end(zip);
  });
  try {
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    await assert.rejects(
      () => installEngine({ root: dir, url: `http://127.0.0.1:${port}/bad.zip`, log: () => {}, onProgress: () => {} }),
      /缺少 dist\/vhcu-daemon\/vhcu-daemon\.exe/,
    );
    assert.equal(existsSync(join(dir, 'dist', 'vhcu-daemon', 'vhcu-daemon.exe')), false);
    assert.equal(
      readdirSync(dir).some(
        (name) => name.startsWith('.engine-staging-') || name.startsWith('.vhcu-engine-'),
      ),
      false,
    );
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(dir, { recursive: true, force: true });
  }
});


test('download: file:// copies a local engine zip', async () => {
  const dir = tempDir();
  try {
    const source = join(dir, 'engine.zip');
    const destination = join(dir, 'copied.zip');
    writeFileSync(source, buildZip([{ name: 'dist/vhcu-daemon/vhcu-daemon.exe', data: 'EXE' }]));
    const result = await downloadToFile(pathToFileURL(source).href, destination);
    assert.equal(result.bytes, readFileSync(source).length);
    assert.equal(readFileSync(destination).length, result.bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('download: explicit proxy option is honored for http targets', async () => {
  const dir = tempDir();
  const payload = Buffer.from('proxied-engine');
  const proxy = createServer((req, res) => {
    assert.equal(req.url, 'http://engine.invalid/e.zip');
    res.writeHead(200, { 'content-length': String(payload.length) });
    res.end(payload);
  });
  try {
    await new Promise((resolveListen) => proxy.listen(0, '127.0.0.1', resolveListen));
    const { port } = proxy.address();
    const destination = join(dir, 'proxied.zip');
    await downloadToFile('http://engine.invalid/e.zip', destination, {
      proxy: `http://127.0.0.1:${port}`,
    });
    assert.equal(readFileSync(destination).toString(), 'proxied-engine');
  } finally {
    proxy.closeAllConnections?.();
    await new Promise((resolveClose) => proxy.close(resolveClose));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('installEngine: file:// zip installs dist and logs the unzip step', async () => {
  const dir = tempDir();
  try {
    const source = join(dir, 'engine.zip');
    writeFileSync(source, buildZip([
      { name: 'dist/vhcu-daemon/vhcu-daemon.exe', data: 'EXE' },
      { name: 'dist/vhcu-daemon/_internal/a.dll', data: 'DLL', method: 8 },
      engineMarkerEntry(),
    ]));
    const logs = [];
    const result = await installEngine({
      root: join(dir, 'root'),
      url: pathToFileURL(source).href,
      log: (line) => logs.push(line),
      onProgress: () => {},
    });
    assert.equal(result.installed, true);
    assert.ok(existsSync(join(dir, 'root', 'dist/vhcu-daemon/vhcu-daemon.exe')));
    assert.ok(logs.some((line) => /正在解压引擎/.test(line)));
    assert.equal(readInstalledEngineVersion(join(dir, 'root')), ENGINE_VERSION);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('download errors: TLS and network failures get actionable hints', () => {
  const tls = explainDownloadError(Object.assign(new Error('unable to verify'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }));
  assert.match(tls.message, /TLS certificate verification failed/);
  assert.match(tls.message, /VHCU_ENGINE_URL/);
  const network = explainDownloadError(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }));
  assert.match(network.message, /interrupted/);
  assert.match(network.message, /VHCU_ENGINE_URL/);
});
test('installEngine: downloads, extracts and leaves dist ready', async () => {
  const dir = tempDir();
  const zip = buildZip([
    { name: 'dist/vhcu-daemon/vhcu-daemon.exe', data: 'EXE' },
    { name: 'dist/vhcu-daemon/_internal/lib.dll', data: 'DLL', method: 8 },
    engineMarkerEntry(),
  ]);
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-length': String(zip.length) });
    res.end(zip);
  });
  try {
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    const result = await installEngine({
      root: dir,
      url: `http://127.0.0.1:${port}/vhcu-engine.zip`,
      log: () => {},
      onProgress: () => {},
    });
    assert.equal(result.installed, true);
    assert.ok(existsSync(join(dir, 'dist/vhcu-daemon/vhcu-daemon.exe')));
    assert.ok(existsSync(join(dir, 'dist/vhcu-daemon/_internal/lib.dll')));
    assert.equal(readInstalledEngineVersion(dir), ENGINE_VERSION);
    assert.equal(readdirSync(dir).some((name) => name.startsWith('.vhcu-engine-')), false);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(dir, { recursive: true, force: true });
  }
});

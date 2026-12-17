/**
 * @file engine-install.mjs — download and unpack the bundled VHCU engine.
 *
 * The npm package is code-only. This installer fetches the release engine zip
 * (dist/ only) from GitHub Releases, verifies it when a digest is supplied, and
 * unpacks it with a small pure-Node ZIP32 reader (store/deflate). No third-party
 * dependency and no PowerShell dependency.
 */

import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

export const ENGINE_VERSION = '1.1.4';
export const ENGINE_TAG = `v${ENGINE_VERSION}`;
export const ENGINE_ASSET = `vhcu-engine-${ENGINE_VERSION}.zip`;
export const OFFICIAL_ENGINE_URL = `https://github.com/qiaozy-16/dsh-vhcu/releases/download/${ENGINE_TAG}/${ENGINE_ASSET}`;
export const ENGINE_URL = process.env.VHCU_ENGINE_URL || OFFICIAL_ENGINE_URL;
// SHA-256 of vhcu-engine-1.1.4.zip. Update with every engine asset.
export const ENGINE_SHA256 = '20d2210e87cdfff8f4eaa034315cc92cf233975bb5c64e277a931247332a4858';
export const ENGINE_MARKER_FILE = 'engine-version.txt';

/** Read the installed engine marker (1.1.4+). Missing/unreadable => ''. */
export function readInstalledEngineVersion(root) {
  try {
    return readFileSync(join(root, 'dist', 'vhcu-daemon', ENGINE_MARKER_FILE), 'utf8').trim();
  } catch {
    return '';
  }
}

/** Copyable repair guidance for old engines / checksum failures. */
export function engineRepairHint() {
  return (
    '请安装官方 1.1.4 引擎（旧 1.1.3 不含 uia.patterns/uia.perform/uia.value，与 1.1.4 不兼容）：' +
    '在插件根目录执行 `Remove-Item -Recurse -Force .\\dist` 后重新运行 `dsh-vhcu`（或 `npx dsh-vhcu@1.1.4`）；' +
    '离线包执行 `node scripts/install.mjs`；官方引擎 ' +
    `${OFFICIAL_ENGINE_URL}（SHA-256 ${ENGINE_SHA256}）。`
  );
}

const MB = 1024 * 1024;

export function formatProgress(done, total, label = 'Downloading engine') {
  const width = 30;
  const doneMb = (done / MB).toFixed(1);
  const totalMb = total > 0 ? (total / MB).toFixed(1) : '?';
  const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : null;
  const filled = total > 0 ? Math.min(width, Math.round((done / total) * width)) : 0;
  const bar = `${'='.repeat(filled)}${'-'.repeat(width - filled)}`;
  return `${label} (${totalMb}MB)... [${bar}] ${pct === null ? '?' : pct}% ${doneMb}MB`;
}

function createProgressPrinter(stream = process.stdout, label = 'Downloading engine') {
  let last = 0;
  return {
    update(done, total) {
      const now = Date.now();
      if (now - last < 150 && done < total) return;
      last = now;
      stream.write(`\r${formatProgress(done, total, label)}`);
    },
    finish() {
      stream.write('\n');
    },
  };
}

/**
 * Download one URL to a file, following GitHub's redirects and reporting bytes.
 * @param {string} url
 * @param {string} destination
 * @param {{onProgress?: (done:number,total:number)=>void, timeoutMs?: number,
 *          redirects?: number, headers?: Record<string,string>}} [options]
 */
function loadCa() {
  const caPath = String(process.env.VHCU_ENGINE_CA || process.env.NODE_EXTRA_CA_CERTS || '').trim();
  if (!caPath) return undefined;
  try {
    return readFileSync(caPath);
  } catch (error) {
    throw new Error(`cannot read CA file ${caPath}: ${error.message}`);
  }
}

export function explainDownloadError(error, url = '') {
  const detail = `${error?.code ?? ''} ${error?.message ?? ''}`;
  if (/CERT|TLS|SSL|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_TLS/i.test(detail)) {
    return Object.assign(
      new Error(
        'TLS certificate verification failed while downloading the engine. ' +
          'A corporate TLS proxy may be intercepting GitHub. Run ' +
          '`node --use-system-ca scripts/install.mjs`, set VHCU_ENGINE_CA or ' +
          'NODE_EXTRA_CA_CERTS to your root CA PEM, or set VHCU_ENGINE_URL to a mirror.',
      ),
      { code: error?.code, cause: error },
    );
  }
  if (/ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|timed out/i.test(detail)) {
    return Object.assign(
      new Error(
        `Engine download was interrupted (${error?.code ?? error?.message ?? 'network error'}). ` +
          'Check the network/proxy, or set VHCU_ENGINE_URL to a mirror ' +
          '(for example a ghproxy URL) and VHCU_ENGINE_SHA256 to the official digest.',
      ),
      { code: error?.code, cause: error },
    );
  }
  return error;
}

export function proxyForUrl(target, override) {
  const noProxy = String(process.env.NO_PROXY ?? process.env.no_proxy ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const host = target.hostname.toLowerCase();
  if (
    noProxy.includes('*') ||
    noProxy.some((entry) => {
      const clean = entry.replace(/^\./, '');
      return host === clean || host.endsWith(`.${clean}`);
    })
  ) {
    return null;
  }

  const raw =
    override ||
    (target.protocol === 'https:'
      ? process.env.HTTPS_PROXY ||
        process.env.https_proxy ||
        process.env.HTTP_PROXY ||
        process.env.http_proxy
      : process.env.HTTP_PROXY || process.env.http_proxy);
  if (!raw) return null;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`invalid proxy URL: ${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`unsupported proxy protocol: ${parsed.protocol}`);
  }
  const auth = parsed.username
    ? `Basic ${Buffer.from(
        `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`,
      ).toString('base64')}`
    : null;
  return { url: parsed, auth };
}

/**
 * Download one URL to a file. Supports file://, GitHub redirects and the
 * HTTPS_PROXY / HTTP_PROXY environment variables (HTTP CONNECT for https).
 */
export function downloadToFile(url, destination, options = {}) {
  const { onProgress = () => {}, timeoutMs = 120_000, redirects = 5 } = options;
  const headers = {
    'user-agent': 'dsh-vhcu-installer',
    accept: '*/*',
    ...(options.headers ?? {}),
  };

  let ca;
  try {
    ca = loadCa();
  } catch (error) {
    return Promise.reject(explainDownloadError(error, url));
  }

  return new Promise((resolveDownload, rejectDownload) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      rejectDownload(error);
    };

    const handleResponse = (res, currentUrl) => {
      const status = Number(res.statusCode) || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        res.resume();
        const location = res.headers.location;
        if (!location) {
          fail(new Error(`engine download redirect without Location (HTTP ${status})`));
          return;
        }
        if (remainingState.redirects <= 0) {
          fail(new Error('engine download redirected too many times'));
          return;
        }
        remainingState.redirects -= 1;
        request(new URL(location, currentUrl).toString());
        return;
      }
      if (status !== 200) {
        res.resume();
        fail(new Error(`engine download failed: HTTP ${status} for ${currentUrl}`));
        return;
      }

      const total = Number(res.headers['content-length']) || 0;
      let done = 0;
      const output = createWriteStream(destination);
      const cleanup = () => {
        try {
          output.destroy();
        } catch {
          // ignore
        }
        try {
          rmSync(destination, { force: true });
        } catch {
          // ignore
        }
      };
      res.on('data', (chunk) => {
        done += chunk.length;
        onProgress(done, total);
      });
      res.on('error', (error) => {
        cleanup();
        fail(new Error(`engine download stream failed: ${error.message}`));
      });
      output.on('error', (error) => {
        cleanup();
        fail(new Error(`cannot write engine zip: ${error.message}`));
      });
      output.on('finish', () => {
        if (settled) return;
        settled = true;
        resolveDownload({ bytes: done, total });
      });
      res.pipe(output);
    };

    const remainingState = { redirects };

    const request = (currentUrl) => {
      let target;
      try {
        target = new URL(currentUrl);
      } catch (error) {
        fail(new Error(`invalid engine URL: ${currentUrl} (${error.message})`));
        return;
      }

      if (target.protocol === 'file:') {
        let source;
        try {
          source = fileURLToPath(target);
        } catch (error) {
          fail(new Error(`invalid file URL: ${currentUrl} (${error.message})`));
          return;
        }
        let total = 0;
        try {
          total = statSync(source).size;
        } catch (error) {
          fail(new Error(`cannot read engine file: ${error.message}`));
          return;
        }
        let copied = 0;
        const input = createReadStream(source);
        const output = createWriteStream(destination);
        input.on('data', (chunk) => {
          copied += chunk.length;
          onProgress(copied, total);
        });
        input.on('error', (error) => {
          output.destroy();
          fail(new Error(`engine file read failed: ${error.message}`));
        });
        output.on('error', (error) => {
          fail(new Error(`cannot write engine zip: ${error.message}`));
        });
        output.on('finish', () => {
          if (settled) return;
          settled = true;
          resolveDownload({ bytes: copied, total });
        });
        input.pipe(output);
        return;
      }

      const isHttps = target.protocol === 'https:';
      const getter = isHttps ? httpsRequest : target.protocol === 'http:' ? httpRequest : null;
      if (!getter) {
        fail(new Error(`unsupported engine URL protocol: ${target.protocol}`));
        return;
      }

      const arm = (req) => {
        req.setTimeout(timeoutMs, () => {
          req.destroy(new Error(`engine download timed out after ${timeoutMs}ms`));
        });
        req.on('error', (error) => {
          fail(new Error(`engine download failed: ${error.message}`));
        });
        return req;
      };

      let proxy;
      try {
        proxy = proxyForUrl(target, options.proxy);
      } catch (error) {
        fail(error);
        return;
      }

      if (!proxy) {
        const direct = arm(
          getter(target, { headers, ...(isHttps && ca ? { ca } : {}) }, (res) =>
            handleResponse(res, currentUrl),
          ),
        );
        direct.end();
        return;
      }

      if (!isHttps) {
        const proxyHeaders = { ...headers, host: target.host };
        if (proxy.auth) proxyHeaders['proxy-authorization'] = proxy.auth;
        const proxyRequest = proxy.url.protocol === 'https:' ? httpsRequest : httpRequest;
        const viaProxy = arm(
          proxyRequest(
            {
              host: proxy.url.hostname,
              port: Number(proxy.url.port) || (proxy.url.protocol === 'https:' ? 443 : 80),
              method: 'GET',
              path: target.href,
              headers: proxyHeaders,
            ...(proxy.url.protocol === 'https:' && ca ? { ca } : {}),
            },
            (res) => handleResponse(res, currentUrl),
          ),
        );
        viaProxy.end();
        return;
      }

      // HTTPS through an HTTP(S) proxy uses CONNECT, then TLS on the raw socket.
      const connectHeaders = { host: `${target.hostname}:${target.port || 443}` };
      if (proxy.auth) connectHeaders['proxy-authorization'] = proxy.auth;
      const proxyRequest = proxy.url.protocol === 'https:' ? httpsRequest : httpRequest;
      const connect = arm(
        proxyRequest({
          host: proxy.url.hostname,
          port: Number(proxy.url.port) || (proxy.url.protocol === 'https:' ? 443 : 80),
          method: 'CONNECT',
          path: `${target.hostname}:${target.port || 443}`,
          headers: connectHeaders,
          ...(proxy.url.protocol === 'https:' && ca ? { ca } : {}),
        }),
      );
      connect.end();
      connect.on('connect', (res, socket) => {
        if (Number(res.statusCode) !== 200) {
          socket.destroy();
          fail(new Error(`proxy CONNECT failed: HTTP ${res.statusCode}`));
          return;
        }
        const tunneled = httpsRequest(
          {
            host: target.hostname,
            port: Number(target.port) || 443,
            method: 'GET',
            path: `${target.pathname}${target.search}`,
            headers: { ...headers, host: target.host },
            ...(ca ? { ca } : {}),
            servername: target.hostname,
            createConnection: () => socket,
            agent: false,
          },
          (response) => handleResponse(response, currentUrl),
        );
        arm(tunneled);
      });
    };

    request(url);
  });
}

function readAt(fd, length, position) {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, position);
  if (read !== length) throw new Error(`short read at ${position}: ${read}/${length}`);
  return buffer;
}

/**
 * Parse a ZIP32 central directory. Deliberately rejects Zip64, encrypted
 * archives, symlinks and non-store/deflate methods instead of guessing.
 */
export function parseZipEntries(zipPath) {
  const size = statSync(zipPath).size;
  const fd = openSync(zipPath, 'r');
  try {
    const tailLength = Math.min(size, 22 + 0xffff);
    const tail = readAt(fd, tailLength, size - tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) !== 0x06054b50) continue;
      const commentLength = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLength === tail.length) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('not a zip archive (EOCD not found)');
    const disk = tail.readUInt16LE(eocd + 4);
    const cdDisk = tail.readUInt16LE(eocd + 6);
    const entriesOnDisk = tail.readUInt16LE(eocd + 8);
    const totalEntries = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
      throw new Error('multi-disk zip is not supported');
    }
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new Error('Zip64 is not supported by the built-in installer');
    }

    const central = readAt(fd, cdSize, cdOffset);
    const entries = [];
    let offset = 0;
    for (let index = 0; index < totalEntries; index += 1) {
      if (offset + 46 > central.length || central.readUInt32LE(offset) !== 0x02014b50) {
        throw new Error(`corrupt central directory at entry ${index}`);
      }
      const flags = central.readUInt16LE(offset + 8);
      const method = central.readUInt16LE(offset + 10);
      const compressedSize = central.readUInt32LE(offset + 20);
      const uncompressedSize = central.readUInt32LE(offset + 24);
      const nameLength = central.readUInt16LE(offset + 28);
      const extraLength = central.readUInt16LE(offset + 30);
      const commentLength = central.readUInt16LE(offset + 32);
      const externalAttrs = central.readUInt32LE(offset + 38);
      const localOffset = central.readUInt32LE(offset + 42);
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new Error('Zip64 entry is not supported by the built-in installer');
      }
      if (flags & 0x1) throw new Error('encrypted zip entries are not supported');
      if (method !== 0 && method !== 8) {
        throw new Error(`unsupported zip compression method ${method} for entry ${index}`);
      }
      const mode = (externalAttrs >>> 16) & 0xffff;
      if (mode && (mode & 0o170000) === 0o120000) {
        throw new Error('symbolic links in the engine zip are not allowed');
      }
      const nameBuffer = central.subarray(offset + 46, offset + 46 + nameLength);
      const name = nameBuffer.toString('utf8');
      entries.push({
        name,
        method,
        compressedSize,
        uncompressedSize,
        localOffset,
        externalAttrs,
      });
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return { entries, zipSize: size };
  } finally {
    closeSync(fd);
  }
}

function safeRelativeName(name) {
  const normalized = String(name).replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`unsafe zip entry path: ${name}`);
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`zip entry escapes the target directory: ${name}`);
  }
  return segments.filter((segment) => segment && segment !== '.').join('/');
}

function includedRelative(name) {
  const safe = safeRelativeName(name);
  if (safe === 'dist' || safe.startsWith('dist/')) return safe;
  const prefix = 'dsh-vhcu/';
  if (safe.startsWith(`${prefix}dist/`)) return safe.slice(prefix.length);
  return null; // full.zip code/docs: keep the npm tree untouched
}

/**
 * Extract only dist/ (or dsh-vhcu/dist/) from a ZIP into `stagingDir`.
 * Path traversal, symlinks, Zip64 and encryption are rejected.
 */
export async function extractZip(zipPath, stagingDir) {
  const { entries } = parseZipEntries(zipPath);
  const root = resolve(stagingDir);
  mkdirSync(root, { recursive: true });
  const fd = openSync(zipPath, 'r');
  try {
    for (const entry of entries) {
      const relative = includedRelative(entry.name);
      if (relative === null) continue;
      // PyInstaller zips may use backslashes in central-directory names. Detect
      // a directory from the original name after normalising separators, or the
      // zero-size entry is created as a file and the next mkdir fails ENOTDIR.
      const directoryEntry = /[\\/]$/.test(entry.name) || relative.endsWith('/');
      if (directoryEntry) {
        mkdirSync(join(root, relative), { recursive: true });
        continue;
      }
      const target = resolve(root, relative);
      if (target !== root && !target.startsWith(`${root}${sep}`)) {
        throw new Error(`zip entry escapes the staging directory: ${entry.name}`);
      }
      mkdirSync(dirname(target), { recursive: true });

      const local = readAt(fd, 30, entry.localOffset);
      if (local.readUInt32LE(0) !== 0x04034b50) {
        throw new Error(`corrupt local header for ${entry.name}`);
      }
      const localNameLength = local.readUInt16LE(26);
      const localExtraLength = local.readUInt16LE(28);
      const dataStart = entry.localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + entry.compressedSize; // exclusive
      if (dataEnd > statSync(zipPath).size) {
        throw new Error(`truncated zip entry ${entry.name}`);
      }

      if (entry.compressedSize === 0) {
        writeFileSync(target, Buffer.alloc(0));
      } else if (entry.method === 0) {
        await pipeline(
          createReadStream(zipPath, { start: dataStart, end: dataEnd - 1 }),
          createWriteStream(target),
        );
      } else {
        await pipeline(
          createReadStream(zipPath, { start: dataStart, end: dataEnd - 1 }),
          createInflateRaw(),
          createWriteStream(target),
        );
      }
      const written = statSync(target).size;
      if (entry.uncompressedSize && written !== entry.uncompressedSize) {
        throw new Error(
          `zip entry size mismatch for ${entry.name}: ${written}/${entry.uncompressedSize}`,
        );
      }
    }
  } finally {
    closeSync(fd);
  }
  return stagingDir;
}

export function sha256File(path) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

/**
 * Ensure dist/vhcu-daemon/vhcu-daemon.exe exists, downloading/extracting when
 * needed. Any failure throws before registration; no half-installed state.
 */
export async function installEngine({
  root,
  url = ENGINE_URL,
  sha256 = '',
  onProgress,
  log = console.log,
} = {}) {
  if (!root) throw new TypeError('installEngine requires root');
  const exe = join(root, 'dist', 'vhcu-daemon', 'vhcu-daemon.exe');
  if (existsSync(exe)) {
    const installedVersion = readInstalledEngineVersion(root);
    if (installedVersion === ENGINE_VERSION) {
      return { installed: false, reason: 'engine-present', version: ENGINE_VERSION, exe };
    }
    log(
      `[vhcu-install] 检测到旧版或未标记的引擎（engine-version.txt：${installedVersion || '缺失'}）。` +
        ` 1.1.4 需要 vhcu-engine-${ENGINE_VERSION}.zip 中的 uia.patterns/uia.perform/uia.value；` +
        '旧 1.1.3 引擎不含这些 OPS，不兼容。将下载并替换为 1.1.4 引擎...',
    );
  }

  mkdirSync(root, { recursive: true });
  const zipPath = join(root, `.vhcu-engine-${process.pid}.zip`);
  const staging = join(root, `.engine-staging-${process.pid}`);
  const printer =
    typeof onProgress === 'function'
      ? { update: onProgress, finish: () => {} }
      : createProgressPrinter();

  const expectedSha = String(
    sha256 ||
      process.env.VHCU_ENGINE_SHA256 ||
      (url === OFFICIAL_ENGINE_URL ? ENGINE_SHA256 : ''),
  ).trim();

  try {
    rmSync(staging, { recursive: true, force: true });
    rmSync(zipPath, { force: true });
    log(`[vhcu-install] 引擎缺失或需要更新到 ${ENGINE_VERSION}；正在下载 ${url}`);
    let result;
    try {
      result = await downloadToFile(url, zipPath, {
        onProgress: (done, total) => printer.update(done, total),
      });
    } catch (error) {
      throw explainDownloadError(error, url);
    }
    printer.finish();
    log(`[vhcu-install] 已下载 ${(result.bytes / MB).toFixed(1)} MB`);

    if (expectedSha) {
      const actual = await sha256File(zipPath);
      if (actual.toLowerCase() !== expectedSha.toLowerCase()) {
        throw Object.assign(
          new Error(
            `引擎 SHA-256 校验失败（阻塞安装，不会替换现有 dist）：期望 ${expectedSha}，实际 ${actual}。` +
              '下载可能损坏或镜像不是 1.1.4；请重试或使用官方引擎。' +
              engineRepairHint(),
          ),
          { code: 'E_ENGINE_CHECKSUM' },
        );
      }
      log('[vhcu-install] 引擎 SHA-256 校验通过');
    } else {
      log('[vhcu-install] 警告：未配置引擎 SHA-256，仅依赖 HTTPS；建议使用官方 1.1.4 引擎');
    }

    log('[vhcu-install] 正在解压引擎...');
    await extractZip(zipPath, staging);
    log('[vhcu-install] 引擎已解压；正在安装 dist/...');
    const stagedExe = join(staging, 'dist', 'vhcu-daemon', 'vhcu-daemon.exe');
    if (!existsSync(stagedExe)) {
      throw Object.assign(
        new Error(
          `引擎压缩包无效：缺少 dist/vhcu-daemon/vhcu-daemon.exe。需要 vhcu-engine-${ENGINE_VERSION}.zip。` +
            engineRepairHint(),
        ),
        { code: 'E_ENGINE_CONTENT' },
      );
    }
    const stagedMarker = join(staging, 'dist', 'vhcu-daemon', ENGINE_MARKER_FILE);
    const stagedVersion = existsSync(stagedMarker) ? readFileSync(stagedMarker, 'utf8').trim() : '';
    if (stagedVersion !== ENGINE_VERSION) {
      throw Object.assign(
        new Error(
          `引擎压缩包版本标记不符（需要 ${ENGINE_VERSION}，实际 ${stagedVersion || '缺失'}）。` +
            '旧引擎不兼容 1.1.4 的 uia.*；请使用官方 1.1.4 引擎。' +
            engineRepairHint(),
        ),
        { code: 'E_ENGINE_VERSION' },
      );
    }

    const target = join(root, 'dist');
    let previous = null;
    if (existsSync(target)) {
      previous = `${target}.previous-${Date.now()}`;
      try {
        renameSync(target, previous);
      } catch (error) {
        throw new Error(
          `cannot replace the existing dist directory (close VHCU/DSH and stop any daemon, then retry): ${error.message}`,
        );
      }
    }
    try {
      renameSync(join(staging, 'dist'), target);
    } catch (error) {
      if (previous) {
        try {
          renameSync(previous, target);
        } catch {
          // Leave the previous tree at its timestamped path.
        }
      }
      throw error;
    }
    return { installed: true, bytes: result.bytes, version: ENGINE_VERSION, exe, previous };
  } catch (error) {
    const message = String(error?.message ?? error);
    // 已有校验/内容/版本提示保持原样；其它下载/解包错误统一追加可复制修复指引。
    if (/引擎|SHA-256|engine checksum|engine zip/.test(message)) throw error;
    throw Object.assign(
      new Error(`引擎准备失败（未注册插件）：${message}。 ${engineRepairHint()}`),
      { code: error?.code ?? 'E_ENGINE_INSTALL', cause: error },
    );
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch (error) {
      log(`[vhcu-install] warning: could not remove staging ${staging}: ${error.message}`);
    }
    try {
      rmSync(zipPath, { force: true });
    } catch (error) {
      log(`[vhcu-install] warning: could not remove ${zipPath}: ${error.message}`);
    }
  }
}

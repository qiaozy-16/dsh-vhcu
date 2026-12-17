#!/usr/bin/env node
/**
 * @file install.mjs — mount dsh-vhcu into a DSH profile, atomically.
 *
 * What it does (and nothing else):
 *   1. node_modules/dsh-vhcu -> this repo           (directory junction)
 *   2. profile package.json dependencies["dsh-vhcu"] = file:<repo>
 *   3. profile dsh.profile.bundles += "dsh-vhcu"
 *
 * Safety:
 *   - package.json is backed up once (package.json.bak, overwritten each run)
 *   - write is temp-file + rename, then re-parsed as a self-check
 *   - --dry-run prints the plan without touching anything
 *   - --uninstall reverses all three steps
 *
 * DSH reads profile bundles at startup only, so a restart is required.
 */

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  installEngine,
  ENGINE_URL,
  ENGINE_VERSION,
  ENGINE_ASSET,
  ENGINE_SHA256,
  OFFICIAL_ENGINE_URL,
  readInstalledEngineVersion,
  engineRepairHint,
} from './engine-install.mjs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const PACKAGE = 'dsh-vhcu';

function parseArgs(argv) {
  const args = {
    profile: 'desktop',
    dryRun: false,
    uninstall: false,
    force: false,
    skipEngine: false,
    noLink: false,
    doctor: false,
    engineUrl: '',
    engineSha256: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile') args.profile = argv[++i];
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--uninstall') args.uninstall = true;
    else if (arg === '--force') args.force = true;
    else if (arg === '--skip-engine') args.skipEngine = true;
    else if (arg === '--no-link') args.noLink = true;
    else if (arg === '--doctor') args.doctor = true;
    else if (arg === '--engine-url') args.engineUrl = argv[++i] ?? '';
    else if (arg === '--engine-sha256') args.engineSha256 = argv[++i] ?? '';
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: node scripts/install.mjs [--profile desktop] [--dry-run] [--uninstall] [--force] ' +
          '[--skip-engine] [--no-link] [--doctor] [--engine-url URL] [--engine-sha256 HEX]',
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return args;
}

function fail(message) {
  const error = new Error(message);
  error.code = 'E_INSTALL';
  throw error;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJsonAtomic(path, value) {
  const backup = `${path}.bak`;
  copyFileSync(path, backup);
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(temp, path);
  const check = readJson(path);
  if (JSON.stringify(check) !== JSON.stringify(value)) {
    fail('post-write self-check failed; profile package.json is unchanged? (backup kept)');
  }
  return backup;
}

function isLinkTo(path, target) {
  try {
    const stat = lstatSync(path);
    if (!stat.isSymbolicLink()) return false;
    return realpathSync(path).toLowerCase() === realpathSync(target).toLowerCase();
  } catch {
    return false;
  }
}

function createJunction(link, target) {
  // Node creates a real NTFS junction with type 'junction'; it needs no admin
  // rights and no shell (pwsh is not guaranteed on PATH for child processes).
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, 'junction');
}

function normalizeDirForCompare(dir) {
  try {
    return resolve(dir).replace(/[\\/]+$/, '').toLowerCase();
  } catch {
    return String(dir ?? '').trim().replace(/[\\/]+$/, '').toLowerCase();
  }
}

function npmGlobalBinDir() {
  try {
    const command = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : 'npm';
    const argv = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm prefix -g'] : ['prefix', '-g'];
    const result = spawnSync(command, argv, {
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true,
    });
    if (result.status === 0 && String(result.stdout || '').trim()) {
      return String(result.stdout).trim().split(/\r?\n/)[0].trim();
    }
  } catch {
    // fall through to the conventional Windows location
  }
  if (process.platform === 'win32' && process.env.APPDATA) return join(process.env.APPDATA, 'npm');
  return '';
}

function pathHasDir(dir) {
  if (!dir) return false;
  const target = normalizeDirForCompare(dir);
  const raw = process.env.PATH ?? process.env.Path ?? '';
  return String(raw)
    .split(delimiter)
    .filter(Boolean)
    .some((entry) => normalizeDirForCompare(entry) === target);
}

function reportPathIfNeeded() {
  const binDir = npmGlobalBinDir();
  if (!binDir || pathHasDir(binDir)) return;
  const shim = join(binDir, process.platform === 'win32' ? 'dsh-vhcu.cmd' : 'dsh-vhcu');
  console.warn(`[vhcu-install] WARN: npm 全局 bin 不在 PATH：${binDir}`);
  console.warn(`[vhcu-install] 不要自动改系统 PATH；临时可直接用绝对路径：& "${shim}"`);
  console.warn(
    `[vhcu-install] 永久使用：把 "${binDir}"（通常 %APPDATA%\\npm）加入 Windows 用户环境变量 Path，` +
      '重新打开终端/DSH；或运行 `npm prefix -g` 确认实际前缀。',
  );
}

/**
 * Read-only install self-check; never downloads, registers, or edits PATH.
 * Exit status is non-zero when a blocking item is found.
 */
async function doctor(args) {
  console.log(`[vhcu-doctor] VHCU 1.1.4 只读自检（不下载/不注册/不修改 PATH/不写设置）`);
  let problems = 0;
  const blocking = (message, hint = '') => {
    problems += 1;
    console.error(`[vhcu-doctor] [阻塞] ${message}`);
    for (const line of String(hint).split('\n')) if (line.trim()) console.error(`  ${line}`);
  };
  let packageVersion = '?';
  try {
    packageVersion = readJson(join(REPO, 'package.json')).version;
  } catch {
    // reported below with the profile check
  }
  console.log(`[vhcu-doctor] Node ${process.version} / ${process.platform} ${process.arch} / VHCU ${packageVersion}（期望 1.1.4）`);
  console.log(`[vhcu-doctor] plugin root: ${REPO}`);

  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  const profileDir = join(dshHome, 'profiles', args.profile);
  const pkgPath = join(profileDir, 'package.json');
  if (!existsSync(pkgPath)) {
    blocking(
      `DSH profile 不存在：${pkgPath}`,
      '请确认 DSH 已初始化，或使用 --profile <name>；profile 创建后重新运行 --doctor。',
    );
  } else {
    try {
      const pkg = readJson(pkgPath);
      const bundles = pkg?.dsh?.profile?.bundles;
      const hasBundle = Array.isArray(bundles) && bundles.includes(PACKAGE);
      const hasDep = Boolean(pkg?.dependencies?.[PACKAGE]);
      console.log(`[vhcu-doctor] profile: ${profileDir}`);
      console.log(`[vhcu-doctor] bundle=${hasBundle ? 'yes' : 'NO'} dependency=${hasDep ? 'yes' : 'NO'}`);
      if (!hasBundle) {
        blocking(
          'VHCU bundle 尚未注册到该 DSH profile。',
          '在插件根目录执行：node scripts/install.mjs；或全局安装后执行 dsh-vhcu。',
        );
      }
    } catch (error) {
      blocking(`无法读取 profile package.json：${error.message}`, '检查 JSON 格式/权限后重试。');
    }
  }

  const engineExe = join(REPO, 'dist', 'vhcu-daemon', 'vhcu-daemon.exe');
  const marker = readInstalledEngineVersion(REPO);
  const exePresent = existsSync(engineExe);
  if (!exePresent) {
    blocking(
      `引擎缺失：${engineExe}`,
      [
        'npm/Market 包只是代码包；请准备 1.1.4 引擎（旧 1.1.3 不兼容）：',
        '  命令（任选，插件根目录）：dsh-vhcu | npx dsh-vhcu@1.1.4 | node scripts/install.mjs',
        `  官方引擎：${OFFICIAL_ENGINE_URL}`,
        `  期望文件：${ENGINE_ASSET}；SHA-256：${ENGINE_SHA256}`,
      ].join('\n'),
    );
  } else {
    let helpOk = false;
    let helpSummary = '';
    try {
      const result = spawnSync(engineExe, ['--help'], {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
      });
      const out = `${result.stdout || ''}${result.stderr || ''}`;
      helpSummary = out.split(/\r?\n/).find((line) => line.trim()) || '';
      helpOk = result.status === 0 && /vhcu_daemon|VHCU vision daemon|usage:/i.test(out);
    } catch (error) {
      helpSummary = String(error?.message ?? error);
    }
    console.log(
      `[vhcu-doctor] engine: ${exePresent ? 'present' : 'missing'}; marker=${marker || 'missing'}; ` +
        `expected=${ENGINE_VERSION}; --help=${helpOk ? 'ok' : 'FAILED'}${helpSummary ? ` (${helpSummary.trim().slice(0, 90)})` : ''}`,
    );
    if (!helpOk) {
      blocking(
        `引擎可执行文件 --help 探测失败：${engineExe}`,
        `可能是下载损坏、旧版/缺依赖或被杀软隔离。\n${engineRepairHint()}`,
      );
    }
    if (marker !== ENGINE_VERSION) {
      blocking(
        `引擎版本标记不符（需要 ${ENGINE_VERSION}，实际 ${marker || '缺失'}）。` +
          '旧 1.1.3/未标记引擎不含 uia.patterns/uia.perform/uia.value，与 1.1.4 不兼容。',
        [
          '修复命令（在插件根目录执行）：',
          '  Remove-Item -Recurse -Force .\\dist',
          '  dsh-vhcu   # 或 npx dsh-vhcu@1.1.4 / node scripts/install.mjs',
          engineRepairHint(),
        ].join('\n'),
      );
    }
  }

  const modelPath = join(REPO, 'models', 'faster-whisper-base', 'model.bin');
  console.log(
    `[vhcu-doctor] Hear model: ${existsSync(modelPath) ? 'present' : 'missing (可选；仅 Hear 需要，vision/UIA/input 仍可用)'}`,
  );

  const binDir = npmGlobalBinDir();
  if (!binDir) {
    console.warn('[vhcu-doctor] [提示] 无法确定 npm 全局 bin 目录（npm prefix -g 失败）；全局命令可能不在 PATH。');
  } else if (!pathHasDir(binDir)) {
    const shim = join(binDir, process.platform === 'win32' ? 'dsh-vhcu.cmd' : 'dsh-vhcu');
    console.warn(`[vhcu-doctor] [提示] npm 全局 bin 不在 PATH：${binDir}`);
    console.warn(`  npm prefix -g 输出即为该目录；临时可用绝对路径：& "${shim}"`);
    console.warn(`  永久：把该目录（通常 %APPDATA%\\npm）加入用户 PATH，重新打开终端/DSH。`);
  } else {
    console.log(`[vhcu-doctor] npm global bin on PATH: ${binDir}`);
  }
  console.log(`[vhcu-doctor] engine asset: ${ENGINE_ASSET}; SHA-256=${ENGINE_SHA256}; url=${OFFICIAL_ENGINE_URL}`);
  if (problems > 0) {
    console.error(`[vhcu-doctor] FAILED: ${problems} 个阻塞项（修复后重新运行本命令）。`);
    return { ok: false, problems };
  }
  console.log('[vhcu-doctor] OK: profile 注册、引擎 1.1.4 标记与 --help 探测通过。');
  return { ok: true, problems: 0 };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.doctor) {
    const report = await doctor(args);
    process.exit(report.ok ? 0 : 1);
  }
  const postinstall = process.env.npm_lifecycle_event === 'postinstall';
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  const profileDir = join(dshHome, 'profiles', args.profile);
  const pkgPath = join(profileDir, 'package.json');
  const linkPath = join(profileDir, 'node_modules', PACKAGE);

  if (!args.uninstall) reportPathIfNeeded();

  if (!existsSync(pkgPath)) {
    if (process.env.npm_lifecycle_event === 'postinstall') {
      console.warn(`[vhcu-install] profile not found during postinstall; skipping: ${pkgPath}`);
      return;
    }
    fail(`profile not found: ${pkgPath}`);
  }
  const pkg = readJson(pkgPath);
  const bundles = pkg?.dsh?.profile?.bundles;
  if (!Array.isArray(bundles)) fail(`profile has no dsh.profile.bundles array: ${pkgPath}`);

  const hasBundle = bundles.includes(PACKAGE);
  const hasDep = Boolean(pkg.dependencies?.[PACKAGE]);
  const linked = isLinkTo(linkPath, REPO);
  const linkExists = existsSync(linkPath);
  // npm/dsh-market installs put the package directly in node_modules; that is
  // not a junction and must not be "repaired" into one.
  let installedAsPackage = false;
  try {
    const repoReal = realpathSync(REPO).toLowerCase();
    const modulesPrefix = `${join(profileDir, 'node_modules').toLowerCase()}${sep}`;
    // npm places the package at node_modules/dsh-vhcu; pnpm links it from the
    // store under node_modules/.pnpm. Both are package-managed, never junctions.
    installedAsPackage = repoReal.startsWith(modulesPrefix);
    if (!installedAsPackage && linkExists && !linked) {
      installedAsPackage = realpathSync(linkPath).toLowerCase() === repoReal;
    }
  } catch {
    installedAsPackage = false;
  }

  console.log(`[vhcu-install] profile : ${profileDir}`);
  console.log(`[vhcu-install] repo    : ${REPO}`);
  console.log(`[vhcu-install] actions :`);
  if (args.uninstall) {
    console.log(`  - remove bundle entry      ${hasBundle ? 'yes' : 'already absent'}`);
    console.log(`  - remove dependency entry  ${hasDep ? 'yes' : 'already absent'}`);
    console.log(`  - remove junction          ${linked ? 'yes' : linkExists ? 'exists but not ours (kept)' : 'already absent'}`);
  } else {
    console.log(`  - junction ${linkPath} -> ${REPO}  ${linked ? '(already linked)' : linkExists ? '(EXISTS, need --force)' : ''}`);
    console.log(`  - dependency ${PACKAGE} = file:${REPO}  ${hasDep ? '(already present)' : ''}`);
    console.log(`  - bundle entry ${PACKAGE}  ${hasBundle ? '(already present)' : ''}`);
  }

  const engineExe = join(REPO, 'dist', 'vhcu-daemon', 'vhcu-daemon.exe');
  const enginePresent = existsSync(engineExe);
  const installedEngineVersion = readInstalledEngineVersion(REPO);
  const engineVersionOk = enginePresent && installedEngineVersion === ENGINE_VERSION;

  if (args.dryRun) {
    console.log(
      `[vhcu-install] engine    : ${
        engineVersionOk
          ? `present (${ENGINE_VERSION})`
          : enginePresent
            ? `old/unmarked (${installedEngineVersion || 'missing marker'}) — will replace with ${ENGINE_VERSION}`
            : `missing (${args.skipEngine ? 'skipped' : ENGINE_URL})`
      }`,
    );
    console.log('[vhcu-install] dry-run: nothing written');
    return;
  }

  if (args.uninstall) {
    if (linked) rmSync(linkPath, { recursive: true, force: true });
    else if (installedAsPackage) {
      console.log('[vhcu-install] npm-managed install; remove it with `npm uninstall dsh-vhcu`');
    } else if (linkExists) {
      console.warn('[vhcu-install] junction exists but points elsewhere; left untouched');
    }
    if (hasBundle) pkg.dsh.profile.bundles = bundles.filter((entry) => entry !== PACKAGE);
    if (hasDep) delete pkg.dependencies[PACKAGE];
    if (hasBundle || hasDep) {
      const backup = writeJsonAtomic(pkgPath, pkg);
      console.log(`[vhcu-install] profile updated (backup: ${backup})`);
    }
    console.log('[vhcu-install] unmounted. Restart DSH to take effect.');
    return;
  }

  if (postinstall) {
    console.log(
      '[vhcu-install] npm postinstall: registration skipped; run `node scripts/install.mjs` manually.',
    );
    return;
  }

  if (!engineVersionOk) {
    if (args.skipEngine) {
      console.warn(
        enginePresent
          ? `[vhcu-install] engine is old/unmarked (${installedEngineVersion || 'missing marker'}); --skip-engine keeps it. ` +
              '1.1.4 requires the new 1.1.4 engine (uia.patterns/uia.perform/uia.value); run installer later without --skip-engine.'
          : '[vhcu-install] engine missing (--skip-engine); run `node scripts/install.mjs` later to download it',
      );
    } else {
      try {
        await installEngine({
          root: REPO,
          url: args.engineUrl || ENGINE_URL,
          sha256: args.engineSha256,
        });
      } catch (error) {
        fail(`engine install failed; nothing was registered: ${error.message}`);
      }
    }
  }

  if (args.noLink) {
    console.log('[vhcu-install] engine ready; registration skipped (--no-link).');
    return;
  }

  let profileChanged = false;
  if (installedAsPackage) {
    if (!hasDep) {
      console.warn(`[vhcu-install] ${PACKAGE} is npm-managed but missing from dependencies; left as-is`);
    }
  } else {
    if (linkExists && !linked) {
      if (!args.force) fail(`junction exists and points elsewhere: ${linkPath} (use --force to replace)`);
      rmSync(linkPath, { recursive: true, force: true });
    }
    if (!linked) {
      createJunction(linkPath, REPO);
      console.log('[vhcu-install] junction created');
    }
    pkg.dependencies = pkg.dependencies ?? {};
    pkg.dependencies[PACKAGE] = `file:${REPO.replace(/\\/g, '/')}`;
    profileChanged = true;
  }

  if (!hasBundle) {
    pkg.dsh.profile.bundles.push(PACKAGE);
    profileChanged = true;
  }
  if (profileChanged) {
    const backup = writeJsonAtomic(pkgPath, pkg);
    console.log(`[vhcu-install] profile updated (backup: ${backup})`);
  } else {
    console.log('[vhcu-install] profile already registered; nothing to write');
  }
  console.log('[vhcu-install] done.');
  console.log('[vhcu-install] NEXT: fully restart the DSH desktop app, then open the sidebar + menu → "VHCU 视觉".');
  console.log('[vhcu-install] verify host logs for: dsh-vhcu: mounted (routes /vhcu/state|events|control|frame)');
  console.log(`[vhcu-install] rollback: node scripts/install.mjs --uninstall`);
}

main().catch((error) => {
  if (process.env.npm_lifecycle_event === 'postinstall') {
    console.warn(`[vhcu-install] postinstall skipped (non-fatal): ${error?.message ?? error}`);
    process.exit(0);
  }
  console.error(`[vhcu-install] ERROR ${error?.stack ?? error}`);
  process.exit(1);
});

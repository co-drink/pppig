#!/usr/bin/env node
/**
 * PPP v0.2 schema 校验：用 ajv（draft 2020-12）加载两份 JSON Schema，
 * 并校验真实 HPP 清单与手写 L0 样本。
 *
 * ajv 是仓库根 devDependency，安装一次即可复现：
 *   pnpm install
 *   pnpm validate            # 默认：只做编译 + 结构 / 样本校验（联网检查整组跳过）
 *   PPP_LIVE=1 pnpm validate # 显式开启联网实拉（GitHub Raw / jsDelivr）
 *
 * 联网检查开关：**默认关闭**。本机 raw.githubusercontent.com 常不可达，实拉失败是网况
 * 问题、不是代码问题，因此所有联网检查一律收在 `PPP_LIVE=1` 之后：未设该变量时整组
 * 跳过并打印「已跳过 N 条联网检查（设 PPP_LIVE=1 开启）」，退出码仍为 0；设了且联网
 * 失败则照旧 exit 1。结构 / 样本校验与该开关无关，一条都不少。
 *
 * 解析顺序：先按常规 require/import 解析工作区里的 ajv；只有调试时才用
 * AJV_PATH 指向另一份 ajv 包目录：
 *   AJV_PATH=/path/to/node_modules/ajv node docs/schemas/validate.mjs
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function tryRequire(spec) {
  try {
    return require(spec);
  } catch {
    return null;
  }
}

/**
 * 常规解析（工作区 node_modules）优先，AJV_PATH 只是调试兜底：
 * 每条候选先走 require（CJS，ajv 8 的主入口），失败再走 import()（纯 ESM 环境）。
 */
async function loadAjv2020() {
  const candidates = [{ label: '工作区 devDependency', base: 'ajv', isDir: false }];
  if (process.env.AJV_PATH) {
    candidates.push({ label: `AJV_PATH=${process.env.AJV_PATH}`, base: process.env.AJV_PATH, isDir: true });
  }
  const problems = [];
  for (const candidate of candidates) {
    const modSpec = candidate.isDir ? join(candidate.base, 'dist/2020.js') : 'ajv/dist/2020';
    const pkgSpec = candidate.isDir ? join(candidate.base, 'package.json') : 'ajv/package.json';
    const pkg = tryRequire(pkgSpec);
    let mod = tryRequire(modSpec);
    if (!mod) {
      try {
        const spec = candidate.isDir ? pathToFileURL(modSpec).href : modSpec;
        mod = await import(spec);
      } catch (error) {
        problems.push(`${candidate.label}: ${error.message}`);
        continue;
      }
    }
    const Ajv2020 = mod?.default?.default ?? mod?.default ?? mod;
    if (typeof Ajv2020 !== 'function') {
      problems.push(`${candidate.label}: 解析到的 ajv/dist/2020 不是构造函数`);
      continue;
    }
    return { Ajv2020, version: pkg?.version ?? 'unknown', source: candidate.label };
  }
  throw new Error(
    `找不到可用的 ajv@8。请先 \`pnpm install\`（ajv 已在根 devDependencies）；调试时可用 AJV_PATH 指向别的 ajv 包目录。\n${problems.join('\n')}`
  );
}

const { Ajv2020, version: ajvVersion, source: ajvSource } = await loadAjv2020();
const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true });
// 只用到 date-time；避免引入 ajv-formats 依赖。
ajv.addFormat('date-time', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/);

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const rel = (p) => p.slice(here.length + 1);

let passed = 0;
let failed = 0;
const failures = [];

function compile(schemaFile) {
  const path = join(here, schemaFile);
  const schema = readJson(path);
  try {
    const validate = ajv.compile(schema);
    console.log(`[compile] ${schemaFile.padEnd(28)} OK  ($id=${schema.$id})`);
    return validate;
  } catch (err) {
    failed++;
    console.error(`[compile] ${schemaFile}  FAILED: ${err.message}`);
    return null;
  }
}

function check(label, validate, fixtureFile, expectValid = true) {
  const path = join(here, 'fixtures', fixtureFile);
  const data = readJson(path);
  const valid = validate(data);
  const ok = valid === expectValid;
  const verdict = expectValid ? 'PASS' : 'PASS(negative)';
  if (ok) {
    passed++;
    console.log(`[${verdict}] ${label}`);
    console.log(`         fixture: ${rel(path)}`);
    if (expectValid) console.log(`         ${describe(data)}`);
  } else {
    failed++;
    console.log(`[FAIL] ${label}  fixture: ${rel(path)}`);
    console.log(`         expected valid=${expectValid}, got valid=${valid}`);
    failures.push({ label, errors: validate.errors });
    for (const e of validate.errors ?? []) {
      console.log(`         - ${e.instancePath || '/'} ${e.message}`);
    }
  }
}

const LIVE_ENABLED = process.env.PPP_LIVE === '1';

/**
 * 联网检查清单（**只列联网项**）：GitHub Raw / jsDelivr 实拉。
 * 结构与样本校验不在本清单里，不受开关影响。
 */
const LIVE_CHECKS = [
  {
    label: 'manifest：GitHub Raw 实时拉取',
    url: 'https://raw.githubusercontent.com/brady2037/hghub-plugin/main/manifest.json',
    fixture: 'manifest-raw.json',
  },
  {
    label: 'manifest：jsDelivr 实时拉取',
    url: 'https://cdn.jsdelivr.net/gh/brady2037/hghub-plugin@main/manifest.json',
    fixture: 'manifest-jsdelivr.json',
  },
];

async function checkLive(label, validate, url, fixtureFile) {
  try {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const data = JSON.parse(text);
    const valid = validate(data);
    const sha = createHash('sha256').update(text).digest('hex');
    const local = readFileSync(join(here, 'fixtures', fixtureFile), 'utf8');
    const identical = sha === createHash('sha256').update(local).digest('hex');
    if (valid) {
      passed++;
      console.log(`[PASS(live)] ${label}`);
      console.log(`         url: ${url}`);
      console.log(`         bytes=${Buffer.byteLength(text)} sha256=${sha.slice(0, 16)}… fixture-identical=${identical ? 'yes' : 'no'}`);
      console.log(`         ${describe(data)}`);
    } else {
      failed++;
      console.log(`[FAIL(live)] ${label}  url: ${url}`);
      for (const e of validate.errors ?? []) {
        console.log(`         - ${e.instancePath || '/'} ${e.message}`);
      }
      failures.push({ label, errors: validate.errors });
    }
  } catch (err) {
    failed++;
    console.log(`[FAIL(live)] ${label}  url: ${url}`);
    console.log(`         ${err.message}`);
  }
}

function describe(data) {
  if (Array.isArray(data.plugins)) {
    return `plugins: ${data.plugins.map((p) => `${p.id}@${p.version} (${p.protocol ?? 'hpp(default)'})`).join(', ')}`;
  }
  const itemCount = Array.isArray(data.items) ? data.items.length : 0;
  const coverForms = new Set(
    (data.items ?? []).map((i) => (typeof i.cover === 'string' ? 'string' : i.cover ? 'object' : 'none'))
  );
  const urlCount = (data.items ?? []).reduce(
    (n, i) => n + (i.playlists ?? []).reduce((m, p) => m + (p.episodes ?? []).reduce((k, e) => k + (e.urls?.length ?? 0), 0), 0),
    0
  );
  return `peer=${data.peer.id} items=${itemCount} urls=${urlCount} cover=[${[...coverForms].join(',')}] next=${JSON.stringify(data.next ?? null)}`;
}

console.log('PPP schema validation');
console.log(`node ${process.version} · ajv ${ajvVersion}（${ajvSource}） · draft 2020-12`);
console.log('');

const validateManifest = compile('ppp-manifest.schema.json');
const validateStatic = compile('ppp-static.schema.json');
console.log('');

if (validateManifest) {
  check('manifest：GitHub Raw 原始清单（未改一字）', validateManifest, 'manifest-raw.json');
  check('manifest：jsDelivr 原始清单（未改一字）', validateManifest, 'manifest-jsdelivr.json');
  check('manifest：缺少 version 应被拒绝', validateManifest, 'invalid-manifest-missing-version.json', false);
  check('manifest：mirrors 镜像列表（https，最多 4 条）', validateManifest, 'manifest-mirrors.json');
  check('manifest：mirrors 里的 http 地址应被拒绝', validateManifest, 'invalid-manifest-mirror-http.json', false);
  // v0.7.1 新增可选字段 homepage（§2.2 顶层 / §4.2 peer.homepage）：
  // 取值必须是绝对 https URL，仅用于导入预览展示来源，不得作为可信依据。
  // 注意口径分两层 —— ① 发行侧（本 schema）：把 homepage 收紧为 ^https://，写出 http: /
  //    相对地址即校验失败（与 mirrors 里 http 被拒同型，属 lint）；
  // ② 消费端（§2.2 / §4.2 明文）：解析真实文档时非 https / 相对 / 非法 URL 必须
  //    **忽略并记日志、不阻断解析**（向前兼容，同 mirrors 口径）—— 忽略逻辑在实现侧，
  //    不在 schema 层；不声明 homepage 的文档一律照常通过（「不引入 homepage 不报错」）。
  check('manifest：顶层 homepage（绝对 https）应通过', validateManifest, 'manifest-homepage.json');
  check('manifest：homepage 为 http:// 应被拒绝', validateManifest, 'invalid-homepage-http.json', false);

  if (LIVE_ENABLED) {
    console.log('');
    for (const item of LIVE_CHECKS) {
      await checkLive(item.label, validateManifest, item.url, item.fixture);
    }
  } else {
    console.log('');
    console.log(`已跳过 ${LIVE_CHECKS.length} 条联网检查（设 PPP_LIVE=1 开启）`);
  }
}

if (validateStatic) {
  check('L0：手写样本 page1（next 分页 / 封面双形态 / 多线路 / headers）', validateStatic, 'l0-sample.json');
  check('L0：手写样本 page2（next=null）', validateStatic, 'l0-sample-page2.json');
  check('L0：mirrors 镜像列表', validateStatic, 'l0-sample-mirrors.json');
  check('L0：episode.urls 为空应被拒绝', validateStatic, 'invalid-l0-empty-urls.json', false);
  // §4.2 peer.homepage（v0.7.1 新增可选字段）：口径同 §2.2 顶层 homepage（见上注释）。
  check('L0：peer.homepage（绝对 https）应通过', validateStatic, 'l0-homepage.json');
}

console.log('');
console.log(`${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error('校验未通过');
  process.exit(1);
}
console.log('全部校验通过：两份 Schema 可被 ajv 编译，样本校验结果符合预期。');

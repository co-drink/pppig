# PPP 接入指南

> **PPP (Pluggable Payload Protocol / 可插拔载荷协议)**
>
> PPP 是一种将媒体内容解耦为“可插拔载荷”的中立传输标准。
>
> 在此架构下，播放器仅作为**通用渲染容器**，所有内容源均被视为**外部载荷**，通过 L0（静态配置）或 L1（动态插件）形式，由用户自主装载至播放器中。播放器不对载荷内容进行审查、存储或分发，仅负责标准化的视图呈现。

地址自带评级与来源，播放器负责取源与展示，门禁由宿主决定。

本仓是**接入方的唯一公开契约面**：播放器开发者、源发布者、校验工具作者都看这里。

- 规范全文（权威、随版本演进）：[`PPP.spec.md`](./PPP.spec.md) · 当前 **v1.2**
- 机读 schema：[`schemas/ppp-manifest.schema.json`](./schemas/ppp-manifest.schema.json)、[`schemas/ppp-static.schema.json`](./schemas/ppp-static.schema.json)
- 网页版：<https://love3p.com/spec>（同一份内容的渲染）

> 本仓由 `co-drink/ppp`（SDK 实现仓，私有）按发布流程同步，**只镜像对外内容**：规范全文、schema、许可证。规范以本仓 `PPP.spec.md` 为准。

---

## 1. 装 SDK

```bash
pnpm add @ppp0/core @ppp0/runtime @ppp0/hpp-bridge@0.3.0
```

| 包 | 作用 |
| --- | --- |
| `@ppp0/core` | 地址解析、评级字母表、错误码、缓存键（纯函数，无网络、无副作用） |
| `@ppp0/hpp-bridge` | HPP 插件兼容层（沙箱加载、manifest 转换） |
| `@ppp0/runtime` | preview / import / home / detail / playback 编排与缓存 |

- ESM + CJS 双构建：`import` → `dist/esm`，`require` → `dist/cjs`
- Node ≥18；许可 **AGPL-3.0-only**

---

## 2. 三个解析入口（形态与入口必须配对）

| 地址形态 | 入口 | 返回字段 |
| --- | --- | --- |
| 条目 `ppp://<条目字母>/<peerId>/<itemId>[#ep][?qn=&token=&lang=]` | `parsePppUri` | `{ peerId, itemId, rate, params, episodeId, ignoredParams }` |
| 导入 query `ppp://<导入字母>?src=…[&sha256=][&m=]` | `parsePppBatchUri` | `{ srcs, mirrors, ignoredParams, rate, label?, sha256? }` |
| 导入 path `ppp://<导入字母>/<host>/<path>[?query]` | `parsePppImportUri` | `{ url, rate }` |

**`parsePppUri` 只吃条目形态。** 把导入地址喂给它 → `INVALID_URI`（字母与形态不符）。
接入方先按**首段字母**判别形态（条目字母 / 导入字母），再选入口；**不要用 try/catch 猜形态**。

```js
import { parsePppImportUri, rateClass, matureFromRate } from '@ppp0/core';

const r = parsePppImportUri('ppp://c/cdn.jsdelivr.net/gh/x/y@main/m.json');
// { url: 'https://cdn.jsdelivr.net/gh/x/y@main/m.json', rate: 'c' }
rateClass(r.rate);        // 'unrated'
matureFromRate('u');      // true —— u/v/w/x 即成人
```

---

## 3. 评级：单一 `rate` 字段

- 值 = 字母 `a`–`x`；`y` / `z` 保留无含义 → `INVALID_URI`
- 未分级 `a→b`（条目）/ `c→d`（导入）；G `e→f`/`g→h`；PG `i→j`/`k→l`；PG-13 `m→n`/`o→p`；R `q→r`/`s→t`；NC-17 `u→v`/`w→x`
- 同类内**后者更严**；同对字母（如 `k`/`l`）在程序上等价，只影响展示与门禁
- 成人由字母派生：`u/v/w/x` ⇒ `mature = true`
- **字母不参与地址身份**：`ppp://a/…` ≡ `ppp://u/…`；`ppp://g?src=X` ≡ `ppp://x?src=X`。缓存键、去重、收藏、分享一律用 `addressIdentity(uri)`
- 评级不是信任、不是授权：协议只把字母如实送达，**门禁由宿主决定**

---

## 4. 导入 path 形态：分隔符必须是字面 `/`

```text
ppp://x/a.com/s.json      → OK   { url: "https://a.com/s.json", rate: "x" }
ppp://x/a.com/            → OK   { url: "https://a.com/", rate: "x" }      ← 尾斜杠合法
ppp://x/a.com%2Fs.json    → INVALID_URI（%2F 不参与分段，整串算一个 segment）
```

原因：身份按**字面串**判定；接受 `%2F` 会让同一源产生两个身份、两份缓存、查重失效。
构建分享链接时**不得编码分隔符**（`/ : @ ? = &` 保持字面，只编码空格 / 非 ASCII / `%`）。

---

## 5. 错误码（14 个，稳定，不得私自扩展）

`INVALID_URI`、`UNKNOWN_PEER`、`PEER_DISABLED`、`PEER_NOT_LOADED`、`ITEM_NOT_FOUND`、`EPISODE_NOT_FOUND`、`BAD_PARAM`、`NO_STREAMS`、`UPSTREAM_ERROR`、`UPSTREAM_CHANGED`、`SHA256_MISMATCH`、`RATE_LIMITED`、`AUTH_REQUIRED`、`TIMEOUT`

按 `code` 分支，**不要**匹配 message 文本。`SHA256_MISMATCH`（内容被替换）与 `UPSTREAM_ERROR`（只是取不到）必须分开处理。

---

## 6. 安全底线（宿主实现义务）

> 注：本声明指平台/协议层不做内容审查、不托管、不分发；§7.5 出口策略、§7 成人门禁与 §3.9 哈希校验均属宿主侧本地保护与用户显式同意机制，不构成内容审查。

- 默认 `{ allowHttp: false }`：明文 http 一律拒绝；`allowInsecure` 只能**按源**、且用户显式确认后生效
- 回环 / 内网 / 链路本地主机始终拒绝；`https → http` 降级任何情况禁止
- 深链 `ppp://` 导入**不得自动导入、不得自动激活**：先展示源名称 / 协议 / 风险等级
- 成人（`u/v/w/x`）必须过成人同意 + 隐藏模式；`forbidden` 源直接 `PEER_DISABLED`
- 抓取失败与哈希不符分离；哈希不符默认阻断，覆盖需显式确认
- `hpp` 协议内容一律按 NC-17 处理（远程代码安装），源声明 `mature: false` 也不放宽

---

## 7. 订阅与版本

1. 本仓 `PPP.spec.md`（`git log` 看变更）— 契约正文
2. 网页版 <https://love3p.com/spec> — 同一内容，页面顶部显示版本号与同步时间
3. npm `@ppp0/*` — 锁 semver，看包版本与本仓规范版本对应

`0.x` 期间**地址形态与错误码冻结**；破坏性变更必须升次版本，并在 `PPP.spec.md` 的「附 B 变更记录」里写明迁移。

---

## 8. 已知注意点

- CJS 下 `import()` 会被降级为 `require()`，而 `require` 加载不了 `data:` / `blob:` 插件地址；`@ppp0/hpp-bridge` 内置兜底（原生 `import()` 失败且为 `MODULE_NOT_FOUND` 时改用 `Function` 动态导入）。**Electron 若禁用 `unsafe-eval`，请走 ESM 构建**
- 源清单里的 `sha256` 是发布方内容指纹；上游每次重生成文件都会使指纹过期（表现为 `SHA256_MISMATCH`）

---

## 9. `m=` 备用域名（v1.1 导入深链）

```text
ppp://c?src=https%3A%2F%2Fcdn.example.com%2Fm.json&m=https%3A%2F%2Fmirror.example.com%2Fm.json&sha256=…
```

- **必须与 `sha256` 同现**：缺内容哈希无法证明各候选拉到的是同一份内容 → `BAD_PARAM`（§3.8 规则 9）。
- **不进地址身份**：身份只由 `src` 组合决定，加 / 删 / 换 `m` 不改 `addressIdentity()`、不产生第二条源记录、不分裂缓存。
- **逐候选校验**：主 `src` → URI 声明的 `m` → 文档 `mirrors`，每个候选各自跑前置三检与哈希比对；单个候选不符**只废该候选**、继续下一个，`SHA256_MISMATCH` 只用于主 `src`。全部候选失败 → `UPSTREAM_ERROR`，错误里列出已试过的域名（去 query）。
- **条目地址不支持**：`ppp://<条目字母>/<peerId>/<itemId>?m=xxx` 不报错，`m` 按未知参数原名入 `ignoredParams`（§3.2）。
- **path 形态不带镜像**：`sha256` / `m` 等协议元数据只能挂 query 形态（§3.8 规则 4）；`buildPppImportUri(url, { sha256, mirrors })` 输出 query 形态。
- **生成侧 ≤2048**：编码后整串 >2048 → `BAD_PARAM`、不得输出（§3.8 生成方双限；解析侧上限 4096）。预览须展示全部候选域名并标出生效者（§6.1）。

---

## 10. `id=` 源标识（v1.2 导入深链）

```text
ppp://c?src=https%3A%2F%2Fcdn.example.com%2Fm.json&m=https%3A%2F%2Fmirror.example.com%2Fm.json&sha256=…&id=k3m9x2qa
```

- **取值**：`^[a-z0-9]{8}$`——恰 8 位小写字母 + 数字、**无前缀**，即站点登记侧分配的稳定 `sourceId`。格式非法 / 空值 / 同一深链内互相矛盾的重复值 → `BAD_PARAM`。
- **参数顺序**：生成侧固定 `src`（全部）→ `m`（按序）→ `sha256` → `id`；解析侧不得因顺序不同而拒绝。
- **只标识「源」，不标识地址**：`id` 不进 `addressIdentity()`，加 / 删 / 改 `id` 不改身份、不产生第二条源记录；`addressIdentity` 判「同一个地址」，`sourceId` 判「同一个源」（源可换域名、可换人维护、内容可更新，这两件事必须分开记）。
- **禁令**：`id` 不得由 `src` / 域名 / 路径 / 内容哈希 / 提交者地址派生——派生值必然随镜像或内容漂移，漂移就把同一源拆成两个。登记侧必须保证全局唯一，冲突重算。
- **播放器义务（同 id 即更新）**：本地以 `sourceId` 为主键；不存在 → 新导入，已存在 → 更新并**保留用户设置**（启用状态 / 分组 / 收藏 / 历史），不得重置为未启用。`sha256` 变了须在确认界面展示新旧哈希前 12 位。**同名 / 同 URL / 同哈希但 `id` 不同 → 不得覆盖原源**；`id` 相同、URL 不同（镜像替换）→ 视为同一源更新。
- **向后兼容**：不带 `id` 的链接维持旧行为（按 `addressIdentity` 去重）；条目形态与 path 形态不承载 `id`。

## 11. 源统计 `stats`（v0.4.0 可选能力）

站点上的「片总量 1,638 · 今日 +12」由插件（L1）或 runtime（L0）提供，**不在浏览器里实时统计**。

```ts
import { PppRuntime } from '@ppp0/runtime';

const runtime = new PppRuntime();
const result = await runtime.stats({ peerId: 'bilibili.kn' });
if (result.available) {
  const { items, dailyNew, asOf, confidence } = result.stats;
} else {
  // 'unsupported' | 'no-peers' | 'error' —— 一律「不显示统计」，不要弹错误
}
```

**插件侧签名**：`stats.get(params, ctx) => Promise<PppStats>`（HPP 第 8 个命名空间；`params` 为空对象）。

**字段与硬约束**：

| 字段 | 规则 |
| --- | --- |
| `asOf` | 必填，带时区 ISO8601；缺失/不可解析 → `UPSTREAM_CHANGED`，**不得填当前时间** |
| `items` / `episodes` / `dailyNew` | 必须显式出现；`null` = 拿不到，`0` = 确实没有 |
| `dailyNewEpisodes` | 可选（多集源） |
| `confidence` | 必填，覆盖每个非 null 数值字段；`estimate` 必须诚实标注 |
| `scope` / `note` | 可选；`note` 是给站点备注区的一句话算法说明 |

**预算与隔离**：插件缓存 ≤24h、单次 `stats.get` 上游请求 ≤6 次；`stats` 失败**不得**计入 peer 主熔断，也不得影响 `preview` / `import` / `resolve` / 播放。未实现 = 不显示数字，**不是错误**。

---

许可：AGPL-3.0-only，见 [`LICENSE`](./LICENSE)。

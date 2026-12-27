# AGENTS.md — dsh-archive-manager

面向 AI agent 与协作者的开发指南。**读这里再动手**，尤其"关键机制"和"重要注意事项"，记录了本项目踩过的大量坑。

## 项目是什么

一个 **DeepSeek Harness（DSH）双面（Host + Client）插件**：在 DSH Web UI 里管理已归档会话。

**双版本自适应（特性检测，非版本号，详见 §7）：**

- **DSH < 0.1.7**：侧栏底部（Cordis Plugin 与设置之间）一个"归档"按钮，点击弹出归档管理面板——本文件主要描述的经典形态。
- **DSH ≥ 0.1.7**：本插件的**归档管理面板加回来**，但入口从侧栏底部挪到**设置面板里的独立页面**（通过 `settings.section` 槽注册 id `archive-manager` / label「归档管理」/ order 35 的分区页面，不再是 `.am-panel` 弹窗浮层）；同时**保留侧栏行内的删除入口**：归档行 "…" 菜单多一行"删除会话…"（danger 红行）+ 行尾悬停多一个 🗑 按钮 → 弹永久删除二次确认框。侧栏底部**不再**出现"归档"按钮，footer 槽只渲染删除二次确认框。

**三个大版本都支持**（0.1.x / 0.2.x）。跨大版本新增两层约束，详见 §8：
**peerDependencies 兼容闸门**（0.2.0 起，声明的 `@deepseek-ai/dsh*` 版本范围必须覆盖运行时，否则整个 bundle 被 dsh 静默跳过）+
`sessionPersistence.locate()` 返回值语义变更（0.2.0 起返回日志**文件**而非会话**目录**）。

归档管理面板的功能（两种模式**共用同一份列表**：< 0.1.7 是侧栏底部按钮弹出的面板，≥ 0.1.7 是设置里的独立页面）：

- 按**项目（工作区）分组**展示归档会话，组内按**最新更新时间倒序**。
- 支持**搜索**（标题 / 项目名）。
- 每个归档可**还原**（回到侧栏项目原位）或**删除**（永久删除日志 + 移除归档记录，二次确认，运行中的智能体会拦截）。
- 自动识别"日志已不存在的无效归档记录"和"已删除但仍驻留内存的 ghost 会话"；ghost 的侧栏行在删除成功后立即移除/隐藏，不会留到重启。

## 目录结构

```
dsh-archive-manager/
├── package.json          # ESM 双面包：dsh.client: {platform:"web"} + exports(., /client, /typert, /package.json)
├── index.js              # Host 半：ArchiveManagerService（TypertRemoteService 子类，类插件）
├── client.js             # Client 半：window.__ModuleLoader__.load bundle（Slot UI + Remote 调用）
├── typert.host.js        # Typert Host manifest：archiveManager Remote 服务的 schema/调用描述
├── cordis.patch.yml      # dsh bundle patch（挂载行）
├── verify-constructor.mjs   # npm run verify ①：Host 构造 + Remote 标记
├── verify-typert-compat.mjs # npm run verify ②：双版本 typert 线格式（驱动真实 0.1.5/0.1.7 校验器）
├── verify-client-apply.mjs  # npm run verify ③：client apply 冒烟（槽位注入 + 现代模式注册）
├── verify-real-install.mjs  # npm run verify ④：拿真实 DSH 安装跑 peer 闸门 + Host 激活 + 两种磁盘布局的删除
├── scripts/check-profile-bundle.mjs  # 诊断：真实 dsh-app-boot 会不会跳过本 bundle（--sandbox 用临时 profile 自测本仓库）
├── .github/workflows/release.yml  # 打 v* 标签时构建并发布 GitHub Release
├── AGENTS.md             # 本文件
├── README.md
└── LICENSE               # MIT
```

## 关键机制

### 1. DSH 正式插件 = 三件套（Host / Client / Typert）

一个"正式"（非动态运行时）DSH 插件需要**三个文件协作**，缺一不可：

| 文件 | 作用 | 被谁加载 |
|---|---|---|
| `index.js` | Host 半：Cordis **类插件**（导出 Service 类），注册 `archiveManager` 服务 | cordis loader（composition `insert` 行） |
| `client.js` | Client 半：浏览器 UI bundle | `client-modules`（扫描 `dsh.client` 声明 → 注入 `window.__DSH_BOOT__`） |
| `typert.host.js` | 描述 `archiveManager` 服务的 Remote 方法（wire schema / invocation） | `typert-loader`（扫描包的 `./typert` 导出） |

三者的**关键名字必须一致**：
- `index.js` 导出的类名 → `ArchiveManagerService`
- `typert.host.js` 的 `model.services[].key` / `exportName` → `archiveManager` / `ArchiveManagerService`
- `client.js` 的 `inject: ["remote.archiveManager"]` 与 `ctx.remote.archiveManager.*`
- `package.json` 的 `exports`：`"."`、`"./client"`、`"./typert"`、`"./package.json"`（**必须**有 `./package.json`，否则 `require.resolve("<pkg>/package.json")` 失败）

### 2. Host 半：类插件 + Remote 方法

cordis 的 loader 会把**导出的 Service 类**当作"类插件"：`isConstructor(callback)` 为真时 `new callback(ctx, config)` 实例化，再调用 `[Service.init]()`。所以 Host 半**不要导出插件对象 `{apply}`**，而是：

```js
export class ArchiveManagerService extends TypertRemoteService {
  static inject = ["workspaceRegistry", "storageDomain", "sessionPersistence", "sessionQuery", "sessions", "agents"];
  [Service.init]() {
    markRemoteMethod(this, "restore", "restore");
    markRemoteMethod(this, "delete", "delete");
    markRemoteMethod(this, "state", "state");
  }
  async restore(request) { ... }
  async delete(request) { ... }
  async state() { ... }
}
```

`TypertRemoteService` 来自 `@deepseek-ai/dsh-typert-protocol`，构造函数会 `ctx.reflect.provide(name, this)` 注册服务。

### 3. Remote 标记不能直接用装饰器语法

**Node ESM 不支持 Stage 3 装饰器**（`@Remote("x")` 直接写会 `SyntaxError: Invalid or unexpected token`）。DSH 官方包（如 `dsh-message-feedback`）是 **TypeScript 编译产物**（`__esDecorate` helpers），但我们手写 JS 不能用。

解决：**手动驱动装饰器**。`Remote(name)` 实际返回一个装饰器函数，接受 `(method, context)`，其中 context 需提供 `kind/name/static/private/addInitializer`。手动构造 context 并执行注册的 initializer：

```js
function markRemoteMethod(instance, method, exportName) {
  const decorator = Remote(method, undefined);
  const initializers = [];
  decorator(undefined, {
    kind: "method", name: method, static: false, private: false,
    addInitializer: (fn) => initializers.push(fn),
  });
  for (const fn of initializers) fn.call(instance);
}
```

在 `[Service.init]()`（构造后、发布前）对每个方法调用它即可。

### 4. Client 半：bundle 格式

Client 半必须是 `window.__ModuleLoader__.load({ id, factory: (require) => {...} })` 格式（否则报 "loaded without registering via __ModuleLoader__.load"）：

```js
window.__ModuleLoader__.load({
  id: "dsh-archive-manager",
  factory: (require) => {
    var module = { exports: {} }; var exports = module.exports;
    const React = require("react");
    function apply(ctx) { ... }
    exports.apply = apply;
    exports.inject = ["slots", "remote", "remote.archiveManager"];
    return module.exports;
  }
});
```

要点：
- `exports.inject` 声明依赖：`["slots", "remote", "remote.archiveManager"]`。用 `ctx.slots` 必须声明 `"slots"`；用 `ctx.remote.archiveManager` 必须声明 `"remote.archiveManager"`，否则 "cannot get property x without inject"。
- **CSS 注入**用 `document.createElement("style")`（动态插件的 `styles.insert` 在这里不存在），并 `ctx.effect(() => () => styleTag.remove())` 清理。
- **调用 Host**：`ctx.remote.archiveManager.restore({ sessionId })` 的**传输层**返回 `{ ok, value }`，其中 `value` 才是本服务自己的业务包 `{ ok, value|error }`——所以调用方实际拿到的是**双层信封** `{ ok:true, value:{ ok:true, value:{…} } }`。`client.js` 的 `unwrapRemoteResult()` 负责剥掉传输层，再做业务判断；**不要**只判外层 `res.ok`（传输成功永远为 true，会把 `agent-running` / `delete-failed` 等业务失败静默吞掉，1.5.3 的「删除必须重启」issue #2 就是这么来的）。
- **业务结果判定必须走内层**：`state()` 的 ghost 列表在 `res.value.ghostIds`、`delete()` 的 `live` 在 `res.value.live`、失败原因在 `res.error.message`。
- 样式一律用 DSH 主题变量（`--dsw-alias-*`、`--dsw-specific-*`、`--dsw-shadow-lv2` 等），自动适配明暗主题。

### 5. 标准安装 = dsh bundle（package.json 声明 + 包内 cordis.patch.yml）

DSH 插件通过 **cordis composition** 挂载。本插件是**标准 DSH bundle**：`package.json` 的 `dsh.bundle.patch` 指向包内 `cordis.patch.yml`，用官方 `dsh plugin` 命令安装：

1. `dsh plugin --profile web add <本地路径或包>`：pnpm 把插件装成 profile 的 npm 依赖（本地路径走 `link:` 软链，改代码即生效），并把包名追加到 profile `package.json` 的 `dsh.profile.bundles`。`client-modules` 的 baseUrl 是 profile 目录，从这里 `require.resolve`。
2. 启动时 DSH 应用包内 `cordis.patch.yml` 的 `- insert:` 行挂载插件（**不要**再在 profile 的 `cordis.patch.yml` 里手工插一行，否则同一 id 重复挂载；也不要对不存在的 id 用普通 `- id:` 覆盖，会报 "entry not found"）：

```yaml
# cordis.patch.yml（随包分发）
- insert:
  - id: archive-manager
    name: '@duke-dsh-plugins/dsh-archive-manager'
```

3. 重启 DSH（`node <dsh bin> web --profile web`）。**必须重启**，Host 加载、typert 注册、client bundle 注入都在启动时发生。
4. 卸载：`dsh plugin --profile web remove dsh-archive-manager`（自动从 bundles 列表移除）。

### 6. 删除会话的实现要点

- **定位**：`sessionPersistence.locate(header)` → `{ path }`。**0.2.0 起这个 `path` 变成了会话目录里的日志"文件"**（`…/<project>/<sessionId>/session.v4.jsonl.zstd`），0.1.x 返回的是会话**目录**本身——见 §8(b)，`deletionTarget()` 负责统一。目标仍在内存里（`sessions.get(id)` 非空）时直接用**活会话自己的 header**，只有非 live 会话才走 `findHeader()` 的持久语料列表（`sessionQuery.listSessions()` → `sessionPersistence.list()` 的 `{ header }` 快照）。
- **删除**：直接用 `node:fs/promises` 的 `rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })`，再用 `existsSync` 验证。**跨平台**（Windows / macOS / Linux 行为一致），不拼任何 shell 命令。
  - 历史上的 Windows-only 实现是通过 `shell` 服务拼 PowerShell（`Remove-Item` + `Test-Path`），并以 `sandboxPolicy: danger-full-access` 提升绕过沙箱——已废弃。composition 插件跑在 DSH 主进程内、自带完整 Node 权限，直接 `fs` 调用与当年的 `danger-full-access` 等效，且不再依赖 shell 服务 / pwsh 是否存在。
  - `maxRetries` 用来吸收 Windows 上的瞬时文件锁（杀软 / 索引器），其他平台是 no-op。
- **ghost 检测（`state`）**：逐条 `existsSync(locate(header).path)`——live 但日志目录不存在 → ghost。原来也是拼 PowerShell 批量 `Test-Path`，同样已换成 `node:fs`。
- **归档集合自愈（`reconcileArchived`）**：ghost 的归档条目按设计保留到重启；重启后会话与日志都没了，条目会永远留在 `archivedSessionIds` 里。`state()` 每次调用会 fire-and-forget 触发**每进程一次**的清理：先拿 `sessionQuery.listSessions()`（失败再退 `sessionPersistence.list()`）的全量 id，只删"既不 live 也不在持久语料里"的条目；**任何一次列举失败都整批保留**（绝不在信息不全时猜着删，否则会把活会话的归档条目弄丢）。
- **正在运行**：只有 `agent.status === "running"` 才拒绝删除；`sessions.get(id)` 非空只表示"打开着"，允许删（idle 会话删日志后保留归档条目，作为 ghost）。
- **删完立即从侧栏消失（0.2.x）**：删日志**不会**销毁宿主内存里的 Session 对象，而 `session/list` 是 live-preferred（见注意事项最后一条）——只删文件时行会留到重启。客户端删除成功后先 `await sessions.refresh()`（把在途的 Host 列表拉取结算掉，否则它的迟到结果会把行重新加回来），再调用 `sessions.handleSessionRemoved(id)`——shell 处理 `api-session/removed` 的同一入口，**未列入公开 `ISessions` 契约**，必须 `typeof === "function"` 特性检测。0.1.x 客户端没有这个入口时退回 `[data-row-key="session:<id>"]` 的 CSS 隐藏（`ghostStyleTag` 随 `state()` 的 ghost 集合重写）。`sessions.list` 每次变化都会重扫 ghost 集合，避免 reconnect 重新拉取后行又出现。
- **还原**：通过 `workspaceRegistry.setState({ ...state, archivedSessionIds: next })` 写回归档集合——一次调用同时持久化、同步 registry 缓存、并触发 `domain/changed` → 客户端 `host/archived-sessions-changed` 自动刷新。不要直接改 `~/.dsh/storages/workspace.json`（会绕过内存缓存导致不一致）。

### 7. DSH 0.1.7 版本适配（双版本线格式 + 特性检测）

0.1.7 有两个独立的破坏面，对应两套解法：

**(a) Typert 线格式变更——插件在 0.1.7 上彻底不工作的根因。**

严格 codec 的必填字段换名了（两处校验、两个方向）：

| 版本 | Host manifest（typert-loader `requireStrictCodec` + typert-registry `validateCodec`） | Client contribution（浏览器侧 typert-registry `validateCodec`） |
|---|---|---|
| DSH < 0.1.7 | 必须有 `codec.schema`：zod v4 **实例**（`"_zod" in schema` + `parse` 函数），运行时 `codec.schema.parse(v)` | 必须有 `codec.schema.parse` |
| DSH ≥ 0.1.7 | 必须有 `codec.create`：**工厂函数**（否则报 `strict codec has no create() factory`），运行时 `codec.create().parse(v)`；`schema` 字段被完全忽略 | 必须有 `codec.create`（同样报 "has no create() factory"） |

解法 = **双字段 codec**，`typert.host.js` 与 `client.js` 的 CLIENT_REMOTE 都一样：

```js
// typert.host.js
function lazy(build) { let value; return () => (value ??= build()); }
const restoreRequestSchema = lazy(() => z.object({ sessionId: sessionIdSchema() }));
// 一个 codec 同时带两个字段，各自版本只校验自己那半，另一半当不存在：
codec: { mode: "strict", typeSymbol: "...", schema: restoreRequestSchema(), create: restoreRequestSchema }
```

- client 侧不能 require zod，passthrough 同样出两份：`{ parse: (v) => v }` 实例 + 工厂。
- `TYPERT.schemas[]` 同规则（0.1.7 要求每项 `create`）；本插件保持 `schemas: []`，两版都过。
- `Remote` 装饰器 / `TypertRemoteService` / cordis `[Service.init]` / 六个注入服务（workspaceRegistry、storageDomain、sessionPersistence、sessionQuery、sessions、agents）/ `locate` / `setState` / `listSessions` 在 0.1.7 全部保持兼容——**Host 半 `index.js` 无需改动**。
- 校验改没改，`npm run verify` 会拿**真实安装里的校验器**跑（见下），别靠肉眼。

**(b) 0.1.7 自带归档管理——UI 按特性检测分双模式（modern 模式的入口在设置分区页）。**

- **检测信号**：0.1.7 的 ui-workspace 在注册内置归档浏览区时，通过 `children` 声明 `sidebar.workspaces.session.menu.item` / `sidebar.workspaces.session.row.action` 两个列表槽。`ctx.slots.inject(key, cb)` 对**未声明的 key 永远不触发**（等声明，不抛错——`dsh-client-ui-renderer` 的声明感知实现），于是：
  - 注册这两个 inject，回调里 `markModern()` + `ctx.slots.register(...)` 注入删除入口；
  - < 0.1.7 上两个回调永不执行 → 现代 UI 完全不存在、`modernStore` 保持 false → 侧栏按钮/面板照旧（= 维持现状）；
  - ≥ 0.1.7 上回调在 ui-workspace 注册时执行 → `modernStore` 翻 true → footer 渲染器改道（不渲染按钮，只按 `deleteStore` 渲染确认框），同时 `legacyStyleTag.textContent = ""` 永久撤掉 `[class*="footerActions"]` 列排 CSS，不干扰 0.1.7 自己的页脚布局。
- **不要用版本号**：版本字符串客户端拿不到、也不覆盖 0.1.6-alpha 之类的中间形态；槽位声明与内置归档管理**同源同现**，是唯一可靠的信号。
- **设置里的「归档管理」分区（modern 模式的入口）**：归档管理面板**加回来了**，只是入口从侧栏底部按钮换成了**设置面板里的独立页面**——
  - `settings.section` 槽注册一个分区页面：id `archive-manager`、label「归档管理」、order 35。label 用 **thunk**（函数形式，由设置框架按需取用），不写死成字符串常量。
  - 页面组件是 `ArchiveManagerPage`——复用 `ArchiveManager` 的 `page` 形态，**根节点 `.am-page`，不再是 `.am-panel` 弹窗浮层**；页面内容就是原来弹窗面板里的那份列表（分组 / 搜索 / 还原 / 删除 / 无效记录 / ghost 提示）。组件收到 `{ close }`（设置框架给的退出回调）与设置框架的标准 props。
  - 导航图标通过 `settings.section.icon` 槽注册，**用同一个 id**（`archive-manager`）——注册的组件是 `NavIcon`（内部按 `size` 画 `ArchiveIcon`），收到 `{ size, active }`。
  - **注册时机**：只在 modern 模式下请求一次 `settings.section` / `settings.section.icon` 的 inject——即上面那两个侧栏槽声明、`markModern()` 之后。legacy（< 0.1.7）永远不请求，侧栏底部按钮 + 弹窗面板原样保留。
  - **版本可用性**：`settings.section` 自 DSH **0.1.5-rc.3** 起存在；`settings.section.icon` 自 **0.2.2-rc.1** 起存在——更老的运行时没有该槽时**自动回落默认齿轮图标**，页面本身照常可用。
  - **仍然拿那两个侧栏槽位做特性检测**：设置分区页对运行时的最低要求（`settings.section` 0.1.5-rc.3）与 modern / legacy 的分流点（0.1.7）**不是同一个版本边界**，用版本号、或用"有没有设置槽"来分流，都会在中间版本上判错；那两个侧栏槽位声明与 DSH 内置归档管理**同源同现**，仍然是唯一可靠的信号。
- **删除入口**（都只对"已归档且非 ghost"的行渲染，判定走 `GlobalStandardProps.useWorkspaces`——每个槽组件都有的全局标准 hook，旧版页脚同样靠它）：
  - 这两个入口在 modern 模式下**保留不变**；modern 模式下 footer 槽**仍然只渲染删除二次确认框**。
  - `menu.item` order 450：ui-primitives `MenuItemButton`（`danger` + `separatorBefore`），选中后 `setMenuOpen(false)` 再弹框；无 primitives 时退回 `role="menuitem"` 原生按钮。
  - `row.action` order 300：28×28 图标按钮（对齐 ui-workspace 自家 `iconButton` 尺寸），Tooltip 包裹。
  - 两者都只 `deleteStore.set({sessionId, displayTitle})`，确认框统一由 footer 槽渲染（层级结论与 §注意事项第一条相同：foot 槽的 fixed 层才能压过 better-sidebar）。
- **ui-primitives 用 try/catch require**：`require("@deepseek-ai/dsh-client-ui-primitives")` 在 apply 里做，拿不到就 `ui = null` 走 fallback；它的消费组件只在 0.1.7 槽位存在时才会渲染，所以旧版拿不到也无影响。
- **ghost/错误反馈**：确认框里失败原因内联展示（运行中拦截、文件锁）；`live=true` 的成功删除会先在客户端把行移除/隐藏，再以"日志已删除，重启后彻底清除"提示关闭。

### 8. DSH 0.2.0 版本适配（peer 兼容闸门 + locate 语义变更）

0.2.0 **没有**改 typert 线格式（§7(a) 的双字段 codec 继续原样通过，0.2.0 的 `validateTypertManifest` / `TypertRegistry` 本尊已由 `verify-typert-compat.mjs` 驱动验证）。真正的两个破坏面在别处：

**(a) peerDependencies 兼容闸门——"被 dsh 静默跳过"的根因。**

0.2.0 的 `dsh-app-boot` 在 `loadProfileDirectory()` 里逐个解析 `dsh.profile.bundles`，对每个 bundle 跑 `evaluatePluginCompatibility(manifest, exemptions)`；只要 manifest 里**任何** `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 的范围不满足运行时版本，就 `throw`，被逐条 catch 进 `skippedBundles`，启动器随后打印

```
dsh: skipping profile bundle "@duke-dsh-plugins/dsh-archive-manager": Error: Plugin ... is incompatible with dsh 0.2.0-rc.1: peerDependencies {...}
```

**整个 bundle 一行都不挂载**：Host 服务没有、typert manifest 没有、client bundle 也不在 `window.__DSH_BOOT__` 里。插件不是"报错"，是"消失"——所以排查 0.2.x 上的加载问题，先看这句 skipping 有没有出现。

- **修复方式是声明真实的版本范围**（现为**单一区间** `>=0.1.0-rc.6 <0.5`，v1.6.1；旧写法是 `^0.1.0-rc.6 || ^0.2.0-rc.1`），**不是**申请豁免。`dsh plugin allow-version` 那种 exact-version exemption 只是绕过闸门，运行时该崩还是崩。
- 单一区间按「>=下限 <上限」写：`<0.5` 归一为 `<0.5.0-0`，放行 0.2.x/0.3.x 与 0.4.0-alpha/rc/0.4.0/0.4.9、拒 0.5.0-alpha.1/0.5.0（`<0.4` 会连 0.4.0-alpha/rc 一起拒）。多段 `||` 与 caret 的 prerelease 陷阱（`^0.2.0` 不匹配 `0.2.0-rc.1`）在单一区间下不再适用。`client.js` 取 remote 服务改 `ctx.get("remote:archiveManager") || ctx.get("remote.archiveManager")`（DSH 0.4 键名 `remote:<ns>`，0.3 原样点号）。
- 新增一个大版本时，范围要能同时覆盖旧运行时；`verify-real-install.mjs` 会用真实安装的 `semver` 断言 `0.1.5` / `0.1.7` / 当前运行时三条都满足，防止"支持 0.2"顺手把 0.1 弄丢。

**(b) `sessionPersistence.locate()` 返回值语义变更。**

| 版本 | `locate(header).path` | 实际磁盘布局 |
|---|---|---|
| DSH < 0.2.0 | 会话**目录** | `…/<project>/<sessionId>/session.jsonl.zstd`（+ `.bak`） |
| DSH ≥ 0.2.0 | 当前格式代次的日志**文件** | `…/<project>/<sessionId>/session.v4.jsonl.zstd`（可能并存 `session.v3.jsonl.zstd` 等旧代次） |

直接 `rm(locate().path)` 在 0.2.0 上**只删掉当前那一个文件**，目录和旧代次还在——重启后会话会从 `session.v3.jsonl.zstd` 复活，"永久删除"名存实亡。因此 `index.js` 里的 `deletionTarget()` 先 `stat` 定位物本身，是文件就取 `dirname()`，是目录就用它；物已经不在时按名字形状兜底（日志文件一定带扩展名 `session.v4.jsonl.zstd`，会话目录名是路径编码过的 session id，不带扩展名）。`state()` 的 ghost 判定也走同一个函数，保证"ghost"和"删除"对"日志没了"的定义完全一致。

**(c) 0.2.0 上确认没坏的（别重复排查）：**

- `TypertRemoteService(ctx, serviceKey, options)` 构造签名、`Remote(name)` 手动驱动（`addInitializer` 契约）、cordis `[Service.init]` 类插件协议。
- 六个注入服务名（`workspaceRegistry` / `storageDomain` / `sessionPersistence` / `sessionQuery` / `sessions` / `agents`）、`storageDomain.get(name).global.get()`、`workspaceRegistry.setState()`、`sessionQuery.listSessions()` 返回 `{header, live, persisted}`。
- ui-workspace 仍然声明 `sidebar.workspaces.session.menu.item` / `sidebar.workspaces.session.row.action` 两个槽 → §7(b) 的特性检测照常翻到现代模式。
- 浏览器模块表的平台 seed 仍包含 `react`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-primitives`，所以 `client.js` 的两个 `require` 仍然解析得到。

## 开发 / 验证

```bash
npm run check     # node --check index.js client.js typert.host.js
npm run verify    # 四连：verify-constructor + verify-typert-compat + verify-client-apply + verify-real-install
node scripts/check-profile-bundle.mjs --sandbox   # 用真实 dsh-app-boot 确认本仓库不会被跳过（不碰任何 DSH home）
dsh plugin --profile web add /path/to/dsh-archive-manager   # 安装/重装到本机 DSH profile
```

前三个 verify 跑在**仓库自己的 node_modules** 上（钉的是最老的一套 DSH API），所以它们在一个"根本不加载插件"的 DSH 版本上照样全绿。`verify-real-install.mjs` 就是补这个洞的：发现真实 DSH 安装（`DSH_INSTALL` → 本机默认安装目录；没有就 exit 2 明确报"什么都没验"，不装作通过）后，用**安装自带的** `dsh-app-boot.evaluatePluginCompatibility` 跑 peer 闸门、`semver` 断言 0.1.5/0.1.7/当前运行时三条都满足、把 `index.js` 的**出厂字节**放进一个 `node_modules` 指向该安装的临时目录里重新 import（这样绑定的是被测运行时的 cordis/typert-protocol，而不是仓库里 0.1.x 的旧版），并在**两种磁盘布局**（0.1.x 的目录 / 0.2.x 的 `session.v4.jsonl.zstd` 文件）上真删一次。

`verify-typert-compat.mjs` 分两层：永远跑**复制自两个版本源码的规则**（§7(a) 那张表）；发现真实 DSH 安装时再用**安装里的 `validateTypertManifest` 和 `TypertRegistry` 本尊**把 host manifest 和 client contribution 各过一遍。真实安装探测顺序：`DSH_INSTALL_015` / `DSH_INSTALL_017` 环境变量 → 本机默认 DSH 安装目录（0.1.5）→ 仓库内 `.tmppkg/v017/`（`npm pack @deepseek-ai/*@0.1.7-rc.2` 解包出来的 0.1.7 包；`.tmppkg/`、`.npm-cache/` 已 gitignore）。缺席的安装会记 skip，不计失败。

改插件后**必须重启 DSH 进程**才生效（动态 HMR 不适用于正式安装的插件）。按版本分别验证：

**DSH < 0.1.7：**
1. 侧栏底部出现"归档"按钮（Cordis Plugin 下方、设置上方）。
2. 点开面板，按项目分组、更新时间倒序、搜索正常。
3. 还原 / 删除 / 无效记录清理 / ghost 提示正常。

**DSH ≥ 0.1.7：**
1. 侧栏底部**不再**出现"归档"按钮。
2. **设置里出现"归档管理"分区**（带归档图标），点进去是**独立页面**（不是弹窗浮层）：页面内搜索 / 按项目分组 / 还原 / 删除 / 无效记录与 ghost 提示都正常。
3. 归档筛选视图里，行尾悬停出现 🗑、"…" 菜单出现"删除会话…"红行（非归档行不出现）。
4. 删除走二次确认框：取消 / Esc / 失败原因 / ghost 提示 / 成功后行**立即**消失（无需重启）都正常。

## 发布

打 `v1.0.0` 标签推送到 GitHub，`.github/workflows/release.yml` 会自动构建 `npm pack` 产物并发布为 GitHub Release（需要 `GH_TOKEN` secret，权限 `contents:write`）。

## 常规注意事项

- **弹窗层级（z-index / stacking context）**：全屏弹窗**不要**注册到 `shell.overlay` 槽。AppFrame 把 `shell.overlay` 渲染在 `.overlayLayer`（`position:absolute; z-index:20`）内，该层形成独立 stacking context，子元素的 z-index 被锁死在其下；dsh-better-sidebar 会把整层 append 到 `document.body`（`position:fixed; z-index:25`），因此 `shell.overlay` 里的弹窗会被它盖住。**照抄 ui-settings 的做法**：把 `position:fixed; inset:0; z-index:1000` 的遮罩从侧栏 foot 槽（`sidebar.settings` / `sidebar.footer.action`）渲染——侧栏列不构成 stacking context，fixed 层直接参与根 stacking context，压过 better-sidebar 的 25。DSH 生态约定：shell overlay = 20、better-sidebar = 25、ui-cordis 动态插件面板 = 30、应用弹层（菜单/tooltip/modal）= 100+。**这条只针对 legacy（< 0.1.7）的全屏弹窗面板**：≥ 0.1.7 的归档管理是设置面板里的普通分区页面，由设置框架承载，不走这条遮罩路径。
- **不要直接编辑 `~/.dsh/profiles/web/cordis.yml`**（那是生成的文件，patch 覆盖在 `cordis.patch.yml`）。
- `cordis.patch.yml` 顶层是一个 patch 数组：`- insert:` 用于新增行，`- id:` 用于覆盖已有行。
- `client.js` 用 `require("react")`（bundle 的模块表提供），**不要** `import` 或动态插件的 `styles`/`host` 全局。
- 删除是**永久性**的（日志文件不可恢复），UI 里已加二次确认。
- **DSH 会话列表是 live-preferred**：`sessionQuery.listSessions()` 会把 `ctx.sessions.list()` 里所有活会话合并进 `session/list`，即使日志文件已被删除。所以"永久删除"只删文件**不会**让侧栏行消失；必须从客户端会话目录移除（`sessions.handleSessionRemoved`，0.2.x 的运行时内部入口，不在公开 `ISessions` 契约里）或用 `[data-row-key="session:<id>"]` CSS 隐藏（0.1.x 兜底）。ghost 不是"删失败"——文件确实没了，只是宿主仍持有活会话对象。

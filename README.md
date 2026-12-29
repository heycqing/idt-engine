# IDT Engine (Phase 1 收敛版)

> **项目状态：归档 / 冻结（2026-12-29）**
>
> - **冻结原因**：2026-12-29 实盘审计表明，本仓自定义 IR 编译器体系（审计时旧基线 `e7e5779` 约 20,189 LOC）在宿主 `trade-monorepo`（8 家券商、673 个路由）实际仅产出 76 条生成用例（覆盖率 11.3%），其中 **74/76 为零动作 10–11 行开页桩、0/76 含网络契约断言**，真实交易闭环价值全部位于手写原生 Playwright 用例 `apps/caida/tests/e2e/real-env/specs/web-trade-loop.spec.ts`。继续投入维护自定义编译器性价比过低，本仓库作为研发里程碑冻结归档，不再推进 Phase 2（不再扩展 `StateTransitionIR`、`idt:batch`、`idt:heal` 与 `observe -> promote`）。
> - **归档前已完成的收尾收敛（`e1d4200` + `d634cae`）**：
>   - `2026-12-27`（`e1d4200`，Issue #1）：完成独立仓基线止血（`IdtConfig = z.input`、可选依赖接口隔离、`tests/browser/` 拆分）及 `probe`↔`healer` 统一 DOM 自愈通道；
>   - `2026-12-29`（`d634cae`，P0 安全修复）：修复 `src/idt/core/playwright-config.ts` 将 `...process.env` 写入 `webServer.env` 导致 Playwright JSON 报告（`last-report.json`）序列化宿主机环境变量的缺陷，改为仅传递 `env: { PORT: String(port) }`，并补齐回归单测；
>   - **归档基线实测状态**：`npx tsc --noEmit` **0 错误**，`npx tsx scripts/idt/run-unit-tests.ts` **562/562 通过**（58 suites，0 失败）。
> - **仍留存的已知限制（因已归档，不再继续投入修复）**：`src/idt/extract/vue-sfc.ts:232-239` 非贪婪正则在嵌套 `<template>` 处截断；`src/idt/core/dom-delta.ts:39-52` 将不可见节点计入 `beforeCss` 导致 Vue `v-show` 盲区；`src/idt/core/route-pattern.ts` 仅剥离 `^`/`$` 可绕过同页守卫校验；且 IR 本身无法表达多步交易挂撤单闭环。
> - **活跃继承项目**：本仓高价值的安全护栏与防假绿灯纪律已抽离为独立零依赖工具包 **`D:\mine-prop\过去的知识图谱\playwright-guardrails\`**（`src/safety-guard.mjs` + `src/playwright-lint.mjs` / `bin/pw-lint.mjs`，Node >= 20 原生 ESM，16/16 契约单测通过 + 真实 Chromium 实测通过）。
> - **宿主过渡提示**：`trade-monorepo/script/idt-select/run.js` 当前仍读取 `idt:sync` 产出的 `.idt/topology.json`，在该脚本解耦迁移至 CodeGraph / Playwright 标签映射前，请勿直接移除宿主子模块指针。

本项目为 IDT（Intent-Driven Deterministic Testing）引擎实现，将意图编译为确定性 State Transition IR 与 Playwright `.spec.ts`。单测（`tests/unit/`）不访问网络、也不启动浏览器；CI（`.github/workflows/ci.yml`）只跑类型检查（`pnpm exec tsc --noEmit`）和单测（`pnpm test:idt`），不装浏览器、不调模型。需要真实 Chromium 环境的回归用例位于 `tests/browser/`，通过独立命令 `pnpm test:browser` 执行。

系统契约与仓内设计文档请参考：[requirements.md](docs/plan/idt-engine-issue-1/requirements.md) 与 [phase-1-convergence.md](docs/architecture/phase-1-convergence.md)（仓外知识库目录由人工另行同步）。

## 接入宿主

引擎代码留在本仓库，不复制到宿主。在引擎仓库执行一次，就会把命令写进宿主的 `package.json`，并在宿主根目录生成 `idt.config.ts`。

宿主已经是 Git 仓库时，脚本会把 `https://github.com/heycqing/idt-engine.git` 加为子模块 `idt-engine`。这样宿主换机器后仍然指到这份仓库。不想加子模块时加上 `--no-submodule`，命令会指向你本机的引擎目录。

```bash
cd <path-to-idt-engine>
pnpm idt:link -- --host <host-repo-root>
```

脚本接着安装缺的依赖、执行 `pnpm idt:sync`、安装 Chromium。只想先改文件时加 `--no-install`。

宿主是 monorepo 时加 `--project <相对路径>`，顺手把 IDT 标志写进那个业务方的 `package.json`；标志里的项目名默认取目录名，要改用 `--project-name`。已经有标志的包不会被覆盖。

```bash
pnpm idt:link -- --host <host-repo-root> --project apps/caida
```

依赖装在宿主的 workspace 根（pnpm 在根目录执行 `add` 需要 `-w`，脚本会自己判断）。`tsx` 依赖 `esbuild` 的 install 脚本放置原生二进制，pnpm 10+ 默认不执行，宿主要在 `pnpm-workspace.yaml` 的 `allowBuilds` 里放行，否则四条 idt 命令都没有可执行文件。

宿主克隆之后需要先 `git submodule update --init`，再 `pnpm install`。

接入后进入宿主根目录。看 `.idt/topology.json`。配置好模型后执行 `pnpm idt "一句意图"`。先不要加 `--yes`。

## 模型配置

模型配置跟着项目走，不依赖用户级或系统级环境变量。接入脚本会在宿主根目录生成模板 `.env.idt.example`，把它复制成 `.env.idt.local` 再填写：

```dotenv
OPENAI_API_KEY=
OPENAI_BASE_URL=
IDT_MODEL_NAME=
```

`.env.idt.local` 已经被写进宿主 `.gitignore`，不要提交，也不要把真实密钥写回 `.env.idt.example`。

CLI 从当前工作目录向上找最近的 `idt.config.ts`，那一层就是项目根目录，只从这个根目录读 `.env.idt.local`。所以在宿主的任意子目录里执行命令都能命中同一份配置；同一台机器上的多个宿主各用各的密钥。

每个字段的取值顺序是：项目根目录的 `.env.idt.local` → 终端环境变量 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`IDT_MODEL_NAME` → 引擎默认值（`https://api.openai.com/v1`、`gpt-4o`）。终端环境变量只留给 CI 和老用法兜底。留空的字段按没填处理，会继续往下一级回退。

只有 `gen` 需要密钥。`sync`、`emit`、`heal`、`probe` 不读模型配置。缺密钥时 `gen` 退出码是 `2`，提示里只有文件名，不会回显任何配置值。

Vue 2 / Vue Router 宿主可在 `idt.config.ts` 增加 `routerGlobs`。`idt:sync` 会静态解析路由数组、嵌套 `children`、动态导入和跨文件 loader，把页面挂到真实 URL；无法解析的页面仍回退到文件路径路由。

```ts
routerGlobs: [
  'src/router/**/*.{js,ts}',
  'src/credit/router/**/*.{js,ts}',
],
```

弹窗、对话框等 overlay 容器未打开时，后代元素通常不在 DOM，不能用来判断页面
已经就绪。提取器会保留这些元素作为动作候选，同时给它们标记 `deferred: true`，
生成器不会把它们选作 `routeGuard.readyRole/readyName`。默认识别
`van-popup`、`van-dialog`、`van-action-sheet`、`van-sheet`、`van-overlay`。
宿主使用其他组件库时，在 `idt.config.ts` 用 `deferredContainers` 完整覆盖默认清单；
空数组表示不启用这类容器识别：

```ts
export default {
  pageGlobs: ['src/views/**/*.vue'],
  deferredContainers: ['el-dialog', 'custom-modal'],
}
```

## 多项目宿主

一个宿主仓库里可以有多个相互独立的 IDT 项目，比如 monorepo 里的多个券商 App。业务方只在自己的 `package.json` 加一行标志：

```json
{ "idt": { "project": "caida" } }
```

`project` 可省略，默认取目录名。需要时同一个对象里还可以写 `pageGlobs`、`routerGlobs`、`localeFiles` 覆盖自动探测。

`idt.config.ts` 用 `projectGlobs` 指定去哪些目录找标志，默认 `['apps/*', 'packages/*']`。配置和 `.env.idt.local` 全仓只有一份，留在 IDT 根目录——标志不是 `idt.config.ts`，所以向上查找会越过被标记的目录走到根上。

标志里还可以写开发服务器信息，Playwright 配置按这两项生成：

```json
{ "idt": { "project": "caida", "devCommand": "pnpm dev:cd", "port": 8080 } }
```

`devCommand` 不写就按包名推 `pnpm --filter <name> dev`，包里没有 dev 脚本就不生成 `webServer`；`port` 不写按 3000。`IDT_BASE_URL` 和 `IDT_PORT` 仍可临时覆盖。

白名单型宿主进入原生 App 模式后，不在白名单里的路由会被重定向。可以把批量生成时固定要排除的路由子串写进标志，避免忘带参数后把登录页误判成引擎问题：

```json
{ "idt": { "project": "yuekai", "urlQuery": { "channel": "ykapp" },
           "batchExclude": ["credit", "trade/home"] } }
```

每个项目的拓扑、语义索引、Playwright 配置和生成的 spec 落在各自的项目根下，互不干扰：

```
apps/caida/.idt/topology.json      apps/caida/.idt/playwright.config.ts
apps/caida/tests/e2e/generated/

apps/yuekai/.idt/...
```

`.idt/playwright.config.ts` 由 `idt:sync` 生成，`testDir` 指向该项目的 `tests/e2e`，生成的 spec 和手写的 fixture、冒烟用例都在内。改它没有意义，下次 sync 会覆盖；要调端口或启动命令改标志。

命令按这个顺序确定作用于哪个项目：显式 `--project <name>` → 当前工作目录所在的项目 → 只有一个项目时取它 → 否则报错并列出可选项。`pnpm idt:sync` 不带选择器时同步全部项目。

`pnpm idt:projects` 列出发现到的项目和它们的 globs。

`pnpm idt:observe "查看条件单详情" --project caida --route /plan/aiznwgIntro --allow-click text:查看详情`
会连接已有的本地/测试服务，由 Midscene 探索交互，并将 IDT 自有 observation 与 candidate IR
写入 `apps/caida/.idt/observations/`。这一步不改活动生成集；候选包含 unresolved 时不能晋升。
每次观察会生成 IDT 自有的脱敏 `report.html`，只展示动作、目标、URL 和 unresolved；不写入 Midscene 原始参数或模型总结。
点击必须列入精确的 `--allow-click <role:name>` 清单；输入、金融操作、无法辨认的目标和网络写请求会被拒绝或标为未解决。
XHR/fetch GET 默认全部阻断；只有对确认安全的完整 URL 显式使用 `--allow-get <url>` 才会放行。
Midscene HTML 报告默认关闭；`--include-report` 会在本地保存可能含页面内容的报告，不应直接分享。

候选晋升前先审阅 candidate IR，再显式运行：

```bash
pnpm idt:promote apps/caida/.idt/observations/caida/<run-id>/candidate.ir.json --project caida
```

`idt:promote` 会重验当前拓扑、exact locator 和证据规则，再从同一份 IR 原子写入活动 IR/spec；
它不调用 Midscene，也不会覆盖已有活动 flow。

Midscene 模型配置可写入就近 `.env.idt.local`：优先使用 `MIDSCENE_MODEL_API_KEY`、
`MIDSCENE_MODEL_BASE_URL`、`MIDSCENE_MODEL_NAME` 和必需的 `MIDSCENE_MODEL_FAMILY`。
未单独设置 API key/base URL 时，会复用现有 `OPENAI_API_KEY` 和 `OPENAI_BASE_URL`；
Midscene 模型名必须单独配置，避免把 IDT 的文本生成模型误当作视觉模型。
Family 必须与所选视觉模型兼容；IDT 不会猜测模型族，也不会打印这些配置。

`idt:batch` 按路由遍历生成，跳过意图匹配，只挑至少有一个确定名字元素的路由。
宿主对某类路由有准入限制时用 `--exclude` 排掉，省下无谓的模型调用。

`idt:verify` 离线核对已经生成的 IR/spec 与当前拓扑和装配源码：检查配对文件、
spec 漂移、IR 是否合 schema、未解决项、失效路由、缺失元素、同义反复的守卫，
把 overlay 后代误作就绪元素的 `deferred-ready-assertion`，以及只有 URL 断言的弱用例。
拓扑相对源文件已陈旧时会报 `stale-topology` 错误——
开发期的惯用法是 `pnpm idt:sync && pnpm idt:verify`。它不调用模型、不启动浏览器，
也不访问网络；`--strict` 会把未豁免的警告也视为失败。

确需保留的 `weak-assertion` 警告可以在根 `idt.config.ts` 登记：

```ts
verifyWarningExceptions: [{
  project: 'kaiyuan',
  flowId: 'flow_8e321313ee',
  code: 'weak-assertion',
  reason: 'M3 negative control',
}],
```

匹配要求 `project`、`flowId`、`code` 三项完全相同，不支持通配符。
单项目模式的项目名是根目录名，可通过 `pnpm idt:projects` 查看。
目前只有 `weak-assertion` 警告可豁免，错误始终导致失败。
`reason` 必须非空，会随原警告显示在「豁免警告」部分，并单独计数；
严格模式只忽略这些精确匹配的警告，其他警告仍导致失败。

其中 `tautological-guard` 值得单独说：需求文档原则 3 要求点击、勾选、选择必须
绑到一条网络契约或一条路由守卫，但一条 `targetUrlPattern` 指向动作自己所在那页
的守卫，对「本来就不跳页」的点击恒为真。实测产出过这种 spec——把接口 abort 掉，
断言照样全过，正是文档开头列的「假绿灯」。这条检查把它挡在入库之前。

`idt:probe <ir>` 用真实浏览器把 IR 重放到触发动作之前，对比动作前后的 aria 快照，
把唯一新出现的具名元素固化为 `stage.invariants.domDelta`，并重新装配同名 spec。
证据不足时，`gen` 会写出 IR 但不产出 spec；接着对这份 IR 跑 `idt:probe` 补证据。
如果出现多个候选，它只列出带序号的候选而不猜；确认后可重新运行
`idt:probe <ir> --pick <序号>`，从这次重新探到的候选中选择一个写入。没有候选时也不会改文件。这一步解决静态分析
无法知道「点击后才出现什么」的问题，应在开发者本机运行：概率性的观察结果写进 IR 后，
CI 只执行固化后的确定性脚本，不运行 probe，因此仍符合「概率只留在编译期」。

**Git Bash 用户注意**：MSYS 会把以 `/` 开头的参数当成路径改写，
`--exclude '/credit'` 到手会变成 `C:/Program Files/Git/credit`。写成
`--exclude=credit` 或 `--exclude=credit,trade/home`，去掉前导斜杠。

一个标志都没有时退化为单项目，项目根就是 IDT 根目录，产物路径和行为与引入本机制之前完全一致。

## 理论边界与运行期收敛（Phase 1）

1. **静态提取 Soundiness 边界**：`idt:sync` 基于 AST 静态解析路由、页面与组件跳转（属于工程化的欠近似静态拓扑），用于生成可控的编译期上下文；对于动态渲染、无显式 ARIA role 的可点元素以及运行期才能观测到的 DOM 效果，引擎不强求宿主改造生产源码，而是交由运行期 `idt:observe`、`idt:probe` 与 `idt:heal` 补齐确定性证据，并坚持「概率留在编译/观测期，确定性脚本进 CI」。
2. **可选依赖与接口边界隔离**：`@midscene/web` 与 `playwright` 在 `package.json` 中声明为 `optionalDependencies`，并通过结构化接口隔离边界；独立仓在不安装可选运行时或未配置模型密钥时，`tsc --noEmit`、`idt:sync`、`idt:emit`、`idt:verify` 与 `pnpm test:idt` 均可独立运行并通过。
3. **统一观测与自愈通道**：`idt:heal` 与 `idt:probe` / `idt:observe` 共用 `src/idt/core/dom-observe.ts` DOM 直取通道（在页面禁止 JS 或求值返回空时安全回退至 `ariaSnapshot()`），支持 `action`、`routeGuard` 就绪断言、`role: 'text'` 目标以及 `domDelta`（含 `appearedSelector`）自愈。自愈候选决策采用「DOM 结构邻近度评分 + 否定词/反义词冲突护栏 + 低置信度人工确认」策略，避免短文本误拒与语义翻转误修。
4. **跨平台运行规范**：路径工具函数统一兼容 Windows（`\`）与 POSIX（`/`）分隔符，测试夹具避免绑定机器特定绝对路径或未规范化的系统临时目录符号链接。

## Hash 路由

`idt:sync` 会从 `routerGlobs` 命中的文件里识别路由模式：认 `new VueRouter({ mode })`，也认 `createRouter({ history: createWebHashHistory() })`。识别结果写进拓扑顶层的 `router` 字段，`goto` 和 `waitForURL` 据此装配。

`mode` 写成变量或三元就不猜，`base` 只认字符串字面量——运行期才有值的写法（比如 `base: window.webConfig.BASE_URL`）解析不了。这两种情况在标志里写死：

```json
{ "idt": { "project": "caida", "routerMode": "hash", "routerBase": "/trade/" } }
```

IR 本身只存应用路由，不带 `#`。同一条 IR 在宿主从 hash 换成 history 之后仍然成立。

## 可用命令

`pnpm idt` 这个脚本固定映射到 `gen`，后面跟的是意图字符串而不是子命令。其余子命令
各有自己的脚本名（`idt:batch`、`idt:verify`、`idt:test`、`idt:projects`），不要写成
`pnpm idt verify`——那会被当成一句叫「verify」的意图去调模型。

- 把引擎接到宿主：`pnpm idt:link -- --host <宿主根目录>`
- 生成状态转移 IR 与 spec：`pnpm idt "<intent>"`（需要项目根目录的 `.env.idt.local` 填好 `OPENAI_API_KEY`；`gen` 会同时写出 IR 与 spec，带 `--yes` 才会执行这条 spec）
- 从 IR 写出 spec：`pnpm idt:emit <ir路径>`（不需要安装 Playwright）
- 重新装配某项目的全部 IR：`pnpm idt:emit --all [--project <name>]`（纯本地装配，不调用模型）
- 自愈失败 spec：`pnpm idt:heal <spec路径>`
- 探测动作后的 DOM 增量：`pnpm idt:probe <ir路径> [--project <name>] [--pick <序号>]`
- 同步拓扑与语义索引：`pnpm idt:sync`（多项目宿主默认同步全部，`--project <name>` 只同步一个）
- 按路由批量生成：`pnpm idt:batch [--project <name>] [--limit <n>] [--filter <子串>] [--exclude <子串,子串>]`（项目标志可用 `batchExclude` 提供默认值；命令行显式给出 `--exclude` 时完全覆盖标志值，不做并集，因为并集会让“临时只排除一项”无法实现）
- 离线校验生成用例：`pnpm idt:verify [--project <name>] [--strict]`（不指定项目时校验全部项目；拓扑陈旧时报错，开发期惯用 `pnpm idt:sync && pnpm idt:verify`）
- 运行某个项目的端到端测试：`pnpm idt:test [spec...] [--project <name>] [playwright 参数]`
- 列出发现到的 IDT 项目：`pnpm idt:projects`
- 运行类型检查：`pnpm exec tsc --noEmit`
- 运行无浏览器单元测试套件：`pnpm test:idt`（单测在 `tests/unit/`，不访问网络，也不启动浏览器）
- 运行浏览器回归测试套件：`pnpm test:browser`（用例在 `tests/browser/`，需要本地已安装 Playwright Chromium）

新生成的 IR 与 spec 使用同一个 `<路由-slug>__<flowId>` 文件名 stem，例如
`credit-finance-cash-repay__flow_2b0c09cda9.ir.json` 与同名 `.spec.ts`。路由 slug
让 PR 文件列表能直接看出覆盖页面；flowId 只由 IR 自身确定，保证同一路由多条意图的
唯一性，也让 `emit` 无需扫描目录即可确定同名产物。

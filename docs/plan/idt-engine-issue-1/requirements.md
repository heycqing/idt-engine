# IDT Engine Issue #1 全局调研与架构收敛需求契约（requirements.md）

> 本文件是正规道任务的前段产物（依据 `~/all-knowlege/cqing-better-code/improvements/spec-tiering-v1.md` 与 `~/all-knowlege/cqing-better-code/templates/requirements-template.md`）。
> 协议基线：共同交付协议 `v1.4`（`~/.orca/bots/_shared/engineering-pipeline.md`，SHA-256：`f07dd6c0539e8016317d9eedeb0b268d265c65791bea3384beda5bdc4451e9e1`）。
> **Gate 1 铁律：状态未由人类明确批准并改写为 `已审核` / `APPROVED` 之前，不得进入实现阶段（Gate 2），严禁修改业务源码或现有测试代码。**

- task_id: `TASK-IDT-ENGINE-ISSUE-1`
- contract_version: `v1.0`
- Gate 1: `APPROVED`
- 状态：`已审核` <!-- draft | 已审核。只能由用户在 Gate 1/门 2 通过后改写，agent 不得自行修改 -->
- 目标 Issue：`heycqing/idt-engine#1`（《找出没有被理论支撑的地方，或者过于狭隘的方面，主要目标是当前是否可以被按照需求实现》）
- 代码基线：`e7e577941a5bd0d5e65960ba880175bfcc82551a`（`e7e5779`，`heycqing/idt-engine-issue1-spec` / `main`）
- 审核人 / 日期：`heycqing / 2026-12-27 (Orca Item #3 e33)`

---

## 一、事实基线与分域核验（严格区分来源）

### 1.1 用户原话 / Issue 原文摘要

- **Issue #1 标题**（用户原话）：《找出没有被理论支撑的地方，或者过于狭隘的方面，主要目标是当前是否可以被按照需求实现》。
- **Issue #1 评论 `issuecomment-7185640608`**（Owner 既有深度审计回评要点）：
  1. 按 2026-10-10 原版 v1 规范在三页迷你夹具上已实现，但在真实业务宿主上被 10 月下旬多次实测证伪。
  2. 当前仓库 `e7e5779` 独立仓基线红灯：声称 `tsc --noEmit` 存在 35 处报错（涉及 `idt.config.ts`、测试缺失 `verifyWarningExceptions`、`midscene-playwright.ts`/`observer.ts`/`playwright-runtime.ts` 引用未声明的 `playwright` 与 `@midscene/web/playwright`、`observer.ts` 空值调用）；声称全量单测 `545` 条中 `542` 通过、`3` 失败（`midscene-playwright.test.ts`、`playwright-runtime.test.ts`、`observation-main-flow.test.ts`）。
  3. 架构处于「四轨并存但未收口」的过渡态；存在 6 项理论支撑缺失/假设冲突（Soundiness 边界、WAI-ARIA 单通道与 probe/healer 撕裂、pathfinder 启发式、similarity 编辑距离、codeSlice/import 经验截断、规范与代码脱节）与 4 项协议/能力狭隘（HTTP/WS+Protobuf、Stage 单触发限制、UI 组件库与线性路由模型、不反哺编码修复与 SSOT 缺失）。
  4. 建议收敛路径分为三步：基线止血与规范对齐 → 统一运行期观测与自愈通道 → 补齐 SSOT 契约与 Trace 反哺。

### 1.2 仓库代码与命令实测事实（本地 POSIX / macOS 环境实测）

1. **Git 基线**：`git rev-parse HEAD` 输出 `e7e577941a5bd0d5e65960ba880175bfcc82551a`（与 `origin/main` 一致）；仓库根目录无 `.codegraph/` 目录。
2. **类型检查实测**：执行 `pnpm exec tsc --noEmit`，**退出码 `2`**，实际报 **25 处错误（分布于 5 个文件）**：
   - `idt.config.ts:3`（1 处 `TS2741`）：缺少 `verifyWarningExceptions`（根因：`src/idt/schemas/config.schema.ts:31` 使用 `z.infer<typeof IdtConfigSchema>` 而非 `z.input<typeof IdtConfigSchema>`，导致带 `.default([])` 的字段在输入类型中被强制必填）。
   - `tests/unit/config/projects.test.ts`（20 处 `TS2345`）：同上，传给 `resolveProjects` 的测试配置缺少 `verifyWarningExceptions`。
   - `tests/unit/core/ir-compiler.test.ts:761`（1 处 `TS2741`）：同上，传给 `extract.config` 的配置缺少 `verifyWarningExceptions`。
   - `src/idt/adapters/midscene-playwright.ts:73`（1 处 `TS2307`）：`Cannot find module '@midscene/web/playwright'`（`package.json` 未声明 `@midscene/web`）。
   - `src/idt/core/observer.ts:539`（2 处 `TS2532` / `TS2722`）：`this.readBlockedSecurityEvent()` 可能为 `undefined`（`ObservePage` 接口中该字段为可选 `readBlockedSecurityEvent?`）。
   - *与 Issue #1 评论的差异说明*：当前 `node_modules` 中因 `package.json` 声明了 `@playwright/test: ^1.64.0`，`playwright` 包在依赖树内可解析，因此本仓实测未报 `playwright` 缺失（实测 25 处而非 35 处）；但 `package.json` 仍未直接声明 `playwright` 与 `@midscene/web`，属于隐式幽灵依赖。
3. **单元测试实测**：执行 `pnpm test:idt`（即 `tsx scripts/idt/run-unit-tests.ts`），**退出码 `1`**，实测 **58 个 suite / 545 条测试：529 通过，16 失败**：
   - 与旧评论一致的 3 处失败：
     - `tests/unit/adapters/midscene-playwright.test.ts`（1 fail）：`Cannot find module '@midscene/web/playwright'`。
     - `tests/unit/core/playwright-runtime.test.ts`（1 fail）：`Cannot find module '@midscene/web/playwright'`。
     - `tests/unit/core/observation-main-flow.test.ts`（1 fail）：`deterministic replay 1 failed: null`（在 `tests/unit/` 中直接调用 `runPlaywrightSpec` 启动真实 Chromium 对抗本地 HTTP 夹具；一则违背 `.github/workflows/ci.yml`「单测不启动浏览器」的契约，二则本机未安装 Playwright 浏览器二进制）。
   - **本次跨平台实测新增发现的 13 处失败（旧评论在 Windows 下未暴露）**：
     - `tests/unit/core/observer.test.ts`（1 fail，`stores IDT observation and candidate only under the ignored project observation directory`）：测试使用 `os.tmpdir()` 未经 `fs.realpathSync`，在 macOS 上 `/var/...` 与 `observe()` 内部 `fs.realpathSync` 得到的 `/private/var/...` 前缀不一致导致 `startsWith` 断言失败。
     - `tests/unit/link-host.test.ts`（11 fail）：`builds a posix path from the host to the engine` 对硬编码的 Windows 盘符风格路径字符串调用 `path.relative`，在 POSIX 平台不会按 Windows 路径解析；另有 10 条用例对 Windows 盘符风格引擎路径调用 `path.resolve(...)`，导致 POSIX 下拼接为当前工作目录子路径从而触发 `cliExists` 失败。
     - `tests/unit/utils/path.test.ts`（1 fail，`toPosixPath replaces separators with /`）：`src/idt/utils/path.ts:3-5` 中 `toPosixPath` 实现为 `filePath.split(path.sep).join('/')`，在 POSIX 平台 `path.sep === '/'`，导致传入 `'src\\pages\\index.tsx'` 时反斜杠未被替换。
4. **浏览器测试实测**：执行 `pnpm test:browser`（`tsx scripts/idt/run-browser-tests.ts`），**退出码 `1`**（1 suite / 6 cancelled + hook error），提示 Playwright Chromium headless shell 二进制缺失（`.github/workflows/ci.yml` 明确注释 CI 不安装浏览器，仅运行 `tsc --noEmit` 与 `pnpm test:idt`）。
5. **代码逐项核实补充细节**：
   - `src/idt/core/healer.ts`：`locateHealTarget` 仅识别 `getByRole(..., { name })` 与 `getByText(..., { exact: true })`，`HealTarget` 仅含 `kind: 'action' | 'routeGuard'`，完全不支持 `domDelta`（含 `appearedSelector`）；且第 310 行仍只解析 `ariaSnapshot()` 字符串，导致 `role: 'text'` 与 `appearedSelector` 均无法自愈。
   - `src/idt/core/observer.ts:478`：`context.routeWebSocket('**/*', (socket) => socket.close())` 直接关闭所有 WebSocket 连接。
   - `src/idt/core/action-order.ts:1-9`：`findTriggerActionIndex` 只取最后一个 `triggersRequest === true` 的动作索引，`emitter.ts` 据此每个 stage 最多只能将 1 个动作放入 `Promise.all` 等待网络回包。
   - `src/idt/core/ir-schema.ts:74-81`：`DomDeltaSchema` 支持 `appearedRole/appearedName` 与 `appearedSelector/appearedText` 两种联合分支；`RouteGuardSchema` 的 `readyRole` 复用 `TargetRoleSchema`（9 枚举），无法直接用 `dialog`/`alert` 等 `AppearedRoleSchema`（14 枚举）作就绪断言。
   - `src/idt/core/pathfinder.ts`：`title` 命中固定 `+5` 分，`minIdx` 取 `intent.indexOf(str)` 最小下标定起点/最大下标定终点，随后无权 BFS。
   - `src/idt/core/similarity.ts`：使用 UTF-16 `.length` 计算 Levenshtein 距离，`scoreAcceptable` 硬编码 `distance * 100 <= maxLen * 28`（0.72 阈值）与次优分差 `0.05`。
   - `src/idt/extract/component-nav.ts` 与 `src/idt/extract/topology.ts`：`maxDepth` 默认 `1`，`truncateCodeSlice` 固定截断 200 行（199 行 + `/* idt-truncated */`）。
   - 外部知识库规范文档（`README.md` 与 `PHASE1-TASK.md` 所指向的仓外知识库目录）不在本仓库内，无法直接由仓库自身核验其当前文本内容（**未知项**：外部知识库最新修订状态）。

### 1.3 推断（基于上述实测与设计文档推演）

- 本仓库在单仓 CI 中长期缺失跨平台与无宿主环境下的绿色基线守门，导致 `package.json` 依赖声明、Zod 输入输出类型区分、Windows/POSIX 路径兼容以及浏览器测试隔离四类问题同时累积。
- 若直接按 2026-10-10 原版需求交付，真实业务宿主不可实现；但按「基线止血 → 观测/自愈统一 → 契约与 Trace 闭环」分期收敛后，**当前架构具备按需求分阶段实现的可行性**。

---

## 二、任务分级判定（依据 `spec-tiering-v1`）

依据 `~/all-knowlege/cqing-better-code/improvements/spec-tiering-v1.md` 三条轻量道准入条件逐项判定：

| 轻量道条件 | 判定结果 | 事实依据 |
| :--- | :--- | :--- |
| 1. 预计工作量 ≤ 半天 | **不满足** | 涉及 TS 类型/单测/跨平台基线修复、运行时观测与自愈通道统一、以及（若选全量）WS/Protobuf/多阶段 IR Schema/SSOT 联动等系统性改造 |
| 2. 不触碰禁止区 | **需审慎界定** | 本任务需修改核心 schema（`config.schema.ts`、`ir-schema.ts` 等）及 `emitter.ts`/`healer.ts`/`observer.ts` 等核心模块，影响全链契约 |
| 3. 无接口契约变更 | **不满足** | 涉及 `IdtConfig` 类型导出、`StateTransitionIRSchema` / `ObservationCandidateSchema` / `ObservePage` 等内部及 CLI 契约调整 |

- **建议分级结论**：**正规道任务**（须走完整 `Gate 1 (requirements.md + pipeline.json) → Gate 2 (编码 + UNIT_TEST) → Gate 3 (E2E/集成复核 + 证据审查)` 流程；最终分级判定权归人类决策者）。

---

## 三、全局架构现状与收敛蓝图（从面到点）

### 3.1 当前引擎全局数据流与“四轨并存”边界

```text
  [宿主源码: Vue SFC / Router / Service]
         │
         ├──(轨道 1: 静态提取)──▶ vue-sfc.ts / vue-router.ts / component-nav.ts
         │                             │  (Soundy 欠近似：仅覆盖静态路由、深度1子组件、字面量跳转)
         │                             ▼
         │                       .idt/topology.json + semantic-index.json
         │                             │
         │                       pathfinder.ts (indexOf起终点 + 无权BFS) ──▶ ir-compiler.ts (LLM + 200行切片)
         │                                                                          │
         ├──(轨道 2: Probe DOM直取)──▶ prober.ts + dom-observe.ts (直接JS读DOM) ◀───┤
         │                             │  (写入 domDelta: role/name 或 css selector) │
         │                             ▼                                            ▼
         ├──(轨道 3: Midscene观察)──▶ observer.ts ──▶ observation-compiler.ts ──▶ promoter.ts ──▶ emitter.ts (.spec.ts)
         │   (routeWebSocket直接close; 仅白名单click/GET)                                                │
         │                                                                                               ▼
         └──(轨道 4: Healer自愈)────▶ healer.ts ──▶ replay.ts ──▶ parseAriaSnapshot() ◀────(运行失败/漂移)
                                        ▲
                                        └──【断裂点】未接入 dom-observe.ts；无法识别 text / appearedSelector / domDelta
```

### 3.2 问题域三分类映射

1. **A 类：基线与工程自足性问题（阻塞独立仓交付）**
   - `IdtConfig` 类型定义与测试夹具不一致（22 处 TS 错误）。
   - `observer.ts:539` 可选方法空值调用（2 处 TS 错误）。
   - `@midscene/web/playwright` 幽灵依赖未声明或未做可选隔离（1 处 TS 错误 + 2 处单测失败）。
   - `observation-main-flow.test.ts` 将真实 Chromium 浏览器测试混入无浏览器单测集（1 处单测失败）。
   - POSIX 跨平台缺陷：`toPosixPath`、macOS `os.tmpdir()` `realpath` 差异、`link-host.test.ts` 硬编码 Windows 盘符（13 处单测失败）。
2. **B 类：理论支撑缺失与假设冲突（导致结构性假绿灯或盲区）**
   - **静态提取越界（Soundiness 冲突）**：以欠近似静态 AST 充当完整契约真值。
   - **WAI-ARIA 单通道与四轨撕裂**：`TargetRoleSchema`（9 枚举含伪角色 `text`）、`AppearedRoleSchema`（14 枚举）、`DomDeltaSchema`（增 `appearedSelector`）与 `healer.ts`（仅认 `ariaSnapshot()` 且仅支持 `action`/`routeGuard`）互相割裂。
   - **寻径经验启发式冲突**：`pathfinder.ts` 以 `intent.indexOf` 决定起终点，语序倒装即反转方向；固定 `title +5` 与无权 BFS 易被同名关键词误导。
   - **自愈编辑距离盲区**：`similarity.ts` 以 UTF-16 码元 Levenshtein 距离固定 `0.72` / `0.05` 阈值，缺少 DOM 结构邻近度与否定词/语义保护。
   - **切片与追踪经验截断**：固定 200 行与 import 深度 1 未区分 UI 子组件与 `service/store` 职责。
   - **文档与代码基线脱节**：`README.md` 与外部知识库规范未反映真实演进口径。
3. **C 类：协议与能力狭隘（限制真实复杂业务宿主覆盖）**
   - **通信与断言协议狭隘**：`NetworkInvariantSchema` 仅支持 HTTP 5 方法 + 扁平点路径标量等值；`observer.ts` 直接关闭 WebSocket，无法处理券商 WS + Protobuf 推送/帧断言。
   - **Stage 交互模型狭隘**：每 Stage 单 `triggersRequest` 进入 `Promise.all`，且 `ActionSchema` 仅 4 种单点操作，难以表达同路由连续异步请求或弹窗内子流程。
   - **UI 组件库与路由模型狭隘**：`vue-sfc.ts` 强绑定原生 HTML 与 Vant；`findRoutePath` 将行为流等同于跨 URL 线性路径，无法建模同 URL 状态机；`validate-ir.ts` 与 `emitter.ts` 禁止含 `:` 动态路由参数且无测试数据供给机制。
   - **缺乏 SSOT 契约与 Trace 诊断反哺闭环**：只单向产出测试脚本，未挂载 OpenAPI/Protobuf 契约，也未结构化输出运行期失败 Trace 反哺编码 Agent。

---

## 四、目标与功能边界

### 4.1 总体目标

将 `idt-engine` 从「依赖宿主环境的过渡态原型」收敛为「独立仓 CI 自足全绿、观测与自愈通道统一、具备明确理论边界与扩展契约」的可交付确定性测试引擎。

### 4.2 功能边界（已由人类在 Gate 1 裁定收口为 Phase 1）

**做什么（已批准的 Phase 1 范围）：**

- **P1-1 工程基线自足与跨平台修复**：
  - 区分 `z.input` / `z.infer` 修复 `IdtConfig` 类型与配置单测；
  - 修复 `observer.ts:539` 可选方法空值守卫；
  - 将 `@midscene/web` 与 `playwright` 在 `package.json` 中声明为 `optionalDependencies`，并做类型与接口边界隔离（确保独立仓 `tsc --noEmit` 退出码 `0`）；
  - 将依赖真实浏览器的 `tests/unit/core/observation-main-flow.test.ts` 迁出 `tests/unit/` 单元测试目录，并入独立浏览器测试命令（保持 CI 单测 `pnpm test:idt` 不启动浏览器）；
  - 修复 `toPosixPath` 跨平台分隔符处理、`observer.test.ts` 临时目录 `realpath` 对齐、`link-host.test.ts` 跨平台路径用例，使 `pnpm test:idt` 在 Windows 与 POSIX 上均 100% 通过。
- **P1-2 观测与自愈通道统一**：
  - 将 `healer.ts` 接入与 `prober.ts`/`observer.ts` 统一的 `dom-observe.ts` DOM 直取观测通道（保留 `ariaSnapshot()` 作为降级回退）；
  - 支持对 `role: 'text'` 目标及 `domDelta`（含 `appearedSelector`）的定位与自愈，消除工具链双轨撕裂；
  - 自愈算法采用「**DOM 结构邻近度评分 + 否定词冲突护栏 + 低置信度人工确认**」策略，消除短文本误拒与否定词翻转误修。
- **P1-3 仓内文档与规则边界同步**：
  - 同步更新仓内文档（如 `README.md` 与架构设计说明），明确静态提取 Soundiness 边界、观测/自愈双通道机制及跨平台运行规范。

**明确不做什么（延后至后续独立任务 / 防 Scope Creep）：**

- **Phase 2 扩展项明确移出本期范围（延后至后续独立任务）**：
  - WebSocket + Protobuf 帧观测与断言协议扩展；
  - Stage 多 `triggersRequest` 异步连续动作表达与动作模型扩展；
  - UI 组件库角色表通用配置化、同 URL 弹窗/抽屉/Tab 状态机建模与动态路由 `:param` 参数供给；
  - `pathfinder.ts` 寻径语序/图加权修复（`pathfinder.ts` 属 Phase 2，本期不动）；
  - `component-nav.ts` / `codeSlice` 分职责依赖追踪扩展；
  - OpenAPI / Protobuf 等 SSOT 契约联动及运行期 Trace 结构化反哺编码 Agent 闭环。
- **仓外知识库同步**：仓外知识库规范暂由人类自行同步，本期不触碰仓外目录。
- **工程红线**：
  - 不尝试通过修改宿主生产代码（如强迫业务方给所有 `<div>` 加 `role`）来迁就旧版 ARIA 单通道假设；
  - 不将概率性的 LLM 探索或运行时 VLM 推理放进 CI 确定性执行期（坚持「概率留在编译/观测期，确定性脚本进 CI」）。

---

## 五、接口、Schema 与协议变更预登记

> 注：本节为 Phase 1 已批准范围内的变更预登记，具体字段将在 Gate 2 落地并同步更新契约文档。根据 `spec-tiering-v1`，本节非“无”，故本项目走正规道。

1. **配置 Schema 契约（`src/idt/schemas/config.schema.ts`）**：
   - 将 `export type IdtConfig = z.infer<typeof IdtConfigSchema>` 调整为区分输入类型与解析后类型（确保 `idt.config.ts` 及测试可省略带默认值的 `verifyWarningExceptions`，同时保持向后兼容）。
2. **可选依赖与适配器契约（`package.json`、`src/idt/adapters/midscene-playwright.ts`、`src/idt/core/observer.ts`）**：
   - 在 `package.json` 中将 `@midscene/web` 与 `playwright` 声明为 `optionalDependencies`，并完成 TS 类型与接口边界隔离；
   - 修复 `ObservePage.readBlockedSecurityEvent` 的调用空值保护契约。
3. **自愈通道与算法契约（`src/idt/core/healer.ts`、`src/idt/core/replay.ts`、`src/idt/core/similarity.ts`）**：
   - `HealTarget` 与 `HealOptions.replay` 扩展支持 DOM 直取观测通道（`ObservedElement[]`）及 `domDelta`（含 `appearedSelector`）与 `role: 'text'` 自愈分支，保留 `ariaSnapshot()` 回退兼容；
   - 自愈候选决策落地「DOM 结构邻近度评分 + 否定词冲突护栏 + 低置信度人工确认」契约。
4. **测试脚本归属与跨平台路径契约（`package.json`、`scripts/idt/`、`src/idt/utils/path.ts`）**：
   - 将 `observation-main-flow.test.ts` 迁出 `tests/unit/` 并入独立浏览器测试命令；
   - 修复 `toPosixPath` 对 Windows/POSIX 分隔符的跨平台统一处理。
5. **Phase 2 契约（已移出本期）**：
   - `NetworkInvariantSchema` 扩展、WS+Protobuf、`StageSchema` 多触发、`pathfinder.ts` 及 SSOT/Trace 诊断 Schema 均延后至后续独立任务，本期不修改。

---

## 六、异常与边界情况

1. **无宿主 `node_modules` 独立运行场景**：在本仓直接执行 `pnpm exec tsc --noEmit` 与 `pnpm test:idt` 时，不得依赖父目录游离依赖或已安装的 Playwright 浏览器二进制。
2. **跨平台路径分隔符与符号链接场景**：
   - Windows 反斜杠 `\` 与 POSIX 正斜杠 `/` 混入路径工具函数时，必须一致产出 POSIX 规范路径；
   - macOS 下 `os.tmpdir()`（`/var/...`）与 `fs.realpathSync`（`/private/var/...`）的符号链接差异不得导致断言误报。
3. **页面禁止或失败执行 JS 场景（CSP / 页面崩溃）**：`dom-observe.ts` 页面内求值返回空或失败时，`healer.ts` 与 `prober.ts` 必须安全降级回退到 `ariaSnapshot()` 通道，不得崩溃抛未捕获异常。
4. **自愈语义反转或短文本误伤场景**：按钮仅 2~3 字中文修改 1 字、或长句发生肯定/否定词翻转（如「确认」↔「取消」）时，自愈算法必须具备明确拒绝/人工确认兜底，严禁静默误改 IR。
5. **敏感信息脱敏边界**：无论是 DOM 直取候选、自愈报告还是运行期 Trace 输出，均必须经过 `redactSecrets` 脱敏，严禁泄露密钥、Token、长数字账号或输入 `value`。

---

## 七、验收标准（按共同交付协议 v1.4 三层闭环标准归域）

> 说明：本仓库 `idt-engine` 为 CLI、静态 AST 分析、IR 编译与测试驱动引擎，**不含前端页面组件二维空间布局与样式排版 UI 改动**（本期不改动 `observer.ts` 中 `report.html` 的排版结构）。因此按 v1.4 规约，本任务主要验收域为 `STATE_LOGIC`（`UNIT_TEST`）与 `FLOW_REGRESSION`（`E2E_REGRESSION`）；`VISUAL_LAYOUT` 域显式标为 `NOT_APPLICABLE`（若后续 Gate 2 实际 Diff 触及 `.vue/.tsx/.css` 等视图文件，探针 `check-verification-domain.mjs` 将自动强制激活 `VISUAL_LAYOUT`）。

### 第一层：逻辑与状态域（`STATE_LOGIC` → 必需证据：`UNIT_TEST`）

- [ ] **AC-1（类型与配置自足闭环）**：在无宿主父目录依赖的独立仓环境下运行 `pnpm exec tsc --noEmit`，退出码必须为 `0`（0 错误），且 `IdtConfig` 支持省略带默认值的 `verifyWarningExceptions`。
- [ ] **AC-2（全量单测跨平台全绿）**：在 Windows 与 POSIX（macOS/Linux）无浏览器环境下运行 `pnpm test:idt`，全部单测 100% 通过（退出码 `0`），`toPosixPath`、临时目录路径与宿主链接测试无平台假失败。
- [ ] **AC-3（DOM 直取与自愈统一逻辑）**：`healer.ts` 单测覆盖 DOM 直取观测通道解析、`role: 'text'` 目标定位自愈、`domDelta`（含 `appearedSelector`）自愈，以及「DOM 结构邻近度评分 + 否定词冲突护栏 + 低置信度人工确认」自愈策略，全部白盒单测通过。
- [ ] **AC-4（可选适配器依赖隔离）**：`@midscene/web` 与 `playwright` 声明为 `optionalDependencies` 并完成类型/接口隔离；在未配置真实 Midscene 密钥或未安装可选运行时的情况下，适配器规范化、动作守卫、网络安全校验及无浏览器逻辑单测仍能独立运行且通过。

### 第二层：空间布局与视觉域（`VISUAL_LAYOUT` → 适用性说明）

- **适用性声明**：`NOT_APPLICABLE`（本期改动范围限于引擎核心 TS/JS 逻辑、Schema 与单测，不修改前端 UI 组件或视觉排版样式；如后续变更触及 HTML/CSS 视图层，则按 v1.4 补齐 `BROWSER_GEOMETRY + MULTIMODAL_VISUAL`）。

### 第三层：端到端业务回归域（`FLOW_REGRESSION` → 必需证据：`E2E_REGRESSION`）

- [ ] **AC-5（浏览器观测主链路回归）**：将原 `tests/unit/core/observation-main-flow.test.ts` 迁出单元测试目录并入独立浏览器测试命令（与 `run-browser-tests.ts` 协同），在安装 Chromium 的环境下完整跑通 `observe -> promote -> emitSpec -> Playwright 确定性回放 -> 篡改失败 -> 恢复通过` 与 DOM 直取浏览器回归，退出码为 `0`。
- [ ] **AC-6（现有确定性生成夹具回归）**：既有 fixture（`tests/unit/core/fixtures/`）及所有 CLI 子命令（`sync` / `emit` / `verify` / `probe` / `heal`）契约行为无回归破坏，核心回归集全绿。

---

## 八、范围声明（Gate 2 BER 范围）

**允许改动：**

- `package.json`、`tsconfig.json`、`idt.config.ts`
- `src/idt/**`（Phase 1 相关：`schemas/config.schema.ts`、`adapters/midscene-playwright.ts`、`core/observer.ts`、`core/healer.ts`、`core/replay.ts`、`core/similarity.ts`、`core/dom-observe.ts`、`utils/path.ts` 等）
- `scripts/idt/**`
- `tests/unit/**`、`tests/browser/**`（将 `observation-main-flow.test.ts` 迁出 `tests/unit/` 并入浏览器测试目录/命令）
- `README.md`、`docs/**`（仓内架构与规范对齐文档）

**禁止触碰（本任务视角的禁区）：**

- `src/idt/core/pathfinder.ts`（属 Phase 2，本期不动）
- `PHASE1-TASK.md` ~ `PHASE5-TASK.md`（历史阶段归档任务书，只读不改）
- `tests/unit/core/fixtures/` 既有回归基准夹具（输出必须逐字节兼容）
- 任何真实业务宿主仓库源码、仓外知识库目录及 `.env*` 真实密钥文件

---

## 九、待确认项裁定记录（Open Questions — 已全部裁定收口）

> 人类决策者（`heycqing`）已于 `2026-12-27T13:44:05+08:00` 在 Orca Item #3（event `e33`）明确裁定全部 5 项决策并下达批准原文：**「批准 Gate 1 并转交编码（仓外知识库暂由我自行同步）」**。以下条目已全部裁定收口：

1. **OQ-1（本期交付分期边界）— 已裁定**：分期推进——本期仅做 **Phase 1（基线止血 + 跨平台 + 观测自愈统一 + 仓内文档）**；Phase 2（WS+Protobuf、多触发 Stage、同 URL 状态机、pathfinder 语序修复、SSOT 契约联动与 Trace 反哺）明确移出本期范围（列入第四节「明确不做什么」）。
2. **OQ-2（`@midscene/web` 与 `playwright` 依赖声明方式）— 已裁定**：`@midscene/web` 与 `playwright` 在 `package.json` 中声明为 `optionalDependencies`，并做类型与接口边界隔离。
3. **OQ-3（浏览器测试与无浏览器单测解耦方式）— 已裁定**：`tests/unit/core/observation-main-flow.test.ts` 迁出 `tests/unit/` 单元测试目录，并入独立浏览器测试命令（保持 CI 单测不启浏览器）。
4. **OQ-4（自愈算法与寻径修复策略）— 已裁定**：自愈采用「DOM 结构邻近度评分 + 否定词冲突护栏 + 低置信度人工确认」；`pathfinder.ts` 属 Phase 2，本期不动。
5. **OQ-5（外部知识库文档同步权属 & Gate 1 批准原文）— 已裁定**：「批准 Gate 1 并转交编码（仓外知识库暂由我自行同步）」。

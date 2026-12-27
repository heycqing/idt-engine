# IDT Engine Issue #1 — Phase 1 收敛架构说明

本文档与 [requirements.md](../plan/idt-engine-issue-1/requirements.md) 及仓库当前实现保持同步，记录 Phase 1（基线止血、跨平台修复、观测自愈统一、可选依赖隔离）的模块边界与工程约束。

## 1. 模块分层与边界

- **配置与契约层（`src/idt/schemas/`、`src/idt/config/`）**
  - `IdtConfigSchema` 区分输入类型（`IdtConfig = z.input<typeof IdtConfigSchema>`）与解析后类型（`ResolvedIdtConfig = z.output<typeof IdtConfigSchema>`），允许调用方省略带默认值的字段（如 `verifyWarningExceptions`、`routerGlobs`、`localeFiles`）。
- **可选运行时隔离层（`src/idt/core/playwright-runtime.ts`、`src/idt/adapters/midscene-playwright.ts`）**
  - `@midscene/web` 与 `playwright` 在 `package.json` 中声明为 `optionalDependencies`。
  - 通过结构化接口（`PlaywrightRuntime`、`PlaywrightBrowser`、`PlaywrightPage`、`MidscenePlaywrightModule`）隔离类型依赖，避免无可选包时 `tsc --noEmit` 报错。
  - `resolvePlaywrightRuntime` 按 `@midscene/web/playwright` 的 peer `playwright` → 直接 `playwright` → `@playwright/test` 的 peer `playwright` 顺序解析；缺失时给出明确的可选依赖提示。
- **静态提取与 Soundiness 边界（`src/idt/extract/`）**
  - 静态提取（Vue SFC / Router / 组件跳转）属于欠近似静态分析，不假定能覆盖所有动态路由或未标注的无障碍节点。
  - 本期不修改 `src/idt/core/pathfinder.ts`（其语序/图加权优化属 Phase 2 范围）。
- **运行期观测与自愈统一通道（`src/idt/core/dom-observe.ts`、`src/idt/core/replay.ts`、`src/idt/core/healer.ts`、`src/idt/core/similarity.ts`）**
  - `healer.ts` 与 `prober.ts`、`observer.ts` 统一优先使用 `dom-observe.ts` 的页面直取 DOM 观测通道（`ObservedElement[]`），当页面禁 JS（如 CSP）或返回空集合时安全降级回退到 `ariaSnapshot()`。
  - `locateHealTarget` 与 `replayUntilCaptured` 统一覆盖 `action`、`routeGuard` 就绪断言、`role: 'text'` 以及 `domDelta`（含 `appearedRole/appearedName` 与 `appearedSelector/appearedText`）。
  - `chooseHealCandidate` 落地三项自愈策略：
    1. **DOM 结构邻近度评分（`domStructuralProximity`）**：结合 CSS 路径前缀、父容器与叶子节点结构相似度，避免 2~3 字短文本因单字修改被误拒。
    2. **否定词/反义词冲突护栏（`hasNegationConflict`）**：阻断「确认 ↔ 取消」「开启 ↔ 关闭」「买入 ↔ 卖出」等语义极性翻转的静默替换。
    3. **低置信度人工确认（`needsConfirmation`）**：对命中护栏、置信度不足或前两名分差过小的候选明确返回 `exitCode: 2` 与 `needsConfirmation: true`，绝不静默篡改 IR/spec；所有失败与候选信息均经 `redactSecrets` 脱敏。
- **跨平台与测试分层（`src/idt/utils/path.ts`、`scripts/idt/`、`tests/unit/`、`tests/browser/`）**
  - `toPosixPath` 与 `toPosixRelative` 在 POSIX 与 Windows 平台上均正确归一化分隔符与盘符相对路径。
  - `tests/unit/`（`pnpm test:idt`）严格无浏览器、无外网、无宿主父目录依赖；真实浏览器集成用例（`tests/browser/dom-observe.test.ts`、`tests/browser/observation-main-flow.test.ts`）归入 `pnpm test:browser`（`scripts/idt/run-browser-tests.ts`）。

## 2. 明确延后至 Phase 2 的范围

以下能力不属于本期 Phase 1 交付物，保持未改动状态：

- WebSocket + Protobuf 帧观测与断言扩展；
- Stage 多 `triggersRequest` 连续异步模型与动作模型扩展；
- UI 组件库角色表通用配置化、同 URL 弹窗/Tab 状态机与动态路由 `:param` 参数供给；
- `src/idt/core/pathfinder.ts` 寻径语序与图加权修复；
- OpenAPI / Protobuf 等 SSOT 契约联动及运行期 Trace 反哺编码 Agent 闭环。

import fs from 'node:fs';
import path from 'node:path';
import { AppearedRoleSchema, type StateTransitionIR } from './ir-schema.js';
import { emitSpec } from './emitter.js';
import { runPlaywrightSpec } from './runner.js';
import { replayUntilCaptured, launchChromiumReplay } from './replay.js';
import { readRouterOptions } from './route-url.js';
import { parseAriaSnapshot } from './aria-snapshot.js';
import { chooseHealCandidate, type HealCandidateInput } from './similarity.js';
import { findTriggerActionIndex } from './action-order.js';
import type { ObservedElement } from './dom-observe.js';
import { TAG_ROLES } from '../extract/vue-sfc.js';
import { redactSecrets } from './secret-redaction.js';

export function firstFailure(
  report: unknown,
): { line: number; message: string } | null {
  if (!report || typeof report !== 'object') return null;

  function traverse(node: any): { line: number; message: string } | null {
    if (!node || typeof node !== 'object') return null;

    if (Array.isArray(node.results)) {
      for (const res of node.results) {
        if (res && (res.status === 'failed' || res.status === 'timedOut')) {
          const errors = Array.isArray(res.errors) ? res.errors : [];
          const errWithLine = errors.find(
            (e: any) =>
              e?.location?.line !== undefined &&
              typeof e.location.line === 'number',
          );
          const message = errors
            .map((e: any) => (typeof e?.message === 'string' ? e.message : ''))
            .filter(Boolean)
            .join('\n');
          if (!errWithLine) {
            return { line: 0, message };
          }
          return {
            line: errWithLine.location.line,
            message,
          };
        }
      }
    }

    if (Array.isArray(node.tests)) {
      for (const test of node.tests) {
        const found = traverse(test);
        if (found) return found;
      }
    }

    if (Array.isArray(node.specs)) {
      for (const spec of node.specs) {
        const found = traverse(spec);
        if (found) return found;
      }
    }

    if (Array.isArray(node.suites)) {
      for (const suite of node.suites) {
        const found = traverse(suite);
        if (found) return found;
      }
    }

    return null;
  }

  return traverse(report);
}

/**
 * 自愈目标。action 指某条动作的 targetName，routeGuard 指 stage 的 readyName，
 * domDelta 指动作后出现的语义定位或 CSS 结构选择器断言。
 */
export interface HealTarget {
  kind: 'action' | 'routeGuard' | 'domDelta';
  stageIndex: number;
  actionIndex: number;
  role: string;
  name: string;
  selector?: string;
}

export interface HealObservationFrame {
  observed?: ObservedElement[];
  ariaSnapshot?: string;
  expectedSelector?: string;
}

export function locateHealTarget(
  specSource: string,
  ir: StateTransitionIR,
  failure: { line: number; message: string },
): HealTarget {
  if (!failure.message.includes('Timeout')) {
    const err = new Error('Failure message does not contain Timeout');
    (err as any).exitCode = 2;
    throw err;
  }

  const lines = specSource.split(/\r?\n/);
  if (failure.line < 1 || failure.line > lines.length) {
    const err = new Error(`Failure line ${failure.line} out of range`);
    (err as any).exitCode = 2;
    throw err;
  }

  const lineText = lines[failure.line - 1];
  const roleMatches = Array.from(
    lineText.matchAll(
      /getByRole\(\s*("(?:[^"\\]|\\.)*")\s*,\s*\{\s*name:\s*("(?:[^"\\]|\\.)*")(?:\s*,\s*exact:\s*true)?\s*\}\)/g,
    ),
  );
  const textMatches = Array.from(
    lineText.matchAll(
      /getByText\(\s*("(?:[^"\\]|\\.)*")\s*,\s*\{\s*exact:\s*true\s*\}\)/g,
    ),
  );
  const locatorMatches = Array.from(
    lineText.matchAll(
      /page\.locator\(\s*("(?:[^"\\]|\\.)*")\s*\)(?:\.filter\(\s*\{\s*hasText:\s*("(?:[^"\\]|\\.)*")\s*\}\s*\))?/g,
    ),
  );

  if (roleMatches.length + textMatches.length + locatorMatches.length !== 1) {
    const err = new Error(
      `Line ${failure.line} does not contain exactly one supported named locator call`,
    );
    (err as any).exitCode = 2;
    throw err;
  }

  let role: string;
  let name: string;
  let selector: string | undefined;
  try {
    if (roleMatches.length === 1) {
      role = JSON.parse(roleMatches[0][1]);
      name = JSON.parse(roleMatches[0][2]);
    } else if (textMatches.length === 1) {
      role = 'text';
      name = JSON.parse(textMatches[0][1]);
    } else {
      role = 'selector';
      selector = JSON.parse(locatorMatches[0][1]);
      name = locatorMatches[0][2] ? JSON.parse(locatorMatches[0][2]) : '';
    }
  } catch (parseErr: any) {
    const err = new Error(`Failed to parse locator arguments: ${parseErr.message}`);
    (err as any).exitCode = 2;
    throw err;
  }

  // Collect IR targets in emitter emission order
  const emittedTargets: HealTarget[] = [];

  for (let stageIdx = 0; stageIdx < ir.stages.length; stageIdx++) {
    const stage = ir.stages[stageIdx];
    const actions = stage.actions;
    const triggerIndex = findTriggerActionIndex(actions);

    // Prior non-trigger actions
    for (let i = 0; i < actions.length; i++) {
      if (i !== triggerIndex) {
        emittedTargets.push({
          kind: 'action',
          stageIndex: stageIdx,
          actionIndex: i,
          role: actions[i].targetRole,
          name: actions[i].targetName,
        });
      }
    }

    // Trigger action
    if (triggerIndex >= 0) {
      emittedTargets.push({
        kind: 'action',
        stageIndex: stageIdx,
        actionIndex: triggerIndex,
        role: actions[triggerIndex].targetRole,
        name: actions[triggerIndex].targetName,
      });
    }

    const domDelta = stage.invariants.domDelta;
    if (domDelta) {
      const actionIndex = Math.max(actions.length - 1, 0);
      if ('appearedSelector' in domDelta) {
        emittedTargets.push({
          kind: 'domDelta',
          stageIndex: stageIdx,
          actionIndex,
          role: 'selector',
          name: domDelta.appearedText ?? '',
          selector: domDelta.appearedSelector,
        });
      } else {
        emittedTargets.push({
          kind: 'domDelta',
          stageIndex: stageIdx,
          actionIndex,
          role: domDelta.appearedRole,
          name: domDelta.appearedName,
        });
      }
    }

    // routeGuard 的 ready 断言紧跟在本 stage 的动作与 domDelta 之后被 emit 出来
    const guard = stage.invariants.routeGuard;
    if (guard?.readyRole && guard.readyName) {
      emittedTargets.push({
        kind: 'routeGuard',
        stageIndex: stageIdx,
        actionIndex: Math.max(actions.length - 1, 0),
        role: guard.readyRole,
        name: guard.readyName,
      });
    }
  }

  const matchedTargets = emittedTargets.filter((item) => {
    if (selector !== undefined) {
      return item.role === 'selector' && item.selector === selector && item.name === name;
    }
    return item.role === role && item.name === name;
  });

  if (matchedTargets.length !== 1) {
    const err = new Error(
      selector !== undefined
        ? `IR 里匹配 selector "${selector}" 的可自愈位置不唯一，找到 ${matchedTargets.length} 个`
        : `IR 里匹配 role "${role}" 且 name "${name}" 的可自愈位置不唯一，找到 ${matchedTargets.length} 个`,
    );
    (err as any).exitCode = 2;
    throw err;
  }

  return matchedTargets[0];
}

export interface HealOptions {
  projectRoot: string;
  specPath: string;
  /** 项目的开发服务器地址。不给就沿用 replay 的默认值。 */
  baseUrl?: string;
  runSpec?: (
    specPath: string,
  ) => Promise<{ exitCode: number; report: unknown }>;
  replay?: (
    ir: StateTransitionIR,
    target: HealTarget,
  ) => Promise<string | HealObservationFrame>;
}

export interface HealResult {
  exitCode: number;
  replaced?: boolean;
  newTargetName?: string;
  newSelector?: string;
  observation?: 'dom' | 'aria';
  needsConfirmation?: boolean;
  /** 失败原因。每个失败分支都带上，否则调用方只看到一个退出码。 */
  reason?: string;
}

function atomicWrite(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
  }
  fs.renameSync(tmpPath, targetPath);
}

function observedSemanticRole(element: ObservedElement): string | undefined {
  return element.role?.trim()
    || TAG_ROLES[element.tag]
    || (element.ownText ? 'text' : undefined);
}

function cssContainsTagRole(css: string, targetRole: string): boolean {
  const segments = css.split(/\s*>\s*/);
  return segments.some((segment) => {
    const tag = segment.replace(/#.*/, '').replace(/\..*/, '').replace(/:.*/, '').trim();
    return TAG_ROLES[tag] === targetRole;
  });
}

function collectDomCandidates(
  observed: ObservedElement[],
  target: HealTarget,
): HealCandidateInput[] {
  const visible = observed.filter((el) => el.visible);
  if (target.role === 'selector') {
    return visible
      .map((el) => ({
        name: redactSecrets((el.ownText || el.alt || '').trim()),
        css: el.css,
      }))
      .filter((cand) => target.name === '' || cand.name.length > 0);
  }

  const direct = visible
    .filter((el) => observedSemanticRole(el) === target.role)
    .map((el) => ({
      name: redactSecrets((el.ownText || el.alt || '').trim()),
      css: el.css,
    }))
    .filter((cand) => cand.name.length > 0);
  if (direct.length > 0) return direct;

  // Nested span/div inside a semantic control (e.g. <button><span>确认</span></button>)
  if (target.role !== 'text') {
    return visible
      .filter((el) => cssContainsTagRole(el.css, target.role))
      .map((el) => ({
        name: redactSecrets((el.ownText || el.alt || '').trim()),
        css: el.css,
      }))
      .filter((cand) => cand.name.length > 0);
  }

  return [];
}

function collectAriaCandidates(
  snapshot: string,
  targetRole: string,
): HealCandidateInput[] {
  if (!snapshot) return [];
  return parseAriaSnapshot(snapshot)
    .filter((el) => el.role === targetRole)
    .map((el) => ({ name: redactSecrets(el.name) }))
    .filter((cand) => cand.name.length > 0);
}

export async function heal(options: HealOptions): Promise<HealResult> {
  const resolvedSpecPath = path.isAbsolute(options.specPath)
    ? options.specPath
    : path.resolve(options.projectRoot, options.specPath);

  if (!resolvedSpecPath.endsWith('.spec.ts')) {
    return { exitCode: 2, reason: `不是 .spec.ts 文件：${resolvedSpecPath}` };
  }

  const specDir = path.dirname(resolvedSpecPath);
  const baseName = path.basename(resolvedSpecPath);
  const fileStem = baseName.slice(0, -'.spec.ts'.length);
  const irPath = path.join(specDir, `${fileStem}.ir.json`);

  if (!fs.existsSync(resolvedSpecPath) || !fs.existsSync(irPath)) {
    return { exitCode: 2, reason: `spec 或同名 .ir.json 不存在：${resolvedSpecPath}` };
  }

  let originalSpecContent: string;
  let originalIrContent: string;
  try {
    originalSpecContent = fs.readFileSync(resolvedSpecPath, 'utf8');
    originalIrContent = fs.readFileSync(irPath, 'utf8');
  } catch {
    return { exitCode: 2, reason: '读取 spec 或 IR 失败' };
  }

  let ir: StateTransitionIR;
  try {
    ir = JSON.parse(originalIrContent);
  } catch {
    return { exitCode: 2, reason: 'IR 不是合法 JSON' };
  }

  const runSpecImpl =
    options.runSpec ??
    (async (spec) => {
      return runPlaywrightSpec(spec, options.projectRoot);
    });

  // 1. Run spec first time
  const firstRun = await runSpecImpl(resolvedSpecPath);

  // 2. If exitCode is 0: already passed
  if (firstRun.exitCode === 0) {
    return { exitCode: 0, replaced: false };
  }

  // 3. Locate failure and heal target
  if (!firstRun.report) {
    return { exitCode: 2, reason: '没有拿到 Playwright 的 JSON 报告' };
  }

  const failure = firstFailure(firstRun.report);
  if (!failure) {
    return { exitCode: 2, reason: '报告里没有失败用例，无从自愈' };
  }

  let target: HealTarget;
  try {
    target = locateHealTarget(originalSpecContent, ir, failure);
  } catch (err: any) {
    return {
      exitCode: 2,
      reason: `定位不到可自愈的目标：${err?.message ?? err}`,
    };
  }

  // 4. Replay using unified DOM direct observation with ARIA snapshot fallback
  const replayImpl =
    options.replay ??
    (async (currentIr, healTarget): Promise<HealObservationFrame> => {
      return launchChromiumReplay(
        options.projectRoot,
        currentIr.setup?.storageStatePath,
        (page) => replayUntilCaptured(
          currentIr,
          healTarget,
          page,
          readRouterOptions(options.projectRoot),
          async (currentPage) => {
            let observed: ObservedElement[] = [];
            try {
              observed = await currentPage.observe();
            } catch {
              observed = [];
            }
            let ariaSnapshot = '';
            if (observed.length === 0 || collectDomCandidates(observed, healTarget).length === 0) {
              try {
                ariaSnapshot = await currentPage.ariaSnapshot();
              } catch {
                ariaSnapshot = '';
              }
            }
            return { observed, ariaSnapshot };
          },
        ),
        options.baseUrl,
      );
    });

  let rawObservation: string | HealObservationFrame;
  try {
    rawObservation = await replayImpl(ir, target);
  } catch (err: any) {
    return {
      exitCode: 2,
      reason: redactSecrets(`重放取页面观测失败：${err?.message ?? err}`),
    };
  }

  const frame: HealObservationFrame = typeof rawObservation === 'string'
    ? { ariaSnapshot: rawObservation }
    : rawObservation;

  const domCandidates = frame.observed?.length
    ? collectDomCandidates(frame.observed, target)
    : [];
  const useDom = domCandidates.length > 0;
  const observation: 'dom' | 'aria' = useDom ? 'dom' : 'aria';

  if (target.role === 'selector' && !useDom) {
    return {
      exitCode: 2,
      observation: 'aria',
      needsConfirmation: true,
      reason: redactSecrets(
        `domDelta 结构选择器 "${target.selector ?? ''}" 需要 DOM 直取通道才可自愈，当前仅获取到 ARIA 回退快照，需人工确认`,
      ),
    };
  }

  const candidates = useDom
    ? domCandidates
    : collectAriaCandidates(frame.ariaSnapshot ?? '', target.role);

  const expectedCss = frame.expectedSelector ?? target.selector;
  const choice = chooseHealCandidate({
    currentName: target.name,
    candidates,
    expectedCss,
  });

  if (!choice.ok) {
    const candidateNames = Array.from(new Set(candidates.map((c) => c.name))).filter(Boolean);
    const candidateSummary = candidateNames.length ? candidateNames.join(' / ') : '（无）';
    let detail = '';
    if (choice.reason === 'negation-conflict') {
      detail = `命中否定词/语义反转护栏，已拒绝将 "${target.name}" 替换为 ${choice.blockedByNegation?.join(' / ') || candidateSummary}，需人工确认`;
    } else if (choice.reason === 'gap') {
      detail = `存在多个高置信候选与 "${target.name}" 分差过小，需人工确认。候选：${candidateSummary}`;
    } else if (choice.reason === 'low') {
      detail = `候选与 "${target.name}" 置信度不足（${target.role}），需人工确认。候选：${candidateSummary}`;
    } else {
      detail = `${observation === 'dom' ? 'DOM 观测' : 'aria 快照'}里没有找到 "${target.name}" 对应的 ${target.role} 候选。候选：${candidateSummary}`;
    }
    return {
      exitCode: 2,
      observation,
      needsConfirmation: true,
      reason: redactSecrets(detail),
    };
  }

  // 6. Update target in IR and re-emit spec
  const updatedIr: StateTransitionIR = JSON.parse(JSON.stringify(ir));
  if (target.kind === 'routeGuard') {
    const guard = updatedIr.stages[target.stageIndex].invariants.routeGuard;
    if (!guard) {
      return { exitCode: 2, observation, reason: '目标 stage 上已经没有 routeGuard 了' };
    }
    guard.readyName = choice.name;
  } else if (target.kind === 'domDelta') {
    const stage = updatedIr.stages[target.stageIndex];
    const currentDelta = stage.invariants.domDelta;
    if (!currentDelta) {
      return { exitCode: 2, observation, reason: '目标 stage 上已经没有 domDelta 了' };
    }
    if ('appearedSelector' in currentDelta) {
      stage.invariants.domDelta = {
        appearedSelector: choice.css ?? currentDelta.appearedSelector,
        ...(choice.name ? { appearedText: choice.name } : {}),
      };
    } else {
      const parsedRole = AppearedRoleSchema.safeParse(target.role);
      if (!parsedRole.success) {
        return { exitCode: 2, observation, reason: `不支持的 appearedRole：${target.role}` };
      }
      stage.invariants.domDelta = {
        appearedRole: parsedRole.data,
        appearedName: choice.name,
      };
    }
  } else {
    updatedIr.stages[target.stageIndex].actions[target.actionIndex].targetName =
      choice.name;
  }

  let newSpecContent: string;
  try {
    // 必须带上路由模式，否则自愈会把 hash 地址重写成 history
    newSpecContent = emitSpec(updatedIr, readRouterOptions(options.projectRoot));
  } catch (err: any) {
    return {
      exitCode: 2,
      observation,
      reason: redactSecrets(`重新生成 spec 失败：${err?.message ?? err}`),
    };
  }

  const updatedIrJson = JSON.stringify(updatedIr, null, 2) + '\n';
  atomicWrite(irPath, updatedIrJson);
  atomicWrite(resolvedSpecPath, newSpecContent);

  // 7. Run spec second time
  const secondRun = await runSpecImpl(resolvedSpecPath);
  if (secondRun.exitCode === 0) {
    return {
      exitCode: 0,
      replaced: true,
      observation,
      newTargetName: choice.name || choice.css,
      ...(choice.css && target.role === 'selector' ? { newSelector: choice.css } : {}),
    };
  }

  // 8. Re-run failed: revert to original bytes
  atomicWrite(irPath, originalIrContent);
  atomicWrite(resolvedSpecPath, originalSpecContent);
  return {
    exitCode: 1,
    observation,
    reason: redactSecrets(`换成 "${choice.name || choice.css}" 后重跑仍然失败，已回滚到原始内容`),
  };
}

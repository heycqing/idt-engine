import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StateTransitionIR } from '../../../src/idt/core/ir-schema.js';
import { emitSpec } from '../../../src/idt/core/emitter.js';
import { heal, locateHealTarget } from '../../../src/idt/core/healer.js';
import { replayUntil, type ReplayPage } from '../../../src/idt/core/replay.js';
import type { ObservedElement } from '../../../src/idt/core/dom-observe.js';

function makeDomDeltaIr(
  domDelta: StateTransitionIR['stages'][0]['invariants']['domDelta'],
  actionName = '查看详情',
  actionRole: StateTransitionIR['stages'][0]['actions'][0]['targetRole'] = 'text',
): StateTransitionIR {
  return {
    flowId: 'flow_1234567890',
    intent: '点击查看详情并验证增量出现',
    oracle: 'regression-lock',
    description: 'dom delta heal flow',
    initialRoute: '/intro',
    setup: { notes: [] },
    unresolved: [],
    stages: [
      {
        stageIndex: 0,
        stageName: 'open details',
        routePattern: '/intro',
        actions: [
          {
            actionType: 'CLICK',
            targetRole: actionRole,
            targetName: actionName,
            timeoutMs: 5000,
            triggersRequest: false,
          },
        ],
        invariants: {
          network: [],
          domDelta,
        },
      },
    ],
  };
}

function writePair(dir: string, ir: StateTransitionIR) {
  const irPath = path.join(dir, `${ir.flowId}.ir.json`);
  const specPath = path.join(dir, `${ir.flowId}.spec.ts`);
  const irContent = JSON.stringify(ir, null, 2) + '\n';
  const specContent = emitSpec(ir);
  fs.writeFileSync(irPath, irContent, 'utf8');
  fs.writeFileSync(specPath, specContent, 'utf8');
  return { irPath, specPath, irContent, specContent };
}

function timeoutReport(line: number, message = 'TimeoutError: expect.toBeVisible Timeout 5000ms exceeded') {
  return {
    suites: [
      {
        specs: [
          {
            tests: [
              {
                results: [
                  {
                    status: 'timedOut',
                    errors: [{ message, location: { line } }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('healer unified DOM direct observation and guardrails', () => {
  it('heals a role=text action from DOM direct observation without ARIA text merging', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-heal-dom-text-'));
    try {
      const ir = makeDomDeltaIr({ appearedRole: 'dialog', appearedName: '详情弹窗' }, '查看详情', 'text');
      const { irPath, specPath, specContent } = writePair(dir, ir);
      const failureLine = specContent.split(/\r?\n/).findIndex((l) => l.includes('getByText("查看详情"')) + 1;

      let run = 0;
      const result = await heal({
        projectRoot: dir,
        specPath,
        runSpec: async () => {
          run += 1;
          return run === 1
            ? { exitCode: 1, report: timeoutReport(failureLine) }
            : { exitCode: 0, report: {} };
        },
        replay: async () => ({
          expectedSelector: '#app > div.card > div.details-btn',
          observed: [
            { tag: 'div', role: null, ownText: '智能网格', alt: null, css: '#app > div.title', visible: true },
            { tag: 'div', role: null, ownText: '查看详细', alt: null, css: '#app > div.card > div.details-btn', visible: true },
          ],
        }),
      });

      assert.equal(result.exitCode, 0, result.reason);
      assert.equal(result.observation, 'dom');
      assert.equal(result.newTargetName, '查看详细');
      const updated = JSON.parse(fs.readFileSync(irPath, 'utf8'));
      assert.equal(updated.stages[0].actions[0].targetName, '查看详细');
      assert.match(fs.readFileSync(specPath, 'utf8'), /getByText\("查看详细", \{ exact: true \}\)/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('locates and heals domDelta with appearedSelector + appearedText using DOM structural proximity', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-heal-dom-selector-'));
    try {
      const ir = makeDomDeltaIr({
        appearedSelector: '#app > div.panel > div.result-tip',
        appearedText: '已生成方案',
      });
      const { irPath, specPath, specContent } = writePair(dir, ir);
      const failureLine = specContent.split(/\r?\n/).findIndex((l) => l.includes('page.locator(')) + 1;

      const located = locateHealTarget(specContent, ir, { line: failureLine, message: 'Timeout' });
      assert.equal(located.kind, 'domDelta');
      assert.equal(located.selector, '#app > div.panel > div.result-tip');
      assert.equal(located.name, '已生成方案');

      let run = 0;
      const result = await heal({
        projectRoot: dir,
        specPath,
        runSpec: async () => {
          run += 1;
          return run === 1
            ? { exitCode: 1, report: timeoutReport(failureLine) }
            : { exitCode: 0, report: {} };
        },
        replay: async () => ({
          observed: [
            { tag: 'p', role: null, ownText: '已生成方案', alt: null, css: '#app > footer > p.note', visible: true },
            { tag: 'div', role: null, ownText: '已生成方法', alt: null, css: '#app > div.panel > div.result-tip.updated', visible: true },
            { tag: 'div', role: null, ownText: '隐藏', alt: null, css: '#app > div.panel > div.hidden', visible: false },
          ],
        }),
      });

      assert.equal(result.exitCode, 0, result.reason);
      assert.equal(result.observation, 'dom');
      assert.equal(result.newSelector, '#app > div.panel > div.result-tip.updated');
      const updated = JSON.parse(fs.readFileSync(irPath, 'utf8'));
      assert.deepEqual(updated.stages[0].invariants.domDelta, {
        appearedSelector: '#app > div.panel > div.result-tip.updated',
        appearedText: '已生成方法',
      });
      assert.match(
        fs.readFileSync(specPath, 'utf8'),
        /page\.locator\("#app > div\.panel > div\.result-tip\.updated"\)\.filter\(\{ hasText: "已生成方法" \}\)/,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('replays stage actions before capturing frame for kind=domDelta', async () => {
    const ir = makeDomDeltaIr({ appearedSelector: '#result', appearedText: '完成' }, '提交', 'button');
    const calls: string[] = [];
    const page: ReplayPage = {
      url: () => 'http://host/intro',
      async goto(url) { calls.push(`goto:${url}`); },
      async click(role, name) { calls.push(`click:${role}:${name}`); },
      async fill() {},
      async check() {},
      async selectOption() {},
      async waitForURL() { calls.push('waitForURL'); },
      async waitForVisible() {},
      async ariaSnapshot() {
        calls.push('ariaSnapshot');
        return '- text: 完成';
      },
      async observe(): Promise<ObservedElement[]> {
        calls.push('observe');
        return [];
      },
      async installHitProbe() {},
      async readHit() { return null; },
    };

    await replayUntil(ir, { stageIndex: 0, actionIndex: 0, kind: 'domDelta' }, page);
    assert.deepEqual(calls, ['goto:/intro', 'click:button:提交', 'ariaSnapshot']);
  });

  it('falls back safely to ariaSnapshot when DOM direct observation returns empty', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-heal-aria-fallback-'));
    try {
      const ir = makeDomDeltaIr({ appearedRole: 'dialog', appearedName: '完成提示' }, '提交订单', 'button');
      const { irPath, specPath, specContent } = writePair(dir, ir);
      const failureLine = specContent.split(/\r?\n/).findIndex((l) => l.includes('getByRole("dialog"')) + 1;

      let run = 0;
      const result = await heal({
        projectRoot: dir,
        specPath,
        runSpec: async () => {
          run += 1;
          return run === 1
            ? { exitCode: 1, report: timeoutReport(failureLine) }
            : { exitCode: 0, report: {} };
        },
        replay: async () => ({
          observed: [],
          ariaSnapshot: '- dialog "完成提醒"',
        }),
      });

      assert.equal(result.exitCode, 0, result.reason);
      assert.equal(result.observation, 'aria');
      const updated = JSON.parse(fs.readFileSync(irPath, 'utf8'));
      assert.deepEqual(updated.stages[0].invariants.domDelta, {
        appearedRole: 'dialog',
        appearedName: '完成提醒',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks negation flips and requires human confirmation without mutating IR or spec', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-heal-negation-'));
    try {
      const ir = makeDomDeltaIr({ appearedRole: 'dialog', appearedName: '已开启' }, '确认购买基金', 'button');
      const { irPath, specPath, irContent, specContent } = writePair(dir, ir);
      const failureLine = specContent.split(/\r?\n/).findIndex((l) => l.includes('getByRole("button"')) + 1;

      const result = await heal({
        projectRoot: dir,
        specPath,
        runSpec: async () => ({ exitCode: 1, report: timeoutReport(failureLine) }),
        replay: async () => ({
          expectedSelector: '#app > button.buy',
          observed: [
            { tag: 'button', role: 'button', ownText: '取消购买基金', alt: null, css: '#app > button.buy', visible: true },
          ],
        }),
      });

      assert.equal(result.exitCode, 2);
      assert.equal(result.needsConfirmation, true);
      assert.match(result.reason ?? '', /护栏|人工确认/);
      assert.equal(fs.readFileSync(irPath, 'utf8'), irContent);
      assert.equal(fs.readFileSync(specPath, 'utf8'), specContent);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redacts secrets in healer failure reasons', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-heal-redact-'));
    try {
      const ir = makeDomDeltaIr({ appearedRole: 'dialog', appearedName: '完成' }, '详情', 'button');
      const { specPath, specContent } = writePair(dir, ir);
      const failureLine = specContent.split(/\r?\n/).findIndex((l) => l.includes('getByRole("button"')) + 1;

      const result = await heal({
        projectRoot: dir,
        specPath,
        runSpec: async () => ({ exitCode: 1, report: timeoutReport(failureLine) }),
        replay: async () => {
          throw new Error('upstream failed with Bearer sk-secret-token-9999');
        },
      });

      assert.equal(result.exitCode, 2);
      assert.doesNotMatch(result.reason ?? '', /sk-secret-token-9999/);
      assert.match(result.reason ?? '', /\[REDACTED\]/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

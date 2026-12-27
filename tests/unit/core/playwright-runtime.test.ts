import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolvePlaywrightRuntime } from '../../../src/idt/core/playwright-runtime.js';

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function writeModule(filePath: string, source: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, source, 'utf8');
}

describe('Playwright runtime resolution', () => {
  it('prefers the Playwright peer resolved by @midscene/web when present in the host', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-pw-runtime-'));
    try {
      writeJson(path.join(root, 'package.json'), { name: 'host-with-midscene' });
      writeJson(path.join(root, 'node_modules', 'playwright', 'package.json'), {
        name: 'playwright',
        main: 'index.js',
      });
      writeModule(
        path.join(root, 'node_modules', 'playwright', 'index.js'),
        'exports.chromium = { source: "host-playwright" };\n',
      );

      const midsceneDir = path.join(root, 'node_modules', '@midscene', 'web');
      writeJson(path.join(midsceneDir, 'package.json'), {
        name: '@midscene/web',
        exports: { './playwright': './playwright.js' },
      });
      writeModule(path.join(midsceneDir, 'playwright.js'), 'exports.PlaywrightAgent = function () {};\n');
      writeJson(path.join(midsceneDir, 'node_modules', 'playwright', 'package.json'), {
        name: 'playwright',
        main: 'index.js',
      });
      writeModule(
        path.join(midsceneDir, 'node_modules', 'playwright', 'index.js'),
        'exports.chromium = { source: "midscene-peer" };\n',
      );

      const runtime = resolvePlaywrightRuntime(root) as unknown as { chromium: { source: string } };
      assert.equal(runtime.chromium.source, 'midscene-peer');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('falls back to @playwright/test peer when @midscene/web and direct playwright are absent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-pw-fallback-'));
    try {
      const pwTestEntry = path.join(root, 'node_modules', '@playwright', 'test', 'index.js');
      const fakeRequireFrom = ((from: string) => {
        if (from === path.join(root, 'package.json')) {
          const fn = ((id: string) => {
            throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' });
          }) as unknown as NodeRequire;
          fn.resolve = ((id: string) => {
            if (id === '@playwright/test') return pwTestEntry;
            throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' });
          }) as unknown as NodeRequire['resolve'];
          return fn;
        }
        return ((id: string) => {
          if (id === 'playwright') return { chromium: { source: 'playwright-test-peer' } };
          throw new Error(`Unexpected module ${id}`);
        }) as unknown as NodeRequire;
      }) as typeof import('node:module').createRequire;

      const runtime = resolvePlaywrightRuntime(root, fakeRequireFrom) as unknown as {
        chromium: { source: string };
      };
      assert.equal(runtime.chromium.source, 'playwright-test-peer');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('throws an actionable optional-dependency error when no Playwright runtime is installed', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idt-pw-missing-'));
    try {
      const missingRequireFrom = (() => {
        const fn = ((id: string) => {
          throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' });
        }) as unknown as NodeRequire;
        fn.resolve = ((id: string) => {
          throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' });
        }) as unknown as NodeRequire['resolve'];
        return fn;
      }) as unknown as typeof import('node:module').createRequire;

      assert.throws(
        () => resolvePlaywrightRuntime(root, missingRequireFrom),
        /Optional Playwright runtime is not installed/,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createImportResolver,
  parsePnpmWorkspacePatterns,
} from '../../../src/idt/extract/module-resolver.js';
import {
  collectComponentElements,
  collectComponentTransitions,
  discoverNavHelpersFromSource,
  resolveImportSpecifier,
} from '../../../src/idt/extract/component-nav.js';
import { extractProjectTopology } from '../../../src/idt/extract/topology.js';

function temp(prefix = 'idt-monorepo-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function write(root: string, rel: string, content: string): string {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

describe('monorepo workspace & tsconfig alias resolution', () => {
  it('parses pnpm-workspace.yaml packages and respects exclusions', () => {
    const yaml = `
packages:
  - 'packages/**' # include all
  - "!packages/gx-*"
allowBuilds:
  protobufjs: true
`;
    assert.deepEqual(parsePnpmWorkspacePatterns(yaml), ['packages/**', '!packages/gx-*']);
  });

  it('resolves @tob/* pnpm workspace packages while keeping third-party packages null', () => {
    const wsRoot = temp();
    try {
      write(wsRoot, 'pnpm-workspace.yaml', "packages:\n  - 'packages/**'\n  - '!packages/gx-*'\n");
      write(wsRoot, 'packages/base-ai-time/package.json', JSON.stringify({ name: '@tob/base-ai-time' }));
      const incomeComp = write(
        wsRoot,
        'packages/base-ai-time/components/IncomeTrend/index.vue',
        '<template><div @click="go">查看收益明细</div></template>',
      );
      write(wsRoot, 'packages/base/package.json', JSON.stringify({ name: '@tob/base' }));
      const signalComp = write(
        wsRoot,
        'packages/base/components/aitime/signal-stock/index.vue',
        '<template><button>订阅信号</button></template>',
      );
      write(wsRoot, 'packages/gx-ignored/package.json', JSON.stringify({ name: '@tob/gx-ignored' }));
      write(wsRoot, 'packages/gx-ignored/index.js', 'export default 1');

      const appRoot = path.join(wsRoot, 'packages', 'yk-ai-time');
      write(wsRoot, 'packages/yk-ai-time/package.json', JSON.stringify({ name: 'yk-ai-time' }));
      const page = write(wsRoot, 'packages/yk-ai-time/src/views/home/index.vue', '<template />');

      assert.equal(
        resolveImportSpecifier('@tob/base-ai-time/components/IncomeTrend', page, appRoot),
        incomeComp,
      );
      assert.equal(
        resolveImportSpecifier('@tob/base/components/aitime/signal-stock', page, appRoot),
        signalComp,
      );
      assert.equal(
        resolveImportSpecifier('@tob/gx-ignored', page, appRoot),
        null,
        'excluded workspace package must not resolve',
      );
      assert.equal(
        resolveImportSpecifier('vue', page, appRoot),
        null,
        'third-party package must stay null',
      );
      assert.equal(
        resolveImportSpecifier('vant', page, appRoot),
        null,
        'third-party UI lib must stay null',
      );
    } finally {
      fs.rmSync(wsRoot, { recursive: true, force: true });
    }
  });

  it('resolves tsconfig.json compilerOptions.paths including extends and explicit aliases', () => {
    const wsRoot = temp();
    try {
      write(
        wsRoot,
        'tsconfig.base.json',
        JSON.stringify({
          compilerOptions: {
            baseUrl: '.',
            paths: {
              '@tob/*': ['packages/*'],
            },
          },
        }),
      );
      const appRoot = path.join(wsRoot, 'packages', 'app');
      write(
        wsRoot,
        'packages/app/tsconfig.json',
        JSON.stringify({
          extends: '../../tsconfig.base.json',
          compilerOptions: {
            baseUrl: '.',
            paths: {
              '@local/*': ['src/shared/*'],
            },
          },
        }),
      );
      const sharedCard = write(wsRoot, 'packages/shared-ui/Card.vue', '<template />');
      const localBtn = write(wsRoot, 'packages/app/src/shared/Btn.vue', '<template />');
      const overrideBtn = write(wsRoot, 'packages/override/Btn.vue', '<template />');
      const page = write(wsRoot, 'packages/app/src/views/index.vue', '<template />');

      const resolver = createImportResolver(appRoot);
      assert.equal(resolver.resolve('@tob/shared-ui/Card', page), sharedCard);
      assert.equal(resolver.resolve('@local/Btn', page), localBtn);

      const overridden = createImportResolver(appRoot, {
        aliases: { '@local/*': '../override/*' },
      });
      assert.equal(overridden.resolve('@local/Btn', page), overrideBtn);
    } finally {
      fs.rmSync(wsRoot, { recursive: true, force: true });
    }
  });

  it('extracts cross-package elements, named routes, and mixin/local nav helpers with zero host writes when outputDir is set', () => {
    const wsRoot = temp();
    const outDir = temp('idt-ext-out-');
    try {
      write(wsRoot, 'pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n");
      write(wsRoot, 'packages/base-ai-time/package.json', JSON.stringify({ name: '@tob/base-ai-time' }));
      write(
        wsRoot,
        'packages/base-ai-time/mixins/index.js',
        `export default {
          methods: {
            aiJumpPage(name, ext = {}) {
              this.$router.push({ name, ...ext });
            }
          }
        };`,
      );
      write(
        wsRoot,
        'packages/base-ai-time/components/IncomeTrend/index.vue',
        `<template>
          <div @click="aiJumpPage('income')">查看收益明细</div>
        </template>
        <script>export default { name: 'IncomeTrend' };</script>`,
      );
      write(
        wsRoot,
        'packages/base-ai-time/components/SearchList/index.vue',
        `<template>
          <div @click="handleClick(item)">个股结果</div>
        </template>
        <script>
        export default {
          methods: {
            handleClick(item) {
              this.aiJumpPage('details', { params: { code: item.code } });
            },
            unknownJump() {
              this.aiJumpPage('nonexistent');
              this.$router.push({ name: dynamicVar });
            }
          }
        };
        </script>`,
      );

      const appRoot = path.join(wsRoot, 'packages', 'yk-ai-time');
      write(wsRoot, 'packages/yk-ai-time/package.json', JSON.stringify({ name: 'yk-ai-time' }));
      write(
        wsRoot,
        'packages/yk-ai-time/src/main.js',
        `import Vue from 'vue';
        import mixins from '@tob/base-ai-time/mixins';
        Vue.mixin(mixins);`,
      );
      write(
        wsRoot,
        'packages/yk-ai-time/src/router/routes.js',
        `import Home from '@/views/home/index.vue';
        export default [
          { path: '/', name: 'home', component: Home },
          { path: '/income', name: 'income', component: () => import('@/views/income/index.vue') },
          { path: '/details/:code', name: 'details', component: () => import('@/views/details/index.vue') },
          { path: '/site', name: 'site', component: () => import('@/views/site/index.vue') },
        ];`,
      );
      write(
        wsRoot,
        'packages/yk-ai-time/src/router/index.js',
        `import VueRouter from 'vue-router';
        import routes from './routes';
        export default new VueRouter({ routes });`,
      );
      const homePage = write(
        wsRoot,
        'packages/yk-ai-time/src/views/home/index.vue',
        `<template>
          <div>
            <div @click="openPage('site')">设置</div>
            <IncomeTrend />
            <SearchList />
          </div>
        </template>
        <script>
        import IncomeTrend from '@tob/base-ai-time/components/IncomeTrend';
        import SearchList from '@tob/base-ai-time/components/SearchList';
        export default {
          components: { IncomeTrend, SearchList },
          methods: {
            openPage(name) {
              this.$router.push({ name });
            }
          }
        };
        </script>`,
      );
      write(wsRoot, 'packages/yk-ai-time/src/views/income/index.vue', '<template><div>收益页</div></template>');
      write(wsRoot, 'packages/yk-ai-time/src/views/details/index.vue', '<template><div>详情页</div></template>');
      write(wsRoot, 'packages/yk-ai-time/src/views/site/index.vue', '<template><div>设置页</div></template>');

      // 直接验证跨包组件元素与跳转收集
      const compElements = collectComponentElements(appRoot, homePage, new Set(), 1);
      assert.ok(compElements.some((el) => el.name === '查看收益明细'));
      const compTransitions = collectComponentTransitions(appRoot, homePage, new Set(), 1, {
        routePathByName: new Map([
          ['income', '/income'],
          ['details', '/details/:code'],
        ]),
        navHelpers: new Map([['aiJumpPage', 'name']]),
      });
      assert.deepEqual(
        compTransitions.map((t) => t.targetRoute).sort(),
        ['/details/:code', '/income'],
      );

      // 端到端拓扑提取（带 outputDir 零侵入）
      const topo = extractProjectTopology(appRoot, {
        config: {
          pageGlobs: ['src/views/**/*.vue'],
          routerGlobs: ['src/router/**/*.js'],
          localeFiles: [],
        },
        outputDir: outDir,
      });

      assert.equal(fs.existsSync(path.join(appRoot, '.idt')), false, 'host projectRoot must remain untouched');
      assert.equal(fs.existsSync(path.join(outDir, 'topology.json')), true);
      assert.equal(fs.existsSync(path.join(outDir, 'semantic-index.json')), true);

      const homeRoute = topo.routes['/'];
      assert.ok(homeRoute);
      assert.deepEqual(
        homeRoute.transitions.map((t) => t.targetRoute).sort(),
        ['/details/:code', '/income', '/site'],
      );
      assert.ok(homeRoute.elements.some((el) => el.name === '查看收益明细'));
      assert.ok(homeRoute.elements.some((el) => el.name === '设置'));
    } finally {
      fs.rmSync(wsRoot, { recursive: true, force: true });
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('handles 50KB adversarial input without catastrophic backtracking', () => {
    const bigScript = 'foo(bar) { ' + 'a'.repeat(50_000) + ' }';
    const t0 = Date.now();
    const helpers = discoverNavHelpersFromSource(bigScript);
    const elapsed = Date.now() - t0;
    assert.equal(helpers.size, 0);
    assert.ok(elapsed < 500, `discoverNavHelpersFromSource took ${elapsed}ms`);

    const bigYaml = 'packages:\n' + "  - 'packages/*'\n".repeat(3000);
    const t1 = Date.now();
    const patterns = parsePnpmWorkspacePatterns(bigYaml);
    const elapsedYaml = Date.now() - t1;
    assert.equal(patterns.length, 3000);
    assert.ok(elapsedYaml < 500, `parsePnpmWorkspacePatterns took ${elapsedYaml}ms`);
  });
});

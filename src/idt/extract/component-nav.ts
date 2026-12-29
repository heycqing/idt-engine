import fs from 'node:fs';
import path from 'node:path';
import type { PageElement, RouteTransition } from '../schemas/topology.schema.js';
import { extractVueSfc, scanVueTemplate } from './vue-sfc.js';
import {
  createImportResolver,
  type ImportResolver,
  type ImportResolverOptions,
} from './module-resolver.js';

/**
 * 页面的跳转大多写在子组件里，不在页面文件本身。财达实测：能提取出字面量
 * 目标的 94 处调用里只有 39% 落在页面文件内，其余在子组件、service 和 utils。
 * 只扫页面文件的话 110 条路由里仅 23 条有出边。
 *
 * 这里顺着页面的 import 往下走一层，把子组件里的跳转归属到页面。
 * 深度 1 实测把有出边的页面从 23 提到 75、边从 33 提到 255，单页最多 9 条；
 * 深度 3 会被 utils、service 这类公共模块污染到 920 条，图近乎全连通。
 */

export type NavHelperKind = 'path' | 'name';

export interface ComponentNavOptions {
  resolver?: ImportResolver;
  resolverOptions?: ImportResolverOptions;
  routePathByName?: ReadonlyMap<string, string>;
  navHelpers?: ReadonlyMap<string, NavHelperKind>;
}

function isImportResolver(value: unknown): value is ImportResolver {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof (value as ImportResolver).resolve === 'function',
  );
}

/**
 * 解析相对路径、`@/`、显式 aliases、tsconfig/jsconfig paths 以及 monorepo workspace 包别名（如 `@tob/*`）。
 * 未命中的第三方包（如 `vue`、`vant`、`lodash`）一律返回 null。
 */
export function resolveImportSpecifier(
  spec: string,
  fromFile: string,
  projectRoot: string,
  resolverOrOptions?: ImportResolver | ImportResolverOptions,
): string | null {
  const resolver = isImportResolver(resolverOrOptions)
    ? resolverOrOptions
    : createImportResolver(projectRoot, resolverOrOptions);
  return resolver.resolve(spec, fromFile);
}

const IMPORT_RE =
  /(?:import\s+[^'"]*?from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;

const DEFAULT_IMPORT_RE = /import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]/g;

const NAV_RE = /(?:\$router|router)\s*\.\s*(push|replace)\s*\(/g;

/** 从 `(` 之后抓到配平的第一个实参。 */
function firstArgument(text: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  const out: string[] = [];
  for (let i = start; i < text.length && out.length < 2000; i += 1) {
    const ch = text[i];
    if (quote) {
      out.push(ch);
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out.push(ch);
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) break;
      depth -= 1;
    } else if (ch === ',' && depth === 0) break;
    out.push(ch);
  }
  return out.join('').trim();
}

/** 只认字面量目标（字符串、`{ path: '...' }`、或已注册具名路由 `{ name: '...' }`）。变量、模板字符串、`go(-1)` 一律放弃，不猜。 */
function literalTarget(
  arg: string,
  routePathByName?: ReadonlyMap<string, string>,
): string | null {
  const flat = arg.replace(/\s+/g, ' ');
  const bare = /^['"]([^'"]+)['"]/.exec(flat);
  if (bare) return bare[1];
  const asPath = /\bpath\s*:\s*['"]([^'"]+)['"]/.exec(flat);
  if (asPath) return asPath[1];
  if (routePathByName && routePathByName.size > 0) {
    const asName = /\bname\s*:\s*['"]([^'"]+)['"]/.exec(flat);
    if (asName) {
      return routePathByName.get(asName[1]) ?? null;
    }
  }
  return null;
}

/** 往前找最近的函数名，用来在模板的 click 映射里查触发文本。 */
function enclosingFunctionName(text: string, callIndex: number): string | null {
  const before = text.slice(0, callIndex);
  const patterns = [
    /(\w+)\s*\([^)]*\)\s*\{[^{}]*$/, // 对象方法 foo() {
    /(\w+)\s*[:=]\s*(?:async\s*)?(?:function)?\s*\([^)]*\)\s*(?:=>)?\s*\{[^{}]*$/,
    /function\s+(\w+)\s*\([^)]*\)\s*\{[^{}]*$/,
  ];
  for (const re of patterns) {
    const m = re.exec(before);
    if (m) return m[1];
  }
  return null;
}

function readSource(file: string): { script: string; template: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { script: '', template: '' };
  }
  if (file.endsWith('.vue')) {
    const sfc = extractVueSfc(raw);
    return { script: sfc.script, template: sfc.template };
  }
  return { script: raw, template: '' };
}

/** 从 `{` 处提取配平的代码块（线性扫描，上限 4000 字符防止病态输入）。 */
function readBraceBlock(text: string, openBraceIndex: number): string | null {
  if (text[openBraceIndex] !== '{') return null;
  let depth = 0;
  let quote: string | null = null;
  const endLimit = Math.min(text.length, openBraceIndex + 4000);
  for (let i = openBraceIndex; i < endLimit; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(openBraceIndex + 1, i);
    }
  }
  return null;
}

const HELPER_DEF_RE =
  /(?<![A-Za-z0-9_$])(?:function\s+([A-Za-z_$][\w$]{0,80})|([A-Za-z_$][\w$]{0,80}))[ \t]*\(\s*([A-Za-z_$][\w$]{0,80})[^)]{0,200}\)[ \t]*\{/g;

const RESERVED_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'function',
]);

function classifyForwardedParam(arg: string, param: string): NavHelperKind | null {
  const flat = arg.replace(/\s+/g, ' ').trim();
  if (flat === param) return 'path';
  const escaped = param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\bpath\\s*:\\s*${escaped}\\b`).test(flat)) return 'path';
  if (new RegExp(`\\bname\\s*:\\s*${escaped}\\b`).test(flat)) return 'name';
  if (param === 'name' && /\{\s*name(?:\s*,|\s*\})/.test(flat)) return 'name';
  if (param === 'path' && /\{\s*path(?:\s*,|\s*\})/.test(flat)) return 'path';
  return null;
}

/**
 * 识别把第一个参数直接转发给 `$router.push` / `$router.replace` 的薄封装导航函数，
 * 例如 `openPage(name) { this.$router.push({ name }) }` 或 mixin 里的 `aiJumpPage(name, ext) { this.$router.push({ name, ...ext }) }`。
 */
export function discoverNavHelpersFromSource(script: string): Map<string, NavHelperKind> {
  const helpers = new Map<string, NavHelperKind>();
  HELPER_DEF_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HELPER_DEF_RE.exec(script)) !== null) {
    const fnName = match[1] ?? match[2];
    const param = match[3];
    if (!fnName || !param || RESERVED_KEYWORDS.has(fnName)) continue;
    const braceIdx = match.index + match[0].length - 1;
    const body = readBraceBlock(script, braceIdx);
    if (!body) continue;

    NAV_RE.lastIndex = 0;
    let nav: RegExpExecArray | null;
    while ((nav = NAV_RE.exec(body)) !== null) {
      const arg = firstArgument(body, nav.index + nav[0].length);
      const kind = classifyForwardedParam(arg, param);
      if (kind) {
        helpers.set(fnName, kind);
        break;
      }
    }
  }
  return helpers;
}

/**
 * 扫描入口文件（如 `src/main.js`）里通过 `Vue.mixin(...)` / `app.mixin(...)` 注册的全局 mixin，
 * 自动发现项目级导航辅助函数，不硬编码任何业务方法名。
 */
export function discoverProjectNavHelpers(
  projectRoot: string,
  resolver?: ImportResolver,
): Map<string, NavHelperKind> {
  const helpers = new Map<string, NavHelperKind>();
  const activeResolver = resolver ?? createImportResolver(projectRoot);
  const entryCandidates = ['src/main.js', 'src/main.ts', 'src/index.js', 'src/index.ts'];

  for (const rel of entryCandidates) {
    const entryFile = path.resolve(projectRoot, ...rel.split('/'));
    if (!fs.existsSync(entryFile) || !fs.statSync(entryFile).isFile()) continue;
    const { script } = readSource(entryFile);
    if (!script) continue;

    const importedPaths = new Map<string, string>();
    DEFAULT_IMPORT_RE.lastIndex = 0;
    let imp: RegExpExecArray | null;
    while ((imp = DEFAULT_IMPORT_RE.exec(script)) !== null) {
      importedPaths.set(imp[1], imp[2]);
    }

    const mixinRe = /\.\s*mixin\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g;
    let mx: RegExpExecArray | null;
    while ((mx = mixinRe.exec(script)) !== null) {
      const spec = importedPaths.get(mx[1]);
      if (!spec) continue;
      const resolved = activeResolver.resolve(spec, entryFile);
      if (!resolved) continue;
      const mixinSrc = readSource(resolved).script;
      for (const [k, v] of discoverNavHelpersFromSource(mixinSrc)) {
        helpers.set(k, v);
      }
    }
  }

  return helpers;
}

function resolveHelperLiteralTarget(
  literal: string,
  kind: NavHelperKind,
  routePathByName?: ReadonlyMap<string, string>,
): string | null {
  if (kind === 'path') {
    return literal.startsWith('/') ? literal : null;
  }
  if (routePathByName && routePathByName.has(literal)) {
    return routePathByName.get(literal)!;
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 从单个文件（页面或子组件）的 script + template 中提取字面量跳转（含具名路由与薄封装导航函数）。 */
export function collectFileTransitions(
  script: string,
  template: string,
  options: {
    routePathByName?: ReadonlyMap<string, string>;
    navHelpers?: ReadonlyMap<string, NavHelperKind>;
  } = {},
): RouteTransition[] {
  const byTarget = new Map<string, RouteTransition>();
  const scan = template ? scanVueTemplate(template) : null;
  const clicks = scan?.clicks ?? new Map<string, string | undefined>();
  const localHelpers = discoverNavHelpersFromSource(script);
  const helpers = new Map<string, NavHelperKind>();
  if (options.navHelpers) {
    for (const [k, v] of options.navHelpers) helpers.set(k, v);
  }
  for (const [k, v] of localHelpers) helpers.set(k, v);

  // 1. 直接的 $router.push / $router.replace（含字符串、{ path }、{ name }）
  NAV_RE.lastIndex = 0;
  let nav: RegExpExecArray | null;
  while ((nav = NAV_RE.exec(script)) !== null) {
    const target = literalTarget(
      firstArgument(script, nav.index + nav[0].length),
      options.routePathByName,
    );
    if (!target || byTarget.has(target)) continue;
    const fnName = enclosingFunctionName(script, nav.index);
    byTarget.set(target, {
      targetRoute: target,
      triggerType: 'CLICK',
      triggerElementText: (fnName && clicks.get(fnName)) || undefined,
      codeSlice: script.slice(
        Math.max(0, nav.index - 200),
        Math.min(script.length, nav.index + 200),
      ),
    });
  }

  // 2. 模板里直接以字面量调用薄封装导航函数（如 @click="openPage('site')" / @click="aiJumpPage('income')"）
  if (scan && helpers.size > 0) {
    for (const call of scan.clickCalls) {
      const kind = helpers.get(call.handler);
      if (!kind) continue;
      const target = resolveHelperLiteralTarget(call.firstArg, kind, options.routePathByName);
      if (!target || byTarget.has(target)) continue;
      byTarget.set(target, {
        targetRoute: target,
        triggerType: 'CLICK',
        triggerElementText: call.text,
        codeSlice: `@click="${call.handler}('${call.firstArg}')"`,
      });
    }
  }

  // 3. script 里以字面量调用薄封装导航函数（如 this.aiJumpPage('details', { params })）
  if (helpers.size > 0 && script) {
    for (const [helperName, kind] of helpers.entries()) {
      const callRe = new RegExp(
        `(?:this\\.|\\b)${escapeRegExp(helperName)}\\s*\\(\\s*(['"])([^'"\\\\]+)\\1`,
        'g',
      );
      let call: RegExpExecArray | null;
      while ((call = callRe.exec(script)) !== null) {
        const target = resolveHelperLiteralTarget(call[2], kind, options.routePathByName);
        if (!target || byTarget.has(target)) continue;
        const fnName = enclosingFunctionName(script, call.index);
        byTarget.set(target, {
          targetRoute: target,
          triggerType: 'CLICK',
          triggerElementText: (fnName && clicks.get(fnName)) || undefined,
          codeSlice: script.slice(
            Math.max(0, call.index - 200),
            Math.min(script.length, call.index + 200),
          ),
        });
      }
    }
  }

  return [...byTarget.values()];
}

/**
 * 收集 pageFile 的 import 子树（最多 maxDepth 层）里的跳转。
 * pageFiles 里的文件一律跳过——另一个页面的跳转不该算到本页头上。
 */
function walkImports(
  projectRoot: string,
  pageFile: string,
  pageFiles: ReadonlySet<string>,
  maxDepth: number,
  visit: (file: string) => void,
  resolver?: ImportResolver,
): void {
  const activeResolver = resolver ?? createImportResolver(projectRoot);
  const seen = new Set<string>([path.resolve(pageFile)]);
  let frontier: string[] = [path.resolve(pageFile)];

  for (let depth = 0; depth < maxDepth; depth += 1) {
    const next: string[] = [];
    for (const current of frontier) {
      const { script } = readSource(current);
      IMPORT_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = IMPORT_RE.exec(script)) !== null) {
        const resolved = activeResolver.resolve(m[1], current);
        if (!resolved) continue;
        const abs = path.resolve(resolved);
        if (seen.has(abs) || pageFiles.has(abs)) continue;
        seen.add(abs);
        next.push(abs);
        visit(abs);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
}

export function collectComponentTransitions(
  projectRoot: string,
  pageFile: string,
  pageFiles: ReadonlySet<string>,
  maxDepth = 1,
  options: ComponentNavOptions = {},
): RouteTransition[] {
  const resolver = options.resolver ?? createImportResolver(projectRoot, options.resolverOptions);
  const byTarget = new Map<string, RouteTransition>();

  walkImports(
    projectRoot,
    pageFile,
    pageFiles,
    maxDepth,
    (abs) => {
      const { script, template } = readSource(abs);
      for (const transition of collectFileTransitions(script, template, {
        routePathByName: options.routePathByName,
        navHelpers: options.navHelpers,
      })) {
        if (byTarget.has(transition.targetRoute)) continue;
        byTarget.set(transition.targetRoute, transition);
      }
    },
    resolver,
  );

  return [...byTarget.values()];
}

/**
 * 元素清单同样要跟着 import 走。边有了但入口元素在子组件里的话，模型会
 * 正确地拒绝编造，跨页流程照样编不出来——实测财达 /credit/home 的
 * 「账户管理」入口就是这种情况。
 */
export function collectComponentElements(
  projectRoot: string,
  pageFile: string,
  pageFiles: ReadonlySet<string>,
  maxDepth = 1,
  deferredContainers?: string[],
  options: ComponentNavOptions = {},
): PageElement[] {
  const resolver = options.resolver ?? createImportResolver(projectRoot, options.resolverOptions);
  const out: PageElement[] = [];
  const indexes = new Map<string, number>();

  walkImports(
    projectRoot,
    pageFile,
    pageFiles,
    maxDepth,
    (abs) => {
      const { template } = readSource(abs);
      if (!template) return;
      for (const element of scanVueTemplate(template, { deferredContainers }).elements) {
        const key =
          element.name !== undefined
            ? `${element.role}|${element.name}`
            : `${element.role}| ${element.tag ?? ''}`;
        const existingIndex = indexes.get(key);
        if (existingIndex !== undefined) {
          const existing = out[existingIndex];
          if (
            (existing.deferred || existing.dataScoped)
            && !element.deferred
            && !element.dataScoped
          ) {
            out[existingIndex] = element;
          }
          continue;
        }
        indexes.set(key, out.length);
        out.push(element);
      }
    },
    resolver,
  );

  return out;
}

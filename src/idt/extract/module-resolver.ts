import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const MODULE_EXTS = ['.vue', '.ts', '.js', '.tsx', '.jsx'] as const;

const SKIP_WORKSPACE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.idt',
  '.idt-virtual',
  'coverage',
]);

export interface ImportResolverOptions {
  /**
   * 显式路径别名，支持精确匹配、前缀匹配与通配符 `*`。
   * 示例：`{ '@tob/*': '../packages/*', '@shared': '../shared' }`
   */
  aliases?: Record<string, string>;
  /** 显式指定 monorepo 根目录（不传则自动向上探测 pnpm-workspace.yaml / package.json#workspaces）。 */
  workspaceRoot?: string;
}

export interface ImportResolver {
  readonly projectRoot: string;
  readonly workspaceRoot: string | null;
  readonly workspacePackages: ReadonlyMap<string, string>;
  resolve(spec: string, fromFile: string): string | null;
}

interface AliasRule {
  pattern: string;
  targets: string[];
  baseDir: string;
}

function isFile(candidate: string): boolean {
  try {
    return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isDir(candidate: string): boolean {
  try {
    return fs.existsSync(candidate) && fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/** 按文件本体、常见源码后缀、目录 index 依次尝试解析出真实文件。 */
export function resolveFileCandidate(base: string): string | null {
  if (isFile(base)) return base;
  for (const ext of MODULE_EXTS) {
    const withExt = base + ext;
    if (isFile(withExt)) return withExt;
  }
  for (const ext of MODULE_EXTS) {
    const indexFile = path.join(base, `index${ext}`);
    if (isFile(indexFile)) return indexFile;
  }
  return null;
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  if (!isFile(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 向上查找最近的 src 目录（不越过 stopRoot）。 */
function findNearestSrc(stopRoot: string, fromFile: string): string {
  const bound = path.resolve(stopRoot);
  let current = path.dirname(path.resolve(fromFile));
  while (isPathInside(bound, current)) {
    const directSrc = path.join(current, 'src');
    if (isDir(directSrc)) return directSrc;
    if (path.basename(current).toLowerCase() === 'src') return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(bound, 'src');
}

function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 轻量解析 pnpm-workspace.yaml 的 packages 列表，不引入额外 YAML 依赖。 */
export function parsePnpmWorkspacePatterns(yamlText: string): string[] {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const patterns: string[] = [];
  let inPackages = false;

  for (const rawLine of lines) {
    const withoutComment = stripYamlComment(rawLine);
    const trimmed = withoutComment.trim();
    if (!trimmed) continue;

    if (!inPackages) {
      if (/^packages\s*:\s*$/.test(trimmed)) {
        inPackages = true;
      }
      continue;
    }

    // 碰到新的顶层键则退出 packages 区块
    if (!/^\s/.test(withoutComment) && !trimmed.startsWith('-')) {
      break;
    }
    const item = /^-\s*(.+)$/.exec(trimmed);
    if (!item) continue;
    const value = unquoteYamlScalar(item[1].trim());
    if (value) patterns.push(value);
  }

  return patterns;
}

function stripYamlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteYamlScalar(value: string): string {
  if (
    (value.startsWith("'") && value.endsWith("'"))
    || (value.startsWith('"') && value.endsWith('"'))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function readWorkspacePatternsAt(dir: string): string[] | null {
  const pnpmFile = path.join(dir, 'pnpm-workspace.yaml');
  if (isFile(pnpmFile)) {
    try {
      const patterns = parsePnpmWorkspacePatterns(fs.readFileSync(pnpmFile, 'utf8'));
      if (patterns.length > 0) return patterns;
    } catch {
      // ignore unreadable workspace file
    }
  }

  const pkg = readJsonFile(path.join(dir, 'package.json'));
  if (!pkg) return null;
  const ws = pkg.workspaces;
  if (Array.isArray(ws)) {
    const list = ws.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    if (list.length > 0) return list;
  } else if (ws && typeof ws === 'object' && Array.isArray((ws as Record<string, unknown>).packages)) {
    const list = ((ws as Record<string, unknown>).packages as unknown[])
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    if (list.length > 0) return list;
  }
  return null;
}

function findWorkspaceRoot(
  projectRoot: string,
  explicitRoot?: string,
): { root: string; patterns: string[] } | null {
  if (explicitRoot) {
    const abs = path.resolve(projectRoot, explicitRoot);
    if (!isDir(abs)) return null;
    const patterns = readWorkspacePatternsAt(abs) ?? ['packages/*', 'apps/*'];
    return { root: abs, patterns };
  }

  let current = path.resolve(projectRoot);
  for (let depth = 0; depth < 6; depth += 1) {
    const patterns = readWorkspacePatternsAt(current);
    if (patterns) return { root: current, patterns };
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** 简单的无回溯单段通配符匹配（仅支持 `*`）。 */
function matchSimpleSegment(pattern: string, segment: string): boolean {
  if (pattern === '*') return true;
  const parts = pattern.split('*');
  if (parts.length === 1) return pattern === segment;
  let pos = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (i === 0) {
      if (!segment.startsWith(part)) return false;
      pos = part.length;
    } else if (i === parts.length - 1) {
      if (!segment.endsWith(part)) return false;
      if (pos > segment.length - part.length) return false;
    } else {
      const idx = segment.indexOf(part, pos);
      if (idx === -1) return false;
      pos = idx + part.length;
    }
  }
  return true;
}

function matchesWorkspacePattern(pattern: string, relPosix: string): boolean {
  const cleanPattern = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const cleanRel = relPosix.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const patSegs = cleanPattern.split('/');
  const relSegs = cleanRel.split('/');

  let pi = 0;
  let ri = 0;
  while (pi < patSegs.length && ri < relSegs.length) {
    if (patSegs[pi] === '**') {
      if (pi === patSegs.length - 1) return true;
      const restPat = patSegs.slice(pi + 1).join('/');
      for (let k = ri; k <= relSegs.length; k += 1) {
        if (matchesWorkspacePattern(restPat, relSegs.slice(k).join('/'))) return true;
      }
      return false;
    }
    if (!matchSimpleSegment(patSegs[pi], relSegs[ri])) return false;
    pi += 1;
    ri += 1;
  }
  while (pi < patSegs.length && patSegs[pi] === '**') pi += 1;
  return pi === patSegs.length && ri === relSegs.length;
}

function staticPrefixOf(pattern: string): string {
  const clean = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const segs = clean.split('/');
  const prefix: string[] = [];
  for (const seg of segs) {
    if (seg.includes('*') || seg.includes('?')) break;
    prefix.push(seg);
  }
  return prefix.join('/');
}

function discoverWorkspacePackages(
  workspaceRoot: string,
  patterns: string[],
): Map<string, string> {
  const includes: string[] = [];
  const excludes: string[] = [];
  for (const raw of patterns) {
    const clean = raw.trim();
    if (!clean) continue;
    if (clean.startsWith('!')) {
      excludes.push(clean.slice(1));
    } else {
      includes.push(clean);
    }
  }

  const packages = new Map<string, string>();
  const visitedDirs = new Set<string>();

  function scanDir(dir: string, maxDepth: number): void {
    const abs = path.resolve(dir);
    if (visitedDirs.has(abs) || !isDir(abs)) return;
    visitedDirs.add(abs);

    const relPosix = path.relative(workspaceRoot, abs).replace(/\\/g, '/');
    if (relPosix && excludes.some((ex) => matchesWorkspacePattern(ex, relPosix))) {
      return;
    }

    const pkgJson = readJsonFile(path.join(abs, 'package.json'));
    if (
      pkgJson
      && typeof pkgJson.name === 'string'
      && pkgJson.name.trim().length > 0
      && relPosix
      && includes.some((inc) => matchesWorkspacePattern(inc, relPosix))
    ) {
      packages.set(pkgJson.name.trim(), abs);
      // 找到工作区包后不再下钻其源码子目录
      return;
    }

    if (maxDepth <= 0) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (SKIP_WORKSPACE_DIRS.has(entry.name)) continue;
      scanDir(path.join(abs, entry.name), maxDepth - 1);
    }
  }

  for (const inc of includes) {
    const prefix = staticPrefixOf(inc);
    const startDir = prefix ? path.resolve(workspaceRoot, ...prefix.split('/')) : workspaceRoot;
    const maxDepth = inc.includes('**') ? 3 : Math.max(1, inc.split('/').length - (prefix ? prefix.split('/').length : 0));
    scanDir(startDir, maxDepth);
  }

  return packages;
}

function loadTsConfigPathsFrom(configPath: string, depth = 0, seen = new Set<string>()): AliasRule[] {
  const abs = path.resolve(configPath);
  if (depth > 5 || seen.has(abs) || !isFile(abs)) return [];
  seen.add(abs);

  const read = ts.readConfigFile(abs, ts.sys.readFile);
  if (read.error || !read.config || typeof read.config !== 'object') return [];
  const cfg = read.config as {
    extends?: string;
    compilerOptions?: {
      baseUrl?: string;
      paths?: Record<string, unknown>;
    };
  };

  const configDir = path.dirname(abs);
  const rules: AliasRule[] = [];
  const compilerOptions = cfg.compilerOptions;
  if (compilerOptions?.paths && typeof compilerOptions.paths === 'object') {
    const baseDir = compilerOptions.baseUrl
      ? path.resolve(configDir, compilerOptions.baseUrl)
      : configDir;
    for (const [pattern, rawTargets] of Object.entries(compilerOptions.paths)) {
      if (!Array.isArray(rawTargets)) continue;
      const targets = rawTargets.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
      if (targets.length > 0) {
        rules.push({ pattern, targets, baseDir });
      }
    }
  }

  if (typeof cfg.extends === 'string' && cfg.extends.startsWith('.')) {
    let parentPath = path.resolve(configDir, cfg.extends);
    if (!isFile(parentPath) && !parentPath.endsWith('.json')) {
      parentPath = `${parentPath}.json`;
    }
    if (isFile(parentPath)) {
      rules.push(...loadTsConfigPathsFrom(parentPath, depth + 1, seen));
    }
  }

  return rules;
}

function discoverTsConfigAliasRules(projectRoot: string, workspaceRoot: string | null): AliasRule[] {
  const rules: AliasRule[] = [];
  const visited = new Set<string>();
  const stopAt = workspaceRoot ? path.resolve(workspaceRoot) : path.resolve(projectRoot);

  let current = path.resolve(projectRoot);
  for (let depth = 0; depth < 6; depth += 1) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const candidate = path.join(current, name);
      if (isFile(candidate) && !visited.has(candidate)) {
        visited.add(candidate);
        rules.push(...loadTsConfigPathsFrom(candidate));
      }
    }
    if (current === stopAt) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    if (workspaceRoot && !isPathInside(stopAt, parent)) break;
    current = parent;
  }

  return rules;
}

function matchAliasRule(spec: string, rule: AliasRule): string[] {
  const starIdx = rule.pattern.indexOf('*');
  if (starIdx !== -1) {
    const prefix = rule.pattern.slice(0, starIdx);
    const suffix = rule.pattern.slice(starIdx + 1);
    if (
      spec.startsWith(prefix)
      && spec.endsWith(suffix)
      && spec.length >= prefix.length + suffix.length
    ) {
      const wildcard = spec.slice(prefix.length, spec.length - suffix.length);
      return rule.targets.map((target) => {
        const replaced = target.includes('*') ? target.replace('*', wildcard) : path.join(target, wildcard);
        return path.resolve(rule.baseDir, replaced);
      });
    }
    return [];
  }

  if (spec === rule.pattern) {
    return rule.targets.map((target) => path.resolve(rule.baseDir, target));
  }
  const normalizedPrefix = rule.pattern.endsWith('/') ? rule.pattern : `${rule.pattern}/`;
  if (spec.startsWith(normalizedPrefix)) {
    const rest = spec.slice(normalizedPrefix.length);
    return rule.targets.map((target) => path.resolve(rule.baseDir, target, ...rest.split('/')));
  }
  return [];
}

function resolveWorkspacePackage(
  spec: string,
  workspacePackages: ReadonlyMap<string, string>,
): string | null {
  for (const [pkgName, pkgDir] of workspacePackages.entries()) {
    if (spec === pkgName) {
      const pkgJson = readJsonFile(path.join(pkgDir, 'package.json'));
      const entryFields = [pkgJson?.module, pkgJson?.main].filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      );
      for (const entry of entryFields) {
        const hit = resolveFileCandidate(path.resolve(pkgDir, entry));
        if (hit) return hit;
      }
      const rootHit = resolveFileCandidate(pkgDir);
      if (rootHit) return rootHit;
      const srcHit = resolveFileCandidate(path.join(pkgDir, 'src'));
      if (srcHit) return srcHit;
      continue;
    }

    if (spec.startsWith(`${pkgName}/`)) {
      const sub = spec.slice(pkgName.length + 1);
      const subParts = sub.split('/');
      const directHit = resolveFileCandidate(path.resolve(pkgDir, ...subParts));
      if (directHit) return directHit;
      const srcHit = resolveFileCandidate(path.resolve(pkgDir, 'src', ...subParts));
      if (srcHit) return srcHit;
    }
  }
  return null;
}

/**
 * 构建带缓存的模块路径解析器：
 * 1. 相对路径 `./`、`../`
 * 2. 显式配置 aliases
 * 3. tsconfig.json / jsconfig.json 的 compilerOptions.paths
 * 4. Monorepo workspace 包名（如 `@tob/base-ai-time/...`）
 * 5. 默认 `@/` 别名（指向最近 src 目录）
 * 未命中的第三方包（如 `vue`、`vant`、`lodash`）返回 null。
 */
export function createImportResolver(
  projectRoot: string,
  options: ImportResolverOptions = {},
): ImportResolver {
  const absRoot = path.resolve(projectRoot);
  const workspace = findWorkspaceRoot(absRoot, options.workspaceRoot);
  const workspacePackages = workspace
    ? discoverWorkspacePackages(workspace.root, workspace.patterns)
    : new Map<string, string>();

  const explicitRules: AliasRule[] = Object.entries(options.aliases ?? {}).map(
    ([pattern, target]) => ({
      pattern,
      targets: [target],
      baseDir: absRoot,
    }),
  );
  const tsConfigRules = discoverTsConfigAliasRules(absRoot, workspace?.root ?? null);
  const allAliasRules = [...explicitRules, ...tsConfigRules];

  return {
    projectRoot: absRoot,
    workspaceRoot: workspace?.root ?? null,
    workspacePackages,
    resolve(spec: string, fromFile: string): string | null {
      const trimmed = spec.trim();
      if (!trimmed) return null;

      // 1. 相对路径优先按调用方文件目录解析
      if (trimmed.startsWith('.')) {
        const base = path.resolve(path.dirname(fromFile), ...trimmed.split('/'));
        return resolveFileCandidate(base);
      }

      // 2. 显式 aliases 与 tsconfig/jsconfig paths
      for (const rule of allAliasRules) {
        const candidates = matchAliasRule(trimmed, rule);
        for (const candidate of candidates) {
          const hit = resolveFileCandidate(candidate);
          if (hit) return hit;
        }
      }

      // 3. Monorepo workspace 包别名（如 @tob/base-ai-time/components/IncomeTrend）
      if (workspacePackages.size > 0) {
        const wsHit = resolveWorkspacePackage(trimmed, workspacePackages);
        if (wsHit) return wsHit;
      }

      // 4. 默认 `@/` 别名回落（兼容无 tsconfig 的 Vue CLI 项目）
      if (trimmed.startsWith('@/')) {
        const srcRoot = findNearestSrc(workspace?.root ?? absRoot, fromFile);
        const fromNearest = resolveFileCandidate(path.resolve(srcRoot, ...trimmed.slice(2).split('/')));
        if (fromNearest) return fromNearest;
        const fromProject = resolveFileCandidate(path.resolve(absRoot, 'src', ...trimmed.slice(2).split('/')));
        if (fromProject) return fromProject;
      }

      return null;
    },
  };
}

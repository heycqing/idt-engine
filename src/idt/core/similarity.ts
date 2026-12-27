export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    const curr = new Array<number>(n + 1);
    curr[0] = i;
    const aChar = a[i - 1];
    for (let j = 1; j <= n; j++) {
      if (aChar === b[j - 1]) {
        curr[j] = prev[j - 1];
      } else {
        curr[j] = Math.min(
          prev[j] + 1,     // deletion
          curr[j - 1] + 1, // insertion
          prev[j - 1] + 1  // substitution
        );
      }
    }
    prev = curr;
  }

  return prev[n];
}

export function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

export function scoreAcceptable(distance: number, maxLen: number): boolean {
  if (maxLen === 0) {
    return distance === 0;
  }
  return distance * 100 <= maxLen * 28;
}

export type ChooseReplacementResult =
  | { ok: true; name: string }
  | { ok: false; reason: 'low' | 'gap' | 'empty' };

export function chooseReplacement(
  currentName: string,
  names: string[],
): ChooseReplacementResult {
  const uniqueNames = Array.from(new Set(names));
  if (uniqueNames.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  const scored = uniqueNames.map((name) => {
    const dist = levenshtein(currentName, name);
    const maxLen = Math.max(currentName.length, name.length);
    const score = maxLen === 0 ? 1 : 1 - dist / maxLen;
    return { name, dist, maxLen, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.name.localeCompare(b.name);
  });

  const best = scored[0];
  if (!scoreAcceptable(best.dist, best.maxLen)) {
    return { ok: false, reason: 'low' };
  }

  if (scored.length >= 2) {
    const second = scored[1];
    const diff = best.score - second.score;
    if (diff < 0.05 - 1e-9) {
      return { ok: false, reason: 'gap' };
    }
  }

  return { ok: true, name: best.name };
}

const ANTONYM_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['确认', '取消'],
  ['确定', '取消'],
  ['同意', '拒绝'],
  ['同意', '不同意'],
  ['开启', '关闭'],
  ['启用', '停用'],
  ['启用', '禁用'],
  ['打开', '关闭'],
  ['显示', '隐藏'],
  ['买入', '卖出'],
  ['买', '卖'],
  ['允许', '禁止'],
  ['通过', '驳回'],
  ['展开', '收起'],
  ['绑定', '解绑'],
  ['关注', '取关'],
  ['confirm', 'cancel'],
  ['accept', 'reject'],
  ['agree', 'disagree'],
  ['enable', 'disable'],
  ['open', 'close'],
  ['show', 'hide'],
  ['buy', 'sell'],
  ['allow', 'deny'],
  ['on', 'off'],
  ['add', 'remove'],
  ['start', 'stop'],
  ['submit', 'reset'],
];

const ZH_NEGATION_MARKERS = ['不', '未', '无', '非', '禁', '禁止', '停用', '关闭', '取消', '撤销', '拒绝', '放弃', '删除', '移除'];
const EN_NEGATION_WORDS = new Set([
  'no', 'not', 'non', 'never', 'without', 'disable', 'disabled',
  'cancel', 'reject', 'deny', 'off', 'close', 'remove', 'delete', 'hide',
]);

function containsToken(text: string, token: string): boolean {
  if (/^[a-z]+$/i.test(token)) {
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return words.includes(token.toLowerCase());
  }
  return text.includes(token);
}

function negationSignature(text: string): number {
  let count = 0;
  for (const marker of ZH_NEGATION_MARKERS) {
    if (text.includes(marker)) count += 1;
  }
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const word of words) {
    if (EN_NEGATION_WORDS.has(word) || /^(un|dis|non)[a-z]{3,}$/.test(word)) {
      count += 1;
    }
  }
  return count;
}

/** Detect semantic polarity / negation flips so self-healing never turns "确认" into "取消". */
export function hasNegationConflict(currentName: string, candidateName: string): boolean {
  const a = currentName.trim();
  const b = candidateName.trim();
  if (!a || !b || a === b) return false;

  for (const [left, right] of ANTONYM_PAIRS) {
    const aHasLeft = containsToken(a, left);
    const aHasRight = containsToken(a, right);
    const bHasLeft = containsToken(b, left);
    const bHasRight = containsToken(b, right);
    if ((aHasLeft && !aHasRight && bHasRight && !bHasLeft)
      || (aHasRight && !aHasLeft && bHasLeft && !bHasRight)) {
      return true;
    }
  }

  // Only flag negation marker mismatch when polarity parity flips across the two strings.
  const aNeg = negationSignature(a);
  const bNeg = negationSignature(b);
  if ((aNeg === 0) !== (bNeg === 0)) {
    return true;
  }

  return false;
}

interface ParsedCssSegment {
  raw: string;
  tag: string;
  id: string | null;
  classes: string[];
}

function parseCssPath(css: string): ParsedCssSegment[] {
  return css
    .split(/\s*>\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const withoutNth = part.replace(/:nth-of-type\(\d+\)/g, '');
      const idMatch = withoutNth.match(/#([A-Za-z0-9_-]+)/);
      const id = idMatch ? idMatch[1] : null;
      const classMatches = Array.from(withoutNth.matchAll(/\.([A-Za-z0-9_-]+)/g)).map((m) => m[1]);
      const tag = withoutNth.replace(/#.*/, '').replace(/\..*/, '').trim() || '*';
      return { raw: part, tag, id, classes: classMatches };
    });
}

function segmentSimilarity(a: ParsedCssSegment | undefined, b: ParsedCssSegment | undefined): number {
  if (!a || !b) return 0;
  if (a.raw === b.raw) return 1;
  let score = 0;
  let weight = 0;

  weight += 0.4;
  if (a.tag === b.tag) score += 0.4;

  if (a.id !== null || b.id !== null) {
    weight += 0.35;
    if (a.id !== null && a.id === b.id) score += 0.35;
  }

  const classUnion = new Set([...a.classes, ...b.classes]);
  if (classUnion.size > 0) {
    weight += 0.25;
    const shared = a.classes.filter((c) => b.classes.includes(c)).length;
    score += 0.25 * (shared / classUnion.size);
  }

  return weight === 0 ? 0 : score / weight;
}

/** Compute structural proximity in [0, 1] between two CSS selector paths. */
export function domStructuralProximity(
  expectedCss: string | undefined,
  candidateCss: string | undefined,
): number {
  if (!expectedCss || !candidateCss) return 0;
  if (expectedCss === candidateCss) return 1;

  const segA = parseCssPath(expectedCss);
  const segB = parseCssPath(candidateCss);
  if (segA.length === 0 || segB.length === 0) return 0;

  let commonPrefix = 0;
  const minLen = Math.min(segA.length, segB.length);
  for (let i = 0; i < minLen; i++) {
    if (segmentSimilarity(segA[i], segB[i]) >= 0.75) {
      commonPrefix += 1;
    } else {
      break;
    }
  }
  const prefixSimilarity = (2 * commonPrefix) / (segA.length + segB.length);

  const parentA = segA.length >= 2 ? segA[segA.length - 2] : undefined;
  const parentB = segB.length >= 2 ? segB[segB.length - 2] : undefined;
  const parentSimilarity = parentA || parentB ? segmentSimilarity(parentA, parentB) : 1;

  const leafSimilarity = segmentSimilarity(segA[segA.length - 1], segB[segB.length - 1]);

  return 0.5 * prefixSimilarity + 0.3 * parentSimilarity + 0.2 * leafSimilarity;
}

export interface HealCandidateInput {
  name: string;
  css?: string;
}

export type ChooseHealCandidateResult =
  | {
      ok: true;
      name: string;
      css?: string;
      confidence: number;
      structuralProximity?: number;
    }
  | {
      ok: false;
      reason: 'empty' | 'low' | 'gap' | 'negation-conflict';
      needsConfirmation: true;
      blockedByNegation?: string[];
      topCandidate?: { name: string; css?: string; score: number };
    };

export function chooseHealCandidate(options: {
  currentName: string;
  candidates: HealCandidateInput[];
  expectedCss?: string;
}): ChooseHealCandidateResult {
  const dedupedMap = new Map<string, HealCandidateInput>();
  for (const cand of options.candidates) {
    const key = `${cand.name}\0${cand.css ?? ''}`;
    if (!dedupedMap.has(key)) {
      dedupedMap.set(key, cand);
    }
  }
  const uniqueCandidates = Array.from(dedupedMap.values());
  if (uniqueCandidates.length === 0) {
    return { ok: false, reason: 'empty', needsConfirmation: true };
  }

  // Selector-only targets without text must rely on unambiguous high structural proximity.
  if (options.currentName === '') {
    if (!options.expectedCss) {
      return { ok: false, reason: 'low', needsConfirmation: true };
    }
    const scored = uniqueCandidates
      .map((cand) => ({
        ...cand,
        proximity: domStructuralProximity(options.expectedCss, cand.css),
      }))
      .sort((a, b) => b.proximity - a.proximity || a.name.localeCompare(b.name));
    const best = scored[0];
    if (best.proximity < 0.75 - 1e-9) {
      return {
        ok: false,
        reason: 'low',
        needsConfirmation: true,
        topCandidate: { name: best.name, css: best.css, score: best.proximity },
      };
    }
    if (scored.length >= 2 && best.proximity - scored[1].proximity < 0.05 - 1e-9) {
      return {
        ok: false,
        reason: 'gap',
        needsConfirmation: true,
        topCandidate: { name: best.name, css: best.css, score: best.proximity },
      };
    }
    return {
      ok: true,
      name: best.name,
      ...(best.css ? { css: best.css } : {}),
      confidence: best.proximity,
      structuralProximity: best.proximity,
    };
  }

  const blockedByNegation: string[] = [];
  const safeCandidates = uniqueCandidates.filter((cand) => {
    if (hasNegationConflict(options.currentName, cand.name)) {
      blockedByNegation.push(cand.name);
      return false;
    }
    return true;
  });

  if (safeCandidates.length === 0) {
    return {
      ok: false,
      reason: 'negation-conflict',
      needsConfirmation: true,
      blockedByNegation,
    };
  }

  const scored = safeCandidates.map((cand) => {
    const dist = levenshtein(options.currentName, cand.name);
    const maxLen = Math.max(options.currentName.length, cand.name.length);
    const textScore = maxLen === 0 ? 1 : 1 - dist / maxLen;
    const hasStructure = Boolean(options.expectedCss && cand.css);
    const proximity = hasStructure
      ? domStructuralProximity(options.expectedCss, cand.css)
      : undefined;
    const score = proximity !== undefined
      ? 0.52 * textScore + 0.48 * proximity
      : textScore;
    return { ...cand, dist, maxLen, textScore, proximity, score };
  });

  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score;
    if ((b.proximity ?? 0) !== (a.proximity ?? 0)) return (b.proximity ?? 0) - (a.proximity ?? 0);
    return a.name.localeCompare(b.name);
  });

  const best = scored[0];
  const accepted = best.proximity !== undefined
    ? best.textScore > 0 && best.score >= 0.70 - 1e-9
    : scoreAcceptable(best.dist, best.maxLen);

  if (!accepted) {
    return {
      ok: false,
      reason: blockedByNegation.length > 0 ? 'negation-conflict' : 'low',
      needsConfirmation: true,
      ...(blockedByNegation.length > 0 ? { blockedByNegation } : {}),
      topCandidate: { name: best.name, css: best.css, score: best.score },
    };
  }

  if (scored.length >= 2) {
    const second = scored[1];
    if (best.score - second.score < 0.05 - 1e-9) {
      return {
        ok: false,
        reason: 'gap',
        needsConfirmation: true,
        topCandidate: { name: best.name, css: best.css, score: best.score },
      };
    }
  }

  return {
    ok: true,
    name: best.name,
    ...(best.css ? { css: best.css } : {}),
    confidence: best.score,
    ...(best.proximity !== undefined ? { structuralProximity: best.proximity } : {}),
  };
}

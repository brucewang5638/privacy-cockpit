/**
 * Local Personal DLP (Sensitive Data Loss Prevention) Engine.
 * Layer 1 ONLY: Manual text inspection & redacted preview.
 * NEVER persists raw pasted text or raw secrets to logs, analytics, or localStorage.
 */

export type DlpRiskTier = 'critical' | 'high' | 'medium' | 'low';

export type DlpAction = 'block' | 'warn' | 'off';

export function normalizeLegacyDlpAction(raw: string): DlpAction {
  const lower = (raw || '').trim().toLowerCase();
  if (lower === 'block' || lower === 'confirm') return 'block';
  if (lower === 'warn' || lower === 'redact' || lower === 'info') return 'warn';
  if (lower === 'off') return 'off';
  return 'block';
}

export type DlpCategoryId =
  | 'api_key_jwt'
  | 'private_key'
  | 'db_connection'
  | 'env_secret'
  | 'git_auth_url'
  | 'personal_pii'
  | 'internal_net'
  | 'local_path_user';

export interface DlpCategoryMeta {
  id: DlpCategoryId;
  label: string;
  tier: DlpRiskTier;
  defaultAction: DlpAction;
  description: string;
}

export const DLP_TIER_META: Record<DlpRiskTier, { label: string; tone: 'risk' | 'warning' | 'info' | 'muted' }> = {
  critical: { label: '严重', tone: 'risk' },
  high: { label: '高风险', tone: 'warning' },
  medium: { label: '中风险', tone: 'info' },
  low: { label: '一般提示', tone: 'muted' },
};

export const DLP_ACTION_LABELS: Record<DlpAction, string> = {
  block: '直接拦住（不让发）',
  warn: '只提醒（原文照常发）',
  off: '关闭这项检查',
};

export const DLP_CATEGORIES: DlpCategoryMeta[] = [
  { id: 'private_key', label: '私钥文件', tier: 'critical', defaultAction: 'block', description: '比如 SSH、PEM 证书里的私钥文字' },
  { id: 'api_key_jwt', label: '密钥和登录令牌', tier: 'critical', defaultAction: 'block', description: '比如 API Key、Token、JWT 密码串' },
  { id: 'db_connection', label: '数据库密码链接', tier: 'high', defaultAction: 'block', description: '比如带账号密码的 postgres / mysql 地址' },
  { id: 'env_secret', label: '配置里的密码变量', tier: 'high', defaultAction: 'block', description: '比如 PASSWORD=... 或 API_KEY=...' },
  { id: 'git_auth_url', label: '带密码的 Git 地址', tier: 'high', defaultAction: 'block', description: '链接里直接写了用户名和密码/令牌' },
  { id: 'personal_pii', label: '个人信息', tier: 'medium', defaultAction: 'warn', description: '手机号、身份证号、邮箱' },
  { id: 'internal_net', label: '公司内网地址', tier: 'medium', defaultAction: 'warn', description: '比如 192.168.x.x、10.x.x.x 或内部域名' },
  { id: 'local_path_user', label: '电脑用户名和路径', tier: 'low', defaultAction: 'warn', description: '文件路径里带了你的电脑用户名' },
];

export const DEFAULT_DLP_ACTIONS: Record<DlpCategoryId, DlpAction> = DLP_CATEGORIES.reduce(
  (acc, item) => {
    acc[item.id] = item.defaultAction;
    return acc;
  },
  {} as Record<DlpCategoryId, DlpAction>,
);

export interface DlpFinding {
  id: string;
  fingerprint: string; // non-reversible short hash for false-positive allowlist
  categoryId: DlpCategoryId;
  categoryLabel: string;
  tier: DlpRiskTier;
  action: DlpAction;
  line: number;
  endLine: number;
  keyHint?: string;
  lineHeadline: string;
  remediationStep: string;
  keepSafeHint: string;
  maskedPreview: string;
  replacement: string;
  ignored: boolean;
}

export interface DlpScanResult {
  findings: DlpFinding[];
  redactedText: string;
  countsByTier: Record<DlpRiskTier, number>;
}

interface PatternRule {
  categoryId: DlpCategoryId;
  regex: RegExp;
  replacement: string;
}

/**
 * Unified PEM / OpenSSH / PGP private key block pattern shared across DLP scanners.
 * Matches:
 * 1. Complete multi-line blocks up to matching END marker (without crossing another BEGIN marker).
 * 2. Truncated blocks missing END marker, including:
 *    - optional RFC 1421 / OpenSSH armor headers (Proc-Type, DEK-Info, Comment, Version, etc.)
 *    - blank lines between BEGIN / armor headers and Base64 body
 *    - indented Base64 body lines (spaces or tabs)
 *    - short final Base64 tail lines (1–15 chars, with or without '=' padding)
 *    - partially copied END footer prefixes (e.g. '-----END RSA PRIV')
 */
const PRIVATE_KEY_ARMOR_HEADER_LINE =
  String.raw`\r?\n(?:[ \t]*\r?\n)*[ \t]*(?:(?:Proc-Type|DEK-Info|Comment|Version|Hash)[ \t]*:[ \t]*[^\r\n]+|[A-Za-z0-9-]+:[ \t]*[A-Za-z0-9+/=,_.-]+)[ \t]*(?=\r?\n|$)`;
const PRIVATE_KEY_FULL_BODY_LINE =
  String.raw`(?:\r?\n(?:[ \t]*\r?\n)*[ \t]*(?:[A-Za-z0-9+/]{12,}={0,2}|(?=[A-Za-z0-9+/=]*[0-9+/=])[A-Za-z0-9+/]{4,11}={0,2})[ \t]*(?=\r?\n|$))`;
const PRIVATE_KEY_SHORT_TAIL_LINE =
  String.raw`(?:\r?\n[ \t]*(?=[A-Za-z0-9+/=]*[A-Z0-9+/=])[A-Za-z0-9+/]{1,15}={0,2}[ \t]*(?=\r?\n|$))`;
const PRIVATE_KEY_PARTIAL_END_LINE =
  String.raw`(?:\r?\n[ \t]*-{2,}END[A-Z0-9 -]*[ \t]*(?=\r?\n|$))`;

export const PRIVATE_KEY_BLOCK_SOURCE =
  String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[ \t]*(?:(?:(?!-----BEGIN [A-Z0-9 ]*PRIVATE KEY)[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|(?:` +
  `(?:${PRIVATE_KEY_ARMOR_HEADER_LINE})*` +
  `${PRIVATE_KEY_FULL_BODY_LINE}*` +
  `${PRIVATE_KEY_SHORT_TAIL_LINE}?` +
  `${PRIVATE_KEY_PARTIAL_END_LINE}?` +
  `))`;

export function createPrivateKeyBlockRegex(): RegExp {
  return new RegExp(PRIVATE_KEY_BLOCK_SOURCE, 'g');
}

const RULES: PatternRule[] = [
  {
    categoryId: 'private_key',
    regex: createPrivateKeyBlockRegex(),
    replacement: '[已脱敏:私钥内容]',
  },
  {
    categoryId: 'api_key_jwt',
    regex: /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b/g,
    replacement: '[已脱敏:API密钥/JWT]',
  },
  {
    categoryId: 'db_connection',
    regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s"'`]+/gi,
    replacement: '[已脱敏:数据库连接串]',
  },
  {
    categoryId: 'git_auth_url',
    regex: /https?:\/\/[^/\s:@]+:[^/\s@]+@[^\s"'`]+/gi,
    replacement: '[已脱敏:含凭据Git地址]',
  },
  {
    categoryId: 'env_secret',
    regex: /\b(?:[A-Z0-9_]*(?:API_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|PASSWD|PRIVATE_KEY)|DATABASE_URL)\s*=\s*["']?([^\s"']{4,})["']?/gi,
    replacement: '[已脱敏:敏感环境变量]',
  },
  {
    categoryId: 'personal_pii',
    regex: /(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)\d{17}[\dXx](?!\d)|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[已脱敏:个人身份信息]',
  },
  {
    categoryId: 'internal_net',
    regex: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:corp|internal|local|lan))\b/g,
    replacement: '[已脱敏:内网地址]',
  },
  {
    categoryId: 'local_path_user',
    regex: /(?:[A-Za-z]:\\Users\\[^\\/\s"'`]+\\?|\/(?:Users|home)\/[^/\s"'`]+\/?)/g,
    replacement: '[已脱敏:本机用户路径]',
  },
];

function quickFingerprint(categoryId: string, raw: string): string {
  const input = `${categoryId}::${raw}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fp_${(h >>> 0).toString(16)}`;
}

function maskMatch(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

const KEEP_SAFE_HINT = '保留错误码和出错位置，AI 仍然能帮你排查问题。';

function extractSafeKeyHint(categoryId: DlpCategoryId, raw: string): string | undefined {
  if (categoryId === 'env_secret') {
    const eqIdx = raw.indexOf('=');
    if (eqIdx > 0) {
      const name = raw.slice(0, eqIdx).trim();
      if (name) return name;
    }
    return undefined;
  }
  if (categoryId === 'db_connection') {
    const protoIdx = raw.indexOf('://');
    if (protoIdx > 0) {
      return `${raw.slice(0, protoIdx + 3).toLowerCase()}`;
    }
    return undefined;
  }
  return undefined;
}

function buildRemediation(
  categoryId: DlpCategoryId,
  line: number,
  endLine: number,
  keyHint?: string,
): { lineHeadline: string; remediationStep: string } {
  const lineRange = endLine > line ? `第 ${line}–${endLine} 行` : `第 ${line} 行`;
  switch (categoryId) {
    case 'private_key':
      return {
        lineHeadline: `${lineRange}可能包含私钥内容。`,
        remediationStep:
          endLine > line
            ? `请整段删掉 ${lineRange} 的私钥内容，再发送。`
            : '请删掉私钥内容这一段，再发送。',
      };
    case 'api_key_jwt':
      return {
        lineHeadline: `第 ${line} 行可能包含 API 密钥或登录令牌。`,
        remediationStep: `请删掉第 ${line} 行（或替换密钥值），再发送。`,
      };
    case 'db_connection':
      return {
        lineHeadline: `第 ${line} 行可能包含带密码的数据库连接地址${keyHint ? `（${keyHint}）` : ''}。`,
        remediationStep: `请删掉第 ${line} 行中的数据库密码部分，再发送。`,
      };
    case 'env_secret':
      return {
        lineHeadline: `第 ${line} 行可能包含敏感配置${keyHint ? `（${keyHint}）` : ''}。`,
        remediationStep: keyHint
          ? `请删掉 ${keyHint} 这一行（或替换密码值），再发送。`
          : `请删掉第 ${line} 行的密码变量，再发送。`,
      };
    case 'git_auth_url':
      return {
        lineHeadline: `第 ${line} 行可能包含带凭据的 Git 地址。`,
        remediationStep: '请删掉链接中的用户名和密码，再发送。',
      };
    case 'personal_pii':
      return {
        lineHeadline: `第 ${line} 行可能包含个人信息（手机号/邮箱/证件号）。`,
        remediationStep: '请先隐去这一行的个人信息，再发送。',
      };
    case 'internal_net':
      return {
        lineHeadline: `第 ${line} 行包含内网地址。`,
        remediationStep: '如无需暴露内网地址，请替换为占位符后再发送。',
      };
    case 'local_path_user':
      return {
        lineHeadline: `第 ${line} 行包含本机用户名路径。`,
        remediationStep: '如需隐去电脑用户名，请替换路径前缀后再发送。',
      };
  }
}

export function removeSensitiveLines(text: string, lineNumbers: number[]): string {
  if (!text || lineNumbers.length === 0) return text;
  const dropSet = new Set(lineNumbers);
  const hasCrlf = text.includes('\r\n');
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((_, idx) => !dropSet.has(idx + 1));
  return kept.join(hasCrlf ? '\r\n' : '\n');
}

export function expandFindingLineNumbers(
  findings: readonly Pick<DlpFinding, 'line' | 'endLine'>[],
  allFindings?: readonly Pick<DlpFinding, 'line' | 'endLine'>[],
): number[] {
  const nums = new Set<number>();
  const addRange = (f: Pick<DlpFinding, 'line' | 'endLine'>) => {
    const start = Math.max(1, f.line);
    const end = Math.max(start, f.endLine ?? start);
    for (let line = start; line <= end; line += 1) {
      nums.add(line);
    }
  };

  for (const f of findings) {
    addRange(f);
  }

  if (allFindings && allFindings.length > 0 && nums.size > 0) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const other of allFindings) {
        const start = Math.max(1, other.line);
        const end = Math.max(start, other.endLine ?? start);
        let overlaps = false;
        let allIncluded = true;
        for (let line = start; line <= end; line += 1) {
          if (nums.has(line)) {
            overlaps = true;
          } else {
            allIncluded = false;
          }
        }
        if (overlaps && !allIncluded) {
          addRange(other);
          changed = true;
        }
      }
    }
  }

  return Array.from(nums).sort((a, b) => a - b);
}

export function removeFindingsLines(
  text: string,
  findings: readonly Pick<DlpFinding, 'line' | 'endLine'>[],
  allFindings?: readonly Pick<DlpFinding, 'line' | 'endLine'>[],
): string {
  return removeSensitiveLines(text, expandFindingLineNumbers(findings, allFindings));
}

export function formatLineRanges(lineNumbers: readonly number[]): string {
  if (lineNumbers.length === 0) return '';
  const sorted = Array.from(new Set(lineNumbers)).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? `第 ${start} 行` : `第 ${start}–${prev} 行`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? `第 ${start} 行` : `第 ${start}–${prev} 行`);
  return ranges.join('、');
}

export function scanSensitiveText(
  text: string,
  actions: Record<DlpCategoryId, DlpAction> = DEFAULT_DLP_ACTIONS,
  falsePositiveFingerprints: string[] = [],
): DlpScanResult {
  const allowSet = new Set(falsePositiveFingerprints);
  const categoryMap = new Map(DLP_CATEGORIES.map((c) => [c.id, c]));
  const findings: DlpFinding[] = [];
  let redacted = text;

  const countsByTier: Record<DlpRiskTier, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };

  if (!text.trim()) {
    return { findings, redactedText: '', countsByTier };
  }

  // First collect findings from original text for accurate line numbers.
  // Track private_key character spans so random Base64 chunks inside a key block
  // do not trigger spurious sub-matches, and expand any finding sharing a line
  // with a multi-line private_key block so single-finding deletion never orphans key body lines.
  const privateKeyCharSpans: Array<{ start: number; end: number }> = [];

  for (const rule of RULES) {
    const meta = categoryMap.get(rule.categoryId);
    if (!meta) continue;
    const action = actions[rule.categoryId] ?? meta.defaultAction;
    if (action === 'off') continue;

    const re = new RegExp(rule.regex.source, rule.regex.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const matched = m[0];
      const matchStart = m.index;
      const matchEnd = m.index + matched.length;

      if (rule.categoryId === 'private_key') {
        privateKeyCharSpans.push({ start: matchStart, end: matchEnd });
      } else if (
        privateKeyCharSpans.some((span) => matchStart >= span.start && matchEnd <= span.end)
      ) {
        if (m.index === re.lastIndex) re.lastIndex += 1;
        continue;
      }

      const fp = quickFingerprint(rule.categoryId, matched);
      const ignored = allowSet.has(fp);
      const line = lineNumberAt(text, matchStart);
      const endLine = Math.max(line, lineNumberAt(text, matchStart + Math.max(0, matched.length - 1)));
      const keyHint = extractSafeKeyHint(rule.categoryId, matched);
      const { lineHeadline, remediationStep } = buildRemediation(
        rule.categoryId,
        line,
        endLine,
        keyHint,
      );
      findings.push({
        id: `${rule.categoryId}-${matchStart}-${findings.length}`,
        fingerprint: fp,
        categoryId: rule.categoryId,
        categoryLabel: meta.label,
        tier: meta.tier,
        action,
        line,
        endLine,
        keyHint,
        lineHeadline,
        remediationStep,
        keepSafeHint: KEEP_SAFE_HINT,
        maskedPreview: maskMatch(matched),
        replacement: rule.replacement,
        ignored,
      });
      if (!ignored) {
        countsByTier[meta.tier] += 1;
      }
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
  }

  // Ensure any finding sharing a line with a multi-line private_key block covers
  // the full key block range so deleting that single finding never leaves headless key bytes.
  const activePrivateKeys = findings.filter(
    (f) => f.categoryId === 'private_key' && !f.ignored && f.endLine > f.line,
  );
  if (activePrivateKeys.length > 0) {
    for (const f of findings) {
      if (f.categoryId === 'private_key') continue;
      for (const pk of activePrivateKeys) {
        if (f.line <= pk.endLine && f.endLine >= pk.line) {
          f.line = Math.min(f.line, pk.line);
          f.endLine = Math.max(f.endLine, pk.endLine);
        }
      }
    }
  }

  // Build redacted preview (skipping ignored false positives and 'off' rules)
  for (const rule of RULES) {
    const meta = categoryMap.get(rule.categoryId);
    if (!meta) continue;
    const action = actions[rule.categoryId] ?? meta.defaultAction;
    if (action === 'off') continue;
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    redacted = redacted.replace(re, (matched) => {
      const fp = quickFingerprint(rule.categoryId, matched);
      if (allowSet.has(fp)) return matched;
      return rule.replacement;
    });
  }

  const tierOrder: Record<DlpRiskTier, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  findings.sort((a, b) => tierOrder[a.tier] - tierOrder[b.tier] || a.line - b.line);

  return { findings, redactedText: redacted, countsByTier };
}

/**
 * Purely synthetic demo text for safe local testing (zero real credentials!).
 */
export const SYNTHETIC_DLP_SAMPLE = [
  '# 合成测试样例（不含任何真实凭据）',
  'OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999',
  'DATABASE_URL=postgres://demo_user:demo_pass@db.internal:5432/app_dev',
  'git remote set-url origin https://demo:fake_token@git.corp/team/repo.git',
  '联系人：zhangsan@example.com  手机：13800138000',
  '报错路径：C:\\Users\\DemoName\\work\\app\\.env.production',
  '内网服务：192.168.10.25:8080',
].join('\n');

/**
 * Synthetic 5-line error log sample for the Priority 1 "报错发送前检查" flow (zero real secrets).
 */
export const SYNTHETIC_ERROR_LOG_SAMPLE = [
  'Error: ECONNREFUSED 127.0.0.1:5432',
  'Failed to initialize database client with current env:',
  'DB_PASSWORD=SYNTHETIC_DEMO_PASS_9999',
  'OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999',
  'at connectDatabase (src/db.ts:42:11)',
].join('\n');

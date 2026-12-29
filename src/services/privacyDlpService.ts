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
  block: '拦截发送',
  warn: '提示并放行',
  off: '关闭此规则',
};

export const DLP_CATEGORIES: DlpCategoryMeta[] = [
  { id: 'private_key', label: '私钥', tier: 'critical', defaultAction: 'block', description: 'SSH、PEM 等私钥内容' },
  { id: 'api_key_jwt', label: '访问密钥与令牌', tier: 'critical', defaultAction: 'block', description: 'API Key、Token、JWT' },
  { id: 'db_connection', label: '数据库凭据', tier: 'high', defaultAction: 'block', description: '带密码的数据库连接串' },
  { id: 'env_secret', label: '环境变量中的密钥', tier: 'high', defaultAction: 'block', description: '赋值给密钥变量的内容' },
  { id: 'git_auth_url', label: 'Git 地址中的凭据', tier: 'high', defaultAction: 'block', description: '含账号密码或令牌的远程地址' },
  { id: 'personal_pii', label: '个人信息', tier: 'medium', defaultAction: 'warn', description: '手机号、证件号、邮箱' },
  { id: 'internal_net', label: '内部网络信息', tier: 'medium', defaultAction: 'warn', description: '内网地址、内部域名' },
  { id: 'local_path_user', label: '用户名与本机路径', tier: 'low', defaultAction: 'warn', description: '可能包含真实姓名的文件路径' },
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

const RULES: PatternRule[] = [
  {
    categoryId: 'private_key',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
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

  // First collect findings from original text for accurate line numbers
  for (const rule of RULES) {
    const meta = categoryMap.get(rule.categoryId);
    if (!meta) continue;
    const action = actions[rule.categoryId] ?? meta.defaultAction;
    if (action === 'off') continue;

    const re = new RegExp(rule.regex.source, rule.regex.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const matched = m[0];
      const fp = quickFingerprint(rule.categoryId, matched);
      const ignored = allowSet.has(fp);
      findings.push({
        id: `${rule.categoryId}-${m.index}-${findings.length}`,
        fingerprint: fp,
        categoryId: rule.categoryId,
        categoryLabel: meta.label,
        tier: meta.tier,
        action,
        line: lineNumberAt(text, m.index),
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

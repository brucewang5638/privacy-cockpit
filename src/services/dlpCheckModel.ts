/**
 * P2 Pre-send error/prompt inspection helper.
 * Strictly distinguishes:
 * - `hook_client_verified`: client pre-send hook verified in real client
 * - `paste_check_only`: manual local inspection only (NEVER claims the client blocked sending)
 */
import { createPrivateKeyBlockRegex } from './privacyDlpService';

export type DlpFindingSeverity = 'high' | 'medium';

export interface DlpLineFinding {
  id: string;
  line: number;
  category: string;
  severity: DlpFindingSeverity;
  maskedMatch: string;
  suggestion: string;
}

export type DlpProtectionBoundary = 'hook_client_verified' | 'paste_check_only';

export interface DlpInspectionResult {
  findings: DlpLineFinding[];
  hasRisk: boolean;
  redactedText: string;
  protectionBoundary: DlpProtectionBoundary;
  headline: string;
  boundaryNote: string;
}

interface SecretRule {
  category: string;
  severity: DlpFindingSeverity;
  pattern: RegExp;
  placeholder: string;
  suggestion: string;
}

const RULES: readonly SecretRule[] = [
  {
    category: 'API 密钥 / Token',
    severity: 'high',
    pattern: /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g,
    placeholder: '[已脱敏密钥]',
    suggestion: '删除或替换为占位符后再发送，并检查密钥是否需要轮换。',
  },
  {
    category: 'Bearer / 认证头',
    severity: 'high',
    pattern: /(Authorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
    placeholder: '$1[已脱敏凭据]',
    suggestion: '移除 Authorization 请求头里的真实 Token。',
  },
  {
    category: '私钥片段',
    severity: 'high',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g,
    placeholder: '[已移除私钥标记]',
    suggestion: '立即删去整个私钥块，绝不要发给外部 AI。',
  },
  {
    category: '本机用户目录路径',
    severity: 'medium',
    pattern: /((?:C:\\Users\\|\/Users\/|\/home\/))([^\\/\s:"']+)/gi,
    placeholder: '$1[用户名]',
    suggestion: '将路径中的系统用户名替换为 [用户名]，避免暴露本机账户名。',
  },
  {
    category: '邮箱地址',
    severity: 'medium',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    placeholder: '[已脱敏邮箱]',
    suggestion: '非排错必需时请替换为示例邮箱。',
  },
];

function maskValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-3)}`;
}

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function inspectTextBeforeSend(
  rawText: string,
  options?: { hookClientVerified?: boolean },
): DlpInspectionResult {
  const findings: DlpLineFinding[] = [];
  let seq = 0;

  // Strip both complete and truncated multi-line PEM private key blocks FIRST
  // (using the unified private key block recognizer) so base64 key body bytes
  // can never leak into `redactedText`. Preserve newline count so line numbers match.
  const privateKeyBlockRe = createPrivateKeyBlockRegex();
  const textWithoutPemBlocks = rawText.replace(privateKeyBlockRe, (block, offset: number) => {
    seq += 1;
    const startLine = lineNumberAtOffset(rawText, offset);
    findings.push({
      id: `dlp-${seq}`,
      line: startLine,
      category: '私钥片段',
      severity: 'high',
      maskedMatch: maskValue(block.split(/\r?\n/, 1)[0] ?? 'PRIVATE KEY'),
      suggestion: '立即删去整个私钥块，绝不要发给外部 AI。',
    });
    const newlineCount = (block.match(/\r?\n/g) ?? []).length;
    return '[已移除私钥块]' + '\n'.repeat(newlineCount);
  });

  const lines = textWithoutPemBlocks.split(/\r?\n/);

  const redactedLines = lines.map((line, idx) => {
    let nextLine = line;
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.pattern.exec(line)) !== null) {
        seq += 1;
        findings.push({
          id: `dlp-${seq}`,
          line: idx + 1,
          category: rule.category,
          severity: rule.severity,
          maskedMatch: maskValue(match[0]),
          suggestion: rule.suggestion,
        });
      }
      rule.pattern.lastIndex = 0;
      nextLine = nextLine.replace(rule.pattern, rule.placeholder);
    }
    return nextLine;
  });

  const hasRisk = findings.length > 0;
  const boundary: DlpProtectionBoundary = options?.hookClientVerified
    ? 'hook_client_verified'
    : 'paste_check_only';

  const headline = hasRisk
    ? `发现 ${findings.length} 处可能泄露隐私的内容，建议先删改再发送。`
    : '在当前本地规则下未发现常见密钥或敏感路径（不代表绝对安全）。';

  const boundaryNote =
    boundary === 'hook_client_verified'
      ? '客户端发送前拦截规则已由你确认验证；粘贴检查仅作发送前辅助核对。'
      : '当前仅为本地主动粘贴检查，尚未确认客户端自动拦截生效；不能据此推断消息一定未发出。';

  return {
    findings,
    hasRisk,
    redactedText: redactedLines.join('\n'),
    protectionBoundary: boundary,
    headline,
    boundaryNote,
  };
}

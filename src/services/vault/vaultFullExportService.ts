import type { PlatformId } from '../../types/platform';
import { antigravityExportJson, type AccountExport } from '../accountExport';
import { exportAccounts as exportAntigravityAccounts } from '../accountService';
import { exportClaudeAccounts } from '../claudeService';
import { exportCodebuddyCnAccounts } from '../codebuddyCnService';
import { exportCodebuddyAccounts } from '../codebuddyService';
import { exportCodexAccounts } from '../codexService';
import { exportCursorAccounts } from '../cursorService';
import { exportGitHubCopilotAccounts } from '../githubCopilotService';
import { exportGrokAccounts } from '../grokService';
import { exportKiroAccounts } from '../kiroService';
import { exportMinimaxCodeAccounts } from '../minimaxCodeService';
import { exportQoderAccounts as exportQoderCnAccounts } from '../qoderCnService';
import { exportQoderAccounts } from '../qoderService';
import { exportT3codeAccounts } from '../t3codeService';
import { exportTraeAccounts } from '../traeService';
import { exportWindsurfAccounts } from '../windsurfService';
import { exportAccounts as exportWorkbuddyAiAccounts } from '../workbuddyAiService';
import { exportWorkbuddyAccounts } from '../workbuddyService';
import { exportZcodeAccounts } from '../zcodeService';
import { exportZedAccounts } from '../zedService';

type FullExporter = (accountIds: string[], includeReport: true) => Promise<AccountExport>;

const EXPORTERS: Partial<Record<PlatformId, FullExporter>> = {
  antigravity: async (ids, includeReport) => {
    const res = await exportAntigravityAccounts(ids, includeReport);
    return {
      ...res,
      json: antigravityExportJson(res.json, false),
    };
  },
  antigravity_ide: async (ids, includeReport) => {
    const res = await exportAntigravityAccounts(ids, includeReport);
    return {
      ...res,
      json: antigravityExportJson(res.json, false),
    };
  },
  codex: exportCodexAccounts,
  claude_manager: exportClaudeAccounts,
  cursor: exportCursorAccounts,
  'github-copilot': exportGitHubCopilotAccounts,
  windsurf: exportWindsurfAccounts,
  kiro: exportKiroAccounts,
  grok: exportGrokAccounts,
  zed: exportZedAccounts,
  trae: exportTraeAccounts,
  trae_solo: exportTraeAccounts,
  trae_cn: exportTraeAccounts,
  trae_solo_cn: exportTraeAccounts,
  codebuddy: exportCodebuddyAccounts,
  codebuddy_cn: exportCodebuddyCnAccounts,
  qoder: exportQoderAccounts,
  qoder_cn: exportQoderCnAccounts,
  workbuddy: exportWorkbuddyAccounts,
  workbuddy_ai: exportWorkbuddyAiAccounts,
  minimaxcode: exportMinimaxCodeAccounts,
  zcode: exportZcodeAccounts,
  t3code: exportT3codeAccounts,
};

export function supportsFullAccountExport(platformId: PlatformId): boolean {
  return Boolean(EXPORTERS[platformId]);
}

export async function exportFullPlatformAccounts(
  platformId: PlatformId,
  accountIds: string[],
): Promise<AccountExport> {
  const exporter = EXPORTERS[platformId];
  if (!exporter) {
    throw new Error('当前平台暂不支持完整可恢复 JSON 导出。');
  }
  return await exporter(accountIds, true);
}

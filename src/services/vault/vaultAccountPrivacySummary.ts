import type { PlatformId } from '../../types/platform';
import type { AccountPrivacyProfile } from '../../stores/privacy/useAccountPrivacyStore';
import type { FingerprintProfileView, LocalConfigStatus } from '../privacyShieldService';

export type PrivacySummaryTone = 'is-ok' | 'is-info' | 'is-warn' | 'is-err' | 'is-muted';

export interface AccountNetworkSummary {
  shortText: string;
  detailText: string;
  tone: PrivacySummaryTone;
}

export interface AccountFingerprintSummary {
  supported: boolean;
  shortText: string;
  detailText: string;
  tone: PrivacySummaryTone;
}

export interface FingerprintLoadState {
  status: 'idle' | 'loading' | 'ready' | 'stale' | 'error';
  error?: string;
}

const SUPPORTED_FINGERPRINT_TARGET_MAP: Partial<Record<PlatformId, string>> = {
  codex: 'codex',
  cursor: 'cursor',
  windsurf: 'windsurf',
  antigravity: 'antigravity',
  // 独立版本有各自的配置目录，不能写入同名主版本的文件。
  kiro: 'kiro',
  trae: 'trae',
};

import { PLATFORM_CAPABILITY_MATRIX } from './platformAdapters';

export function normalizeFingerprintPlatform(pid: PlatformId): string | null {
  const cap = PLATFORM_CAPABILITY_MATRIX[pid];
  if (cap) {
    return cap.supportsDeviceFingerprint ? (cap.deviceFingerprintTargetId ?? pid) : null;
  }
  return SUPPORTED_FINGERPRINT_TARGET_MAP[pid] ?? null;
}

export function formatProxyHostSafe(proxyUrl: string): string {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return '';
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    const parsed = new URL(withScheme);
    if (!parsed.hostname) return '';
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    // Strip credentials if URL constructor failed
    const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    const afterAt = withoutScheme.includes('@')
      ? withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
      : withoutScheme;
    return afterAt.split(/[/?#]/, 1)[0] || '';
  }
}

export function summarizeAccountNetwork(
  prof: AccountPrivacyProfile | undefined,
  flags: { conflict: boolean; sharedNormal: boolean; unsupported: boolean },
): AccountNetworkSummary {
  const hasCustomProxy = Boolean(prof?.useCustomProxy && prof?.proxyUrl?.trim());
  const proxyHost = hasCustomProxy ? formatProxyHostSafe(prof!.proxyUrl) : '';
  const testedIp = prof?.lastTestedIp?.trim() || '';
  const verified = Boolean(prof?.clientConnectionVerified);

  if (flags.unsupported) {
    return {
      shortText: '网络：代理不兼容',
      detailText: `当前设置的 SOCKS5 代理（${proxyHost || '自定义代理'}）不被此客户端支持，请点击改为 HTTP/HTTPS 代理或跟随电脑网络。`,
      tone: 'is-err',
    };
  }

  if (flags.conflict) {
    return {
      shortText: '网络：独立出口冲突',
      detailText: `此账号要求使用独立出口，但实测出口 IP${testedIp ? `（${testedIp}）` : ''}与其他账号相同。请点击检查代理配置。`,
      tone: 'is-err',
    };
  }

  if (hasCustomProxy) {
    if (verified) {
      return {
        shortText: testedIp ? `网络：独立代理 · ${testedIp}` : '网络：独立代理（已验证）',
        detailText: `已配置自定义代理 ${proxyHost || '已填写'}${testedIp ? `，实测出口 IP：${testedIp}` : ''}，且已确认客户端按此出口连接。`,
        tone: 'is-ok',
      };
    }
    if (flags.sharedNormal) {
      return {
        shortText: testedIp ? `网络：代理 · 共用 ${testedIp}` : '网络：代理（共用出口）',
        detailText: `已配置自定义代理 ${proxyHost || '已填写'}${testedIp ? `，实测出口 IP：${testedIp}` : ''}，当前与其他账号共用同一出口 IP（未开启独立出口要求）。`,
        tone: 'is-info',
      };
    }
    return {
      shortText: proxyHost ? `网络：独立代理 ${proxyHost}` : '网络：独立代理（待验证）',
      detailText: `已配置自定义代理 ${proxyHost || '已填写'}${testedIp ? `（上次测速 IP：${testedIp}）` : ''}，尚未确认客户端实际走该代理连接，点击可测速或核查。`,
      tone: 'is-warn',
    };
  }

  if (flags.sharedNormal) {
    return {
      shortText: testedIp ? `网络：跟随电脑 · ${testedIp}` : '网络：跟随电脑（共用）',
      detailText: `未单独设置代理，默认跟随本机系统网络${testedIp ? `（上次测速 IP：${testedIp}）` : ''}，与其他跟随本机的账号共用同一出口。`,
      tone: 'is-info',
    };
  }

  return {
    shortText: testedIp ? `网络：跟随电脑 · ${testedIp}` : '网络：跟随电脑',
    detailText: `未单独设置代理，默认跟随本机系统网络${testedIp ? `（上次测速 IP：${testedIp}）` : ''}。点击可为该账号单独配置代理。`,
    tone: 'is-muted',
  };
}

const IDE_STORAGE_FOLDER_MAP: Record<string, string> = {
  vscode: 'code',
  cursor: 'cursor',
  windsurf: 'windsurf',
  antigravity: 'antigravity',
  kiro: 'kiro',
  trae: 'trae',
};

export function hasAppliedFingerprintTarget(
  profile: FingerprintProfileView | null,
  normTarget: string,
): boolean {
  if (!profile || !Array.isArray(profile.appliedTargets) || profile.appliedTargets.length === 0) {
    return false;
  }
  const targetLower = normTarget.trim().toLowerCase();
  const ideFolder = IDE_STORAGE_FOLDER_MAP[targetLower];

  return profile.appliedTargets.some((raw) => {
    const entry = raw.trim().replace(/\\/g, '/').toLowerCase();
    if (!entry) return false;
    if (entry === targetLower) return true;
    if (targetLower === 'codex') {
      return (
        entry === '.codex/installation_id' ||
        entry.endsWith('/.codex/installation_id')
      );
    }
    if (ideFolder) {
      const suffix = `${ideFolder}/user/globalstorage/storage.json`;
      return entry === suffix || entry.endsWith(`/${suffix}`);
    }
    return false;
  });
}

function resolveLocalConfigStatus(profile: FingerprintProfileView | null): LocalConfigStatus {
  if (!profile) return 'not_checked';
  if (profile.localConfigStatus) return profile.localConfigStatus;
  if (profile.matchesLocalConfig === true) return 'matched';
  return 'not_checked';
}

export function summarizeAccountFingerprint(
  platformId: PlatformId,
  profile: FingerprintProfileView | null,
  syncOnSwitch: boolean,
  isActive = false,
  loadState?: FingerprintLoadState,
): AccountFingerprintSummary {
  const norm = normalizeFingerprintPlatform(platformId);
  if (!norm) {
    return {
      supported: false,
      shortText: '指纹：暂不支持',
      detailText: '当前平台暂不支持自动管理本机设备编号。',
      tone: 'is-muted',
    };
  }

  if (loadState?.status === 'error') {
    return {
      supported: true,
      shortText: '指纹：档案读取失败',
      detailText:
        '设备编号档案读取失败，当前无法确认此账号编号状态（原档案未被覆盖）：' +
        (loadState.error || '未知错误'),
      tone: 'is-err',
    };
  }

  const base = summarizeAccountFingerprintInner(norm, profile, syncOnSwitch, isActive);
  if (loadState?.status === 'stale') {
    return {
      supported: true,
      shortText: '指纹：缓存状态（最新读取失败）',
      detailText:
        `${base.detailText} 最新读取失败（${loadState.error || '未知错误'}），当前展示为历史缓存，请核查后重试。`,
      tone: 'is-warn',
    };
  }
  return base;
}

function summarizeAccountFingerprintInner(
  norm: string,
  profile: FingerprintProfileView | null,
  syncOnSwitch: boolean,
  isActive: boolean,
): AccountFingerprintSummary {

  const displayId = norm === 'codex' ? profile?.installationIdMasked : profile?.machineIdMasked;
  const appliedBefore = hasAppliedFingerprintTarget(profile, norm);
  const status = resolveLocalConfigStatus(profile);

  if (status === 'matched') {
    if (isActive) {
      return {
        supported: true,
        shortText: displayId ? `指纹：本机配置已确认 · ${displayId}` : '指纹：本机配置已确认',
        detailText:
          '已核对本机配置文件，当前写入的正是此账号的独立编号' +
          (displayId ? `（${displayId}）` : '') +
          '。客户端实际使用情况取决于是否已重启加载新配置。' +
          (syncOnSwitch ? '切号自动写入已开启。' : '自动切换已关闭，但当前文件仍保留此编号。'),
        tone: 'is-ok',
      };
    }
    return {
      supported: true,
      shortText: displayId ? `指纹：本机当前为此编号 · ${displayId}` : '指纹：本机当前为此编号',
      detailText:
        '已核对本机配置文件，当前写入的是此账号的独立编号' +
        (displayId ? `（${displayId}）` : '') +
        '，但此账号不是当前使用中账号，请核对账号与配置是否一致。',
      tone: 'is-warn',
    };
  }

  if (!profile && syncOnSwitch && isActive) {
    return {
      supported: true,
      shortText: '指纹：尚未分配（重新切号生效）',
      detailText:
        '当前账号尚未生成独立设备编号（可能在开启自动写入前已切号）。重新切一次此账号或在设备编号页重置即可生成并写入。',
      tone: 'is-warn',
    };
  }

  if (status === 'unreadable' || status === 'invalid' || (status === 'not_checked' && isActive && syncOnSwitch)) {
    const reason =
      status === 'unreadable'
        ? '本机配置文件读取失败，无法确认当前编号。'
        : status === 'invalid'
          ? '本机配置文件格式异常或编号无效，无法确认当前编号。'
          : '尚未完成本机配置文件核对（例如使用自定义目录或后端未返回核对结果），无法确认当前编号。';
    return {
      supported: true,
      shortText: '指纹：暂时无法确认',
      detailText: reason,
      tone: 'is-warn',
    };
  }

  if ((status === 'mismatched' || status === 'missing') && syncOnSwitch && isActive) {
    return {
      supported: true,
      shortText: '指纹：设备编号与预期不一致',
      detailText:
        status === 'missing'
          ? '当前已切到此账号，但未检测到对应的本机配置文件，尚未写入独立编号。'
          : appliedBefore
            ? '当前已切到此账号，但本机配置文件中的编号已不是该账号的独立编号' +
              (displayId ? `（${displayId}）` : '') +
              '（可能被其他操作或软件覆盖）。重新切一次此账号或在设备编号页核对即可写回。'
            : '当前已切到此账号，但本机配置文件中的编号与预期不一致。重新切一次此账号或在设备编号页查看详情。',
      tone: 'is-warn',
    };
  }

  if (syncOnSwitch && !isActive && (profile !== null || appliedBefore)) {
    return {
      supported: true,
      shortText: displayId ? `指纹：已分配编号 ${displayId}` : '指纹：已分配独立编号',
      detailText:
        '此账号已分配独立编号' +
        (displayId ? `（${displayId}）` : '') +
        '，当前本机配置为其他编号；下次切到此账号时会自动写入。',
      tone: 'is-info',
    };
  }

  if (syncOnSwitch) {
    return {
      supported: true,
      shortText: '指纹：独立编号（下次切号生效）',
      detailText:
        '已开启自动切换' +
        (displayId ? `，已分配独立编号（${displayId}）` : '') +
        '；下次切换到此账号时自动写入本机配置。点击可查看或重置编号。',
      tone: 'is-info',
    };
  }

  return {
    supported: true,
    shortText: '指纹：沿用当前配置',
    detailText: appliedBefore
      ? '自动切换已关闭。此账号曾写入过独立编号，切号时不会自动覆盖当前配置。'
      : '自动切换已关闭，切号时不改动软件设备编号。',
    tone: 'is-muted',
  };
}

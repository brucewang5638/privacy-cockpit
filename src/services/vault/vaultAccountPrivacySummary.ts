import type { PlatformId } from '../../types/platform';
import type { AccountPrivacyProfile } from '../../stores/useAccountPrivacyStore';
import type { FingerprintProfileView } from '../privacyShieldService';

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

const SUPPORTED_FINGERPRINT_TARGET_MAP: Partial<Record<PlatformId, string>> = {
  codex: 'codex',
  cursor: 'cursor',
  windsurf: 'windsurf',
  antigravity: 'antigravity',
  // 独立版本有各自的配置目录，不能写入同名主版本的文件。
  kiro: 'kiro',
  trae: 'trae',
};

export function normalizeFingerprintPlatform(pid: PlatformId): string | null {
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
  const profilePlatformNorm = normalizeFingerprintPlatform(profile.platformId as PlatformId);
  const ideFolder = IDE_STORAGE_FOLDER_MAP[targetLower];

  return profile.appliedTargets.some((raw) => {
    const entry = raw.trim().replace(/\\/g, '/').toLowerCase();
    if (!entry) return false;
    if (entry === targetLower) return true;
    if (targetLower === 'codex') {
      return (
        entry.includes('/.codex/installation_id') ||
        entry.endsWith('.codex/installation_id') ||
        (profilePlatformNorm === 'codex' && entry.endsWith('/installation_id'))
      );
    }
    if (ideFolder) {
      return (
        entry.includes(`/${ideFolder}/user/globalstorage/storage.json`) ||
        entry.endsWith(`${ideFolder}/user/globalstorage/storage.json`) ||
        (profilePlatformNorm === targetLower && entry.endsWith('/storage.json'))
      );
    }
    return false;
  });
}

export function summarizeAccountFingerprint(
  platformId: PlatformId,
  profile: FingerprintProfileView | null,
  syncOnSwitch: boolean,
  isActive = false,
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

  const displayId = norm === 'codex' ? profile?.installationIdMasked : profile?.machineIdMasked;
  const appliedBefore = hasAppliedFingerprintTarget(profile, norm);

  if (profile?.matchesLocalConfig === true) {
    return {
      supported: true,
      shortText: displayId ? `指纹：已写入 ${displayId}` : '指纹：已写入本机',
      detailText:
        '已核对本机配置文件，当前写入的正是此账号的独立编号' +
        (displayId ? `（${displayId}）` : '') +
        '。如对应软件切号前已在运行，重启后即使用此编号。' +
        (syncOnSwitch ? '切号自动写入已开启。' : '自动切换已关闭，但当前文件仍保留此编号。'),
      tone: 'is-ok',
    };
  }

  if (syncOnSwitch && isActive) {
    return {
      supported: true,
      shortText: '指纹：尚未写入本机',
      detailText: appliedBefore
        ? '当前已切到此账号，但本机配置文件中的编号已不是该账号的独立编号' +
          (displayId ? `（${displayId}）` : '') +
          '（可能被其他操作或软件覆盖）。重新切一次此账号或在设备编号页核对即可写回。'
        : '当前已切到此账号，但本机配置文件尚未写入它的独立编号（可能是开启自动写入前已切号，或切号时写入被跳过）。重新切一次此账号或在设备编号页查看详情。',
      tone: 'is-warn',
    };
  }

  if (appliedBefore && syncOnSwitch) {
    return {
      supported: true,
      shortText: displayId ? `指纹：独立编号 ${displayId}` : '指纹：独立编号（切号写回）',
      detailText:
        '此账号已分配独立编号' +
        (displayId ? `（${displayId}）` : '') +
        '，当前本机配置为其他编号；下次切到此账号时会自动写回。',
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
    shortText: '指纹：沿用本机',
    detailText: appliedBefore
      ? '自动切换已关闭。此账号曾写入过独立编号，当前本机配置已非此编号，切号时不会自动覆盖。'
      : '自动切换已关闭，切号时不改动软件设备编号。',
    tone: 'is-muted',
  };
}

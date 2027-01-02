import { identityMatches } from './accountImportIdentity';
import { selectedZedRecords } from './accountExport';
import { ALL_PLATFORM_IDS, type PlatformId } from '../types/platform';
import type { AccountPrivacyProfile } from '../stores/privacy/useAccountPrivacyStore';

type Policy = Pick<AccountPrivacyProfile, 'networkPolicy' | 'useCustomProxy' | 'proxyUrl' | 'telemetryBlocked'>;
interface Metadata { tags: string[]; note: string }
export interface TransferChoice { platformId: PlatformId; id: string; label: string; extras?: Metadata }
interface Entry extends TransferChoice { raw: string; policy?: Policy; groups?: string[] }
export interface TransferIO {
  exportOne(platform: PlatformId, id: string): Promise<string>;
  groupsFor?(platform: PlatformId, id: string): Promise<string[]>;
  restoreGroups?(platform: PlatformId, id: string, names: string[]): Promise<void>;
  settingsFor(account: TransferChoice): Policy | undefined;
  importOne(platform: PlatformId, raw: string): Promise<string>;
  restoreMetadata?(platform: PlatformId, id: string, metadata: Metadata): Promise<void>;
  restoreSettings(platform: PlatformId, id: string, label: string, policy: Policy): Promise<void>;
}

export const TRANSFER_SCHEMA = 'songsong.selected-accounts';
const encoder = new TextEncoder();
const limit = 64 * 1024 * 1024;
function encode(bytes: Uint8Array) {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x4000) parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x4000)));
  return btoa(parts.join(''));
}
function decode(text: string) {
  const data = atob(text);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}

// 格式版本固定派生参数。口令只用于本次操作，文件不依赖本机钥匙串。
async function keyFor(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// 只检查形状与归属，交给 Rust 的始终是原字符串，避免长整数经过 JS 后丢精度。
function exportedRow(id: string, raw: string) {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || typeof rows[0] !== 'object' ||
      Array.isArray(rows[0]) || (rows[0].id !== undefined && rows[0].id !== id)) {
    throw Error('无法确认唯一账号，请核对账号或在新电脑重新登录。');
  }
  return rows[0];
}

function readMetadata(row: Record<string, unknown>, fallback?: Metadata) {
  return { tags: row.tags ?? fallback?.tags ?? [],
    note: row.account_note ?? row.notes ?? row.note ?? fallback?.note ?? '' };
}

async function readSelected(io: TransferIO, platform: PlatformId, id: string) {
  const raw = await io.exportOne(platform, id);
  return platform === 'zed' ? selectedZedRecords(raw) : raw;
}

function checkEntries(entries: Entry[]) {
  if (!Array.isArray(entries) || !entries.length) throw Error('请先选择账号。');
  const seen = new Set<string>();
  for (const item of entries) {
    const { id, platformId, label, raw, policy } = item;
    const key = platformId + ':' + id;
    if (!ALL_PLATFORM_IDS.includes(platformId) || !id || typeof id !== 'string' ||
        typeof label !== 'string' || typeof raw !== 'string' || seen.has(key)) throw Error('账号清单无效。');
    seen.add(key);
    exportedRow(id, raw);
    if (item.groups !== undefined && (!Array.isArray(item.groups) ||
        item.groups.some(name => typeof name !== 'string' || !name.trim() || name !== name.trim()) ||
        new Set(item.groups).size !== item.groups.length)) throw Error('账号分组无法唯一确认。');
    if (item.extras && (!Array.isArray(item.extras.tags) ||
        item.extras.tags.some(tag => typeof tag !== 'string') || typeof item.extras.note !== 'string')) {
      throw Error('标签或备注格式错误。');
    }
    if (policy && (!['standard', 'dedicated_egress'].includes(policy.networkPolicy) ||
        typeof policy.useCustomProxy !== 'boolean' || typeof policy.proxyUrl !== 'string' ||
        policy.proxyUrl.includes('@') || typeof policy.telemetryBlocked !== 'boolean')) throw Error('账号配置格式错误。');
  }
}

export async function createTransport(accounts: TransferChoice[], password: string, io: TransferIO) {
  if (password.trim().length < 10) throw Error('请设置至少 10 位的迁移口令。');
  const unique = new Map(accounts.map(item => [item.platformId + ':' + item.id, item]));
  const entries: Entry[] = [];
  for (const { id, platformId, label, extras } of unique.values()) {
    const raw = await readSelected(io, platformId, id);
    const policy = io.settingsFor({ id, platformId, label });
    // 优先使用本次从磁盘导出的值，防止过期的界面摘要覆盖后端最新备注。
    const row = exportedRow(id, raw);
    const { tags, note } = readMetadata(row, extras);
    if (!Array.isArray(tags) || typeof note !== 'string') throw Error('标签或备注格式错误。');
    // 只转移当前账号所属的分组名，不能导出其他成员的标识或整组策略。
    const groups = await io.groupsFor?.(platformId, id);
    entries.push({ id, platformId, label, raw, policy, groups, extras: extras && { tags, note } });
  }
  checkEntries(entries);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv },
    await keyFor(password, salt), encoder.encode(JSON.stringify(entries)));
  const json = JSON.stringify({ schema: TRANSFER_SCHEMA, version: 1, salt: encode(salt), iv: encode(iv),
    payload: encode(new Uint8Array(ciphertext)) });
  if (json.length > limit) throw Error('迁移包超过 64 MB，请分批导出。');
  return json;
}

export async function openTransport(json: string, password: string): Promise<Entry[]> {
  if (json.length > limit) throw Error('迁移包超过 64 MB。');
  try {
    const data = JSON.parse(json);
    if (data.schema !== TRANSFER_SCHEMA || data.version !== 1) throw Error();
    const salt = decode(data.salt);
    const iv = decode(data.iv);
    if (salt.length !== 16 || iv.length !== 12) throw Error();
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv },
      await keyFor(password, salt), decode(data.payload));
    const entries = JSON.parse(new TextDecoder().decode(clear));
    checkEntries(entries);
    return entries;
  } catch {
    throw Error('无法解锁，请核对迁移口令、文件版本和完整性。');
  }
}

function equalField(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) && equalField(Reflect.get(a, key), Reflect.get(b, key)));
}

// 对比账号自带的静态配置。额度、令牌刷新时间与本机验证结果均不作为跨机一致的依据。
function configurationDifferences(source: Record<string, unknown>, actual: Record<string, unknown>) {
  const groups: [string, string[]][] = [
    ['凭据', ['openai_api_key', 'api_key', 'account_password', 'two_factor_secret']],
    ['供应商', ['api_provider_mode', 'api_provider_name', 'api_base_url', 'api_provider_website',
      'api_provider_api_key_url', 'api_key_field', 'api_extra_env', 'api_wire_api', 'api_auth_scheme']],
    ['模型', ['api_model_catalog', 'api_model_mappings', 'api_model_context_windows', 'api_sync_model_catalog_to_codex',
      'api_supports_websockets', 'api_supports_vision', 'api_responses_tools', 'api_model_vision_support',
      'api_model_audio_support', 'api_vision_routing_model', 'api_instance_access_mode', 'api_startup_model', 'desktop_gateway_models']],
    ['账号资料', ['account_name', 'phone_number', 'mail_url']],
  ];
  return groups.filter(([, keys]) => keys.some(key => source[key] != null && !equalField(source[key], actual[key])))
    .map(([name]) => name);
}

export async function restoreTransport(entries: Entry[], io: TransferIO) {
  checkEntries(entries);
  const targets = new Set<string>();
  const warnings: string[] = [];
  for (const entry of entries) {
    const { platformId, label, raw, policy } = entry;
    let id: string;
    try {
      id = await io.importOne(platformId, raw);
      if (!id) throw Error();
      const target = platformId + ':' + id;
      if (targets.has(target)) {
        warnings.push(label + ' 被平台合并到已导入账号，未再次覆盖标签和配置，请检查登录状态。');
        continue;
      }
      const source = exportedRow(entry.id, raw);
      const actual = exportedRow(id, await readSelected(io, platformId, id));
      if (!identityMatches(source, actual)) {
        warnings.push(label + ' 导入后身份不一致，未继续写入标签或网络设置。请核对目标账号。');
        continue;
      }
      const differences = configurationDifferences(source, actual);
      if (differences.length) warnings.push(label + ' 的' + differences.join('、') + '配置与源端不同，请核对。');
      targets.add(target);
    } catch {
      warnings.push(label + ' 导入后身份未确认，可能已经写入。请先核对账号列表。');
      continue;
    }
    // 导入器可能合并到本机既有账号。仅使用本次返回的 ID，避免把策略写给同名账号。
    if (entry.extras) {
      try {
        if (!io.restoreMetadata) throw Error();
        await io.restoreMetadata(platformId, id, entry.extras);
        // 部分导入器会重建账号或丢弃字段，必须按新 ID 复读，不能只看写入接口是否成功。
        const actual = readMetadata(exportedRow(id, await readSelected(io, platformId, id)));
        if (actual.note !== entry.extras.note || JSON.stringify(actual.tags) !== JSON.stringify(entry.extras.tags)) {
          throw Error('标签或备注复核失败');
        }
      } catch { warnings.push(label + ' 已导入，但标签或备注未能核实。'); }
    }
    if (entry.groups !== undefined) {
      try {
        if (!io.restoreGroups) throw Error();
        await io.restoreGroups(platformId, id, entry.groups);
      } catch { warnings.push(label + ' 的分组未完整恢复，请检查同名分组。'); }
    }
    if (policy) {
      try { await io.restoreSettings(platformId, id, label, policy); }
      catch { warnings.push(label + ' 已导入，但网络或隐私配置未完整恢复，请重新核对。'); }
    }
  }
  return { imported: targets.size, warnings };
}

import type { CodexInstanceGatewayView } from '../types/codexLocalAccess';

type GatewayHealth = Pick<CodexInstanceGatewayView, 'status' | 'lastError'>;

/** A stopped gateway is normal after an explicit stop; retained failures still count. */
export function summarizeCodexInstanceGateways(gateways: readonly GatewayHealth[] | null | undefined) {
  const list = Array.isArray(gateways) ? gateways : [];
  return {
    total: list.length,
    running: list.filter((gateway) => gateway.status === 'running').length,
    issues: list.filter((gateway) => gateway.status === 'unreachable'
      || gateway.status === 'portConflict' || Boolean(gateway.lastError?.trim())).length,
  };
}

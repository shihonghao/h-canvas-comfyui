import type { AuthMode } from "../types";

type VaultEntry = {
  base: string;
  mode: AuthMode;
  token: string;
};

/**
 * 纯内存凭据保险箱：
 * - 绝不写入 ctx.storage / localStorage / sessionStorage / providerConfig
 * - 插件停用、卸载或页面刷新时自动清零
 */
const vault = new Map<string, VaultEntry>();
const listeners = new Set<() => void>();
let revision = 0;

function emit() {
  revision += 1;
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function setChannelToken(channelId: string, base: string, mode: AuthMode, token: string) {
  if (!channelId) return;
  if (mode === "none" || !token) {
    if (vault.delete(channelId)) emit();
    return;
  }
  vault.set(channelId, { base: base.trim().replace(/\/+$/, ""), mode, token });
  emit();
}

export function getChannelToken(channelId: string, base?: string, mode?: AuthMode): string {
  const entry = vault.get(channelId);
  if (!entry) return "";
  if (mode && entry.mode !== mode) return "";
  if (base !== undefined) {
    const normalized = base.trim().replace(/\/+$/, "");
    if (entry.base && normalized && entry.base !== normalized) return "";
  }
  return entry.token;
}

export function hasChannelToken(channelId: string, base?: string, mode?: AuthMode): boolean {
  return Boolean(getChannelToken(channelId, base, mode));
}

export function clearChannelToken(channelId: string) {
  if (vault.delete(channelId)) emit();
}

export function clearAllTokens() {
  const had = vault.size > 0;
  vault.clear();
  if (had) emit();
}

/**
 * 按宿主当前活跃渠道列表清理凭据保险箱：
 * - 已删除的 channelId 立即清除
 * - 仍存在但规范化 baseUrl 或 authMode 已变化的 channelId 立即清除，防止跨主机泄漏旧令牌
 */
export function pruneVaultForChannels(liveMap: ReadonlyMap<string, { base: string; mode: AuthMode }>) {
  let changed = false;
  for (const [channelId, entry] of [...vault.entries()]) {
    const live = liveMap.get(channelId);
    if (!live || live.mode === "none" || live.mode !== entry.mode || live.base !== entry.base) {
      vault.delete(channelId);
      changed = true;
    }
  }
  if (changed) emit();
}

export function getVaultRevision() {
  return revision;
}

export function subscribeVault(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

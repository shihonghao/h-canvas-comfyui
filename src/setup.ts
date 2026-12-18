import { clearAllTokens } from "./store/credential-vault";
import { disposeWorkspaceStore, initWorkspaceStore } from "./store/workspace-store";
import type { PluginContext } from "./types";

/**
 * 插件启动与销毁生命周期：
 * - 初始化工作流与任务持久化存储
 * - 停用/卸载时立即清空纯内存凭据保险箱并释放订阅
 */
export async function setup(ctx: PluginContext): Promise<() => void> {
  await initWorkspaceStore(ctx.storage);
  return () => {
    clearAllTokens();
    disposeWorkspaceStore();
  };
}

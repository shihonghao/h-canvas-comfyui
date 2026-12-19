import { useSyncExternalStore } from "react";
import { address, assertNoWorkflowCredentials, inferDefaultSlots } from "../core/index.mjs";
import { pruneVaultForChannels } from "./credential-vault";
import {
  readAuthMode,
  type ChannelProviderModel,
  type ComfyAcceptedJob,
  type ComfyChannelMeta,
  type ComfyWorkflowRecord,
  type ModelChannelSnapshot,
  type PluginStorage,
} from "../types";

const WORKFLOWS_KEY = "workflows_v2";
const JOBS_KEY = "jobs_v2";
const CHANNELS_KEY = "channels_mirror_v2";
const MAX_JOBS = 100;

export type WorkspaceState = {
  ready: boolean;
  workflows: ComfyWorkflowRecord[];
  jobs: ComfyAcceptedJob[];
  channels: ComfyChannelMeta[];
  /** 仅包含经宿主 onChannelsSync 确认的当前活跃渠道，供监控微件使用 */
  liveChannels: ComfyChannelMeta[];
  hasLiveSync: boolean;
};

let storageRef: PluginStorage | null = null;
let state: WorkspaceState = {
  ready: false,
  workflows: [],
  jobs: [],
  channels: [],
  liveChannels: [],
  hasLiveSync: false,
};

function sanitizeChannelBaseUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    return address(raw);
  } catch {
    return "";
  }
}

let writeQueue: Promise<unknown> = Promise.resolve();
let jobWriteQueue: Promise<unknown> = Promise.resolve();
let channelPersistTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<() => void>();

function emit() {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // keep other subscribers alive
    }
  }
}

function setState(next: Partial<WorkspaceState>) {
  state = { ...state, ...next };
  emit();
}

export function getWorkspaceState(): WorkspaceState {
  return state;
}

export function subscribeWorkspace(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkspaceState(): WorkspaceState {
  return useSyncExternalStore(subscribeWorkspace, getWorkspaceState, getWorkspaceState);
}

function normalizeStoredWorkflow(raw: any): ComfyWorkflowRecord | null {
  if (!raw || typeof raw !== "object" || !raw.id || !raw.graph || typeof raw.graph !== "object") return null;
  const inferred = inferDefaultSlots(raw.graph);
  // 旧记录和手动解绑都保持未绑定，不在读取时重新推断负向槽位。
  const negative = raw.slots?.negative;
  const hasNegative = Array.isArray(negative) && negative.length === 2 &&
    negative.every((part) => typeof part === "string" && part.length > 0);
  const slots = raw.slots && typeof raw.slots === "object"
    ? {
        prompt: Array.isArray(raw.slots.prompt) ? raw.slots.prompt : inferred.slots.prompt,
        ...(hasNegative ? { negative } : {}),
        images: Array.isArray(raw.slots.images) ? raw.slots.images : inferred.slots.images,
        output: typeof raw.slots.output === "string" ? raw.slots.output : inferred.slots.output,
        ...(raw.slots.width ? { width: raw.slots.width } : {}),
        ...(raw.slots.height ? { height: raw.slots.height } : {}),
        ...(raw.slots.seed ? { seed: raw.slots.seed } : {}),
        ...(raw.slots.step ? { step: raw.slots.step } : {}),
      }
    : {
        prompt: raw.prompt ? JSON.parse(raw.prompt) : inferred.slots.prompt,
        images: raw.image ? [JSON.parse(raw.image)] : inferred.slots.images,
        output: raw.output || inferred.slots.output,
      };
  return {
    id: String(raw.id),
    channelId: String(raw.channelId || ""),
    name: String(raw.name || "未命名工作流"),
    description: typeof raw.description === "string" ? raw.description : "",
    category: slots.images.length > 0 ? "i2i" : "t2i",
    isDefault: Boolean(raw.isDefault),
    graph: raw.graph,
    originalGraph: raw.originalGraph && typeof raw.originalGraph === "object" ? raw.originalGraph : structuredClone(raw.graph),
    slots,
    negativePrompt: typeof raw.negativePrompt === "string" ? raw.negativePrompt : "",
    overrideSize: Boolean(raw.overrideSize),
    randomizeSeed: raw.randomizeSeed !== undefined ? Boolean(raw.randomizeSeed) : true,
    confirmed: Boolean(raw.confirmed),
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
  };
}

/**
 * 插件 setup 阶段挂载持久化存储并加载历史工作流与任务。
 */
export async function initWorkspaceStore(storage: PluginStorage): Promise<void> {
  storageRef = storage;
  const [rawWorkflows, rawJobs, rawChannels] = await Promise.all([
    storage.get<ComfyWorkflowRecord[]>(WORKFLOWS_KEY).catch(() => null),
    storage.get<ComfyAcceptedJob[]>(JOBS_KEY).catch(() => null),
    storage.get<ComfyChannelMeta[]>(CHANNELS_KEY).catch(() => null),
  ]);

  let workflows = Array.isArray(rawWorkflows)
    ? rawWorkflows.map(normalizeStoredWorkflow).filter((w): w is ComfyWorkflowRecord => Boolean(w))
    : [];

  let jobs = Array.isArray(rawJobs) ? rawJobs : [];
  let dirtyMirrorCleaned = false;
  const channels = Array.isArray(rawChannels)
    ? rawChannels
        .filter((c) => c && typeof c.id === "string" && c.id)
        .map((c) => {
          const rawUrl = String(c.baseUrl || "");
          const safeUrl = sanitizeChannelBaseUrl(rawUrl);
          if (rawUrl && safeUrl !== rawUrl) dirtyMirrorCleaned = true;
          return {
            id: String(c.id),
            name: String(c.name || "ComfyUI"),
            baseUrl: safeUrl,
            authMode: readAuthMode({ authMode: c.authMode }),
          };
        })
    : [];

  // 兼容平滑读取 v1 旧存储（仅只读迁移，不破坏旧键）
  if (!workflows.length) {
    const legacy = await storage.get<{ base?: string; flows?: any[] }>("config").catch(() => null);
    if (Array.isArray(legacy?.flows) && legacy.flows.length) {
      workflows = legacy.flows
        .map((f) => normalizeStoredWorkflow({ ...f, channelId: channels[0]?.id || "" }))
        .filter((w): w is ComfyWorkflowRecord => Boolean(w));
    }
  }
  if (!jobs.length) {
    const legacyJobs = await storage.get<any[]>("jobs").catch(() => null);
    if (Array.isArray(legacyJobs) && legacyJobs.length) {
      jobs = legacyJobs.map((j) => ({
        promptId: String(j.id || j.promptId || ""),
        channelId: String(j.channelId || ""),
        workflowId: String(j.flow || j.workflowId || ""),
        workflowName: String(j.model || j.workflowName || "ComfyUI 工作流"),
        baseUrl: String(j.base || j.baseUrl || ""),
        status: "submitted" as const,
        createdAt: String(j.time || j.createdAt || new Date().toISOString()),
      })).filter((j) => j.promptId);
    }
  }

  // 若宿主已通过 onChannelsSync 同步过活跃渠道，以 liveChannels 为准；否则合并安全镜像
  const mergedChannels = state.hasLiveSync ? [...state.liveChannels] : [...channels];
  if (!state.hasLiveSync) {
    for (const existing of state.channels) {
      const idx = mergedChannels.findIndex((c) => c.id === existing.id);
      if (idx >= 0) mergedChannels[idx] = existing;
      else mergedChannels.push(existing);
    }
  }

  setState({
    ready: true,
    workflows,
    jobs,
    channels: mergedChannels,
  });

  if (dirtyMirrorCleaned || state.hasLiveSync) {
    scheduleChannelPersist();
  }
}

export function disposeWorkspaceStore() {
  if (channelPersistTimer) {
    clearTimeout(channelPersistTimer);
    channelPersistTimer = null;
  }
  storageRef = null;
  state = { ready: false, workflows: [], jobs: [], channels: [], liveChannels: [], hasLiveSync: false };
  emit();
}

function scheduleChannelPersist() {
  if (!storageRef) return;
  if (channelPersistTimer) clearTimeout(channelPersistTimer);
  const targetStorage = storageRef;
  channelPersistTimer = setTimeout(() => {
    channelPersistTimer = null;
    if (storageRef !== targetStorage) return;
    void targetStorage.set(CHANNELS_KEY, state.channels).catch(() => {});
  }, 120);
}

/**
 * 接收宿主 onChannelsSync 下发的当前活跃 ComfyUI 渠道快照：
 * - 严格按 address() 过滤合法地址，非法地址绝不入镜像
 * - 对被删除或切换主机/鉴权模式的渠道立即清理纯内存凭据保险箱
 * - 同步更新 liveChannels 与持久化镜像，保留 workflows_v2 以防误删丢失
 */
export function syncLiveChannels(hostChannels: readonly ModelChannelSnapshot[]) {
  const nextLive: ComfyChannelMeta[] = [];
  const vaultMap = new Map<string, { base: string; mode: ComfyChannelMeta["authMode"] }>();
  for (const ch of hostChannels || []) {
    if (!ch?.id) continue;
    const authMode = readAuthMode(ch.providerConfig);
    const safeBase = sanitizeChannelBaseUrl(ch.baseUrl);
    nextLive.push({
      id: ch.id,
      name: ch.name || "ComfyUI",
      baseUrl: safeBase,
      authMode,
    });
    vaultMap.set(ch.id, { base: safeBase, mode: authMode });
  }

  pruneVaultForChannels(vaultMap);

  let nextWorkflows = state.workflows;
  if (nextLive.length > 0 && state.workflows.some((w) => !w.channelId)) {
    nextWorkflows = state.workflows.map((w) => (w.channelId ? w : { ...w, channelId: nextLive[0].id }));
    if (storageRef) void storageRef.set(WORKFLOWS_KEY, nextWorkflows).catch(() => {});
  }

  setState({
    liveChannels: nextLive,
    hasLiveSync: true,
    channels: nextLive,
    workflows: nextWorkflows,
  });
  scheduleChannelPersist();
}

/**
 * 同步单个宿主渠道的非敏感公开元数据（仅在地址合法时写入 baseUrl，绝不存非法地址或令牌）。
 */
export function syncChannelMeta(channel: ModelChannelSnapshot) {
  if (!channel?.id) return;
  const safeBase = sanitizeChannelBaseUrl(channel.baseUrl);
  const existing = state.channels.find((c) => c.id === channel.id);
  const nextMeta: ComfyChannelMeta = {
    id: channel.id,
    name: channel.name || "ComfyUI",
    baseUrl: safeBase || (channel.baseUrl?.trim() ? existing?.baseUrl || "" : ""),
    authMode: readAuthMode(channel.providerConfig),
  };
  const idx = state.channels.findIndex((c) => c.id === nextMeta.id);
  if (idx >= 0) {
    const cur = state.channels[idx];
    if (cur.name === nextMeta.name && cur.baseUrl === nextMeta.baseUrl && cur.authMode === nextMeta.authMode) {
      return;
    }
    const nextList = state.channels.slice();
    nextList[idx] = nextMeta;
    const nextLive = state.hasLiveSync
      ? state.liveChannels.map((c) => (c.id === nextMeta.id ? nextMeta : c))
      : state.liveChannels;
    setState({ channels: nextList, liveChannels: nextLive });
  } else if (!state.hasLiveSync) {
    let nextWorkflows = state.workflows;
    if (state.channels.length === 0 && state.workflows.some((w) => !w.channelId)) {
      nextWorkflows = state.workflows.map((w) => (w.channelId ? w : { ...w, channelId: nextMeta.id }));
      if (storageRef) void storageRef.set(WORKFLOWS_KEY, nextWorkflows).catch(() => {});
    }
    setState({ channels: [...state.channels, nextMeta], workflows: nextWorkflows });
  }
  scheduleChannelPersist();
}

function persistWorkflows(nextWorkflows: ComfyWorkflowRecord[]): Promise<void> {
  const storage = storageRef;
  const write = writeQueue.then(async () => {
    if (storage) {
      await storage.set(WORKFLOWS_KEY, nextWorkflows);
    }
    setState({ workflows: nextWorkflows });
  });
  writeQueue = write.catch(() => {});
  return write;
}

export function getWorkflowsByChannel(channelId: string): ComfyWorkflowRecord[] {
  return state.workflows.filter((w) => w.channelId === channelId);
}

export function findWorkflow(channelId: string, workflowId: string): ComfyWorkflowRecord | undefined {
  return state.workflows.find((w) => w.channelId === channelId && w.id === workflowId);
}

/**
 * 供宿主 builtin:channel-providers.listModels 同步调用：
 * 仅返回该渠道下已人工核对确认（confirmed: true）的工作流，默认工作流排在前面。
 */
export function getProviderModelsForChannel(channel: ModelChannelSnapshot): ChannelProviderModel[] {
  syncChannelMeta(channel);
  const confirmed = state.workflows
    .filter((w) => w.channelId === channel.id && w.confirmed && w.slots.prompt[0] && w.slots.output)
    .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)) || b.updatedAt - a.updatedAt);

  return confirmed.map((w) => ({
    id: w.id,
    label: w.name,
    capability: "image",
    supportsNegativePrompt: Boolean(w.slots.negative),
    groupLabel: w.category === "i2i" ? "图生图" : "文生图",
  }));
}

export async function saveWorkflowRecord(record: ComfyWorkflowRecord): Promise<void> {
  assertNoWorkflowCredentials(record.graph);
  if (record.originalGraph) assertNoWorkflowCredentials(record.originalGraph);
  const normalized: ComfyWorkflowRecord = {
    ...record,
    category: record.slots.images.length > 0 ? "i2i" : "t2i",
    isDefault: record.confirmed ? Boolean(record.isDefault) : false,
    updatedAt: Date.now(),
  };
  let next = state.workflows.filter((w) => w.id !== normalized.id);
  if (normalized.isDefault) {
    next = next.map((w) =>
      w.channelId === normalized.channelId && w.category === normalized.category
        ? { ...w, isDefault: false }
        : w,
    );
  }
  next = [normalized, ...next];
  await persistWorkflows(next);
}

export async function deleteWorkflowRecord(workflowId: string): Promise<void> {
  const next = state.workflows.filter((w) => w.id !== workflowId);
  await persistWorkflows(next);
}

export async function setDefaultWorkflow(channelId: string, workflowId: string): Promise<void> {
  const target = state.workflows.find((w) => w.channelId === channelId && w.id === workflowId);
  if (!target || !target.confirmed) return;
  const next = state.workflows.map((w) => {
    if (w.channelId !== channelId || w.category !== target.category) return w;
    return { ...w, isDefault: w.id === workflowId };
  });
  await persistWorkflows(next);
}

/**
 * 串行持久化已受理任务（prompt_id），确保落盘成功才继续轮询；若存储失败则抛错阻断。
 */
export function recordAcceptedJob(job: ComfyAcceptedJob): Promise<void> {
  const storage = storageRef;
  const write = jobWriteQueue.then(async () => {
    const existing = storage ? (await storage.get<ComfyAcceptedJob[]>(JOBS_KEY)) || state.jobs : state.jobs;
    const deduped = existing.filter((item) => item.channelId !== job.channelId || item.baseUrl !== job.baseUrl || item.promptId !== job.promptId);
    const next = [job, ...deduped].slice(0, MAX_JOBS);
    if (storage) {
      await storage.set(JOBS_KEY, next);
    }
    setState({ jobs: next });
  });
  jobWriteQueue = write.catch(() => {});
  return write;
}

export function updateJobStatus(channelId: string, baseUrl: string, promptId: string, status: ComfyAcceptedJob["status"]): Promise<void> {
  const storage = storageRef;
  const write = jobWriteQueue.then(async () => {
    const next = state.jobs.map((j) => (j.channelId === channelId && j.baseUrl === baseUrl && j.promptId === promptId ? { ...j, status } : j));
    if (storage) {
      await storage.set(JOBS_KEY, next);
    }
    setState({ jobs: next });
  });
  jobWriteQueue = write.catch(() => {});
  return write.catch(() => {});
}

export function getJobsByChannel(channelId: string, baseUrl: string): ComfyAcceptedJob[] {
  const base = sanitizeChannelBaseUrl(baseUrl);
  return state.jobs.filter((j) => j.channelId === channelId && base && sanitizeChannelBaseUrl(j.baseUrl) === base);
}

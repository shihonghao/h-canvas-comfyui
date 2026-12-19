import type { ComponentType, ReactNode } from "react";

export type AuthMode = "none" | "bearer" | "key";

export type ComfyNode = {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string; [k: string]: unknown };
};

export type ComfyGraph = Record<string, ComfyNode>;

export type SlotPair = [nodeId: string, inputKey: string];

export type ComfyWorkflowSlots = {
  prompt: SlotPair;
  negative?: SlotPair;
  images: SlotPair[];
  mask?: SlotPair;
  output: string;
  width?: SlotPair;
  height?: SlotPair;
  seed?: SlotPair;
  step?: SlotPair;
};

export type ComfyWorkflowRecord = {
  id: string;
  channelId: string;
  name: string;
  description?: string;
  category: "t2i" | "i2i";
  isDefault?: boolean;
  graph: ComfyGraph;
  originalGraph: ComfyGraph;
  slots: ComfyWorkflowSlots;
  negativePrompt?: string;
  overrideSize: boolean;
  randomizeSeed: boolean;
  confirmed: boolean;
  updatedAt: number;
};

export type ComfyAcceptedJob = {
  promptId: string;
  channelId: string;
  workflowId: string;
  workflowName: string;
  outputNodeId?: string;
  baseUrl: string;
  status: "submitted" | "completed" | "failed" | "timeout" | "cancelled";
  createdAt: string;
};

/** 仅保存公开非敏感渠道元数据，绝不存令牌 */
export type ComfyChannelMeta = {
  id: string;
  name: string;
  baseUrl: string;
  authMode: AuthMode;
};

export type PluginStorage = {
  get<T = unknown>(key: string): Promise<T | null | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
};

export type CanvasScope = { projectId: string; signal: AbortSignal };

export type PluginContext = {
  readonly id: string;
  readonly signal: AbortSignal;
  readonly storage: PluginStorage;
  onDispose: (cleanup: () => void | Promise<void>) => () => void;
};

export type ModelChannelSnapshot = {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly providerId?: string;
  readonly providerConfig?: Readonly<Record<string, unknown>>;
};

export type ChannelProviderModel = {
  id: string;
  label: string;
  capability: "image" | "video" | "text" | "audio";
  groupLabel?: string;
  supportsNegativePrompt: boolean;
};

export type ChannelExecutionProgress = {
  phase: "uploading" | "queued" | "running";
  percent?: number;
  label?: string;
};

export type ChannelProviderEditorProps = {
  ctx: PluginContext;
  channel: ModelChannelSnapshot;
  onChange: (patch: { name?: string; baseUrl?: string; providerConfig?: Record<string, unknown> }) => void;
  onCloseSettings: () => void;
};

export type ChannelProviderImageInput = {
  channel: ModelChannelSnapshot;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  systemPrompt?: string;
  images: string[];
  options: {
    size?: string;
    ratio?: string;
    resolution?: string;
    quality?: string;
    count: number;
    background?: string;
  };
  signal?: AbortSignal;
  onProgress?: (progress: ChannelExecutionProgress) => void;
};

export type PluginChannelProvider = {
  title: string;
  description?: string;
  icon?: ReactNode;
  createDefaultChannel?: () => { name?: string; baseUrl?: string; providerConfig?: Record<string, unknown> };
  authMode: "optional" | "managed";
  listModels: (channel: ModelChannelSnapshot) => readonly ChannelProviderModel[];
  subscribe?: (listener: () => void) => () => void;
  onChannelsSync?: (channels: readonly ModelChannelSnapshot[]) => void;
  validateModel?: (channel: ModelChannelSnapshot, modelId: string) => string | null;
  Editor: ComponentType<ChannelProviderEditorProps>;
  generateImages?: (input: ChannelProviderImageInput) => Promise<string[]>;
};

export function readAuthMode(providerConfig?: Readonly<Record<string, unknown>>): AuthMode {
  const raw = providerConfig?.authMode;
  if (raw === "bearer" || raw === "key") return raw;
  return "none";
}

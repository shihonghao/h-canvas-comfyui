import { Dropdown } from "./dropdown";
import { findModelParamNodes, findStepNode } from "../core/index.mjs";
import type { ComfyWorkflowRecord } from "../types";
import { RefreshIcon, SlidersIcon } from "./icons";

export type RemoteModelOption = {
  name: string;
  size?: number;
};

export type RemoteModelCache = Record<
  string,
  {
    status: "idle" | "loading" | "ok" | "error";
    items: RemoteModelOption[];
    error?: string;
  }
>;

type ModelParamCardsProps = {
  workflow: ComfyWorkflowRecord;
  channelName: string;
  modelCache: RemoteModelCache;
  onRefreshModels: () => void;
  onUpdateNodeInput: (nodeId: string, inputKey: string, value: unknown) => void;
  onChangeDescription: (description: string) => void;
};

export function formatBytes(bytes?: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function modelCacheKey(category: string, classType: string, inputKey: string): string {
  return `${category}::${classType}::${inputKey}`;
}

export function ModelParamCards({
  workflow,
  channelName,
  modelCache,
  onRefreshModels,
  onUpdateNodeInput,
  onChangeDescription,
}: ModelParamCardsProps) {
  const stepNode = findStepNode(workflow.graph);
  const modelNodes = findModelParamNodes(workflow.graph);

  const anyLoading = modelNodes.some((m) => modelCache[modelCacheKey(m.category, m.classType, m.inputKey)]?.status === "loading");

  return (
    <section className="hcc-card">
      <div className="hcc-row">
        <strong className="hcc-row" style={{ fontSize: 15 }}>
          <SlidersIcon size={16} />
          常用参数
        </strong>
        <button
          type="button"
          className="hcc-btn hcc-btn-outline hcc-btn-tiny hcc-push"
          disabled={anyLoading || !modelNodes.length}
          onClick={onRefreshModels}
        >
          <RefreshIcon size={13} />
          {anyLoading ? "加载中…" : "刷新权重"}
        </button>
      </div>

      {/* 采样步数 */}
      <div className="hcc-row">
        <span style={{ fontSize: 13 }}>采样步数</span>
        {stepNode ? (
          <>
            <span className="hcc-small hcc-muted">
              #{stepNode.nodeId} · {stepNode.inputKey}
            </span>
            <input
              type="number"
              min={1}
              max={500}
              aria-label="采样步数"
              className="hcc-input hcc-push"
              style={{ width: 96 }}
              value={stepNode.currentValue}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 1) {
                  onUpdateNodeInput(stepNode.nodeId, stepNode.inputKey, Math.round(n));
                }
              }}
            />
          </>
        ) : (
          <span className="hcc-small hcc-muted hcc-push">未识别到采样步数节点</span>
        )}
      </div>

      <hr className="hcc-hr" />

      <div className="hcc-row">
        <strong className="hcc-small">远端模型权重</strong>
        <span className="hcc-small hcc-muted hcc-push hcc-cut">{channelName}</span>
      </div>

      {modelNodes.length === 0 ? (
        <div className="hcc-small hcc-muted">未识别到模型权重加载节点（Checkpoint / UNet / CLIP / VAE / LoRA）</div>
      ) : (
        <div className="hcc-grid-2">
          {modelNodes.map((m) => {
            const key = modelCacheKey(m.category, m.classType, m.inputKey);
            const entry = modelCache[key];
            const items = entry?.items ?? [];
            const currentItem = items.find((it) => it.name === m.currentValue);
            const sizeText = formatBytes(currentItem?.size);

            return (
              <div key={`${m.nodeId}:${m.inputKey}`} className="hcc-weight-card">
                <div className="hcc-row">
                  <strong className="hcc-small">{m.label}</strong>
                  <span className="hcc-small hcc-muted">#{m.nodeId}</span>
                  {sizeText ? <span className="hcc-small hcc-muted hcc-push">{sizeText}</span> : null}
                </div>

                {entry?.status === "loading" ? (
                  <div className="hcc-skel" aria-label="权重列表加载中" />
                ) : entry?.status === "error" ? (
                  <div className="hcc-col hcc-gap-sm">
                    <div className="hcc-small hcc-red hcc-cut" title={entry.error}>
                      拉取失败：{entry.error || "无法连接服务"}
                    </div>
                    <div className="hcc-row">
                      <input
                        className="hcc-input hcc-mono hcc-grow"
                        value={m.currentValue}
                        aria-label={`${m.label} 权重文件名`}
                        onChange={(e) => onUpdateNodeInput(m.nodeId, m.inputKey, e.target.value)}
                      />
                      <button
                        type="button"
                        className="hcc-btn hcc-btn-outline hcc-btn-tiny"
                        onClick={onRefreshModels}
                      >
                        重试
                      </button>
                    </div>
                  </div>
                ) : (
                  <Dropdown
                    className="hcc-select hcc-mono"
                    aria-label={`${m.label} 远端权重`}
                    value={m.currentValue}
                    onChange={(value) => onUpdateNodeInput(m.nodeId, m.inputKey, value)}
                  >
                    {!items.some((it) => it.name === m.currentValue) && m.currentValue ? (
                      <option value={m.currentValue}>{m.currentValue}（当前值）</option>
                    ) : null}
                    {items.map((it) => {
                      const sz = formatBytes(it.size);
                      return (
                        <option key={it.name} value={it.name}>
                          {sz ? `${it.name} · ${sz}` : it.name}
                        </option>
                      );
                    })}
                  </Dropdown>
                )}
              </div>
            );
          })}
        </div>
      )}

      <label className="hcc-field-label">
        工作流说明
        <input
          className="hcc-input"
          placeholder="添加用途、推荐分辨率或参数说明"
          value={workflow.description || ""}
          onChange={(e) => onChangeDescription(e.target.value)}
        />
      </label>
    </section>
  );
}

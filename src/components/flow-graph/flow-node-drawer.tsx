import { Dropdown } from "../dropdown";
import { choices, findModelParamNodes } from "../../core/index.mjs";
import type { ComfyWorkflowRecord, SlotPair } from "../../types";
import { ArrowLeftIcon, ArrowRightIcon, CrosshairIcon, XIcon } from "../icons";
import { formatBytes, modelCacheKey, type RemoteModelCache } from "../model-param-cards";
import { resolveNodeRole, resolveNodeSlotBadge, type FlowEdge } from "./dag-layout";

type FlowNodeDrawerProps = {
  nodeId: string | null;
  workflow: ComfyWorkflowRecord;
  edges: FlowEdge[];
  modelCache: RemoteModelCache;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onOverrideSlot: (nodeId: string, roleValue: string) => void;
  onUpdateNodeInput: (nodeId: string, inputKey: string, value: unknown) => void;
  onBackToBinding: () => void;
};

const ROLE_COLOR: Record<string, string> = {
  prompt: "hcc-blue",
  negative: "hcc-red",
  reference: "hcc-violet",
  model: "hcc-warn",
  output: "hcc-good",
  general: "hcc-muted",
};

export function FlowNodeDrawer({
  nodeId,
  workflow,
  edges,
  modelCache,
  onClose,
  onSelectNode,
  onOverrideSlot,
  onUpdateNodeInput,
  onBackToBinding,
}: FlowNodeDrawerProps) {
  if (!nodeId) return null;
  const node = workflow.graph[nodeId];
  if (!node) return null;

  const opts = choices(workflow.graph);
  const currentBadge = resolveNodeSlotBadge(nodeId, workflow.slots);
  const role = resolveNodeRole(nodeId, workflow.graph, workflow.slots);
  const colorCls = ROLE_COLOR[role] || "hcc-muted";

  const promptFields = opts.prompt.filter((item) => item.nodeId === nodeId);
  const negativeFields = opts.negative.filter((item) => item.nodeId === nodeId);
  const negativeKey = workflow.slots.negative?.[0] === nodeId ? workflow.slots.negative[1] : "";
  const assignedRole = workflow.slots.prompt[0] === nodeId
    ? `prompt:${workflow.slots.prompt[1]}`
    : currentBadge === "negative" ? "" : currentBadge;
  const canBeOutput = opts.output.some((item) => item.nodeId === nodeId);
  const canBeRef = opts.image.some((item) => item.nodeId === nodeId);

  const assignOptions: Array<{ value: string; label: string }> = [{ value: "", label: "未指派" }];
  for (const { inputKey } of promptFields) {
    assignOptions.push({ value: `prompt:${inputKey}`, label: `正向提示词 · ${inputKey}` });
  }
  if (canBeOutput) assignOptions.push({ value: "output_image", label: "output_image · 输出节点" });
  if (canBeRef) {
    const maxSlots = Math.min(workflow.slots.images.length + 1, opts.image.length);
    for (let i = 0; i < maxSlots; i++) {
      const code = `ref_image_${String(i + 1).padStart(2, "0")}`;
      assignOptions.push({ value: code, label: `${code} · 参考图 ${i + 1}` });
    }
  }

  const modelParams = findModelParamNodes(workflow.graph).filter((m) => m.nodeId === nodeId);
  const incoming = edges.filter((e) => e.toId === nodeId);
  const outgoing = edges.filter((e) => e.fromId === nodeId);
  const literals = Object.entries(node.inputs || {}).filter(([, val]) => !Array.isArray(val));

  return (
    <div className="hcc-portal hcc-backdrop hcc-backdrop-drawer" onClick={onClose} role="presentation">
      <div
        className="hcc-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`#${nodeId} · ${node.class_type}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hcc-row">
          <strong className="hcc-grow hcc-cut" style={{ fontSize: 15 }}>
            #{nodeId} · {node.class_type}
          </strong>
          <button type="button" className="hcc-btn hcc-btn-icon" aria-label="关闭节点详情" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </div>

        {/* 交互式槽位指派 */}
        <div className="hcc-col hcc-gap-sm">
          <div className="hcc-row">
            <strong style={{ fontSize: 13 }}>画布槽位指派</strong>
            {currentBadge ? <span className={`hcc-tag ${colorCls}`}>{currentBadge}</span> : null}
          </div>
          {assignOptions.length > 1 && (
            <Dropdown
              className="hcc-select"
              aria-label="画布槽位指派"
              value={assignedRole}
              onChange={(value) => onOverrideSlot(nodeId, value)}
            >
              {assignOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </Dropdown>
          )}
          {(negativeFields.length > 0 || negativeKey) && (
            <label className="hcc-field-label">
              负向提示词（非必填，可不绑定节点）
              <Dropdown
                className="hcc-select"
                aria-label="负向提示词指派"
                value={negativeKey}
                onChange={(value) => onOverrideSlot(nodeId, `negative:${value}`)}
              >
                <option value="">未指派</option>
                {negativeFields.map(({ inputKey }) => (
                  <option key={inputKey} value={inputKey}>负向提示词 · {inputKey}</option>
                ))}
              </Dropdown>
            </label>
          )}
          <span className="hcc-small hcc-muted">
            {assignOptions.length <= 1 && !negativeFields.length && !negativeKey
              ? "此节点不包含可指派的提示词、参考图或图片输出字段。"
              : "修改后请在「槽位映射」卡片重新核对并保存。"}
          </span>
        </div>

        {/* 若该节点为模型权重节点，直接提供权重下拉 */}
        {modelParams.map((m) => {
          const entry = modelCache[modelCacheKey(m.category, m.classType, m.inputKey)];
          const items = entry?.items ?? [];
          return (
            <div key={m.inputKey} className="hcc-weight-card">
              <div className="hcc-row">
                <strong className="hcc-small">{m.label} 权重</strong>
                <span className="hcc-small hcc-muted hcc-push">{m.inputKey}</span>
              </div>
              <Dropdown
                className="hcc-select hcc-mono"
                aria-label={`抽屉 ${m.label} 权重`}
                value={m.currentValue}
                onChange={(value) => onUpdateNodeInput(m.nodeId, m.inputKey, value)}
              >
                {!items.some((it) => it.name === m.currentValue) && m.currentValue ? (
                  <option value={m.currentValue}>{m.currentValue}</option>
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
            </div>
          );
        })}

        <hr className="hcc-hr" />

        {/* 上游输入 */}
        <div className="hcc-col hcc-gap-sm">
          <strong style={{ fontSize: 13 }}>上游输入（{incoming.length}）</strong>
          {incoming.length === 0 ? (
            <span className="hcc-small hcc-muted">无上游连线</span>
          ) : (
            incoming.map((edge) => (
              <button
                key={edge.id}
                type="button"
                className="hcc-btn hcc-btn-outline"
                style={{ justifyContent: "flex-start" }}
                onClick={() => onSelectNode(edge.fromId)}
              >
                <ArrowLeftIcon size={14} />
                <span className="hcc-grow hcc-cut" style={{ textAlign: "left" }}>
                  #{edge.fromId} · {workflow.graph[edge.fromId]?.class_type}
                </span>
                <span className="hcc-small hcc-muted">
                  out:{edge.fromSlot} → {edge.toKey}
                </span>
              </button>
            ))
          )}
        </div>

        {/* 标量参数 */}
        {literals.length > 0 ? (
          <div className="hcc-col" style={{ gap: 2 }}>
            <strong style={{ fontSize: 13, marginBottom: 4 }}>节点参数</strong>
            {literals.map(([k, v]) => (
              <div key={k} className="hcc-port-row">
                <strong>{k}</strong>{" "}
                <span className="hcc-mono hcc-muted">
                  {typeof v === "object" ? JSON.stringify(v) : String(v)}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {/* 下游输出 */}
        <div className="hcc-col hcc-gap-sm">
          <strong style={{ fontSize: 13 }}>下游输出（{outgoing.length}）</strong>
          {outgoing.length === 0 ? (
            <span className="hcc-small hcc-muted">无下游连线</span>
          ) : (
            outgoing.map((edge) => (
              <button
                key={edge.id}
                type="button"
                className="hcc-btn hcc-btn-outline"
                style={{ justifyContent: "flex-start" }}
                onClick={() => onSelectNode(edge.toId)}
              >
                <span className="hcc-grow hcc-cut" style={{ textAlign: "left" }}>
                  #{edge.toId} · {workflow.graph[edge.toId]?.class_type}
                </span>
                <span className="hcc-small hcc-muted">
                  {edge.fromSlot} → {edge.toKey}
                </span>
                <ArrowRightIcon size={14} />
              </button>
            ))
          )}
        </div>

        <button
          type="button"
          className="hcc-btn hcc-btn-outline"
          onClick={() => {
            onClose();
            onBackToBinding();
          }}
        >
          <CrosshairIcon size={14} />
          返回槽位映射卡片
        </button>
      </div>
    </div>
  );
}

/**
 * 在抽屉中重新指派某节点的槽位角色，返回更新后的 slots 对象。
 */
export function applySlotOverride(
  workflow: ComfyWorkflowRecord,
  nodeId: string,
  roleValue: string,
): ComfyWorkflowRecord["slots"] {
  const opts = choices(workflow.graph);
  const next: ComfyWorkflowRecord["slots"] = {
    ...workflow.slots,
    images: workflow.slots.images.slice(),
  };

  // 同一编码器可分别绑定 prompt 和 negative_prompt，解绑其中之一不影响另一项。
  if (roleValue.startsWith("negative:")) {
    const key = roleValue.slice("negative:".length);
    if (!key && next.negative?.[0] === nodeId) delete next.negative;
    else if (opts.negative.some((item) => item.nodeId === nodeId && item.inputKey === key)) {
      next.negative = [nodeId, key];
    }
    return next;
  }

  // 先清除该节点原有的非负向角色
  if (next.prompt[0] === nodeId) next.prompt = ["", ""];
  if (next.output === nodeId) next.output = "";
  const existingRefIdx = next.images.findIndex((p) => p[0] === nodeId);

  if (roleValue.startsWith("prompt:")) {
    if (existingRefIdx >= 0) next.images.splice(existingRefIdx, 1);
    const key = roleValue.slice("prompt:".length);
    const match = opts.prompt.find((item) => item.nodeId === nodeId && item.inputKey === key);
    if (match) next.prompt = [match.nodeId, match.inputKey];
    return next;
  }

  if (roleValue === "output_image") {
    if (existingRefIdx >= 0) next.images.splice(existingRefIdx, 1);
    next.output = nodeId;
    return next;
  }

  if (roleValue.startsWith("ref_image_")) {
    const targetIdx = Math.max(0, Number(roleValue.slice("ref_image_".length)) - 1);
    const match = opts.image.find((item) => item.nodeId === nodeId);
    const pair: SlotPair = match ? [match.nodeId, match.inputKey] : [nodeId, "image"];
    if (existingRefIdx >= 0) {
      if (targetIdx < next.images.length) {
        const swap = next.images[targetIdx];
        next.images[targetIdx] = pair;
        next.images[existingRefIdx] = swap;
      } else {
        next.images.splice(existingRefIdx, 1);
        next.images.push(pair);
      }
    } else if (targetIdx < next.images.length) {
      next.images[targetIdx] = pair;
    } else {
      next.images.push(pair);
    }
    return next;
  }

  // 未指派：若原为参考图则移除
  if (existingRefIdx >= 0) next.images.splice(existingRefIdx, 1);
  return next;
}

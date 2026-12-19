import { Dropdown } from "./dropdown";
import { choices } from "../core/index.mjs";
import type { ComfyWorkflowRecord, SlotPair } from "../types";
import { CrosshairIcon, GitForkIcon, MinusIcon, PlusIcon } from "./icons";

type SlotBindingFormProps = {
  workflow: ComfyWorkflowRecord;
  onChangeSlots: (nextSlots: ComfyWorkflowRecord["slots"]) => void;
  onChangeMeta: (patch: Partial<Pick<ComfyWorkflowRecord, "overrideSize" | "randomizeSeed" | "confirmed" | "negativePrompt">>) => void;
  onLocateNode: (nodeId: string) => void;
};

function encodePair(pair?: SlotPair): string {
  return Array.isArray(pair) && pair[0] && pair[1] ? JSON.stringify(pair) : "";
}

export function SlotBindingForm({
  workflow,
  onChangeSlots,
  onChangeMeta,
  onLocateNode,
}: SlotBindingFormProps) {
  const opts = choices(workflow.graph);
  const promptVal = encodePair(workflow.slots.prompt);
  const negativeVal = encodePair(workflow.slots.negative);
  const outputVal = workflow.slots.output || "";
  const promptNode = workflow.slots.prompt[0] ? workflow.graph[workflow.slots.prompt[0]] : undefined;
  const isReady = Boolean(workflow.confirmed && promptVal && outputVal);

  const promptScore = opts.prompt.find((x) => x.id === promptVal)?.score ?? 0;
  const outputScore = opts.output.find((x) => x.id === outputVal)?.score ?? 0;

  const canAddRef = workflow.slots.images.length < opts.image.length;

  const handleAddRef = () => {
    const used = new Set(workflow.slots.images.map(encodePair));
    const nextCandidate = opts.image.find((item) => !used.has(item.id));
    if (!nextCandidate) return;
    const pair = JSON.parse(nextCandidate.id) as SlotPair;
    onChangeSlots({
      ...workflow.slots,
      images: [...workflow.slots.images, pair],
    });
  };

  const handleUpdateRef = (index: number, encoded: string) => {
    const next = workflow.slots.images.slice();
    if (!encoded) {
      next.splice(index, 1);
    } else {
      next[index] = JSON.parse(encoded) as SlotPair;
    }
    onChangeSlots({ ...workflow.slots, images: next });
  };

  const handleRemoveRef = (index: number) => {
    const next = workflow.slots.images.slice();
    next.splice(index, 1);
    onChangeSlots({ ...workflow.slots, images: next });
  };

  return (
    <section className="hcc-card" id="hcc-slot-binding">
      <div className="hcc-row">
        <strong className="hcc-row" style={{ fontSize: 15 }}>
          <GitForkIcon size={16} />
          槽位映射与人工复核
        </strong>
        <span className={`hcc-tag hcc-push ${isReady ? "hcc-good" : "hcc-warn"}`}>
          {isReady ? "已核对" : "待核对，暂不显示在画布"}
        </span>
      </div>

      {/* 正向提示词 */}
      <div className="hcc-bind-row">
        <span>正向提示词</span>
        <Dropdown
          className="hcc-select hcc-small"
          aria-label="正向提示词槽位"
          value={promptVal}
          onChange={(value) => {
            const pair: SlotPair = value ? (JSON.parse(value) as SlotPair) : ["", ""];
            onChangeSlots({ ...workflow.slots, prompt: pair });
          }}
        >
          <option value="">{opts.prompt.length ? "请选择提示词节点" : "未识别到可用节点"}</option>
          {opts.prompt.map((item) => (
            <option key={item.id} value={item.id}>
              #{item.nodeId} · {item.classType} → {item.inputKey}
            </option>
          ))}
        </Dropdown>
        <strong className="hcc-small hcc-blue" style={{ textAlign: "right" }}>
          {promptScore}%
        </strong>
        <button
          type="button"
          className="hcc-btn hcc-btn-icon hcc-muted"
          title="在流图中定位节点"
          aria-label="定位正向提示词节点"
          disabled={!workflow.slots.prompt[0]}
          onClick={() => workflow.slots.prompt[0] && onLocateNode(workflow.slots.prompt[0])}
        >
          <CrosshairIcon size={14} />
        </button>
      </div>

      {promptNode?.class_type === "TextEncodeQwenImage21" ? (
        <div className="hcc-small hcc-muted" style={{ marginTop: -4 }}>
          Qwen 2.1 双输出已隔离 · output 0 正向 <code className="hcc-mono">prompt</code>，output 1 负向{" "}
          <code className="hcc-mono">negative_prompt</code>
        </div>
      ) : null}

      <div className="hcc-col hcc-gap-sm">
        <label className="hcc-small" htmlFor="hcc-negative-slot">负向提示词（非必填，可不绑定节点）</label>
        <div className="hcc-row">
          <Dropdown
            id="hcc-negative-slot"
            className="hcc-select hcc-small"
            aria-label="负向提示词槽位"
            value={negativeVal}
            onChange={(value) => onChangeSlots({
              ...workflow.slots,
              negative: value ? JSON.parse(value) : undefined,
            })}
          >
            <option value="">{opts.negative.length > 1 ? "不绑定 · 有多个候选，请按需手选" : "不绑定"}</option>
            {opts.negative.map((item) => (
              <option key={item.id} value={item.id} disabled={item.id === promptVal}>
                #{item.nodeId} · {item.classType} → {item.inputKey}
              </option>
            ))}
          </Dropdown>
          <button
            type="button"
            className="hcc-btn hcc-btn-icon hcc-muted"
            aria-label="定位负向提示词节点"
            disabled={!negativeVal}
            onClick={() => workflow.slots.negative && onLocateNode(workflow.slots.negative[0])}
          >
            <CrosshairIcon size={14} />
          </button>
        </div>
        <label className="hcc-field-label">
          默认负向提示词
          <textarea
            className="hcc-textarea"
            rows={2}
            value={workflow.negativePrompt ?? ""}
            onChange={(e) => onChangeMeta({ negativePrompt: e.target.value })}
            placeholder="不绑定或留空时保留节点原文"
          />
        </label>
        <span className="hcc-small hcc-muted">
          仅写入已绑定字段，画布填写的负向提示词优先。不会切换分支。
        </span>
      </div>

      {/* 参考图 0~N */}
      {workflow.slots.images.map((pair, idx) => {
        const val = encodePair(pair);
        const usedByOthers = new Set(
          workflow.slots.images.filter((_, i) => i !== idx).map(encodePair),
        );
        const available = opts.image.filter((item) => item.id === val || !usedByOthers.has(item.id));
        const score = opts.image.find((x) => x.id === val)?.score ?? 0;

        return (
          <div key={`${idx}-${val}`} className="hcc-bind-row">
            <span>参考图 {idx + 1}</span>
            <Dropdown
              className="hcc-select hcc-small"
              aria-label={`参考图 ${idx + 1} 槽位`}
              value={val}
              onChange={(value) => handleUpdateRef(idx, value)}
            >
              <option value="">请选择参考图节点</option>
              {available.map((item) => (
                <option key={item.id} value={item.id}>
                  #{item.nodeId} · {item.classType} → {item.inputKey}
                </option>
              ))}
            </Dropdown>
            <strong className="hcc-small hcc-violet" style={{ textAlign: "right" }}>
              {score}%
            </strong>
            <button
              type="button"
              className="hcc-btn hcc-btn-icon hcc-muted"
              title="移除此参考图槽位"
              aria-label={`移除参考图 ${idx + 1}`}
              onClick={() => handleRemoveRef(idx)}
            >
              <MinusIcon size={14} />
            </button>
          </div>
        );
      })}

      <div className="hcc-row hcc-wrap">
        <button
          type="button"
          className="hcc-btn hcc-btn-outline hcc-btn-tiny"
          disabled={!canAddRef}
          onClick={handleAddRef}
        >
          <PlusIcon size={13} />
          添加参考图
        </button>
        <span className="hcc-small hcc-muted">
          已选 {workflow.slots.images.length} / {opts.image.length} · 0 张为文生图，1~N 张为图生图（多余分支自动剪枝）
        </span>
      </div>

      {/* 输出节点 */}
      <div className="hcc-bind-row">
        <span>输出节点</span>
        <Dropdown
          className="hcc-select hcc-small"
          aria-label="输出节点槽位"
          value={outputVal}
          onChange={(value) => onChangeSlots({ ...workflow.slots, output: value })}
        >
          <option value="">{opts.output.length ? "请选择输出节点" : "未识别到 SaveImage/PreviewImage"}</option>
          {opts.output.map((item) => (
            <option key={item.id} value={item.id}>
              #{item.nodeId} · {item.classType} → images
            </option>
          ))}
        </Dropdown>
        <strong className="hcc-small hcc-good" style={{ textAlign: "right" }}>
          {outputScore}%
        </strong>
        <button
          type="button"
          className="hcc-btn hcc-btn-icon hcc-muted"
          title="在流图中定位输出节点"
          aria-label="定位输出节点"
          disabled={!outputVal}
          onClick={() => outputVal && onLocateNode(outputVal)}
        >
          <CrosshairIcon size={14} />
        </button>
      </div>

      {/* 尺寸策略 & 种子策略 */}
      <div className="hcc-grid-2">
        <label className="hcc-field-label">
          尺寸策略
          <Dropdown
            className="hcc-select"
            aria-label="尺寸策略"
            value={workflow.overrideSize ? "canvas" : "keep"}
            onChange={(value) => onChangeMeta({ overrideSize: value === "canvas" })}
          >
            <option value="keep">保持工作流原值</option>
            <option value="canvas">跟随画布尺寸</option>
          </Dropdown>
        </label>
        <label className="hcc-field-label">
          种子策略
          <Dropdown
            className="hcc-select"
            aria-label="种子策略"
            value={workflow.randomizeSeed ? "random" : "keep"}
            onChange={(value) => onChangeMeta({ randomizeSeed: value === "random" })}
          >
            <option value="random">每次随机</option>
            <option value="keep">保持工作流原值</option>
          </Dropdown>
        </label>
      </div>

      {/* 人工复核确认 */}
      <label className="hcc-checkline" data-checked={isReady}>
        <input
          type="checkbox"
          checked={workflow.confirmed}
          disabled={!promptVal || !outputVal}
          onChange={(e) => onChangeMeta({ confirmed: e.target.checked })}
        />
        <strong>我已核对以上槽位</strong>
        <span className="hcc-small hcc-muted hcc-push">
          {!promptVal || !outputVal ? "缺少必要槽位" : "保存后在画布模型选择器生效"}
        </span>
      </label>
    </section>
  );
}

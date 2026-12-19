import { useRef, useState } from "react";
import { choices, importWorkflowSource, inferDefaultSlots, Notice, syncSlotMetaTitles } from "../core/index.mjs";
import type { ComfyGraph, ComfyWorkflowRecord } from "../types";
import { CloudUploadIcon, XIcon } from "./icons";

type WorkflowImportDialogProps = {
  open: boolean;
  channelId: string;
  channelName: string;
  existingNames: string[];
  onClose: () => void;
  onImport: (record: ComfyWorkflowRecord) => void;
};

type PendingImport = {
  name: string;
  graph: ComfyGraph;
  nodeCount: number;
  message: string;
};

function uniqueName(rawName: string, existingNames: string[]): string {
  const base = rawName.replaceAll("::", "-").trim() || "ComfyUI 工作流";
  if (!existingNames.includes(base)) return base;
  let idx = 2;
  while (existingNames.includes(`${base} ${idx}`)) idx += 1;
  return `${base} ${idx}`;
}

export function WorkflowImportDialog({
  open,
  channelId,
  channelName,
  existingNames,
  onClose,
  onImport,
}: WorkflowImportDialogProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<"file" | "paste">("file");
  const [pasteText, setPasteText] = useState("");
  const [pasteName, setPasteName] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [error, setError] = useState("");

  if (!open) return null;

  const reset = () => {
    setPending(null);
    setError("");
    setPasteText("");
    setPasteName("");
    setDragOver(false);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const evaluateSource = async (input: { name: string; text?: string; bytes?: Uint8Array }) => {
    setPending(null);
    setError("");
    try {
      const result = await importWorkflowSource(input);
      const opts = choices(result.graph);
      if (!opts.prompt.length || !opts.output.length) {
        setError("需要图片生成工作流：未识别到正向提示词节点或图片输出节点（SaveImage/PreviewImage）。");
        return;
      }
      const cleanedName = input.name.replace(/\.(json|png|webp)$/i, "");
      setPending({
        name: uniqueName(cleanedName, existingNames),
        graph: result.graph,
        nodeCount: Object.keys(result.graph).length,
        message: result.message,
      });
    } catch (err) {
      setError(err instanceof Notice ? err.message : "无法读取该文件，请检查是否为合法 API JSON 或 ComfyUI 原图。");
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (/\.(png|webp)$/i.test(file.name)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await evaluateSource({ name: file.name, bytes });
    } else {
      const text = await file.text();
      await evaluateSource({ name: file.name, text });
    }
  };

  const handleConfirm = () => {
    if (!pending) return;
    const { slots, category } = inferDefaultSlots(pending.graph);
    const graphWithMeta = syncSlotMetaTitles(pending.graph, slots);
    const record: ComfyWorkflowRecord = {
      id: crypto.randomUUID(),
      channelId,
      name: pending.name,
      description: "",
      category,
      isDefault: false,
      graph: graphWithMeta,
      originalGraph: structuredClone(pending.graph),
      slots,
      negativePrompt: "",
      overrideSize: false,
      randomizeSeed: true,
      confirmed: false,
      updatedAt: Date.now(),
    };
    reset();
    onImport(record);
  };

  return (
    <div className="hcc-portal hcc-backdrop" onClick={handleClose} role="presentation">
      <div
        className="hcc-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导入工作流"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hcc-row">
          <strong className="hcc-grow" style={{ fontSize: 16 }}>
            导入工作流
          </strong>
          <button type="button" className="hcc-btn hcc-btn-icon" aria-label="关闭" onClick={handleClose}>
            <XIcon size={16} />
          </button>
        </div>

        <div className="hcc-row hcc-wrap">
          <span className="hcc-small hcc-muted">导入至 {channelName} · 请在 ComfyUI 中使用 Export (API)</span>
          <div className="hcc-seg hcc-push">
            <button
              type="button"
              className="hcc-seg-btn"
              data-active={tab === "file"}
              onClick={() => {
                setTab("file");
                setError("");
              }}
            >
              文件 / 原图
            </button>
            <button
              type="button"
              className="hcc-seg-btn"
              data-active={tab === "paste"}
              onClick={() => {
                setTab("paste");
                setError("");
              }}
            >
              粘贴 JSON
            </button>
          </div>
        </div>

        {tab === "file" ? (
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.png,.webp"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                void handleFile(f);
              }}
            />
            <button
              type="button"
              className="hcc-dropzone"
              data-over={dragOver}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleFile(e.dataTransfer.files?.[0]);
              }}
            >
              <CloudUploadIcon size={26} />
              <strong>选择文件或拖放到这里</strong>
              <span className="hcc-small hcc-muted">
                支持 ComfyUI API JSON，或内嵌 prompt 的 PNG / WebP 生成原图
              </span>
            </button>
          </>
        ) : (
          <div className="hcc-col hcc-gap-sm">
            <label className="hcc-field-label">
              工作流名称
              <input
                className="hcc-input"
                placeholder="例如 Qwen 2.1 写实修图"
                value={pasteName}
                onChange={(e) => setPasteName(e.target.value)}
              />
            </label>
            <label className="hcc-field-label">
              API JSON 内容
              <textarea
                className="hcc-textarea hcc-mono"
                rows={7}
                placeholder='{"1": {"class_type": "CLIPTextEncode", "inputs": {...}}}'
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
              />
            </label>
            <div className="hcc-row">
              <button
                type="button"
                className="hcc-btn hcc-btn-outline hcc-btn-tiny"
                disabled={!pasteText.trim()}
                onClick={() => void evaluateSource({ name: pasteName || "粘贴工作流", text: pasteText })}
              >
                解析校验
              </button>
            </div>
          </div>
        )}

        {error ? (
          <div className="hcc-notice hcc-red" role="alert">
            {error}
          </div>
        ) : null}

        {pending ? (
          <div className="hcc-notice hcc-good" role="status">
            <div className="hcc-col" style={{ gap: 2 }}>
              <strong>
                {pending.message} · {pending.nodeCount} 个节点
              </strong>
              <span className="hcc-small">
                将导入为「{pending.name}」，导入后请人工核对槽位并保存生效。
              </span>
            </div>
          </div>
        ) : null}

        <div className="hcc-row">
          <button type="button" className="hcc-btn hcc-btn-outline hcc-push" onClick={handleClose}>
            取消
          </button>
          <button type="button" className="hcc-btn hcc-btn-primary" disabled={!pending} onClick={handleConfirm}>
            确认导入
          </button>
        </div>
      </div>
    </div>
  );
}

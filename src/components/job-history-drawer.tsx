import { useEffect, useRef, useState, type ReactNode } from "react";
import { Notice, recoverPromptResult } from "../core/index.mjs";
import { getChannelToken } from "../store/credential-vault";
import { getJobsByChannel, updateJobStatus, useWorkspaceState } from "../store/workspace-store";
import type { AuthMode, ComfyAcceptedJob } from "../types";
import { DownloadIcon, FolderOpenIcon, PlusIcon, RefreshIcon, XIcon } from "./icons";

type TaskHistoryDrawerProps = {
  open: boolean;
  channelId: string;
  baseUrl: string;
  authMode: AuthMode;
  onClose: () => void;
  picker?: ReactNode;
  onImport?: (file: File) => Promise<void>;
};

const STATUS_META: Record<ComfyAcceptedJob["status"], { label: string; cls: string }> = {
  submitted: { label: "已受理", cls: "hcc-blue" },
  completed: { label: "已完成", cls: "hcc-good" },
  failed: { label: "执行失败", cls: "hcc-red" },
  timeout: { label: "本地超时", cls: "hcc-warn" },
  cancelled: { label: "已取消", cls: "hcc-muted" },
};

export function TaskHistoryDrawer(props: TaskHistoryDrawerProps) {
  return props.open ? <History {...props} /> : null;
}

function History({ channelId, baseUrl, authMode, picker, onClose, onImport }: TaskHistoryDrawerProps) {
  useWorkspaceState();
  const jobs = getJobsByChannel(channelId, baseUrl);
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={dialog} className="hcc-portal hcc-history" aria-label="已受理任务"
      onCancel={(e) => { e.preventDefault(); if (preview) setPreview(""); else onClose(); }}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}
      onKeyDown={(e) => e.stopPropagation()}>
      <div className="hcc-drawer">
        <div className="hcc-row">
          <strong className="hcc-grow" style={{ fontSize: 16 }}>已受理任务（{jobs.length}）</strong>
          <button type="button" className="hcc-btn hcc-btn-icon" aria-label="关闭历史" onClick={onClose}><XIcon size={16} /></button>
        </div>
        {picker}
        <small className="hcc-muted">仅显示本插件提交到当前机器的任务。查回结果不会重新提交任务。</small>
        {!jobs.length && <div className="hcc-empty"><FolderOpenIcon size={28} />本机暂无已受理任务</div>}
        {jobs.map((job) => <JobCard key={job.promptId} job={job} authMode={authMode}
          onPreview={setPreview} onImport={onImport} />)}
      </div>
      {preview && <div className="hcc-backdrop" onClick={() => setPreview("")}>
        <button type="button" className="hcc-btn hcc-btn-icon" aria-label="关闭预览"><XIcon /></button>
        <img src={preview} alt="结果大图" style={{ maxWidth: "90vw", maxHeight: "90vh" }} />
      </div>}
    </dialog>
  );
}

function JobCard({ job, authMode, onPreview, onImport }: {
  job: ComfyAcceptedJob; authMode: AuthMode; onPreview: (src: string) => void;
  onImport?: TaskHistoryDrawerProps["onImport"];
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ src: string; file: File } | null>(null);
  const [message, setMessage] = useState("");
  const pending = useRef<AbortController | null>(null);
  const meta = STATUS_META[job.status] ?? STATUS_META.submitted;
  useEffect(() => () => pending.current?.abort(), []);

  async function recover() {
    const { baseUrl, channelId, promptId } = job;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage("");
    try {
      const token = getChannelToken(channelId, baseUrl, authMode);
      const res = await recoverPromptResult({ base: baseUrl, mode: authMode }, token, promptId, job.outputNodeId, controller.signal);
      if (controller.signal.aborted) return;
      if (res.status === "completed" && res.blob && res.imageDataUrl) {
        const ext = res.blob.type.split("/")[1].replace(/[^a-z0-9]/gi, "");
        const file = new File([res.blob], "result-" + promptId + "." + ext, { type: res.blob.type });
        setResult({ src: res.imageDataUrl, file });
        await updateJobStatus(channelId, baseUrl, promptId, "completed");
      } else if (res.status === "pending") {
        setMessage("尚未查到结果，请稍后重试");
      } else {
        setMessage(res.errorMessage || "任务未产出图片");
        await updateJobStatus(channelId, baseUrl, promptId, res.status === "interrupted" ? "cancelled" : "failed");
      }
    } catch (err) {
      if (!controller.signal.aborted) setMessage(err instanceof Notice ? err.message : "查询失败，记录已保留");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function insert(file: File) {
    if (!onImport || busy) return;
    setBusy(true);
    try {
      await onImport(file);
      setMessage("已在当前画布新建图片节点");
    } catch {
      setMessage("无法新建图片节点，请检查当前画布和编辑权限");
    } finally {
      setBusy(false);
    }
  }

  return <section className="hcc-card">
    <div className="hcc-row">
      <strong className="hcc-cut hcc-grow">{job.workflowName}</strong>
      <span className={"hcc-tag " + meta.cls}>{meta.label}</span>
    </div>
    <small className="hcc-muted">{new Date(job.createdAt).toLocaleString()}</small>
    <code className="hcc-mono">prompt_id · {job.promptId}</code>
    {result && <>
      <img src={result.src} alt="已查回的生成图" style={{ width: "100%", borderRadius: 8, maxHeight: 200, objectFit: "contain" }} />
      <div className="hcc-row hcc-wrap">
        <button type="button" className="hcc-btn hcc-btn-outline" onClick={() => onPreview(result.src)}>预览</button>
        <a className="hcc-btn hcc-btn-outline" href={result.src} download={result.file.name}><DownloadIcon size={14} />下载</a>
        {onImport && <button type="button" className="hcc-btn hcc-btn-primary" disabled={busy} onClick={() => insert(result.file)}>
          <PlusIcon size={14} />新建节点到画布
        </button>}
      </div>
    </>}
    {message && <small role="status">{message}</small>}
    <button type="button" className="hcc-btn hcc-btn-outline hcc-btn-tiny" disabled={busy} onClick={recover}>
      <RefreshIcon size={13} />重新查回结果
    </button>
  </section>;
}

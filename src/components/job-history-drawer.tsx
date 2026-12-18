import { useState } from "react";
import { Notice, recoverPromptResult } from "../core/index.mjs";
import { getChannelToken } from "../store/credential-vault";
import { getJobsByChannel, updateJobStatus, useWorkspaceState } from "../store/workspace-store";
import type { AuthMode, ComfyAcceptedJob } from "../types";
import { DownloadIcon, FolderOpenIcon, RefreshIcon, XIcon } from "./icons";

type TaskHistoryDrawerProps = {
  open: boolean;
  channelId: string;
  baseUrl: string;
  authMode: AuthMode;
  onClose: () => void;
};

const STATUS_META: Record<ComfyAcceptedJob["status"], { label: string; cls: string }> = {
  submitted: { label: "已提交", cls: "hcc-blue" },
  completed: { label: "已完成", cls: "hcc-good" },
  failed: { label: "执行失败", cls: "hcc-red" },
  timeout: { label: "本地超时", cls: "hcc-warn" },
  cancelled: { label: "已取消", cls: "hcc-muted" },
};

export function TaskHistoryDrawer({ open, channelId, baseUrl, authMode, onClose }: TaskHistoryDrawerProps) {
  useWorkspaceState();
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [recoveredMap, setRecoveredMap] = useState<Record<string, { image?: string; message?: string }>>({});

  if (!open) return null;

  const jobs = getJobsByChannel(channelId);

  const handleRecover = async (job: ComfyAcceptedJob) => {
    const targetBase = job.baseUrl || baseUrl;
    const secret = getChannelToken(job.channelId || channelId, targetBase, authMode);
    setCheckingId(job.promptId);
    try {
      const res = await recoverPromptResult(
        { base: targetBase, mode: authMode },
        secret,
        job.promptId,
        job.outputNodeId || "",
      );
      if (res.status === "completed" && res.imageDataUrl) {
        await updateJobStatus(job.promptId, "completed");
        setRecoveredMap((prev) => ({
          ...prev,
          [job.promptId]: { image: res.imageDataUrl, message: "已从 /history 与 /view 查回结果（未重新提交）" },
        }));
      } else if (res.status === "pending") {
        setRecoveredMap((prev) => ({
          ...prev,
          [job.promptId]: { message: "远端尚未产出结果，任务可能仍在排队或执行中" },
        }));
      } else {
        await updateJobStatus(job.promptId, res.status === "interrupted" ? "cancelled" : "failed");
        setRecoveredMap((prev) => ({
          ...prev,
          [job.promptId]: { message: res.errorMessage || "任务未产出图片" },
        }));
      }
    } catch (err) {
      const msg = err instanceof Notice ? err.message : "查回失败，请检查网络、地址与当前内存令牌";
      if (err instanceof Notice && /未取得图片/.test(err.message)) {
        await updateJobStatus(job.promptId, "failed");
      }
      setRecoveredMap((prev) => ({ ...prev, [job.promptId]: { message: msg } }));
    } finally {
      setCheckingId(null);
    }
  };

  return (
    <div className="hcc-portal hcc-backdrop hcc-backdrop-drawer" onClick={onClose} role="presentation">
      <div
        className="hcc-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`已受理任务（${jobs.length}）`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hcc-row">
          <strong className="hcc-grow" style={{ fontSize: 16 }}>
            已受理任务（{jobs.length}）
          </strong>
          <button type="button" className="hcc-btn hcc-btn-icon" aria-label="关闭" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </div>

        <div className="hcc-small hcc-muted">
          只查询 <code className="hcc-mono">/history/{"{id}"}</code> 与 <code className="hcc-mono">/view</code>
          ，绝不会重复发送 <code className="hcc-mono">/prompt</code>。
        </div>

        {jobs.length === 0 ? (
          <div className="hcc-empty">
            <FolderOpenIcon size={28} />
            <span>暂时没有已受理的任务记录</span>
          </div>
        ) : (
          <div className="hcc-col hcc-gap">
            {jobs.map((job) => {
              const meta = STATUS_META[job.status] || STATUS_META.submitted;
              const rec = recoveredMap[job.promptId];
              const busy = checkingId === job.promptId;
              return (
                <div key={job.promptId} className="hcc-card" style={{ padding: 12 }}>
                  <div className="hcc-row">
                    <strong className="hcc-cut hcc-grow" style={{ fontSize: 13 }}>
                      {job.workflowName}
                    </strong>
                    <span className={`hcc-tag ${meta.cls}`}>{meta.label}</span>
                  </div>

                  <div className="hcc-col" style={{ gap: 2 }}>
                    <span className="hcc-small hcc-muted">prompt_id</span>
                    <code className="hcc-mono">{job.promptId}</code>
                    <span className="hcc-small hcc-muted">{new Date(job.createdAt).toLocaleString()}</span>
                  </div>

                  {rec?.message ? (
                    <div className={`hcc-small ${rec.image ? "hcc-good" : "hcc-muted"}`}>{rec.message}</div>
                  ) : null}

                  {rec?.image ? (
                    <div className="hcc-col hcc-gap-sm">
                      <img
                        src={rec.image}
                        alt="已查回的生成图"
                        style={{ width: "100%", borderRadius: 8, maxHeight: 220, objectFit: "contain" }}
                      />
                      <a
                        href={rec.image}
                        download={`comfyui-${job.promptId.slice(0, 8)}.png`}
                        className="hcc-btn hcc-btn-outline hcc-btn-tiny"
                        style={{ textDecoration: "none" }}
                      >
                        <DownloadIcon size={13} />
                        下载查回图片
                      </a>
                    </div>
                  ) : null}

                  <button
                    type="button"
                    className="hcc-btn hcc-btn-outline hcc-btn-tiny"
                    disabled={busy}
                    onClick={() => void handleRecover(job)}
                  >
                    <RefreshIcon size={13} />
                    {busy ? "查询中…" : "重新查回结果"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

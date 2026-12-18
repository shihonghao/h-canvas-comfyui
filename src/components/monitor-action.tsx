import { useCallback, useEffect, useRef, useState } from "react";
import { address, check, freeMemory, getQueueStatus, Notice } from "../core/index.mjs";
import { getChannelToken } from "../store/credential-vault";
import { useWorkspaceState } from "../store/workspace-store";
import type { ComfyChannelMeta, PluginContext } from "../types";
import { AlertCircleIcon, MemoryStickIcon, RefreshIcon } from "./icons";
import { MixedContentDialog } from "./mixed-content-dialog";

type HostHealth = {
  online: boolean;
  gpuName: string;
  vramUsedGb: number;
  vramTotalGb: number;
  vramPercent: number;
  runningCount: number;
  pendingCount: number;
  error?: string;
};

const POLL_MS = 15000;

export function ComfyMonitorAction(_props: { ctx: PluginContext }) {
  const ws = useWorkspaceState();
  const [selectedId, setSelectedId] = useState("");
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [health, setHealth] = useState<HostHealth | null>(null);
  const [freeing, setFreeing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [popPos, setPopPos] = useState<{ left: number; top: number }>({ left: 12, top: 56 });

  // P2: 仅轮询经宿主 onChannelsSync 确认的当前活跃渠道，绝不对未经确认或已删除的镜像发探测请求
  const channels = ws.hasLiveSync ? ws.liveChannels : [];
  const activeChannel: ComfyChannelMeta | null =
    channels.find((c) => c.id === selectedId) || channels[0] || null;

  useEffect(() => {
    if (activeChannel && activeChannel.id !== selectedId) {
      setSelectedId(activeChannel.id);
    }
  }, [activeChannel, selectedId]);

  const probe = useCallback(async () => {
    if (!activeChannel?.baseUrl) {
      setHealth(null);
      return;
    }
    try {
      address(activeChannel.baseUrl);
    } catch {
      setHealth({
        online: false,
        gpuName: "",
        vramUsedGb: 0,
        vramTotalGb: 0,
        vramPercent: 0,
        runningCount: 0,
        pendingCount: 0,
        error: "服务地址无效",
      });
      return;
    }

    const secret = getChannelToken(activeChannel.id, activeChannel.baseUrl, activeChannel.authMode);
    if (activeChannel.authMode !== "none" && !secret) {
      setHealth({
        online: false,
        gpuName: "",
        vramUsedGb: 0,
        vramTotalGb: 0,
        vramPercent: 0,
        runningCount: 0,
        pendingCount: 0,
        error: "需先在渠道设置输入内存令牌",
      });
      return;
    }

    try {
      const [stats, queue] = await Promise.all([
        check({ base: activeChannel.baseUrl, mode: activeChannel.authMode }, secret),
        getQueueStatus({ base: activeChannel.baseUrl, mode: activeChannel.authMode }, secret).catch(() => ({
          runningCount: 0,
          pendingCount: 0,
        })),
      ]);
      const toGb = (b: number) => +(b / 1024 ** 3).toFixed(1);
      setHealth({
        online: true,
        gpuName: stats.gpuName,
        vramUsedGb: toGb(stats.vramUsed),
        vramTotalGb: toGb(stats.vramTotal),
        vramPercent: stats.vramUsedPercent,
        runningCount: queue.runningCount,
        pendingCount: queue.pendingCount,
      });
    } catch (err) {
      setHealth({
        online: false,
        gpuName: "",
        vramUsedGb: 0,
        vramTotalGb: 0,
        vramPercent: 0,
        runningCount: 0,
        pendingCount: 0,
        error: err instanceof Notice ? err.message : "未连接",
      });
    }
  }, [activeChannel]);

  // 自动轮询并在页面隐藏时暂停
  useEffect(() => {
    if (!activeChannel) return;
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void probe();
      if (timer) clearInterval(timer);
      timer = setInterval(() => {
        if (typeof document === "undefined" || !document.hidden) {
          void probe();
        }
      }, POLL_MS);
    };

    const stop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };

    start();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [activeChannel, probe]);

  // 点击外部或 Esc 关闭 Popover
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onPointer = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest("[data-hcc-monitor-pop]") || target.closest("[data-hcc-monitor-btn]")) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [open]);

  if (!activeChannel) return null;

  const togglePopover = () => {
    if (!open && triggerRef.current && typeof window !== "undefined") {
      const rect = triggerRef.current.getBoundingClientRect();
      const width = 304;
      setPopPos({
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 10)),
        top: Math.min(rect.bottom + 8, window.innerHeight - 240),
      });
      void probe();
    }
    setFeedback("");
    setOpen((v) => !v);
  };

  const handleFreeMemory = async () => {
    if (!activeChannel) return;
    setFreeing(true);
    setFeedback("");
    try {
      const secret = getChannelToken(activeChannel.id, activeChannel.baseUrl, activeChannel.authMode);
      await freeMemory(
        { base: activeChannel.baseUrl, mode: activeChannel.authMode },
        secret,
        { unload_models: true, free_memory: true },
      );
      setFeedback("已请求卸载模型并释放显存");
      setTimeout(() => void probe(), 450);
    } catch (err) {
      setFeedback(err instanceof Notice ? err.message : "释放显存失败");
    } finally {
      setFreeing(false);
    }
  };

  const online = Boolean(health?.online);
  const queueTotal = (health?.runningCount ?? 0) + (health?.pendingCount ?? 0);
  const compactText = !online
    ? "ComfyUI —"
    : queueTotal > 0
      ? `队列 ${queueTotal} · ${health!.vramPercent}%`
      : `VRAM ${health!.vramPercent}%`;

  return (
    <div className="hcc-root hcc-monitor-wrap">
      <button
        ref={triggerRef}
        type="button"
        data-hcc-monitor-btn
        className="hcc-monitor-trigger"
        title={`${activeChannel.name} · 显存与队列监控`}
        aria-label="ComfyUI 显存与队列监控"
        aria-expanded={open}
        onClick={togglePopover}
      >
        <i className={`hcc-dot ${online ? "hcc-dot-online" : "hcc-muted"}`} />
        <span>{compactText}</span>
      </button>

      {open ? (
        <div
          data-hcc-monitor-pop
          className="hcc-portal hcc-monitor-popover"
          style={{ left: popPos.left, top: popPos.top }}
          role="dialog"
          aria-label="ComfyUI 实例状态"
        >
          {channels.length > 1 ? (
            <select
              className="hcc-select"
              aria-label="切换监控的 ComfyUI 实例"
              value={activeChannel.id}
              onChange={(e) => setSelectedId(e.target.value)}
            >
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : null}

          <div className="hcc-row">
            <i className={`hcc-dot ${online ? "hcc-dot-online" : "hcc-muted"}`} />
            <strong className="hcc-grow hcc-cut" style={{ fontSize: 13 }}>
              {online ? health!.gpuName : `${activeChannel.name} · 未连接`}
            </strong>
            <button
              type="button"
              className="hcc-btn hcc-btn-icon"
              title="立即刷新"
              aria-label="刷新 ComfyUI 状态"
              onClick={() => void probe()}
            >
              <RefreshIcon size={14} />
            </button>
          </div>

          {!online ? (
            <div className="hcc-col hcc-gap-sm">
              {health?.error ? <span className="hcc-small hcc-muted">{health.error}</span> : null}
              <button
                type="button"
                className="hcc-btn hcc-btn-outline hcc-btn-tiny"
                onClick={() => {
                  setOpen(false);
                  setHelpOpen(true);
                }}
              >
                <AlertCircleIcon size={13} />
                查看排查指引
              </button>
            </div>
          ) : (
            <>
              <div className="hcc-row hcc-small">
                <span>显存占用 {health!.vramPercent}%</span>
                <span className="hcc-muted hcc-push">
                  {health!.vramTotalGb > 0
                    ? `${health!.vramUsedGb} / ${health!.vramTotalGb} GB`
                    : "未知容量"}
                </span>
              </div>
              <div className="hcc-meter">
                <div className="hcc-meter-fill" style={{ width: `${health!.vramPercent}%` }} />
              </div>

              <div className="hcc-row hcc-small">
                <span>
                  排队 <strong>{health!.pendingCount}</strong>
                </span>
                <span className="hcc-push">
                  运行中 <strong>{health!.runningCount}</strong>
                </span>
              </div>

              <hr className="hcc-hr" />

              {feedback ? <span className="hcc-small hcc-muted">{feedback}</span> : null}

              <button
                type="button"
                className="hcc-btn hcc-btn-outline"
                disabled={freeing}
                onClick={() => void handleFreeMemory()}
              >
                <MemoryStickIcon size={14} />
                {freeing ? "正在释放显存…" : "卸载模型并释放显存"}
              </button>
            </>
          )}
        </div>
      ) : null}

      <MixedContentDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { importHistoryImage } from "../core/canvas-import.mjs";
import { useWorkspaceState } from "../store/workspace-store";
import type { CanvasScope, PluginContext } from "../types";
import { Dropdown } from "./dropdown";
import { AlertCircleIcon, ClockIcon, MemoryStickIcon, RefreshIcon } from "./icons";
import { TaskHistoryDrawer } from "./job-history-drawer";
import { MixedContentDialog } from "./mixed-content-dialog";
import { gb, machineKey, useMachine } from "./use-machine";

type Props = { ctx: PluginContext; canvasScope?: CanvasScope };

export function ComfyMonitorAction({ ctx, canvasScope }: Props) {
  const ws = useWorkspaceState();
  const [selected, select] = useState("");
  const [history, setHistory] = useState(false);
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const channels = ws.hasLiveSync ? ws.liveChannels : [];
  const current = channels.find((c) => c.id === selected) ?? channels[0];
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!(e.target as Element).closest("[data-hcc-monitor-pop],[data-hcc-monitor-btn]")) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);
  if (!current) return null;
  const rect = trigger.current?.getBoundingClientRect();
  const picker = <Dropdown aria-label="切换机器" value={current.id} onChange={select}>
    {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
  </Dropdown>;
  return <div className="hcc-root hcc-monitor-wrap">
    <Monitor key={machineKey(current)} machine={current} open={open} toggle={() => setOpen(!open)}
      trigger={trigger} picker={picker} rect={rect} help={() => { setOpen(false); setHelp(true); }} />
    <button type="button" className="hcc-monitor-trigger" onClick={() => { setOpen(false); setHistory(true); }}>
      <ClockIcon size={15} />历史
    </button>
    {history && <TaskHistoryDrawer key={machineKey(current)} open channelId={current.id} baseUrl={current.baseUrl}
      authMode={current.authMode} picker={picker} onClose={() => setHistory(false)}
      onImport={canvasScope ? (file) => importHistoryImage(ctx, canvasScope, file) : undefined} />}
    <MixedContentDialog open={help} onClose={() => setHelp(false)} />
  </div>;
}

function Monitor({ machine, open, toggle, trigger, picker, rect, help }: {
  machine: Parameters<typeof useMachine>[0]; open: boolean; toggle: () => void;
  trigger: React.RefObject<HTMLButtonElement | null>; picker: React.ReactNode; rect?: DOMRect; help: () => void;
}) {
  const { snapshot, error, busy, refresh, free, freeing, feedback } = useMachine(machine);
  const { queue, vram } = snapshot ?? {};
  const total = queue ? queue.pending + queue.running : null;
  return <>
    <button ref={trigger} type="button" data-hcc-monitor-btn className="hcc-monitor-trigger"
      title={machine.name + " · 显存与队列监控"} aria-label="ComfyUI 显存与队列监控" aria-expanded={open} onClick={toggle}>
      <i className={"hcc-dot " + (snapshot ? "hcc-dot-online" : "hcc-muted")} />
      {total ? "队列 " + total + " · " : ""}显存 {vram ? vram.percent + "%" : "未知"}
    </button>
    {open && <div data-hcc-monitor-pop className="hcc-portal hcc-monitor-popover" role="dialog" aria-label="ComfyUI 实例状态"
      style={{ left: Math.max(8, (rect?.right ?? 312) - 304), top: (rect?.bottom ?? 48) + 8 }}>
      {picker}
      <div className="hcc-row">
        <strong className="hcc-grow hcc-cut">{snapshot?.gpu ?? "未连接"}</strong>
        <button type="button" className="hcc-btn hcc-btn-icon" aria-label="刷新 ComfyUI 状态" disabled={busy}
          onClick={() => refresh()}><RefreshIcon size={14} /></button>
      </div>
      {snapshot ? <>
        <div className="hcc-row">显存占用 {vram ? vram.percent + "%" : "未知"}
          {vram && <span className="hcc-push hcc-muted">{gb(vram.used)} / {gb(vram.total)} GB</span>}
        </div>
        {vram && <div className="hcc-meter"><div className="hcc-meter-fill" style={{ width: vram.percent + "%" }} /></div>}
        <div className="hcc-row">运行中 {queue?.running ?? "未知"}<span className="hcc-push">排队 {queue?.pending ?? "未知"}</span></div>
        {feedback && <small>{feedback}</small>}
        <button type="button" className="hcc-btn hcc-btn-outline" disabled={freeing} onClick={free}>
          <MemoryStickIcon size={14} />{freeing ? "正在释放显存…" : "卸载模型并释放显存"}
        </button>
      </> : <>
        <small>{error || "正在连接…"}</small>
        <button type="button" className="hcc-btn hcc-btn-outline" onClick={help}><AlertCircleIcon size={13} />查看排查指引</button>
      </>}
    </div>}
  </>;
}

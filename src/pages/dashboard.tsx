import { useEffect, useId, useState } from "react";
import { Dropdown } from "../components/dropdown";
import { ClockIcon, LayersIcon, MemoryStickIcon, RefreshIcon, ServerIcon, WorkflowIcon } from "../components/icons";
import { gb, machineKey, useMachine, type Sample } from "../components/use-machine";
import { readWorkflowsQuery } from "../components/navigation";
import { modelCategories, SAMPLE_LIMIT } from "../core/machine.mjs";
import { useWorkspaceState } from "../store/workspace-store";
import type { ComfyChannelMeta } from "../types";
import { ComfyWorkflowsPage } from "./workflows-page";

const time = (at: number) => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
const hasDeepLink = () => {
  const { channelId, id, category } = readWorkflowsQuery();
  return Boolean(channelId || id || category !== "all");
};

export function Dashboard() {
  const [legacy, setLegacy] = useState(hasDeepLink);
  const [selected, select] = useState("");
  const ws = useWorkspaceState();
  const channels = ws.hasLiveSync ? ws.liveChannels : [];
  const current = channels.find((c) => c.id === selected) ?? channels[0];
  useEffect(() => {
    const sync = () => setLegacy(hasDeepLink());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  if (legacy) return <ComfyWorkflowsPage onBack={() => {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    setLegacy(false);
  }} />;
  if (!current) return <div className="hcc-root hcc-empty" style={{ height: "100%" }}>
    <ServerIcon size={32} /><strong>ComfyUI 驾驶舱</strong>
    <span>请先在「设置 → 渠道」添加 ComfyUI 机器，再配置工作流。</span>
  </div>;
  return <div className="hcc-root hcc-dashboard">
    <MachineView key={machineKey(current)} machine={current} channels={channels} select={select}
      workflows={ws.workflows.filter((wf) => wf.channelId === current.id).length} />
  </div>;
}

function MachineView({ machine, channels, select, workflows }: {
  machine: ComfyChannelMeta; channels: ComfyChannelMeta[]; select: (id: string) => void; workflows: number;
}) {
  const { snapshot, counts, samples, busy, error, refresh, free, freeing, feedback } = useMachine(machine, true);
  const { vram, ram, queue } = snapshot ?? {};
  const unknown = "未知";
  const offline = /^连接超时|^连接失败，请检查服务地址/.test(error);
  const status = snapshot ? "在线" : offline ? "离线" : error ? unknown : "连接中";
  const cards = [
    ["状态 · GPU", snapshot?.gpu ?? unknown, snapshot?.os ?? status, ServerIcon],
    ["显存占用", vram ? vram.percent + "%" : unknown, vram ? gb(vram.used) + " / " + gb(vram.total) + " GB" : "暂无采样", MemoryStickIcon],
    ["系统内存", ram ? ram.percent + "%" : unknown, ram ? gb(ram.used) + " / " + gb(ram.total) + " GB" : "暂无采样", LayersIcon],
    ["运行 / 排队", queue ? queue.running + " / " + queue.pending : unknown, "全机任务", ClockIcon],
    ["已绑工作流", workflows, "当前机器", WorkflowIcon],
  ] as const;
  return <main className="hcc-dash-main">
    <header className="hcc-row hcc-wrap">
      <h1>ComfyUI 驾驶舱</h1>
      <div className="hcc-push" />
      <Dropdown className="hcc-select hcc-select-fit" value={machine.id} onChange={select} aria-label="当前机器">
        {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </Dropdown>
      <span className={"hcc-tag hcc-row " + (snapshot ? "hcc-good" : error ? "hcc-red" : "hcc-muted")}><i className="hcc-dot" />{status}</span>
    </header>
    <div className="hcc-row hcc-wrap">
      <span className="hcc-small hcc-muted" role="status">
        {error || (snapshot ? time(snapshot.at) + " 更新" : "正在读取状态…")}
        {snapshot && !queue && " · 队列查询失败"}
        {counts?.includes(null) && " · 部分模型统计不可用"}
        {feedback && " · " + feedback}
      </span>
      <button className="hcc-btn hcc-btn-outline hcc-push" disabled={busy} onClick={() => refresh()}><RefreshIcon size={14} />刷新</button>
      <button className="hcc-btn hcc-btn-outline" disabled={!snapshot || freeing} onClick={free}><MemoryStickIcon size={14} />{freeing ? "释放中…" : "释放显存"}</button>
    </div>
    <div className="hcc-dash-grid">
      {cards.map(([title, value, hint, Icon]) => <section className="hcc-card" key={title}>
        <div className="hcc-row hcc-muted">{title}<span className="hcc-push" /><Icon size={16} /></div>
        <strong className="hcc-metric" title={String(value)}>{value}</strong>
        <span className="hcc-small hcc-muted">{hint}</span>
      </section>)}
    </div>
    <div className="hcc-charts">
      <section className="hcc-card">
        <h3>显存用量</h3>
        {vram ? <div className="hcc-row hcc-gauge">
          <svg viewBox="0 0 150 150" role="img" aria-label={"显存已占用 " + vram.percent + "%"}>
            <circle cx="75" cy="75" r="62" stroke="var(--hcc-active)" strokeWidth="12" fill="none" />
            <circle cx="75" cy="75" r="62" stroke="var(--hcc-violet)" strokeWidth="12" fill="none" pathLength="100"
              strokeDasharray={vram.percent + " 100"} strokeLinecap="round" transform="rotate(-90 75 75)" />
            <text x="75" y="78" textAnchor="middle" fontSize="28" fontWeight="650" fill="currentColor">{vram.percent}%</text>
            <text x="75" y="100" textAnchor="middle" fontSize="12" fill="var(--hcc-muted)">已占用</text>
          </svg>
          <div className="hcc-col hcc-muted">已用<strong>{gb(vram.used)} GB</strong>可用<strong>{gb(vram.free)} GB</strong></div>
        </div> : <div className="hcc-empty">显存用量未知</div>}
      </section>
      <section className="hcc-card">
        <div className="hcc-row hcc-wrap"><h3>显存趋势 · GB</h3><small className="hcc-push hcc-muted">本次会话 · 每 5 秒采样 · 最近 {SAMPLE_LIMIT} 次</small></div>
        {vram ? <Trend samples={samples} total={vram.total} /> : <div className="hcc-empty">暂无可用采样</div>}
      </section>
    </div>
    <section className="hcc-card">
      <h3>模型统计</h3>
      <div className="hcc-dash-grid">
        {modelCategories.map(([name], i) => <div key={name} className="hcc-model-count">
          <span>{name}</span><strong>{counts?.[i] ?? (snapshot && !counts ? "查询中" : unknown)}</strong>
        </div>)}
      </div>
    </section>
    <section className="hcc-card">
      <div className="hcc-row"><h3>任务队列</h3><small className="hcc-push hcc-muted">全机 · 只读</small></div>
      {queue?.rows.length ? <div className="hcc-queue">{queue.rows.map((row, i) =>
        <div className="hcc-row" key={i}>
          <span className={"hcc-tag " + (row.running ? "hcc-good" : "hcc-muted")}>{row.running ? "运行中" : "排队中"}</span>
          {row.number != null && <code>#{row.number}</code>}
          {!row.running && <small className="hcc-muted hcc-push">队列位置 {row.order}</small>}
        </div>)}</div> : <span className="hcc-muted">{queue ? "暂无运行或排队任务" : "未知 · 无法获取队列"}</span>}
    </section>
  </main>;
}

function Trend({ samples, total }: { samples: Sample[]; total: number }) {
  const gradient = useId();
  if (!samples.length) return null;
  const first = samples[0].at;
  const last = samples[samples.length - 1].at;
  const points = samples.map(({ at, used }) => [
    5 + 490 * (at - first) / Math.max(1, last - first), 129 - 124 * used / total,
  ]);
  const line = points.map((pair) => pair.join(",")).join(" ");
  const [x, y] = points[points.length - 1];
  return <>
    <div className="hcc-row hcc-plot">
      <div className="hcc-col hcc-small hcc-muted"><span>{gb(total)}</span><span>{gb(total / 2)}</span><span>0</span></div>
      <svg viewBox="0 0 500 134" preserveAspectRatio="none" role="img" aria-label="本次会话显存采样折线">
        <defs><linearGradient id={gradient} x2="0" y2="1">
          <stop stopColor="var(--hcc-violet)" stopOpacity=".26" />
          <stop offset="1" stopColor="var(--hcc-violet)" stopOpacity=".02" />
        </linearGradient></defs>
        {[5,67,129].map((n) => <path key={n} d={`M5 ${n} H495`} stroke="var(--hcc-line)" strokeDasharray="4 4" />)}
        <polygon points={`5,129 ${line} ${x},129`} fill={`url(#${gradient})`} />
        <polyline points={line} fill="none" stroke="var(--hcc-violet)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <circle cx={x} cy={y} r="4" fill="var(--hcc-violet)" />
      </svg>
    </div>
    <div className="hcc-row hcc-small hcc-muted">{time(first)}<span className="hcc-push">{samples.length} 次采样 · {time(last)}</span></div>
  </>;
}

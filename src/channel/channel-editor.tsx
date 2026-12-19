import { useEffect, useMemo, useRef, useState } from "react";
import { address, check, isMixedContentUrl, Notice, validateToken } from "../core/index.mjs";
import {
  clearChannelToken,
  getChannelToken,
  setChannelToken,
  subscribeVault,
} from "../store/credential-vault";
import {
  getJobsByChannel,
  getWorkflowsByChannel,
  setDefaultWorkflow,
  syncChannelMeta,
  useWorkspaceState,
} from "../store/workspace-store";
import { readAuthMode, type AuthMode, type ChannelProviderEditorProps, type ComfyWorkflowRecord } from "../types";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  ClockIcon,
  ImageIcon,
  ImagesIcon,
  PlugZapIcon,
  PlusIcon,
  ServerIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  StarIcon,
  TimerIcon,
} from "../components/icons";
import { LimitsDialog, MixedContentDialog } from "../components/mixed-content-dialog";
import { ComfyWorkflowsPage } from "../pages/workflows-page";
import { TaskHistoryDrawer } from "../components/job-history-drawer";

type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "ok"; summary: string }
  | { status: "error"; message: string };

const AUTH_OPTIONS: Array<{ value: AuthMode; label: string }> = [
  { value: "none", label: "免鉴权" },
  { value: "bearer", label: "Bearer" },
  { value: "key", label: "X-API-Key" },
];

function workflowSizeKb(w: ComfyWorkflowRecord): string {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(w.graph)).byteLength;
    return `${(bytes / 1024).toFixed(1)} KB`;
  } catch {
    return "0.0 KB";
  }
}

export function ComfyChannelEditor({ channel, onChange }: ChannelProviderEditorProps) {
  useWorkspaceState();
  const authMode = readAuthMode(channel.providerConfig);
  const [urlDraft, setUrlDraft] = useState(channel.baseUrl);
  const [tokenInput, setTokenInput] = useState(() => getChannelToken(channel.id, channel.baseUrl, authMode));
  const [testState, setTestState] = useState<TestState>({ status: "idle" });
  const [helpOpen, setHelpOpen] = useState(false);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [tab, setTab] = useState<"connection" | "workflows">("connection");
  const [editor, setEditor] = useState<{ id: string; category: "all" | "t2i" | "i2i" } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (editor && !dialog.current?.open) dialog.current?.showModal();
  }, [editor]);
  const [jobsOpen, setJobsOpen] = useState(false);

  useEffect(() => {
    setUrlDraft(channel.baseUrl);
  }, [channel.id, channel.baseUrl]);

  useEffect(() => {
    syncChannelMeta(channel);
  }, [channel.id, channel.name, channel.baseUrl, authMode]);

  useEffect(() => {
    const refreshToken = () => {
      setTokenInput(getChannelToken(channel.id, channel.baseUrl, authMode));
    };
    refreshToken();
    return subscribeVault(refreshToken);
  }, [channel.id, channel.baseUrl, authMode]);

  const urlError = useMemo(() => {
    if (!urlDraft.trim()) return "";
    try {
      address(urlDraft);
      return "";
    } catch (err) {
      return err instanceof Notice ? err.message : "服务地址格式不正确";
    }
  }, [urlDraft]);

  const mixedContent = useMemo(() => isMixedContentUrl(urlDraft), [urlDraft]);
  const workflows = getWorkflowsByChannel(channel.id);
  const jobs = getJobsByChannel(channel.id, channel.baseUrl);

  const handleAuthModeChange = (nextMode: AuthMode) => {
    if (nextMode === authMode) return;
    clearChannelToken(channel.id);
    setTokenInput("");
    setTestState({ status: "idle" });
    onChange({ providerConfig: { ...(channel.providerConfig || {}), authMode: nextMode } });
  };

  const handleTokenChange = (nextVal: string) => {
    setTokenInput(nextVal);
    try {
      const normalized = address(urlDraft);
      setChannelToken(channel.id, normalized, authMode, nextVal);
    } catch {
      clearChannelToken(channel.id);
    }
  };

  const handleBaseUrlChange = (nextBase: string) => {
    setUrlDraft(nextBase);
    setTestState({ status: "idle" });
    if (!nextBase.trim()) {
      clearChannelToken(channel.id);
      setTokenInput("");
      if (channel.baseUrl) onChange({ baseUrl: "" });
      return;
    }
    let normalized: string;
    try {
      normalized = address(nextBase);
    } catch {
      // P1: 非法地址绝不写入宿主 baseUrl 或镜像，同时立刻清除旧令牌防误发
      clearChannelToken(channel.id);
      setTokenInput("");
      return;
    }
    let prevNormalized = "";
    try {
      prevNormalized = channel.baseUrl ? address(channel.baseUrl) : "";
    } catch {
      prevNormalized = "";
    }
    // P2: 规范化地址变化时立刻清空纯内存令牌，严禁自动转绑旧主机令牌到新主机
    if (normalized !== prevNormalized) {
      clearChannelToken(channel.id);
      setTokenInput("");
      onChange({ baseUrl: normalized });
    }
  };

  const handleTestConnection = async () => {
    let normalized: string;
    try {
      normalized = address(urlDraft);
      validateToken(authMode, tokenInput);
    } catch (err) {
      setTestState({
        status: "error",
        message: err instanceof Notice ? err.message : "请检查服务地址和鉴权配置",
      });
      return;
    }

    if (normalized !== channel.baseUrl) {
      onChange({ baseUrl: normalized });
    }
    if (authMode !== "none") {
      setChannelToken(channel.id, normalized, authMode, tokenInput);
    }

    setTestState({ status: "testing" });
    try {
      const stats = await check({ base: normalized, mode: authMode }, tokenInput);
      const osLabel = stats.hostOs === "windows" ? "Windows" : stats.os;
      setTestState({
        status: "ok",
        summary: `已连接 · ${osLabel} · ${stats.gpuName}`,
      });
    } catch (err) {
      setTestState({
        status: "error",
        message: err instanceof Notice ? err.message : "连接失败，请检查服务地址、网络或 CORS 配置",
      });
    }
  };

  const openWorkflowManager = (workflowId?: string, category?: "all" | "t2i" | "i2i") => {
    syncChannelMeta(channel);
    setEditor({ id: workflowId ?? "", category: category ?? "all" });
  };

  const groups: Array<{ key: "t2i" | "i2i"; label: string; items: ComfyWorkflowRecord[] }> = [
    { key: "t2i", label: "文生图", items: workflows.filter((w) => w.category === "t2i") },
    { key: "i2i", label: "图生图", items: workflows.filter((w) => w.category === "i2i") },
  ];

  return (
    <div className="hcc-root hcc-col" style={{ height: "100%", minHeight: 0 }}>
      <div className="hcc-row hcc-channel-tabs">
        <div className="hcc-seg">
          <button type="button" className="hcc-seg-btn" data-active={tab === "connection"} aria-pressed={tab === "connection"} onClick={() => setTab("connection")}>连接配置</button>
          <button type="button" className="hcc-seg-btn" data-active={tab === "workflows"} aria-pressed={tab === "workflows"} onClick={() => setTab("workflows")}>工作流（{workflows.length}）</button>
        </div>
      </div>
      {tab === "connection" ? (
      <div className="hcc-col hcc-gap hcc-grow" style={{ padding: "18px 20px", overflowY: "auto" }}>
        {/* 基础信息 */}
        <div className="hcc-grid-1-2">
          <label className="hcc-field-label">
            渠道名称
            <input
              className="hcc-input"
              aria-label="渠道名称"
              placeholder="例如 本机 ComfyUI (4090)"
              value={channel.name}
              onChange={(e) => onChange({ name: e.target.value })}
            />
          </label>
          <label className="hcc-field-label">
            服务地址
            <input
              className="hcc-input"
              aria-label="服务地址"
              placeholder="http://127.0.0.1:8188"
              value={urlDraft}
              onChange={(e) => handleBaseUrlChange(e.target.value)}
            />
          </label>
        </div>

        {urlError ? (
          <div className="hcc-notice hcc-red" role="alert">
            <AlertCircleIcon size={15} />
            <span>{urlError}</span>
          </div>
        ) : null}

        {/* 鉴权模式 + 测试连接 */}
        <div className="hcc-row hcc-wrap">
          <span className="hcc-small" style={{ fontWeight: 500 }}>
            鉴权方式
          </span>
          <div className="hcc-seg" role="group" aria-label="鉴权方式">
            {AUTH_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="hcc-seg-btn"
                data-active={authMode === opt.value}
                onClick={() => handleAuthModeChange(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="hcc-btn hcc-btn-outline hcc-push"
            disabled={testState.status === "testing"}
            onClick={() => void handleTestConnection()}
            title="GET /system_stats · 10s 超时"
          >
            <PlugZapIcon size={15} />
            {testState.status === "testing" ? "测试中…" : "测试连接"}
          </button>
        </div>

        {/* 条件显示的纯内存访问令牌 */}
        {authMode !== "none" ? (
          <div className="hcc-col" style={{ gap: 6 }}>
            <label className="hcc-field-label">
              {authMode === "bearer" ? "Bearer 访问令牌" : "X-API-Key 访问令牌"}
              <input
                type="password"
                className="hcc-input"
                autoComplete="new-password"
                aria-label="访问令牌"
                placeholder="请输入访问令牌（仅 ASCII 可打印字符）"
                value={tokenInput}
                onChange={(e) => handleTokenChange(e.target.value)}
              />
            </label>
            <div className="hcc-row hcc-small hcc-muted">
              <ShieldCheckIcon size={14} />
              <span>仅当前页面内存有效，刷新或停用插件后清零，绝不写入配置或随导出泄露</span>
            </div>
          </div>
        ) : null}

        {/* HTTPS 混合内容警告条 */}
        {mixedContent ? (
          <div className="hcc-notice hcc-warn" role="status">
            <ShieldAlertIcon size={15} />
            <span className="hcc-grow">HTTPS 页面访问 HTTP 服务，浏览器可能拦截混合内容</span>
            <button
              type="button"
              className="hcc-btn hcc-btn-outline hcc-btn-tiny"
              onClick={() => setHelpOpen(true)}
            >
              查看排查指引
            </button>
          </div>
        ) : null}

        {/* 连接测试反馈条 */}
        <div
          className={`hcc-notice ${
            testState.status === "ok"
              ? "hcc-good"
              : testState.status === "error"
                ? "hcc-red"
                : "hcc-muted"
          }`}
          role="status"
        >
          {testState.status === "ok" ? (
            <CheckCircleIcon size={15} />
          ) : testState.status === "error" ? (
            <AlertCircleIcon size={15} />
          ) : (
            <ServerIcon size={15} />
          )}
          <span className="hcc-grow">
            {testState.status === "ok"
              ? testState.summary
              : testState.status === "error"
                ? testState.message
                : testState.status === "testing"
                  ? "正在测试 GET /system_stats…"
                  : "尚未测试连接，填好地址后可原地测通"}
          </span>
          {testState.status === "error" ? (
            <button
              type="button"
              className="hcc-btn hcc-btn-outline hcc-btn-tiny"
              onClick={() => setHelpOpen(true)}
            >
              查看排查指引
            </button>
          ) : (
            <span className="hcc-small hcc-mono hcc-muted">GET /system_stats</span>
          )}
        </div>

      </div>
      ) : (
      <div className="hcc-col hcc-gap hcc-grow hcc-workflow-scroll" style={{ padding: "18px 20px" }}>
        {/* 已绑定工作流矩阵 */}
        <div className="hcc-row">
          <strong style={{ fontSize: 14 }}>已绑定工作流</strong>
          <span className="hcc-small hcc-muted">{workflows.length}</span>
          <button
            type="button"
            className="hcc-btn hcc-btn-outline hcc-push"
            onClick={() => openWorkflowManager()}
          >
            打开全屏工作流管理
            <ArrowUpRightIcon size={14} />
          </button>
        </div>

        {groups.map((grp) => (
          <div key={grp.key} className="hcc-matrix">
            <div className="hcc-matrix-row hcc-matrix-head">
              {grp.key === "t2i" ? <ImageIcon size={14} /> : <ImagesIcon size={14} />}
              <strong>{grp.label}</strong>
              <span className="hcc-small hcc-muted hcc-push">JSON 体积</span>
            </div>

            {grp.items.length === 0 ? (
              <div className="hcc-matrix-row hcc-muted">
                <span>尚未绑定{grp.label}工作流</span>
                <button
                  type="button"
                  className="hcc-btn hcc-btn-outline hcc-btn-tiny hcc-push"
                  onClick={() => openWorkflowManager(undefined, grp.key)}
                >
                  <PlusIcon size={13} />
                  导入工作流
                </button>
              </div>
            ) : (
              grp.items.map((wf) => (
                <div key={wf.id} className="hcc-matrix-row">
                  <button
                    type="button"
                    className="hcc-btn hcc-btn-link hcc-grow hcc-cut"
                    onClick={() => openWorkflowManager(wf.id)}
                  >
                    <span className="hcc-col hcc-cut">
                      <span className="hcc-cut">{wf.name}</span>
                      <small className="hcc-muted">负向提示词 · {wf.slots.negative ? "#" + wf.slots.negative.join(" / ") : "未绑定"}</small>
                    </span>
                  </button>

                  <span className={`hcc-tag ${wf.confirmed ? "hcc-good" : "hcc-warn"}`}>
                    {wf.confirmed ? "已确认" : "待复核"}
                  </span>

                  {wf.isDefault ? (
                    <span className="hcc-row hcc-small" style={{ width: 82, justifyContent: "center" }}>
                      <StarIcon size={13} />
                      默认
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="hcc-btn hcc-btn-tiny"
                      style={{ width: 82 }}
                      disabled={!wf.confirmed}
                      title={wf.confirmed ? "设为该分类默认工作流" : "需先核对槽位并保存"}
                      onClick={() => void setDefaultWorkflow(channel.id, wf.id)}
                    >
                      设为默认
                    </button>
                  )}

                  <span className="hcc-small hcc-muted" style={{ minWidth: 54, textAlign: "right" }}>
                    {workflowSizeKb(wf)}
                  </span>

                  <button
                    type="button"
                    className="hcc-btn hcc-btn-icon hcc-muted"
                    title={`编辑 ${wf.name}`}
                    aria-label={`编辑 ${wf.name}`}
                    onClick={() => openWorkflowManager(wf.id)}
                  >
                    <ChevronRightIcon size={15} />
                  </button>
                </div>
              ))
            )}
          </div>
        ))}
      </div>

      )}
      <dialog ref={dialog} className="hcc-editor-full" aria-label="全屏工作流管理" onClose={() => setEditor(null)}>
        {editor && <ComfyWorkflowsPage embedded={{ ...editor, channelId: channel.id }} onBack={() => dialog.current?.close()} />}
      </dialog>
      {/* 底部操作栏 */}
      <div className="hcc-foot">
        <button type="button" className="hcc-btn" onClick={() => setJobsOpen(true)}>
          <ClockIcon size={15} />
          已受理任务（{jobs.length}）
        </button>
        <button
          type="button"
          className="hcc-btn hcc-btn-tiny hcc-muted hcc-push"
          onClick={() => setLimitsOpen(true)}
        >
          <TimerIcon size={13} />
          请求时限
        </button>
        <button type="button" className="hcc-btn hcc-btn-tiny hcc-muted" onClick={() => setHelpOpen(true)}>
          <AlertCircleIcon size={13} />
          排查指引
        </button>
      </div>

      <MixedContentDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <LimitsDialog open={limitsOpen} onClose={() => setLimitsOpen(false)} />
      <TaskHistoryDrawer
        key={channel.id + channel.baseUrl + authMode}
        open={jobsOpen}
        channelId={channel.id}
        baseUrl={channel.baseUrl}
        authMode={authMode}
        onClose={() => setJobsOpen(false)}
      />
    </div>
  );
}

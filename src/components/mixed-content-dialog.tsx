import { useState } from "react";
import { buildCorsCommand } from "../core/index.mjs";
import { CopyIcon, ShieldAlertIcon, XIcon } from "./icons";

type MixedContentDialogProps = {
  open: boolean;
  onClose: () => void;
};

export function MixedContentDialog({ open, onClose }: MixedContentDialogProps) {
  const [copied, setCopied] = useState(false);
  if (!open) return null;

  const command = buildCorsCommand();

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard permission errors
    }
  };

  return (
    <div className="hcc-portal hcc-backdrop" onClick={onClose} role="presentation">
      <div
        className="hcc-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="连接排查指引"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hcc-row">
          <strong className="hcc-grow" style={{ fontSize: 16 }}>
            连接排查指引
          </strong>
          <button type="button" className="hcc-btn hcc-btn-icon" aria-label="关闭" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </div>

        <div className="hcc-notice hcc-warn">
          <ShieldAlertIcon size={16} />
          <span>HTTPS 页面可能拦截 HTTP 混合内容，请优先为远端 ComfyUI 配置 HTTPS。</span>
        </div>

        <div className="hcc-col hcc-gap-sm" style={{ fontSize: 13 }}>
          <p style={{ margin: 0 }}>
            1. 确认 ComfyUI 服务已启动，核对地址、端口与鉴权方式。测试连接会调用{" "}
            <code className="hcc-mono">GET /system_stats</code>（10s 超时）。
          </p>
          <p style={{ margin: 0 }}>
            2. 如在远程或局域网访问，请在浏览器站点设置中允许本地网络访问，并检查防火墙或反向代理。
          </p>
          <p style={{ margin: 0 }}>
            3. 若提示跨域（CORS），请用下方命令启动 ComfyUI，仅放行当前精确来源（避免使用通配符{" "}
            <code className="hcc-mono">*</code>）：
          </p>
        </div>

        <pre className="hcc-pre">{command}</pre>

        <div className="hcc-row">
          <button type="button" className="hcc-btn hcc-btn-outline" onClick={() => void copyCommand()}>
            <CopyIcon size={14} />
            {copied ? "已复制启动命令" : "复制启动命令"}
          </button>
          <button type="button" className="hcc-btn hcc-btn-primary hcc-push" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}

export function LimitsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  const rows: Array<[string, string, string]> = [
    ["测试连接", "GET /system_stats", "10s"],
    ["上传参考图", "POST /upload/image", "60s"],
    ["提交任务", "POST /prompt", "30s"],
    ["历史轮询", "GET /history/{id}", "2s + WS"],
    ["取回图片", "GET /view", "60s"],
    ["本地总等待", "保留 prompt_id", "600s"],
  ];
  return (
    <div className="hcc-portal hcc-backdrop" onClick={onClose} role="presentation">
      <div
        className="hcc-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="请求时限说明"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hcc-row">
          <strong className="hcc-grow" style={{ fontSize: 16 }}>
            请求时限与防重发机制
          </strong>
          <button type="button" className="hcc-btn hcc-btn-icon" aria-label="关闭" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </div>

        <div className="hcc-col">
          {rows.map(([label, api, limit]) => (
            <div key={label} className="hcc-row hcc-port-row">
              <span>{label}</span>
              <code className="hcc-mono hcc-muted">{api}</code>
              <strong className="hcc-push">{limit}</strong>
            </div>
          ))}
        </div>

        <p className="hcc-small hcc-muted" style={{ margin: 0 }}>
          WebSocket 断线会自动静默降级为 2s HTTP 轮询。提交状态未知或等待超时均绝不自动重发{" "}
          <code className="hcc-mono">/prompt</code>，可在「已受理任务」中仅通过{" "}
          <code className="hcc-mono">/history</code> 与 <code className="hcc-mono">/view</code> 安全查回结果。
        </p>

        <div className="hcc-row">
          <button type="button" className="hcc-btn hcc-btn-primary hcc-push" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

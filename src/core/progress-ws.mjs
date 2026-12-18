import { address } from "./address.mjs";

/**
 * 构建 ComfyUI WebSocket 进度监听地址（http -> ws, https -> wss）。
 */
export function buildProgressWsUrl(base, clientId) {
  const root = address(base);
  const wsRoot = root.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
  return `${wsRoot}/ws?clientId=${encodeURIComponent(clientId)}`;
}

/**
 * 打开可选的 WebSocket 实时进度通道；任何连接或解析失败均静默降级为 HTTP /history 轮询，绝不影响主流程。
 */
export function openProgressSocket({
  base,
  clientId,
  graph = {},
  signal,
  onProgress,
  onDisconnect,
  WebSocketImpl = globalThis.WebSocket,
}) {
  let promptId = "";
  let currentNodeLabel = "";
  let closed = false;
  let ws = null;

  const setPromptId = (id) => {
    promptId = String(id || "");
  };

  const close = () => {
    if (closed) return;
    closed = true;
    try {
      ws?.close();
    } catch {
      // ignore
    }
    ws = null;
  };

  if (!WebSocketImpl || signal?.aborted) {
    onDisconnect?.();
    return { setPromptId, close };
  }

  try {
    const url = buildProgressWsUrl(base, clientId);
    ws = new WebSocketImpl(url);

    const onAbort = () => close();
    signal?.addEventListener("abort", onAbort, { once: true });

    ws.onmessage = (event) => {
      if (closed || typeof event?.data !== "string") return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      const type = msg?.type;
      const data = msg?.data || {};
      const msgPromptId = typeof data.prompt_id === "string" ? data.prompt_id : "";

      if (promptId && msgPromptId && msgPromptId !== promptId) return;

      if (type === "status") {
        const remaining = data?.status?.exec_info?.queue_remaining;
        if (typeof remaining === "number" && remaining > 0 && !currentNodeLabel) {
          onProgress?.({
            phase: "queued",
            label: remaining > 1 ? `排队中（队列 ${remaining}）` : "排队中…",
          });
        }
        return;
      }

      if (type === "execution_start") {
        onProgress?.({
          phase: "running",
          percent: 5,
          label: "开始执行工作流…",
        });
        return;
      }

      if (type === "executing") {
        const nodeId = data.node != null ? String(data.node) : "";
        if (!nodeId) {
          onProgress?.({ phase: "running", percent: 98, label: "正在取回结果…" });
          return;
        }
        const classType = graph?.[nodeId]?.class_type || `节点 #${nodeId}`;
        currentNodeLabel = classType;
        onProgress?.({
          phase: "running",
          label: `执行中 · ${classType}`,
        });
        return;
      }

      if (type === "progress") {
        const value = Number(data.value);
        const max = Number(data.max);
        if (Number.isFinite(value) && Number.isFinite(max) && max > 0) {
          const percent = Math.max(1, Math.min(99, Math.round((value / max) * 100)));
          const prefix = currentNodeLabel || (data.node ? graph?.[String(data.node)]?.class_type || `#${data.node}` : "采样中");
          onProgress?.({
            phase: "running",
            percent,
            label: `${prefix} ${value}/${max}`,
          });
        }
      }
    };

    ws.onerror = () => {
      if (!closed) {
        onDisconnect?.();
        close();
      }
    };

    ws.onclose = () => {
      signal?.removeEventListener("abort", onAbort);
      if (!closed) {
        closed = true;
        onDisconnect?.();
      }
    };
  } catch {
    onDisconnect?.();
  }

  return { setPromptId, close };
}

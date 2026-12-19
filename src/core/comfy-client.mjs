import { address, validateToken } from "./address.mjs";
import { detectComfyuiHostOs } from "./binding-engine.mjs";
import { fail, Notice, scrubSecret, translatePrompt400 } from "./errors.mjs";

const NETWORK_ERROR = "连接失败，请检查服务地址、网络或跨域许可（浏览器无法区分网络与 CORS）";

/**
 * 统一 ComfyUI HTTP 客户端，强制执行全部安全红线：
 * redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer"。
 */
export function client({ base, mode = "none" }, secret = "", signal) {
  const root = address(base);
  validateToken(mode, secret);

  return async (path, init = {}, limit = 10000, responseType = "json") => {
    const modeType = responseType === true ? "blob" : responseType === false ? "json" : responseType;
    const headers = new Headers(init.headers);
    if (mode === "bearer") headers.set("Authorization", "Bearer " + secret);
    if (mode === "key") headers.set("X-API-Key", secret);
    const timeout = AbortSignal.timeout(Math.ceil(Math.max(1, limit)));

    try {
      const r = await fetch(root + path, {
        ...init,
        headers,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });

      if (r.status === 401 || r.status === 403) {
        fail("鉴权失败，请检查鉴权方式与令牌");
      }

      if (!r.ok) {
        if (path === "/prompt" && r.status === 400) {
          const detail = await r.text();
          translatePrompt400(detail, secret);
        }
        if (path === "/system_stats") {
          fail("连接失败，非 ComfyUI 或地址错误 HTTP " + r.status);
        }
        fail("执行失败，服务返回 HTTP " + r.status);
      }

      if (modeType === "blob") return await r.blob();
      if (modeType === "void") {
        await r.text().catch(() => "");
        return undefined;
      }

      try {
        return await r.json();
      } catch (e) {
        if (timeout.aborted) throw e;
        fail(path === "/system_stats" ? "非 ComfyUI，系统信息格式不正确" : "执行失败，服务响应不是 JSON");
      }
    } catch (e) {
      signal?.throwIfAborted();
      if (path === "/prompt" && (!(e instanceof Notice) || /HTTP 5|响应不是/.test(e.message))) {
        fail("提交状态未知，请先查服务端，勿重复提交");
      }
      if (e instanceof Notice) {
        const clean = scrubSecret(e.message, secret);
        if (clean !== e.message) fail(clean);
        throw e;
      }
      fail(timeout.aborted ? "连接超时，请检查服务状态" : NETWORK_ERROR);
    }
  };
}

/**
 * 测试连接并返回标准化系统与显存信息（GET /system_stats，10s 超时）。
 */
export async function check(config, secret = "", signal) {
  const data = await client(config, secret, signal)("/system_stats", {}, 10000, "json");
  if (typeof data?.system?.os !== "string" || !data.system.os || !Array.isArray(data.devices)) {
    fail("非 ComfyUI，缺少 system.os 或 devices");
  }
  const primary = data.devices[0] || null;
  const vramTotal = typeof primary?.vram_total === "number" ? primary.vram_total : 0;
  const vramFree = typeof primary?.vram_free === "number" ? primary.vram_free : 0;
  const vramUsed = Math.max(0, vramTotal - vramFree);
  const vramUsedPercent = vramTotal > 0 ? Math.min(100, Math.round((vramUsed / vramTotal) * 100)) : 0;

  return {
    os: scrubSecret(data.system.os, secret),
    hostOs: detectComfyuiHostOs(data),
    devices: data.devices,
    gpuName: typeof primary?.name === "string" && primary.name.trim() ? scrubSecret(primary.name.trim(), secret) : "CPU / 未知设备",
    vramTotal,
    vramFree,
    vramUsed,
    vramUsedPercent,
    raw: data,
  };
}

/**
 * 查询远端 ComfyUI 队列状态（GET /queue，10s）。
 */
export async function getQueueStatus(config, secret = "", signal) {
  const data = await client(config, secret, signal)("/queue", {}, 10000, "json");
  const running = Array.isArray(data?.queue_running) ? data.queue_running : [];
  const pending = Array.isArray(data?.queue_pending) ? data.queue_pending : [];
  const extractId = (row) => (Array.isArray(row) && typeof row[1] === "string" ? row[1] : "");
  const runningIds = new Set(running.map(extractId).filter(Boolean));
  const pendingIds = new Set(pending.map(extractId).filter(Boolean));
  return {
    runningCount: running.length,
    pendingCount: pending.length,
    runningIds,
    pendingIds,
    raw: data,
  };
}

/**
 * 卸载模型并释放显存（POST /free，15s）。
 */
export async function freeMemory(config, secret = "", options = { unload_models: true, free_memory: true }, signal) {
  await client(config, secret, signal)(
    "/free",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        unload_models: options.unload_models ?? true,
        free_memory: options.free_memory ?? true,
      }),
    },
    15000,
    "void",
  );
}

/**
 * 安全取消远端任务：
 * 1. 查询 GET /queue 核对当前 promptId 所处队列；
 * 2. 若在 queue_pending，发 POST /queue { delete: [promptId] } 移除；
 * 3. **仅当明确确认 promptId 在 queue_running 中执行时**，才发 POST /interrupt，绝不误杀同机其他人的任务！
 */
export async function cancelRemotePrompt(config, secret = "", promptId) {
  if (!promptId || !/^[\w-]+$/.test(promptId)) {
    return { removedFromPending: false, interruptedRunning: false };
  }
  const req = client(config, secret);
  let removedFromPending = false;
  let interruptedRunning = false;

  try {
    const queue = await getQueueStatus(config, secret);
    if (queue.pendingIds.has(promptId)) {
      await req(
        "/queue",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ delete: [promptId] }),
        },
        8000,
        "void",
      );
      removedFromPending = true;
    }
    if (queue.runningIds.has(promptId)) {
      await req(
        "/interrupt",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
        8000,
        "void",
      );
      interruptedRunning = true;
    }
  } catch {
    // Best-effort cancellation; never mask user abort error
  }

  return { removedFromPending, interruptedRunning };
}

const EXPERIMENT_CATEGORY_MAP = {
  checkpoint: "checkpoints",
  checkpoints: "checkpoints",
  unet: "diffusion_models",
  diffusion_models: "diffusion_models",
  clip: "text_encoders",
  text_encoders: "text_encoders",
  vae: "vae",
  lora: "loras",
  loras: "loras",
  controlnet: "controlnet",
  upscale_models: "upscale_models",
};

/**
 * 拉取远端模型权重列表：
 * 优先请求 /api/experiment/models/{cat}（含文件大小），
 * 若服务端不支持（404/空/错误）则自动回退标准 ComfyUI /object_info/{classType}。
 */
export async function fetchRemoteModels(config, secret = "", { category, classType, inputKey }, signal) {
  const req = client(config, secret, signal);
  // 权重名会写回工作流，含凭据的候选直接丢弃，不把脱敏占位符当作文件名。
  const safeName = (name) => typeof name === "string" && name.trim() && scrubSecret(name, secret) === name;
  const endpointCat = EXPERIMENT_CATEGORY_MAP[String(category || "").toLowerCase()] || String(category || "checkpoints");

  let firstError = null;
  try {
    const data = await req(`/api/experiment/models/${encodeURIComponent(endpointCat)}`, {}, 15000, "json");
    if (Array.isArray(data) && data.length > 0) {
      return data
        .filter((item) => safeName(item?.name))
        .map((item) => ({
          name: item.name.trim(),
          size: typeof item.size === "number" ? item.size : undefined,
        }));
    }
  } catch (err) {
    if (err instanceof Notice && /鉴权失败/.test(err.message)) throw err;
    firstError = err;
  }

  // 回退标准 ComfyUI /object_info/{classType}
  if (classType && inputKey) {
    const info = await req(`/object_info/${encodeURIComponent(classType)}`, {}, 15000, "json");
    const nodeMeta = info?.[classType];
    const fieldSpec =
      nodeMeta?.input?.required?.[inputKey] ?? nodeMeta?.input?.optional?.[inputKey];
    const list = Array.isArray(fieldSpec) && Array.isArray(fieldSpec[0]) ? fieldSpec[0] : null;
    if (list) {
      return list
        .filter(safeName)
        .map((name) => ({ name: name.trim() }));
    }
  }

  if (firstError) throw firstError;
  return [];
}

/**
 * 将图片 Blob 转为 data URL（浏览器 FileReader 或 Node.js Buffer 回退）。
 */
export async function blobToDataUrl(blob) {
  if (typeof FileReader !== "undefined") {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Notice("执行失败，图片读取失败"));
      reader.readAsDataURL(blob);
    });
  }
  const buf = Buffer.from(await blob.arrayBuffer());
  const mime = blob.type || "image/png";
  return `data:${mime};base64,${buf.toString("base64")}`;
}

/**
 * 从已受理任务仅查询结果（GET /history/{promptId} + GET /view），绝不重发 POST /prompt。
 */
export async function recoverPromptResult(config, secret = "", promptId, outputNodeId = "", signal) {
  if (!promptId || !/^[\w-]+$/.test(promptId)) {
    fail("无效的任务编号");
  }
  const req = client(config, secret, signal);
  const history = await req("/history/" + encodeURIComponent(promptId), {}, 15000, "json");
  const row = history?.[promptId];
  if (!row) {
    return { status: "pending" };
  }

  const problem = row?.status?.messages?.find?.((m) =>
    ["execution_error", "execution_interrupted"].includes(m[0]),
  );
  if (row?.status?.status_str === "error" || problem) {
    const node = String(problem?.[1]?.node_id || "");
    const errorMessage =
      problem?.[0] === "execution_interrupted"
        ? "执行失败，服务中止任务"
        : /^\d+$/.test(node)
          ? "执行失败，请检查节点 " + node
          : "执行失败，请在服务端查看节点错误";
    return {
      status: problem?.[0] === "execution_interrupted" ? "interrupted" : "error",
      errorMessage,
    };
  }

  const explicitOutputId = typeof outputNodeId === "string" ? outputNodeId.trim() : "";
  let file = explicitOutputId ? row?.outputs?.[explicitOutputId]?.images?.[0] : null;
  if (!explicitOutputId && !file?.filename && row?.outputs && typeof row.outputs === "object") {
    for (const out of Object.values(row.outputs)) {
      if (out?.images?.[0]?.filename) {
        file = out.images[0];
        break;
      }
    }
  }

  if (file?.filename) {
    const query = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder || "",
      type: file.type || "output",
    });
    const blob = await req("/view?" + query, {}, 60000, "blob");
    if (!blob.type.startsWith("image/") || !blob.size) {
      fail("执行失败，未取得有效图片");
    }
    const imageDataUrl = await blobToDataUrl(blob);
    return { status: "completed", imageDataUrl, blob, filename: file.filename };
  }

  const hasOtherOutputs = Boolean(row?.outputs && typeof row.outputs === "object" && Object.keys(row.outputs).length > 0);
  if (row?.status?.completed || row?.status?.status_str === "success" || (explicitOutputId && hasOtherOutputs)) {
    fail(
      explicitOutputId
        ? `执行完成，指定输出节点 #${explicitOutputId} 未取得图片，请检查输出节点`
        : "执行完成但未取得图片，请检查输出节点",
    );
  }

  return { status: "pending" };
}

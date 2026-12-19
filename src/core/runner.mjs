import { address } from "./address.mjs";
import { applyRuntimeBindings, randomSeed, resolveTargetSize } from "./binding-engine.mjs";
import { blobToDataUrl, cancelRemotePrompt, check, client } from "./comfy-client.mjs";
import { fail, Notice } from "./errors.mjs";
import { validateWorkflow } from "./slot-analyzer.mjs";
import { openProgressSocket } from "./progress-ws.mjs";

const H_CANVAS_REF_PREFIX = "参考图片编号：图片1。请按这些编号理解提示词中的图片引用。\n\n";
const MULTI_REF_PREFIX_RE = /^参考图片编号：[^\n]+\n\n/;
const DEFAULT_WAIT_TIMEOUT_MS = 600000;
const POLL_INTERVAL_MS = 2000;

async function resolveImageBlob(source, customToBlob, signal) {
  if (typeof customToBlob === "function") {
    return await customToBlob(source);
  }
  if (source instanceof Blob) return source;
  if (typeof source !== "string" || !source) {
    fail("参考图无效，请重新选择图片");
  }
  if (source.startsWith("data:")) {
    const comma = source.indexOf(",");
    if (comma < 0) fail("参考图数据格式无效");
    const header = source.slice(5, comma);
    const mime = header.split(";")[0] || "image/png";
    const isBase64 = header.includes(";base64");
    const raw = source.slice(comma + 1);
    if (isBase64) {
      const bin = typeof atob === "function" ? atob(raw) : Buffer.from(raw, "base64").toString("binary");
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(raw)], { type: mime });
  }
  if (source.startsWith("blob:")) {
    const resp = await fetch(source, { signal });
    if (!resp.ok) fail("参考图读取失败");
    return await resp.blob();
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(source);
  } catch {
    fail("参考图地址无效");
  }
  if (!["http:", "https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
    fail("参考图仅支持无凭据的 HTTP(S) 地址");
  }
  const resp = await fetch(parsedUrl.href, {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!resp.ok) fail("参考图读取失败");
  return await resp.blob();
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function stripHostPromptPrefix(rawPrompt, systemPrompt) {
  let prompt = String(rawPrompt ?? "");
  if (systemPrompt && prompt.startsWith(systemPrompt + "\n\n")) {
    prompt = prompt.slice(systemPrompt.length + 2);
  }
  if (prompt.startsWith(H_CANVAS_REF_PREFIX)) {
    prompt = prompt.slice(H_CANVAS_REF_PREFIX.length);
  } else if (MULTI_REF_PREFIX_RE.test(prompt)) {
    prompt = prompt.replace(MULTI_REF_PREFIX_RE, "");
  }
  return prompt;
}

/**
 * 完整原生 ComfyUI 生图编排（v2）：
 * 支持文生图（0 参考图）与多图参考图生图（1..N 参考图 + 动态剪枝）、
 * 跨平台路径适配、WS 实时进度（失败静默降级轮询）、受理即串行写 prompt_id、
 * AbortSignal 选择性远端取消（仅中断自身运行任务）、600s 超时绝不重发。
 */
export async function generateWithWorkflow(config, secret, workflow, request, hooks = {}) {
  const allWorkflows = Array.isArray(hooks.allWorkflows) ? hooks.allWorkflows : [workflow];
  validateWorkflow(workflow, allWorkflows);

  const normalizedBase = address(config.base);
  const prompt = stripHostPromptPrefix(request.prompt, request.systemPrompt);
  const slots = workflow.slots;
  const requiredImages = Array.isArray(slots?.images) ? slots.images.length : 0;
  const inputImages = Array.isArray(request.images) ? request.images : [];

  const missing = [];
  if (!prompt.trim()) missing.push("提示词");
  if (requiredImages > 0 && inputImages.length === 0) missing.push("至少一张参考图");
  if (missing.length) {
    fail("请填写" + missing.join("、"));
  }

  const req = client({ base: normalizedBase, mode: config.mode }, secret, request.signal);
  const onProgress = hooks.onProgress ?? request.onProgress;
  const sleep = request.utils?.sleep ?? ((ms) => defaultSleep(ms, request.signal));
  const waitTimeoutMs = hooks.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;

  // 1. 可选探测主机 OS（用于跨平台模型路径适配；仅在未传入 hostOs 时探测且不影响常规错误语义）
  let targetOs = hooks.hostOs;
  if (!targetOs && hooks.probeHostOs) {
    try {
      const info = await check({ base: normalizedBase, mode: config.mode }, secret, request.signal);
      targetOs = info.hostOs;
    } catch (err) {
      if (err instanceof Notice && /鉴权失败/.test(err.message)) throw err;
    }
  }

  // 2. 上传参考图（最多上传槽位数量张，60s/张）
  const uploadedNames = [];
  const uploadCount = Math.min(inputImages.length, requiredImages);
  for (let i = 0; i < uploadCount; i++) {
    onProgress?.({
      phase: "uploading",
      percent: Math.round(((i + 0.5) / Math.max(1, uploadCount)) * 15),
      label: uploadCount > 1 ? `上传参考图 ${i + 1}/${uploadCount}…` : "上传参考图…",
    });
    const blob = await resolveImageBlob(inputImages[i], request.utils?.toBlob, request.signal);
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[blob.type];
    if (!ext) fail("参考图请使用 PNG、JPEG 或 WebP");
    const form = new FormData();
    form.append("image", blob, crypto.randomUUID() + "." + ext);
    const upload = await req("/upload/image", { method: "POST", body: form }, 60000, "json");
    if (typeof upload?.name !== "string" || !upload.name) {
      fail("执行失败，未收到上传文件名");
    }
    uploadedNames.push([upload.subfolder, upload.name].filter(Boolean).join("/"));
  }

  // 3. 运行时槽位注入 + 动态剪枝 + 跨平台路径适配
  const sizeOverride = workflow.overrideSize ? resolveTargetSize(request.options) : null;
  const seedOverride = workflow.randomizeSeed ? randomSeed() : undefined;
  const preparedGraph = applyRuntimeBindings(workflow.graph, slots, {
    prompt,
    negativePrompt: typeof request.negativePrompt === "string" && request.negativePrompt.trim()
      ? request.negativePrompt
      : workflow.negativePrompt,
    refImages: uploadedNames,
    width: sizeOverride?.width,
    height: sizeOverride?.height,
    seed: seedOverride,
    targetOs,
  });

  // 4. 开启可选 WS 进度推送（失败自动静默降级为 2s 轮询）
  const clientId = crypto.randomUUID();
  const wsHandle =
    hooks.enableWs !== false
      ? openProgressSocket({
          base: normalizedBase,
          clientId,
          graph: preparedGraph,
          signal: request.signal,
          onProgress,
          onDisconnect: hooks.onWsDisconnect,
          WebSocketImpl: hooks.WebSocketImpl,
        })
      : { setPromptId: () => {}, close: () => {} };

  let acceptedPromptId = "";
  let cancelListener = null;

  try {
    // 5. 提交 POST /prompt（30s，失败/状态未知绝不重试）
    const accepted = await req(
      "/prompt",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: preparedGraph, client_id: clientId }),
      },
      30000,
      "json",
    );
    const id = accepted?.prompt_id;
    if (typeof id !== "string" || !/^[\w-]+$/.test(id)) {
      fail("提交状态未知，请先查服务端，勿重复提交");
    }
    if (secret && id.includes(secret)) {
      fail("提交状态异常，返回标识含敏感信息，请先查服务端勿重复提交");
    }
    acceptedPromptId = id;
    wsHandle.setPromptId(id);
    onProgress?.({ phase: "queued", label: "已提交，排队中…" });

    const deadline = performance.now() + waitTimeoutMs;
    const job = {
      promptId: id,
      id,
      channelId: config.channelId || "",
      workflowId: workflow.id,
      workflowName: workflow.name,
      model: workflow.name,
      flow: workflow.id,
      outputNodeId: slots.output,
      baseUrl: normalizedBase,
      base: normalizedBase,
      status: "submitted",
      createdAt: new Date().toISOString(),
      time: new Date().toISOString(),
    };

    // 6. 第一时间串行持久化 prompt_id（失败立即终止并展示编号）
    if (typeof hooks.recordJob === "function") {
      try {
        await hooks.recordJob(job);
      } catch {
        fail("已受理 " + id + "，记录保存失败，请查服务端，勿重复提交");
      }
    }

    // 7. 绑定 AbortSignal 取消联动（仅删除排队或中断确认运行中的自身 prompt_id）
    if (request.signal) {
      cancelListener = () => {
        wsHandle.close();
        hooks.onJobStatus?.(id, "cancelled");
        void cancelRemotePrompt({ base: normalizedBase, mode: config.mode }, secret, id);
      };
      if (request.signal.aborted) {
        cancelListener();
        request.signal.throwIfAborted();
      }
      request.signal.addEventListener("abort", cancelListener, { once: true });
    }

    // 8. 轮询 GET /history/{id}（每 2s 一次，总等待 600s）
    try {
      while (performance.now() < deadline) {
        let history;
        try {
          history = await req("/history/" + encodeURIComponent(id), {}, Math.max(1, deadline - performance.now()), "json");
        } catch (e) {
          if (performance.now() >= deadline) break;
          throw e;
        }
        const row = history?.[id];
        const problem = row?.status?.messages?.find?.((m) =>
          ["execution_error", "execution_interrupted"].includes(m[0]),
        );
        if (row?.status?.status_str === "error" || problem) {
          hooks.onJobStatus?.(id, problem?.[0] === "execution_interrupted" ? "cancelled" : "failed");
          const node = String(problem?.[1]?.node_id || "");
          fail(
            "执行失败，" +
              (problem?.[0] === "execution_interrupted"
                ? "服务中止任务"
                : /^\d+$/.test(node)
                  ? "请检查节点 " + node
                  : "请在服务端查看节点错误"),
          );
        }

        const file = row?.outputs?.[slots.output]?.images?.[0];
        if (file?.filename) {
          const query = new URLSearchParams({
            filename: file.filename,
            subfolder: file.subfolder || "",
            type: file.type || "output",
          });
          const result = await req("/view?" + query, {}, 60000, "blob");
          if (!result.type.startsWith("image/") || !result.size) {
            hooks.onJobStatus?.(id, "failed");
            fail("执行失败，未取得有效图片");
          }
          const dataUrl = await blobToDataUrl(result);
          hooks.onJobStatus?.(id, "completed");
          return [dataUrl];
        }

        if (row?.status?.completed || row?.status?.status_str === "success") {
          hooks.onJobStatus?.(id, "failed");
          fail("执行完成但未取得图片，请检查输出节点");
        }

        await sleep(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - performance.now())));
      }
      hooks.onJobStatus?.(id, "timeout");
      fail("本地等待超时，远端可能仍运行，请查服务端，勿重复提交");
    } catch (e) {
      if (e instanceof Notice) {
        fail(e.message + " · ID " + id);
      }
      throw e;
    }
  } finally {
    if (request.signal && cancelListener) {
      request.signal.removeEventListener("abort", cancelListener);
    }
    wsHandle.close();
    void acceptedPromptId;
  }
}

/**
 * 向后兼容的旧签名适配器（确保原 26 条回归断言 100% 行为一致）。
 */
export async function generate(config, secret, p, record) {
  const matches = (config.flows || []).filter((x) => x.name === p.model);
  if (matches.length !== 1) fail("绑定无效，请先导入工作流并绑定唯一同名模型");
  const raw = structuredClone(matches[0]);
  validateWorkflow(raw, config.flows);
  if (address(p.baseUrl) !== config.base) {
    fail("绑定无效，请将渠道地址改回插件中的服务地址");
  }

  const prompt = stripHostPromptPrefix(p.prompt, p.systemPrompt);
  const missing = [!prompt.trim() && "提示词", (p.images?.length ?? 0) !== 1 && "一张参考图"].filter(Boolean);
  if (missing.length) {
    fail("请填写" + missing.join("、") + "，请用空图片节点引用原图");
  }

  const v2Workflow = raw.slots
    ? raw
    : {
        ...raw,
        slots: {
          prompt: JSON.parse(raw.prompt),
          images: raw.image ? [JSON.parse(raw.image)] : [],
          output: raw.output,
        },
        overrideSize: false,
        randomizeSeed: false,
      };

  return generateWithWorkflow(
    config,
    secret,
    v2Workflow,
    { ...p, prompt },
    {
      allWorkflows: config.flows.map((f) =>
        f.slots
          ? f
          : {
              ...f,
              slots: {
                prompt: f.prompt ? JSON.parse(f.prompt) : ["", ""],
                images: f.image ? [JSON.parse(f.image)] : [],
                output: f.output || "",
              },
            },
      ),
      recordJob: record,
      enableWs: false,
    },
  );
}

export class Notice extends Error {
  constructor(message) {
    super(message, { cause: { data: { error: { message } } } });
  }
}
const fail = (message) => {
  throw new Notice(message);
};
export function address(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) fail("请填写服务地址");
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail("连接失败，请检查服务地址");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#]/.test(raw)
  )
    fail("仅允许无凭据、无查询参数的 HTTP(S) 服务地址");
  return url.href.replace(/\/+$/, "");
}
export function parse(text) {
  const invalid = "请从 ComfyUI 导出 API JSON，不能使用编辑器图或空文件";
  let graph;
  try {
    graph = JSON.parse(text);
  } catch {
    fail(invalid);
  }
  if (
    !graph ||
    typeof graph !== "object" ||
    Array.isArray(graph) ||
    !Object.keys(graph).length ||
    graph.nodes ||
    graph.links
  )
    fail(invalid);
  for (const [id, n] of Object.entries(graph)) {
    if (
      !/^[\w.:-]+$/.test(id) ||
      id in Object.prototype ||
      typeof n?.class_type !== "string" ||
      !n.class_type.trim() ||
      !n.inputs ||
      typeof n.inputs !== "object" ||
      Array.isArray(n.inputs)
    )
      fail(invalid);
    if (Object.keys(n.inputs).some((k) => /^(api_?key|authorization|password|token|secret)$/i.test(k)))
      fail("拒绝包含凭据字段的工作流，请先移除");
  }
  return graph;
}
export function choices(graph) {
  const result = { prompt: [], image: [], output: [] };
  const positive = new Set(),
    negative = new Set(),
    vae = new Set();
  function trace(link, set, mode = "pos") {
    if (!Array.isArray(link)) return;
    const id = String(link[0]),
      slot = Number(link[1]),
      n = graph[id];
    if (!n || set.has(id)) return;
    set.add(id);
    const keys =
      mode === "neg"
        ? "negative" in n.inputs || "negative_prompt" in n.inputs || slot > 0
          ? ["negative", "negative_prompt", "conditioning"]
          : ["negative", "negative_prompt", "conditioning", "text", "prompt"]
        : ["positive", "conditioning", "text", "prompt", "positive_prompt", "instruction"];
    for (const key of keys) trace(n.inputs[key], set, mode);
  }
  for (const n of Object.values(graph)) {
    trace(n.inputs.positive, positive, "pos");
    trace(n.inputs.negative, negative, "neg");
    if (n.class_type === "VAEEncode") trace(n.inputs.pixels, vae, "pos");
  }
  for (const [id, n] of Object.entries(graph)) {
    const title = String(n._meta?.title || ""),
      label = id + " · " + n.class_type + " " + title;
    if (/^(SaveImage|PreviewImage)\w*$/.test(n.class_type))
      result.output.push({
        id,
        label,
        score: title === "output_image" ? 99 : /^SaveImage/.test(n.class_type) ? 90 : 50,
      });
    for (const [key, v] of Object.entries(n.inputs)) {
      if (typeof v !== "string") continue;
      const item = { id: JSON.stringify([id, key]), label: label + " → " + key };
      if (
        /^(text|prompt|text_g|text_l|positive|positive_prompt|instruction)$/i.test(key) ||
        (key === "value" && /string/i.test(n.class_type))
      ) {
        const negField = /(^|_)(neg|negative)(_|$)|负向/i.test(key);
        const negOnly = negative.has(id) && !positive.has(id);
        const negTitle = /neg|负向/i.test(title) && !/pos|正向/i.test(title);
        result.prompt.push({
          ...item,
          score:
            negField || negOnly || negTitle
              ? 5
              : positive.has(id) || title === "prompt"
                ? /^(prompt|positive_prompt|instruction)$/i.test(key)
                  ? 97
                  : 96
                : 55,
        });
      }
      if (key === "image" && /loadimage|imageload/i.test(n.class_type))
        result.image.push({ ...item, score: vae.has(id) || /^ref_image(_\d+)?$/i.test(title) ? 95 : 60 });
    }
  }
  for (const list of Object.values(result)) list.sort((a, b) => b.score - a.score);
  return result;
}
export function validate(w, all) {
  if (!w.name?.trim() || w.name !== w.name.trim() || w.name.includes("::"))
    fail("请输入模型名，去除首尾空格和双冒号");
  if (all.some((x) => x.id !== w.id && x.name === w.name)) fail("模型名重复，请改名");
  const options = choices(w.graph);
  const missing = Object.entries({ prompt: "正向提示词", image: "参考图", output: "输出节点" })
    .filter(([key]) => !options[key].some((x) => x.id === w[key]))
    .map(([, label]) => label);
  if (missing.length || !w.confirmed)
    fail(w.name + " 绑定无效，请重新选择并确认：" + (missing.join("、") || "全部槽位"));
}
const network = "连接失败，请检查服务地址、网络或跨域许可（浏览器无法区分网络与 CORS）";
export function client({ base, mode }, secret, signal) {
  const root = address(base);
  if (mode !== "none") {
    if (typeof secret !== "string" || !secret) fail("鉴权失败，请在插件设置重新输入令牌");
    if (!/^[\x21-\x7e]+$/.test(secret))
      fail("鉴权失败，令牌包含非法字符（空白、换行或非 ASCII），请检查鉴权方式与令牌");
  }
  return async (path, init = {}, limit = 10000, binary = false) => {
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
      if ([401, 403].includes(r.status)) fail("鉴权失败，请检查鉴权方式与令牌");
      if (!r.ok) {
        if (path === "/prompt" && r.status === 400) {
          const detail = await r.text();
          let payload;
          try {
            payload = JSON.parse(detail);
          } catch {}
          const safe = (value) => {
            if (typeof value !== "string") return "";
            const text = value.trim();
            return text &&
              /^[\w. \-/\\一-龥]{1,200}$/.test(text) &&
              (!secret || !value.includes(secret))
              ? text
              : "";
          };
          const error = payload?.error;
          const entries = Object.values(payload?.node_errors || {});
          const isMissingNode = (text) =>
            typeof text === "string" &&
            /node .*does not exist|missing (custom )?node|missing_node_type/i.test(text);
          let node = safe(error?.extra_info?.class_type || error?.class_type);
          let missingNode = isMissingNode(detail);
          for (const entry of entries) {
            for (const issue of Array.isArray(entry?.errors) ? entry.errors : []) {
              if (isMissingNode(issue?.type) || isMissingNode(issue?.message) || isMissingNode(issue?.details)) {
                missingNode = true;
                node = node || safe(issue?.extra_info?.class_type || issue?.class_type || entry?.class_type);
              }
            }
          }
          if (missingNode) {
            if (!node) {
              for (const entry of entries) {
                node = safe(entry?.class_type || entry?.extra_info?.class_type);
                if (node) break;
              }
            }
            fail("缺少工作流依赖：" + (node ? "节点 " + node : "缺失节点") + "，请检查服务环境");
          }
          for (const entry of entries) {
            for (const issue of Array.isArray(entry?.errors) ? entry.errors : []) {
              const info = issue?.extra_info;
              if (
                issue?.type === "value_not_in_list" &&
                /^(ckpt_name|unet_name|lora_name|vae_name|clip_name\d*|model_name|control_net_name|upscale_model_name)$/.test(
                  info?.input_name,
                )
              ) {
                const model = safe(info.received_value);
                fail("缺少工作流依赖：" + (model ? "模型 " + model : "缺失模型") + "，请检查服务环境");
              }
            }
          }

          fail("执行失败，服务拒绝工作流，请检查节点和输入");
        }
        if (path === "/system_stats") fail("连接失败，非 ComfyUI 或地址错误 HTTP " + r.status);
        fail("执行失败，服务返回 HTTP " + r.status);
      }
      if (binary) return await r.blob();
      try {
        return await r.json();
      } catch (e) {
        if (timeout.aborted) throw e;
        fail(path === "/system_stats" ? "非 ComfyUI，系统信息格式不正确" : "执行失败，服务响应不是 JSON");
      }
    } catch (e) {
      signal?.throwIfAborted();
      if (path === "/prompt" && (!(e instanceof Notice) || /HTTP 5|响应不是/.test(e.message)))
        fail("提交状态未知，请先查服务端，勿重复提交");
      if (e instanceof Notice) throw e;
      fail(timeout.aborted ? "连接超时，请检查服务状态" : network);
    }
  };
}
export async function check(config, secret) {
  const data = await client(config, secret)("/system_stats");
  if (typeof data?.system?.os !== "string" || !data.system.os || !Array.isArray(data.devices))
    fail("非 ComfyUI，缺少 system.os 或 devices");
}
export async function generate(config, secret, p, record) {
  const matches = config.flows.filter((x) => x.name === p.model);
  if (matches.length !== 1) fail("绑定无效，请先导入工作流并绑定唯一同名模型");
  const w = structuredClone(matches[0]);
  validate(w, config.flows);
  if (address(p.baseUrl) !== config.base) fail("绑定无效，请将渠道地址改回插件中的服务地址");
  const prefix = "参考图片编号：图片1。请按这些编号理解提示词中的图片引用。\n\n";
  let prompt = p.prompt;
  if (p.systemPrompt && prompt.startsWith(p.systemPrompt + "\n\n"))
    prompt = prompt.slice(p.systemPrompt.length + 2);
  if (prompt.startsWith(prefix)) prompt = prompt.slice(prefix.length);
  const missing = [!prompt.trim() && "提示词", p.images.length !== 1 && "一张参考图"].filter(Boolean);
  if (missing.length) fail("请填写" + missing.join("、") + "，请用空图片节点引用原图");
  const request = client(config, secret, p.signal);
  const form = new FormData();
  const blob = await p.utils.toBlob(p.images[0]);
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[blob.type];
  if (!ext) fail("参考图请使用 PNG、JPEG 或 WebP");
  form.append("image", blob, crypto.randomUUID() + "." + ext);
  const upload = await request("/upload/image", { method: "POST", body: form }, 60000);
  if (typeof upload?.name !== "string" || !upload.name) fail("执行失败，未收到上传文件名");
  for (const [binding, value] of [
    [w.prompt, prompt],
    [w.image, [upload.subfolder, upload.name].filter(Boolean).join("/")],
  ]) {
    const [id, key] = JSON.parse(binding);
    w.graph[id].inputs[key] = value;
  }
  const accepted = await request(
    "/prompt",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: w.graph, client_id: crypto.randomUUID() }),
    },
    30000,
  );
  const id = accepted?.prompt_id;
  if (typeof id !== "string" || !/^[\w-]+$/.test(id)) fail("提交状态未知，请先查服务端，勿重复提交");
  const deadline = performance.now() + 600000;
  const job = { id, model: w.name, flow: w.id, time: new Date().toISOString(), base: config.base };
  try {
    await record(job);
  } catch {
    fail("已受理 " + id + "，记录保存失败，请查服务端，勿重复提交");
  }
  try {
    while (performance.now() < deadline) {
      let history;
      try {
        history = await request("/history/" + id, {}, deadline - performance.now());
      } catch (e) {
        if (performance.now() >= deadline) break;
        throw e;
      }
      const row = history?.[id];
      const problem = row?.status?.messages?.find?.((m) =>
        ["execution_error", "execution_interrupted"].includes(m[0]),
      );
      if (row?.status?.status_str === "error" || problem) {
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
      const file = row?.outputs?.[w.output]?.images?.[0];
      if (file?.filename) {
        const query = new URLSearchParams({
          filename: file.filename,
          subfolder: file.subfolder || "",
          type: file.type || "output",
        });
        const result = await request("/view?" + query, {}, 60000, true);
        if (!result.type.startsWith("image/") || !result.size) fail("执行失败，未取得有效图片");
        return [
          await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => reject(new Notice("执行失败，图片读取失败"));
            r.readAsDataURL(result);
          }),
        ];
      }
      if (row?.status?.completed || row?.status?.status_str === "success")
        fail("执行完成但未取得图片，请检查输出节点");
      await p.utils.sleep(Math.min(2000, Math.max(0, deadline - performance.now())));
    }
    fail("本地等待超时，远端可能仍运行，请查服务端，勿重复提交");
  } catch (e) {
    if (e instanceof Notice) fail(e.message + " · ID " + id);
    throw e;
  }
}

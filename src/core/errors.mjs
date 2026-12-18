export class Notice extends Error {
  constructor(message) {
    super(message, { cause: { data: { error: { message } } } });
    this.name = "Notice";
  }
}

export function fail(message) {
  throw new Notice(message);
}

/**
 * 白名单过滤远端错误片段（支持 Windows 反斜杠、Linux 斜杠与中文），并阻断当前内存令牌回显。
 */
export function safeErrorSnippet(value, secret = "") {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text) return "";
  if (!/^[\w. \-/\\一-龥]{1,200}$/.test(text)) return "";
  if (secret && value.includes(secret)) return "";
  return text;
}

/**
 * 在展示错误文案前，彻底剥离任何可能意外回显的内存令牌。
 */
export function scrubSecret(message, secret = "") {
  const text = String(message ?? "");
  if (!secret || !text.includes(secret)) return text;
  return text.split(secret).join("[已隐藏]");
}

const MODEL_INPUT_NAME_RE =
  /^(ckpt_name|unet_name|lora_name|vae_name|clip_name\d*|model_name|control_net_name|upscale_model_name)$/;

/**
 * 精准翻译 ComfyUI POST /prompt 返回的 HTTP 400 错误（缺失自定义节点 / 缺失模型权重 / 通用拒绝）。
 */
export function translatePrompt400(detail, secret = "") {
  let payload;
  try {
    payload = JSON.parse(detail);
  } catch {
    payload = null;
  }
  const safe = (v) => safeErrorSnippet(v, secret);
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
      if (issue?.type === "value_not_in_list" && MODEL_INPUT_NAME_RE.test(String(info?.input_name ?? ""))) {
        const model = safe(info.received_value);
        fail("缺少工作流依赖：" + (model ? "模型 " + model : "缺失模型") + "，请检查服务环境");
      }
    }
  }

  fail("执行失败，服务拒绝工作流，请检查节点和输入");
}

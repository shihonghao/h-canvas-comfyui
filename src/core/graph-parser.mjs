import { fail, Notice } from "./errors.mjs";

const STRICT_SENSITIVE_ROOTS = [
  "authorization",
  "cookie",
  "secret",
  "password",
  "passwd",
  "passphrase",
  "credential",
  "credentials",
  "apikey",
  "accesskey",
  "privatekey",
  "secretkey",
  "sessionkey",
  "signingkey",
  "encryptionkey",
  "masterkey",
  "bearer",
];
const NON_SENSITIVE_TOKEN_KEYS = new Set(["maxtokens", "mintokens", "tokenlimit", "tokencount"]);
const TOKEN_TIMING_KEY_RE = /^token(?:timeout|ttl)(?:sec|secs|seconds|ms|millis|min|minutes|hours|days)?$/;

const CREDENTIAL_VALUE_PATTERNS = [
  /^\s*Bearer\s+\S+/i,
  /^\s*Basic\s+\S+/i,
  /(?:^|\s)(?:sk|ghp|gho)[-_][A-Za-z0-9_-]{8,}/,
];

function isSensitiveCredentialKey(key) {
  const compact = String(key || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (!compact) return false;
  if (STRICT_SENSITIVE_ROOTS.some((root) => compact.includes(root))) return true;
  if (compact.includes("token")) {
    if (NON_SENSITIVE_TOKEN_KEYS.has(compact) || TOKEN_TIMING_KEY_RE.test(compact)) return false;
    return true;
  }
  return false;
}

function hasCredentialField(value) {
  if (typeof value === "string") {
    return CREDENTIAL_VALUE_PATTERNS.some((re) => re.test(value));
  }
  if (Array.isArray(value)) return value.some(hasCredentialField);
  if (!value || typeof value !== "object") return false;
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveCredentialKey(k) || hasCredentialField(v)) return true;
  }
  return false;
}

/**
 * 递归校验整个工作流图（含 _meta、inputs、任意嵌套对象与数组），拒绝任何凭据字段或凭据值。
 */
export function assertNoWorkflowCredentials(graph) {
  if (!graph || typeof graph !== "object") return;
  for (const [id, node] of Object.entries(graph)) {
    if (isSensitiveCredentialKey(id) || hasCredentialField(node)) {
      fail("拒绝包含凭据字段的工作流，请先移除");
    }
  }
}

/**
 * 校验并解析 ComfyUI API JSON 字符串或已解析对象。
 * 拒绝编辑器 UI JSON（nodes/links）、非法节点结构以及任何凭据字段。
 */
export function parse(input) {
  const invalid = "请从 ComfyUI 导出 API JSON，不能使用编辑器图或空文件";
  let graph = input;
  if (typeof input === "string") {
    try {
      graph = JSON.parse(input);
    } catch {
      fail(invalid);
    }
  }
  if (!graph || typeof graph !== "object" || Array.isArray(graph) || !Object.keys(graph).length) {
    fail(invalid);
  }
  if ("nodes" in graph || "links" in graph) {
    fail("这是 ComfyUI 编辑器 UI JSON，请从 ComfyUI 选择 Export (API) 重新导出 API JSON");
  }
  for (const [id, n] of Object.entries(graph)) {
    if (
      !/^[\w.:-]+$/.test(id) ||
      id in Object.prototype ||
      typeof n?.class_type !== "string" ||
      !n.class_type.trim() ||
      !n.inputs ||
      typeof n.inputs !== "object" ||
      Array.isArray(n.inputs)
    ) {
      fail(invalid);
    }
  }
  assertNoWorkflowCredentials(graph);
  return graph;
}

async function inflateZlib(compressed) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream unavailable");
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function assignMetadata(target, keyword, text) {
  try {
    if (keyword === "prompt") {
      target.prompt = JSON.parse(text);
    } else if (keyword === "workflow") {
      target.workflow = JSON.parse(text);
    }
  } catch {
    // ignore malformed chunk JSON
  }
}

/**
 * 从任意文本中按平衡花括号提取包含 class_type 或 nodes 的 JSON 对象。
 */
function extractBalancedJson(text, startIdx) {
  const openIdx = text.indexOf("{", startIdx);
  if (openIdx < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(openIdx, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function scanTextForComfyJson(text, target) {
  const clean = text.replace(/\0/g, "");
  const promptMarker = clean.search(/prompt\s*[:=]\s*\{/i);
  if (promptMarker >= 0 && !target.prompt) {
    const parsed = extractBalancedJson(clean, promptMarker);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      target.prompt = parsed;
    }
  }
  const workflowMarker = clean.search(/workflow\s*[:=]\s*\{/i);
  if (workflowMarker >= 0 && !target.workflow) {
    const parsed = extractBalancedJson(clean, workflowMarker);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      target.workflow = parsed;
    }
  }
  if (!target.prompt) {
    // Search for any JSON object containing "class_type"
    let cursor = 0;
    while (cursor < clean.length) {
      const idx = clean.indexOf('{"', cursor);
      if (idx < 0) break;
      const candidate = extractBalancedJson(clean, idx);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        const values = Object.values(candidate);
        if (values.length && values.some((v) => v && typeof v === "object" && typeof v.class_type === "string")) {
          target.prompt = candidate;
          break;
        }
        if ("nodes" in candidate && "links" in candidate && !target.workflow) {
          target.workflow = candidate;
        }
      }
      cursor = idx + 2;
    }
  }
}

async function parsePngMetadata(bytes) {
  let offset = 8;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const result = {};

  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
    const dataOffset = offset + 8;
    const dataEnd = dataOffset + length;
    if (dataEnd > bytes.length) break;

    if (type === "tEXt") {
      const chunk = bytes.subarray(dataOffset, dataEnd);
      const nullIdx = chunk.indexOf(0);
      if (nullIdx > 0) {
        const keyword = decoder.decode(chunk.subarray(0, nullIdx));
        const text = decoder.decode(chunk.subarray(nullIdx + 1));
        assignMetadata(result, keyword, text);
      }
    } else if (type === "zTXt") {
      const chunk = bytes.subarray(dataOffset, dataEnd);
      const nullIdx = chunk.indexOf(0);
      // keyword + 0x00 + compressionMethod(0x00) + compressedData
      if (nullIdx > 0 && nullIdx + 2 < chunk.length && chunk[nullIdx + 1] === 0) {
        const keyword = decoder.decode(chunk.subarray(0, nullIdx));
        const compressed = chunk.subarray(nullIdx + 2);
        try {
          const decompressed = await inflateZlib(compressed);
          const text = decoder.decode(decompressed);
          assignMetadata(result, keyword, text);
        } catch {
          // ignore broken zTXt chunk
        }
      }
    } else if (type === "iTXt") {
      const chunk = bytes.subarray(dataOffset, dataEnd);
      const nullIdx = chunk.indexOf(0);
      if (nullIdx > 0 && nullIdx + 3 < chunk.length) {
        const keyword = decoder.decode(chunk.subarray(0, nullIdx));
        const compFlag = chunk[nullIdx + 1];
        const compMethod = chunk[nullIdx + 2];
        const langEnd = chunk.indexOf(0, nullIdx + 3);
        const transEnd = langEnd >= 0 ? chunk.indexOf(0, langEnd + 1) : -1;
        if (transEnd >= 0 && transEnd + 1 <= chunk.length) {
          const payload = chunk.subarray(transEnd + 1);
          try {
            const textBytes = compFlag === 1 && compMethod === 0 ? await inflateZlib(payload) : payload;
            assignMetadata(result, keyword, decoder.decode(textBytes));
          } catch {
            // ignore broken iTXt chunk
          }
        }
      }
    }

    offset = dataEnd + 4;
  }

  if (result.prompt || result.workflow) return result;
  scanTextForComfyJson(decoder.decode(bytes), result);
  return result.prompt || result.workflow ? result : null;
}

function parseWebpMetadata(bytes) {
  let offset = 12;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const result = {};

  while (offset + 8 <= bytes.length) {
    const fourcc = decoder.decode(bytes.subarray(offset, offset + 4));
    const chunkSize = view.getUint32(offset + 4, true);
    const dataOffset = offset + 8;
    const dataEnd = dataOffset + chunkSize;
    if (dataEnd > bytes.length) break;

    if (fourcc === "EXIF" || fourcc === "XMP ") {
      const text = decoder.decode(bytes.subarray(dataOffset, dataEnd));
      scanTextForComfyJson(text, result);
    }

    offset = dataEnd + (chunkSize % 2 === 1 ? 1 : 0);
  }

  if (result.prompt || result.workflow) return result;
  scanTextForComfyJson(decoder.decode(bytes), result);
  return result.prompt || result.workflow ? result : null;
}

/**
 * 从 PNG (tEXt/zTXt/iTXt) 或 WebP (RIFF EXIF/XMP) 字节流中提取内嵌 ComfyUI 元数据。
 */
export async function extractComfyMetadataFromBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { format: "png", metadata: await parsePngMetadata(bytes) };
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { format: "webp", metadata: parseWebpMetadata(bytes) };
  }

  const fallback = {};
  scanTextForComfyJson(new TextDecoder("utf-8", { fatal: false }).decode(bytes), fallback);
  return {
    format: "unknown",
    metadata: fallback.prompt || fallback.workflow ? fallback : null,
  };
}

/**
 * 统一工作流导入入口：支持 API JSON 文本或 PNG/WebP 原图字节。
 */
export async function importWorkflowSource({ name = "", text, bytes }) {
  const isImageName = /\.(png|webp)$/i.test(name);
  if (bytes && (isImageName || (!text && bytes.byteLength > 0))) {
    const { format, metadata } = await extractComfyMetadataFromBytes(bytes);
    if (!metadata) {
      fail("原图中未找到 ComfyUI 工作流数据，请使用 ComfyUI 直接生成的原图或导出 API JSON");
    }
    if (!metadata.prompt) {
      if (metadata.workflow) {
        fail("原图仅包含编辑器 UI 工作流（workflow），缺少可执行 API prompt，请在 ComfyUI 中选择 Export (API) 导出");
      }
      fail("原图中未找到可执行的 API prompt 元数据");
    }
    const graph = parse(metadata.prompt);
    return {
      graph,
      sourceKind: format === "webp" ? "webp" : "png",
      message: `已从 ${format === "webp" ? "WebP" : "PNG"} 原图提取内嵌 API 工作流`,
    };
  }
  if (typeof text === "string") {
    const graph = parse(text);
    return {
      graph,
      sourceKind: "json",
      message: "API JSON 解析成功",
    };
  }
  throw new Notice("请提供有效的 ComfyUI API JSON 或 PNG/WebP 原图");
}

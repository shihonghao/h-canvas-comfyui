import { fail } from "./errors.mjs";

export const TOKEN_ASCII_RE = /^[\x21-\x7e]+$/;

/**
 * 严格校验并规范化 ComfyUI 服务地址：
 * 仅允许无凭据、无查询参数、无片段的 http/https 地址，去除尾部斜杠。
 */
export function address(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) fail("请填写服务地址");
  if (/[\s\\]/.test(raw)) fail("仅允许无凭据、无查询参数的 HTTP(S) 服务地址");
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
  ) {
    fail("仅允许无凭据、无查询参数的 HTTP(S) 服务地址");
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * 校验鉴权模式与纯内存访问令牌。
 */
export function validateToken(mode, secret) {
  if (mode === "none" || !mode) return "";
  if (mode !== "bearer" && mode !== "key") {
    fail("鉴权失败，不支持的鉴权方式");
  }
  if (typeof secret !== "string" || !secret) {
    fail("鉴权失败，请在渠道设置重新输入令牌");
  }
  if (!TOKEN_ASCII_RE.test(secret)) {
    fail("鉴权失败，令牌包含非法字符（空白、换行或非 ASCII），请检查鉴权方式与令牌");
  }
  return secret;
}

/**
 * 检测 HTTPS 页面访问 HTTP ComfyUI 服务时的混合内容风险。
 */
export function isMixedContentUrl(baseUrl, pageProtocol) {
  const proto =
    pageProtocol ?? (typeof globalThis.location?.protocol === "string" ? globalThis.location.protocol : "");
  if (proto !== "https:") return false;
  try {
    const normalized = address(baseUrl);
    return normalized.startsWith("http://");
  } catch {
    return false;
  }
}

/**
 * 生成仅放行当前精确 Origin 的 ComfyUI CORS 启动命令。
 */
export function buildCorsCommand(origin) {
  let safeOrigin = "https://canvas.example.com";
  const candidate =
    typeof origin === "string" && origin.trim()
      ? origin.trim()
      : typeof globalThis.location?.origin === "string" && /^https?:\/\//i.test(globalThis.location.origin)
        ? globalThis.location.origin
        : "";
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        safeOrigin = parsed.origin;
      }
    } catch {
      // keep default placeholder
    }
  }
  return `python main.py --enable-cors-header ${safeOrigin}`;
}

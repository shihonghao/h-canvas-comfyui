export const WORKFLOWS_PAGE_ID = "h-canvas-comfyui:workflows";

export function buildWorkflowsUrl(params: { channelId?: string; id?: string; category?: "all" | "t2i" | "i2i" } = {}) {
  const search = new URLSearchParams();
  if (params.channelId) search.set("channelId", params.channelId);
  if (params.id) search.set("id", params.id);
  if (params.category && params.category !== "all") search.set("category", params.category);
  const qs = search.toString();
  return `/extensions/${encodeURIComponent(WORKFLOWS_PAGE_ID)}${qs ? "?" + qs : ""}`;
}

/**
 * 客户端平滑导航到独立工作流管理页（不刷新整页，保留纯内存令牌）。
 */
export function navigateToWorkflows(params: { channelId?: string; id?: string; category?: "all" | "t2i" | "i2i" } = {}) {
  const url = buildWorkflowsUrl(params);
  if (typeof window === "undefined") return;
  try {
    window.history.pushState({}, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
  } catch {
    window.location.assign(url);
  }
}

export function readWorkflowsQuery(): { channelId: string; id: string; category: "all" | "t2i" | "i2i" } {
  if (typeof window === "undefined") return { channelId: "", id: "", category: "all" };
  const qs = new URLSearchParams(window.location.search);
  const rawCat = qs.get("category");
  const category = rawCat === "t2i" || rawCat === "i2i" ? rawCat : "all";
  return {
    channelId: qs.get("channelId") || "",
    id: qs.get("id") || "",
    category,
  };
}

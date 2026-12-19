import type { ComfyGraph, ComfyWorkflowSlots } from "../../types";

export type FlowNodeRole = "prompt" | "negative" | "reference" | "model" | "output" | "general";

export type FlowEdge = {
  id: string;
  fromId: string;
  fromSlot: number;
  toId: string;
  toKey: string;
  isNegative: boolean;
};

export type FlowNodeLayout = {
  id: string;
  classType: string;
  title: string;
  role: FlowNodeRole;
  slotBadge: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
};

export const NODE_WIDTH = 176;
export const NODE_HEIGHT = 64;
const LAYER_GAP_X = 64;
const NODE_GAP_Y = 26;

const MODEL_INPUT_KEYS = new Set([
  "ckpt_name",
  "unet_name",
  "diffusion_model_name",
  "clip_name",
  "clip_name1",
  "clip_name2",
  "text_encoder_name",
  "vae_name",
  "lora_name",
  "control_net_name",
  "upscale_model_name",
]);

export function resolveNodeSlotBadge(nodeId: string, slots: ComfyWorkflowSlots): string {
  if (slots.prompt[0] === nodeId) return slots.negative?.[0] === nodeId ? "prompt + negative" : "prompt";
  if (slots.negative?.[0] === nodeId) return "negative";
  if (slots.output === nodeId) return "output_image";
  const refIdx = slots.images.findIndex((p) => p[0] === nodeId);
  if (refIdx >= 0) return `ref_image_${String(refIdx + 1).padStart(2, "0")}`;
  return "";
}

export function resolveNodeRole(
  nodeId: string,
  graph: ComfyGraph,
  slots: ComfyWorkflowSlots,
): FlowNodeRole {
  if (slots.prompt[0] === nodeId) return "prompt";
  if (slots.negative?.[0] === nodeId) return "negative";
  if (slots.output === nodeId) return "output";
  if (slots.images.some((p) => p[0] === nodeId)) return "reference";
  const node = graph[nodeId];
  if (node?.inputs && Object.keys(node.inputs).some((k) => MODEL_INPUT_KEYS.has(k) && typeof node.inputs[k] === "string")) {
    return "model";
  }
  if (/^(SaveImage|PreviewImage)/i.test(node?.class_type || "")) return "output";
  return "general";
}

/**
 * 基于 Kahn 最长路径分层 + 重心法（Barycenter）计算 ComfyUI 工作流 DAG 布局。
 */
export function computeDagLayout(
  graph: ComfyGraph,
  slots: ComfyWorkflowSlots,
): { nodes: FlowNodeLayout[]; edges: FlowEdge[] } {
  const ids = Object.keys(graph || {});
  if (!ids.length) return { nodes: [], edges: [] };

  const idSet = new Set(ids);
  const edges: FlowEdge[] = [];
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();

  for (const id of ids) {
    inDegree.set(id, 0);
    outgoing.set(id, []);
    incoming.set(id, []);
  }

  for (const toId of ids) {
    const inputs = graph[toId]?.inputs || {};
    for (const [toKey, val] of Object.entries(inputs)) {
      if (
        Array.isArray(val) &&
        val.length >= 2 &&
        (typeof val[0] === "string" || typeof val[0] === "number") &&
        typeof val[1] === "number"
      ) {
        const fromId = String(val[0]);
        const fromSlot = val[1];
        if (!idSet.has(fromId)) continue;
        const isNegative = toKey === "negative" || toKey === "negative_prompt" || (fromSlot > 0 && graph[fromId]?.class_type === "TextEncodeQwenImage21");
        edges.push({
          id: `${fromId}:${fromSlot}->${toId}:${toKey}`,
          fromId,
          fromSlot,
          toId,
          toKey,
          isNegative,
        });
        inDegree.set(toId, (inDegree.get(toId) || 0) + 1);
        outgoing.get(fromId)?.push(toId);
        incoming.get(toId)?.push(fromId);
      }
    }
  }

  // Kahn 最长路径分层
  const layers = new Map<string, number>();
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      layers.set(id, 0);
      queue.push(id);
    }
  }

  let maxLayer = 0;
  while (queue.length) {
    const u = queue.shift()!;
    const cur = layers.get(u) || 0;
    for (const v of outgoing.get(u) || []) {
      const next = Math.max(layers.get(v) || 0, cur + 1);
      layers.set(v, next);
      if (next > maxLayer) maxLayer = next;
      const rem = (inDegree.get(v) || 1) - 1;
      inDegree.set(v, rem);
      if (rem === 0) queue.push(v);
    }
  }

  for (const id of ids) {
    if (!layers.has(id)) layers.set(id, 0);
  }

  const buckets = new Map<number, string[]>();
  for (const id of ids) {
    let layer = layers.get(id) || 0;
    const role = resolveNodeRole(id, graph, slots);
    if (role === "output" && (outgoing.get(id)?.length || 0) === 0 && maxLayer > 0) {
      layer = Math.max(layer, maxLayer);
    }
    const list = buckets.get(layer) || [];
    list.push(id);
    buckets.set(layer, list);
  }

  const sortedLayerNums = Array.from(buckets.keys()).sort((a, b) => a - b);
  const yIndex = new Map<string, number>();

  for (let li = 0; li < sortedLayerNums.length; li++) {
    const layerNum = sortedLayerNums[li];
    const bucket = buckets.get(layerNum)!;
    if (li === 0) {
      bucket.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    } else {
      bucket.sort((a, b) => {
        const upA = incoming.get(a) || [];
        const upB = incoming.get(b) || [];
        const avgA = upA.length ? upA.reduce((s, x) => s + (yIndex.get(x) ?? 0), 0) / upA.length : 0;
        const avgB = upB.length ? upB.reduce((s, x) => s + (yIndex.get(x) ?? 0), 0) / upB.length : 0;
        if (avgA !== avgB) return avgA - avgB;
        return a.localeCompare(b, undefined, { numeric: true });
      });
    }
    bucket.forEach((id, idx) => yIndex.set(id, idx));
  }

  const nodes: FlowNodeLayout[] = [];
  for (let li = 0; li < sortedLayerNums.length; li++) {
    const layerNum = sortedLayerNums[li];
    const bucket = buckets.get(layerNum)!;
    const x = li * (NODE_WIDTH + LAYER_GAP_X);
    bucket.forEach((id, idx) => {
      const y = (idx - (bucket.length - 1) / 2) * (NODE_HEIGHT + NODE_GAP_Y);
      const node = graph[id];
      const badge = resolveNodeSlotBadge(id, slots);
      nodes.push({
        id,
        classType: node.class_type,
        title: String(node._meta?.title || node.class_type),
        role: resolveNodeRole(id, graph, slots),
        slotBadge: badge,
        x,
        y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        layer: layerNum,
      });
    });
  }

  return { nodes, edges };
}

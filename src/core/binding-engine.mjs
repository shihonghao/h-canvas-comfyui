import { fail } from "./errors.mjs";

const MODEL_PATH_KEYS = new Set([
  "ckpt_name",
  "unet_name",
  "diffusion_model_name",
  "lora_name",
  "vae_name",
  "clip_name",
  "clip_name1",
  "clip_name2",
  "text_encoder_name",
  "model_name",
  "control_net_name",
  "upscale_model_name",
]);

const RATIO_PRESETS = {
  "1:1": { width: 1024, height: 1024 },
  "4:3": { width: 1152, height: 896 },
  "3:4": { width: 896, height: 1152 },
  "16:9": { width: 1344, height: 768 },
  "9:16": { width: 768, height: 1344 },
  "3:2": { width: 1216, height: 832 },
  "2:3": { width: 832, height: 1216 },
};

/**
 * 根据 /system_stats 响应探测目标 ComfyUI 主机操作系统。
 */
export function detectComfyuiHostOs(systemStats) {
  const osName = String(systemStats?.system?.os || "").toLowerCase();
  if (osName === "nt" || osName.includes("win")) return "windows";
  return "linux";
}

/**
 * 跨平台模型路径分隔符适配（Windows `\` vs Linux/macOS `/`）。
 * 覆盖 bbox/segm 路径以及模型权重字段中的子目录路径。
 */
export function adaptWorkflowModelPaths(workflow, targetOs) {
  if (!workflow || typeof workflow !== "object") return workflow;
  if (targetOs !== "windows" && targetOs !== "linux") return workflow;

  let modified = false;
  const cloned = structuredClone(workflow);

  for (const node of Object.values(cloned)) {
    if (!node || typeof node !== "object" || !node.inputs || typeof node.inputs !== "object") continue;
    for (const [key, val] of Object.entries(node.inputs)) {
      if (typeof val !== "string" || (!val.includes("/") && !val.includes("\\"))) continue;
      const isDetectorPath = /(?:^|[\\/])(bbox|segm)[\\/]/i.test(val);
      const isModelKey = MODEL_PATH_KEYS.has(key);
      if (!isDetectorPath && !isModelKey) continue;
      const nextVal = targetOs === "windows" ? val.replace(/\//g, "\\") : val.replace(/\\/g, "/");
      if (nextVal !== val) {
        node.inputs[key] = nextVal;
        modified = true;
      }
    }
  }

  return modified ? cloned : workflow;
}

/**
 * 从画布生成选项解析目标宽高（仅在开启「跟随画布尺寸」时生效）。
 */
export function resolveTargetSize(options = {}) {
  if (typeof options.size === "string") {
    const match = /^(\d{2,5})\s*[xX×*]\s*(\d{2,5})$/.exec(options.size.trim());
    if (match) {
      const width = Number(match[1]);
      const height = Number(match[2]);
      if (width >= 64 && height >= 64) return { width, height };
    }
  }
  if (typeof options.ratio === "string" && RATIO_PRESETS[options.ratio.trim()]) {
    return RATIO_PRESETS[options.ratio.trim()];
  }
  return null;
}

/**
 * 生成安全随机正整数种子（1 ~ 2^50）。
 */
export function randomSeed() {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const arr = new Uint32Array(2);
    crypto.getRandomValues(arr);
    return ((arr[0] & 0x1fffff) * 0x100000000 + arr[1]) || 1;
  }
  return Math.max(1, Math.floor(Math.random() * 900719925474000));
}

/**
 * 运行时工作流槽位注入、多参考图未连线分支动态剪枝、ComfySwitchNode 联动与跨平台路径适配。
 * 绝不修改入参 graph 对象。
 */
export function applyRuntimeBindings(graph, slots, params = {}) {
  const cloned = structuredClone(graph);
  const refImages = Array.isArray(params.refImages) ? params.refImages.filter(Boolean) : [];
  const promptSlot = Array.isArray(slots?.prompt) ? slots.prompt : null;
  const imageSlots = Array.isArray(slots?.images) ? slots.images : [];
  const outputNodeId = slots?.output ? String(slots.output) : "";

  // 1. 注入正向提示词
  if (promptSlot && promptSlot[0] && promptSlot[1] && params.prompt !== undefined) {
    const target = cloned[String(promptSlot[0])];
    if (target?.inputs) {
      target.inputs[promptSlot[1]] = params.prompt;
    }
  }

  // 只覆盖已绑定的字符串字段，绝不替换连线或开关。
  if (Array.isArray(slots?.negative)) {
    const [nodeId, key] = slots.negative;
    if (nodeId === promptSlot?.[0] && key === promptSlot?.[1]) {
      fail("正向和负向提示词不能绑定同一字段");
    }
    const inputs = cloned[nodeId]?.inputs;
    if (typeof inputs?.[key] === "string" && typeof params.negativePrompt === "string" && params.negativePrompt.trim()) {
      inputs[key] = params.negativePrompt;
    }
  }

  // 收集全部已绑定或标注的参考图节点 ID，并在剪枝前判定真正需要自动联动的潜空间 ComfySwitchNode（G1）
  const refSeedNodeIds = new Set();
  for (const pair of imageSlots) {
    if (Array.isArray(pair) && pair[0]) refSeedNodeIds.add(String(pair[0]));
  }
  for (const [id, node] of Object.entries(cloned)) {
    if (!node || typeof node !== "object") continue;
    const title = typeof node._meta?.title === "string" ? node._meta.title.trim().toLowerCase() : "";
    if (/^ref_image(_\d+)?$/.test(title)) refSeedNodeIds.add(id);
  }

  const SAMPLER_OR_DECODE_RE = /^(KSampler\w*|Sampler\w*|VAEDecode\w*)$/i;
  const EMPTY_LATENT_RE = /^Empty\w*Latent\w*$/i;
  const LATENT_ENCODER_RE = /^VAEEncode\w*$/i;

  const isEmptyLatentBranch = (link) => {
    if (!Array.isArray(link) || link.length < 1) return false;
    const visited = new Set();
    const queue = [String(link[0])];
    while (queue.length > 0) {
      const curId = queue.shift();
      if (visited.has(curId)) continue;
      visited.add(curId);
      const cur = cloned[curId];
      if (!cur || typeof cur !== "object") continue;
      const cls = String(cur.class_type || "");
      if (SAMPLER_OR_DECODE_RE.test(cls)) continue;
      if (EMPTY_LATENT_RE.test(cls)) return true;
      for (const val of Object.values(cur.inputs || {})) {
        if (Array.isArray(val) && val.length >= 1) queue.push(String(val[0]));
      }
    }
    return false;
  };

  const reachesRefSeedBeforeBoundary = (startNodeId) => {
    const visited = new Set();
    const queue = [startNodeId];
    while (queue.length > 0) {
      const curId = queue.shift();
      if (visited.has(curId)) continue;
      visited.add(curId);
      if (refSeedNodeIds.has(curId)) return true;
      const cur = cloned[curId];
      if (!cur || typeof cur !== "object") continue;
      if (SAMPLER_OR_DECODE_RE.test(String(cur.class_type || ""))) continue;
      for (const val of Object.values(cur.inputs || {})) {
        if (Array.isArray(val) && val.length >= 1) queue.push(String(val[0]));
      }
    }
    return false;
  };

  const isRefEncodedLatentBranch = (link) => {
    if (!Array.isArray(link) || link.length < 1) return false;
    const visited = new Set();
    const queue = [{ id: String(link[0]), slot: Number(link[1] ?? 0) }];
    while (queue.length > 0) {
      const { id: curId, slot } = queue.shift();
      const visitKey = `${curId}:${slot}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      const cur = cloned[curId];
      if (!cur || typeof cur !== "object") continue;
      const cls = String(cur.class_type || "");
      if (SAMPLER_OR_DECODE_RE.test(cls)) continue;
      const isEncoder =
        LATENT_ENCODER_RE.test(cls) || (cls === "TextEncodeQwenImage21" && slot === 2);
      if (isEncoder && reachesRefSeedBeforeBoundary(curId)) return true;
      for (const val of Object.values(cur.inputs || {})) {
        if (Array.isArray(val) && val.length >= 1) {
          queue.push({ id: String(val[0]), slot: Number(val[1] ?? 0) });
        }
      }
    }
    return false;
  };

  // 记录需要自动联动的 ComfySwitchNode 及其空潜图对应的布尔值（true 表示 on_true 为空潜图，false 表示 on_false 为空潜图）
  const explicitSwitchId = Array.isArray(slots?.switch)
    ? String(slots.switch[0] || "")
    : typeof slots?.switch === "string"
      ? slots.switch
      : "";
  const autoLatentSwitches = new Map();
  for (const [id, node] of Object.entries(cloned)) {
    if (!node || typeof node !== "object" || !node.inputs) continue;
    if (node.class_type !== "ComfySwitchNode" || typeof node.inputs.switch !== "boolean") continue;
    if (explicitSwitchId && id === explicitSwitchId) {
      autoLatentSwitches.set(id, true);
      continue;
    }
    const onTrue = node.inputs.on_true;
    const onFalse = node.inputs.on_false;
    const trueHasEmpty = isEmptyLatentBranch(onTrue);
    const trueHasRef = isRefEncodedLatentBranch(onTrue);
    const falseHasEmpty = isEmptyLatentBranch(onFalse);
    const falseHasRef = isRefEncodedLatentBranch(onFalse);
    if (trueHasEmpty && !trueHasRef && falseHasRef && !falseHasEmpty) {
      autoLatentSwitches.set(id, true);
    } else if (trueHasRef && !trueHasEmpty && falseHasEmpty && !falseHasRef) {
      autoLatentSwitches.set(id, false);
    }
  }

  // 2. 注入已上传的参考图（按槽位顺序 0..N-1）
  const removedNodeIds = new Set();
  for (let i = 0; i < imageSlots.length; i++) {
    const pair = imageSlots[i];
    if (!Array.isArray(pair) || !pair[0] || !pair[1]) continue;
    const nodeId = String(pair[0]);
    const inputKey = pair[1];
    if (i < refImages.length) {
      if (cloned[nodeId]?.inputs) {
        cloned[nodeId].inputs[inputKey] = refImages[i];
      }
    } else {
      // 超出实际传入参考图数量的绑定槽位节点标记为待剪枝
      removedNodeIds.add(nodeId);
    }
  }

  // 同时扫描工作流中 _meta.title 标注为 ref_image_XX 但未分配参考图的节点
  for (const [id, node] of Object.entries(cloned)) {
    if (!node || typeof node !== "object") continue;
    const rawTitle = node._meta?.title;
    const title = typeof rawTitle === "string" ? rawTitle.trim().toLowerCase() : "";
    const match = /^ref_image_(\d+)$/.exec(title);
    if (match) {
      const idx = Number(match[1]) - 1;
      if (idx >= refImages.length) removedNodeIds.add(id);
    } else if (title === "ref_image" && refImages.length === 0) {
      removedNodeIds.add(id);
    }
  }

  // 确保正向提示词节点与输出节点永不被剪枝
  if (promptSlot?.[0]) removedNodeIds.delete(String(promptSlot[0]));
  if (outputNodeId) removedNodeIds.delete(outputNodeId);

  // 3. 级联剪枝 + ReferenceLatent 旁路桥接
  if (removedNodeIds.size > 0) {
    let hasMorePruning = true;
    while (hasMorePruning) {
      hasMorePruning = false;
      for (const [id, node] of Object.entries(cloned)) {
        if (removedNodeIds.has(id) || !node || typeof node !== "object" || !node.inputs) continue;

        // 3a. ReferenceLatent 旁路重定向：当 latent 来源被删，把下游消费者重定向至其 upstream conditioning
        if (node.class_type === "ReferenceLatent") {
          const latentInput = node.inputs.latent;
          if (Array.isArray(latentInput) && removedNodeIds.has(String(latentInput[0]))) {
            const upstreamCond = node.inputs.conditioning;
            if (Array.isArray(upstreamCond)) {
              for (const [otherId, otherNode] of Object.entries(cloned)) {
                if (otherId === id || !otherNode || typeof otherNode !== "object" || !otherNode.inputs) continue;
                for (const [k, v] of Object.entries(otherNode.inputs)) {
                  if (Array.isArray(v) && String(v[0]) === id) {
                    otherNode.inputs[k] = [upstreamCond[0], upstreamCond[1] ?? 0];
                  }
                }
              }
            }
            removedNodeIds.add(id);
            hasMorePruning = true;
            continue;
          }
        }

        // 3b. 正向级联：必选输入来自已删节点时一并剪枝（多模态可选插槽仅断线不删节点）
        let hasRemovedRequiredInput = false;
        for (const [key, val] of Object.entries(node.inputs)) {
          if (Array.isArray(val) && removedNodeIds.has(String(val[0]))) {
            if (node.class_type === "Flux2Scheduler" && (key === "width" || key === "height")) {
              continue;
            }
            if (
              node.class_type === "TextEncodeQwenImage21" ||
              node.class_type === "ComfySwitchNode" ||
              key.startsWith("images.image_") ||
              key.startsWith("image_") ||
              /^image\d+$/.test(key)
            ) {
              continue;
            }
            hasRemovedRequiredInput = true;
            break;
          }
        }
        if (hasRemovedRequiredInput && id !== outputNodeId && id !== String(promptSlot?.[0] ?? "")) {
          removedNodeIds.add(id);
          hasMorePruning = true;
          continue;
        }

        // 3c. 反向级联：非输出/非核心节点若仅被已删节点消费，一并清理
        const isProtected =
          id === outputNodeId ||
          id === String(promptSlot?.[0] ?? "") ||
          /^(SaveImage|PreviewImage|SaveVideo)/i.test(String(node.class_type || "")) ||
          node.class_type === "ComfySwitchNode" ||
          node.class_type === "TextEncodeQwenImage21";
        if (!isProtected) {
          let hasLiveConsumer = false;
          let hasRemovedConsumer = false;
          for (const [otherId, otherNode] of Object.entries(cloned)) {
            if (otherId === id || !otherNode || typeof otherNode !== "object" || !otherNode.inputs) continue;
            for (const val of Object.values(otherNode.inputs)) {
              if (Array.isArray(val) && String(val[0]) === id) {
                if (removedNodeIds.has(otherId)) hasRemovedConsumer = true;
                else hasLiveConsumer = true;
                break;
              }
            }
            if (hasLiveConsumer) break;
          }
          if (hasRemovedConsumer && !hasLiveConsumer) {
            removedNodeIds.add(id);
            hasMorePruning = true;
          }
        }
      }
    }

    for (const id of removedNodeIds) {
      delete cloned[id];
    }

    for (const node of Object.values(cloned)) {
      if (!node || typeof node !== "object" || !node.inputs) continue;
      for (const [inputKey, val] of Object.entries(node.inputs)) {
        if (Array.isArray(val) && removedNodeIds.has(String(val[0]))) {
          if (node.class_type === "Flux2Scheduler" && (inputKey === "width" || inputKey === "height")) {
            node.inputs[inputKey] =
              inputKey === "width" ? (params.width ?? 1024) : (params.height ?? 1024);
          } else {
            delete node.inputs[inputKey];
          }
        }
      }
    }
  }

  // 4. 仅联动显式绑定或明确为「空潜图 vs 参考图编码潜空间」二选一的 ComfySwitchNode（绝不改写后处理/效果等其他开关）
  const hasCustomSize = params.width !== undefined && params.height !== undefined;
  for (const [id, emptyBranchBool] of autoLatentSwitches.entries()) {
    const node = cloned[id];
    if (!node || typeof node !== "object" || !node.inputs || typeof node.inputs.switch !== "boolean") continue;
    const useEmptyLatent = hasCustomSize || refImages.length === 0;
    node.inputs.switch = useEmptyLatent ? emptyBranchBool : !emptyBranchBool;
  }

  // 5. 可选尺寸覆写
  if (params.width !== undefined && Array.isArray(slots?.width) && slots.width[0] && slots.width[1]) {
    const n = cloned[String(slots.width[0])];
    if (n?.inputs) n.inputs[slots.width[1]] = params.width;
  }
  if (params.height !== undefined && Array.isArray(slots?.height) && slots.height[0] && slots.height[1]) {
    const n = cloned[String(slots.height[0])];
    if (n?.inputs) n.inputs[slots.height[1]] = params.height;
  }

  // 6. 可选随机种子覆写
  if (params.seed !== undefined) {
    let appliedSeed = false;
    if (Array.isArray(slots?.seed) && slots.seed[0] && slots.seed[1]) {
      const n = cloned[String(slots.seed[0])];
      if (n?.inputs) {
        n.inputs[slots.seed[1]] = params.seed;
        appliedSeed = true;
      }
    }
    if (!appliedSeed) {
      for (const node of Object.values(cloned)) {
        if (!node || typeof node !== "object" || !node.inputs) continue;
        if (typeof node.inputs.seed === "number") {
          node.inputs.seed = params.seed;
          break;
        }
        if (typeof node.inputs.noise_seed === "number") {
          node.inputs.noise_seed = params.seed;
          break;
        }
      }
    }
  }

  // 7. 跨平台模型路径适配
  return params.targetOs ? adaptWorkflowModelPaths(cloned, params.targetOs) : cloned;
}

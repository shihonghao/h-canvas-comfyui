import { fail } from "./errors.mjs";

const MODEL_KEY_TO_CATEGORY = {
  ckpt_name: { category: "checkpoints", label: "Checkpoint" },
  unet_name: { category: "diffusion_models", label: "UNet" },
  diffusion_model_name: { category: "diffusion_models", label: "UNet" },
  clip_name: { category: "clip", label: "CLIP" },
  clip_name1: { category: "clip", label: "CLIP 1" },
  clip_name2: { category: "clip", label: "CLIP 2" },
  text_encoder_name: { category: "clip", label: "CLIP" },
  vae_name: { category: "vae", label: "VAE" },
  lora_name: { category: "loras", label: "LoRA" },
  control_net_name: { category: "controlnet", label: "ControlNet" },
  upscale_model_name: { category: "upscale_models", label: "Upscale" },
};

const SELECT_TYPE_LABEL = {
  checkpoints: "Checkpoint",
  checkpoint: "Checkpoint",
  diffusion_models: "UNet",
  unet: "UNet",
  clip: "CLIP",
  text_encoders: "CLIP",
  vae: "VAE",
  loras: "LoRA",
  lora: "LoRA",
  controlnet: "ControlNet",
  upscale_models: "Upscale",
};

/**
 * 启发式识别工作流中的候选槽位：
 * - 100% 保留 Qwen 2.1 双输出编码节点正负向隔离（output 0 正向 / output 1 负向）
 * - 100% 保留 SaveImageAdvanced / PreviewImage* 输出识别（output_image 99 / SaveImage* 90 / PreviewImage* 50）
 * - 扩展识别尺寸（width/height）、种子（seed）、步数（step）与模型权重节点
 */
export function choices(graph) {
  const result = {
    prompt: [],
    negative: [],
    image: [],
    output: [],
    width: [],
    height: [],
    seed: [],
  };
  if (!graph || typeof graph !== "object") return result;

  const positive = new Set();
  const negative = new Set();
  const vae = new Set();
  const negativePorts = new Set();

  function trace(link, set, mode = "pos") {
    if (!Array.isArray(link)) return;
    const id = String(link[0]);
    const slot = Number(link[1]);
    const n = graph[id];
    if (!n?.inputs) return;
    if (mode === "neg") {
      // 清零后的条件不再携带上游提示词，不能把共用的正向编码器当作负向来源。
      if (n.class_type === "ConditioningZeroOut") return;
      const port = `${id}:${slot}`;
      if (negativePorts.has(port)) return;
      negativePorts.add(port);
    } else if (set.has(id)) return;
    set.add(id);
    if (mode === "neg" && n.class_type === "ComfySwitchNode") {
      // 只沿数据分支逆查，不跟随或求值 switch 控制线。
      trace(n.inputs.on_true, set, mode);
      trace(n.inputs.on_false, set, mode);
      return;
    }
    const keys =
      mode === "neg"
        ? "negative" in n.inputs || "negative_prompt" in n.inputs || slot > 0
          ? ["negative", "negative_prompt", "conditioning"]
          : ["negative", "negative_prompt", "conditioning", "text", "prompt"]
        : ["positive", "conditioning", "text", "prompt", "positive_prompt", "instruction"];
    for (const key of keys) trace(n.inputs[key], set, mode);
  }

  for (const n of Object.values(graph)) {
    if (!n?.inputs) continue;
    trace(n.inputs.positive, positive, "pos");
    trace(n.inputs.negative, negative, "neg");
    trace(n.inputs.negative_prompt, negative, "neg");
    if (n.class_type === "VAEEncode") trace(n.inputs.pixels, vae, "pos");
  }

  for (const [id, n] of Object.entries(graph)) {
    if (!n?.inputs || typeof n.class_type !== "string") continue;
    const title = String(n._meta?.title || "").trim();
    const label = `${id} · ${n.class_type}${title ? " " + title : ""}`;

    if (/^(SaveImage|PreviewImage)\w*$/.test(n.class_type)) {
      result.output.push({
        id,
        nodeId: id,
        classType: n.class_type,
        title,
        label,
        score: title === "output_image" ? 99 : /^SaveImage/.test(n.class_type) ? 90 : 50,
      });
    }

    for (const [key, v] of Object.entries(n.inputs)) {
      if (typeof v === "string") {
        const item = {
          id: JSON.stringify([id, key]),
          nodeId: id,
          inputKey: key,
          classType: n.class_type,
          title,
          label: `${label} → ${key}`,
        };

        if (
          /^(text|prompt|text_g|text_l|positive|positive_prompt|negative|negative_prompt|instruction)$/i.test(key) ||
          (key === "value" && /string/i.test(n.class_type))
        ) {
          const negField = /^(negative|negative_prompt)$/i.test(key);
          const negTitle = /neg|负向|负面/i.test(title) && !/pos|正向/i.test(title);
          // 双输出编码器按字段隔离，不能把同节点的 prompt 一并归到负向。
          const separateNegative = "negative_prompt" in n.inputs || "negative" in n.inputs;
          if (negField || (!separateNegative && (negative.has(id) || negTitle))) {
            result.negative.push({ ...item, score: negField || negative.has(id) ? 96 : 55 });
          } else {
            const score = /^(prompt|positive_prompt|instruction)$/i.test(key) ? 97 : 96;
            result.prompt.push({ ...item, score: positive.has(id) || title === "prompt" ? score : 55 });
          }
        }

        if (key === "image" && /loadimage|imageload/i.test(n.class_type)) {
          const isRefTitle = /^ref_image(_\d+)?$/i.test(title);
          result.image.push({
            ...item,
            score: isRefTitle ? 98 : vae.has(id) ? 95 : 60,
          });
        }
      } else if (typeof v === "number") {
        const item = {
          id: JSON.stringify([id, key]),
          nodeId: id,
          inputKey: key,
          classType: n.class_type,
          title,
          label: `${label} → ${key}`,
        };
        if (key === "width" || (title.toLowerCase() === "width" && key === "value")) {
          result.width.push({
            ...item,
            score: title.toLowerCase() === "width" ? 99 : /Empty.*Latent/i.test(n.class_type) ? 90 : 60,
          });
        }
        if (key === "height" || (title.toLowerCase() === "height" && key === "value")) {
          result.height.push({
            ...item,
            score: title.toLowerCase() === "height" ? 99 : /Empty.*Latent/i.test(n.class_type) ? 90 : 60,
          });
        }
        if (key === "seed" || key === "noise_seed" || (title.toLowerCase() === "seed" && key === "value")) {
          result.seed.push({
            ...item,
            score: title.toLowerCase() === "seed" ? 99 : /KSampler|RandomNoise/i.test(n.class_type) ? 90 : 65,
          });
        }
      }
    }
  }

  for (const list of Object.values(result)) {
    list.sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  }
  return result;
}

/**
 * 识别工作流采样步数节点：优先 `_meta.title === "step"`，回退主采样器数字 `steps`。
 */
export function findStepNode(graph) {
  if (!graph || typeof graph !== "object") return null;
  let fallback = null;
  for (const [nodeId, n] of Object.entries(graph)) {
    if (!n?.inputs || typeof n.class_type !== "string") continue;
    const title = String(n._meta?.title || "").trim().toLowerCase();
    if (title === "step") {
      const inputKey = "value" in n.inputs ? "value" : "steps" in n.inputs ? "steps" : "";
      const raw = inputKey ? n.inputs[inputKey] : undefined;
      if (inputKey && typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
        return { nodeId, inputKey, classType: n.class_type, currentValue: Math.round(raw) };
      }
    }
    if (!fallback && typeof n.inputs.steps === "number" && Number.isFinite(n.inputs.steps) && n.inputs.steps >= 1) {
      fallback = { nodeId, inputKey: "steps", classType: n.class_type, currentValue: Math.round(n.inputs.steps) };
    }
  }
  return fallback;
}

/**
 * 识别工作流中可切换远端模型权重的节点（兼容 select_models_* 标注与标准 Loader 节点）。
 */
export function findModelParamNodes(graph) {
  if (!graph || typeof graph !== "object") return [];
  const results = [];
  const seen = new Set();

  for (const [nodeId, n] of Object.entries(graph)) {
    if (!n?.inputs || typeof n.class_type !== "string") continue;
    const title = String(n._meta?.title || "").trim();

    if (/^select_(models_)?/i.test(title)) {
      const modelType = title.replace(/^select_(models_)?/i, "").trim().toLowerCase();
      let candidateKeys;
      if (modelType === "diffusion_models" || modelType === "unet") {
        candidateKeys = ["unet_name", "model_name", "diffusion_model_name", "value"];
      } else if (modelType === "clip" || modelType === "text_encoders") {
        candidateKeys = ["clip_name", "text_encoder_name", "clip_name1", "value"];
      } else if (modelType === "checkpoints" || modelType === "checkpoint") {
        candidateKeys = ["ckpt_name", "model_name", "value"];
      } else if (modelType === "vae") {
        candidateKeys = ["vae_name", "value"];
      } else if (modelType === "loras" || modelType === "lora") {
        candidateKeys = ["lora_name", "value"];
      } else if (modelType === "controlnet") {
        candidateKeys = ["control_net_name", "value"];
      } else {
        candidateKeys = [`${modelType}_name`, "model_name", "name", "value"];
      }
      let targetKey = candidateKeys.find((k) => k in n.inputs && typeof n.inputs[k] === "string");
      if (!targetKey) {
        targetKey = Object.keys(n.inputs).find(
          (k) => typeof n.inputs[k] === "string" && !["device", "weight_dtype", "type"].includes(k),
        );
      }
      if (targetKey) {
        const keyId = `${nodeId}:${targetKey}`;
        seen.add(keyId);
        results.push({
          nodeId,
          inputKey: targetKey,
          classType: n.class_type,
          category: modelType || "checkpoints",
          label: SELECT_TYPE_LABEL[modelType] || modelType.toUpperCase() || "Model",
          currentValue: n.inputs[targetKey],
        });
      }
    }

    for (const [inputKey, val] of Object.entries(n.inputs)) {
      if (typeof val !== "string") continue;
      const meta = MODEL_KEY_TO_CATEGORY[inputKey];
      if (!meta) continue;
      const keyId = `${nodeId}:${inputKey}`;
      if (seen.has(keyId)) continue;
      seen.add(keyId);
      results.push({
        nodeId,
        inputKey,
        classType: n.class_type,
        category: meta.category,
        label: meta.label,
        currentValue: val,
      });
    }
  }
  return results;
}

/**
 * 基于启发式评分推断工作流的默认槽位绑定（导入时预填充，仍须人工核对确认）。
 */
export function inferDefaultSlots(graph) {
  const opts = choices(graph);
  const prompt = opts.prompt[0]?.id ? JSON.parse(opts.prompt[0].id) : null;
  const output = opts.output[0]?.id || "";

  // 若工作流显式标注了 ref_image_01..N，按编号顺序自动全部绑定；否则自动绑定高置信度参考图（>=90 或首个 LoadImage）
  const titledRefs = opts.image
    .filter((item) => /^ref_image(_\d+)?$/i.test(item.title))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));

  let images;
  if (titledRefs.length) {
    images = titledRefs.map((item) => JSON.parse(item.id));
  } else if (opts.image.length) {
    images = opts.image.map((item) => JSON.parse(item.id));
  } else {
    images = [];
  }

  const step = findStepNode(graph);
  const slots = {
    prompt: prompt || ["", ""],
    // 多条负向分支由用户按字段选择，不根据开关当前值猜测。
    ...(opts.negative.length === 1 ? { negative: JSON.parse(opts.negative[0].id) } : {}),
    images,
    output,
    ...(opts.width[0]?.id ? { width: JSON.parse(opts.width[0].id) } : {}),
    ...(opts.height[0]?.id ? { height: JSON.parse(opts.height[0].id) } : {}),
    ...(opts.seed[0]?.id ? { seed: JSON.parse(opts.seed[0].id) } : {}),
    ...(step ? { step: [step.nodeId, step.inputKey] } : {}),
  };

  return {
    slots,
    category: images.length > 0 ? "i2i" : "t2i",
  };
}

/**
 * 将槽位映射同步写回节点 _meta.title（prompt / ref_image_01..N / output_image），不修改入参对象。
 */
export function syncSlotMetaTitles(graph, slots) {
  const cloned = structuredClone(graph);
  const roleByNode = new Map();
  if (Array.isArray(slots?.prompt) && slots.prompt[0]) {
    roleByNode.set(String(slots.prompt[0]), "prompt");
  }
  if (Array.isArray(slots?.images)) {
    slots.images.forEach((entry, idx) => {
      if (Array.isArray(entry) && entry[0]) {
        roleByNode.set(String(entry[0]), `ref_image_${String(idx + 1).padStart(2, "0")}`);
      }
    });
  }
  if (slots?.output) {
    roleByNode.set(String(slots.output), "output_image");
  }

  for (const [id, node] of Object.entries(cloned)) {
    if (!node || typeof node !== "object") continue;
    const desired = roleByNode.get(id);
    if (desired) {
      node._meta = { ...(node._meta || {}), title: desired };
    } else if (typeof node._meta?.title === "string" && /^(prompt|ref_image(_\d+)?|output_image)$/i.test(node._meta.title.trim())) {
      const nextMeta = { ...node._meta };
      delete nextMeta.title;
      if (Object.keys(nextMeta).length) node._meta = nextMeta;
      else delete node._meta;
    }
  }
  return cloned;
}

/**
 * 校验工作流记录（支持旧版单槽位格式与新版 slots 格式，支持 0 张文生图与 1~N 张图生图）。
 */
export function validateWorkflow(w, all = []) {
  if (!w?.name?.trim() || w.name !== w.name.trim() || w.name.includes("::")) {
    fail("请输入模型名，去除首尾空格和双冒号");
  }
  if (all.some((x) => x.id !== w.id && x.name === w.name)) {
    fail("模型名重复，请改名");
  }
  const options = choices(w.graph);
  const missing = [];

  // 兼容旧版 { prompt: '["id","key"]', image: '["id","key"]', output: 'id' } 与新版 { slots: { prompt, images, output } }
  const isV2 = Boolean(w.slots && typeof w.slots === "object");
  const promptKey = isV2
    ? Array.isArray(w.slots.prompt) && w.slots.prompt[0] && w.slots.prompt[1]
      ? JSON.stringify(w.slots.prompt)
      : ""
    : w.prompt;
  const outputId = isV2 ? w.slots.output : w.output;

  if (!options.prompt.some((x) => x.id === promptKey)) {
    missing.push("正向提示词");
  }

  if (isV2) {
    if (w.slots.negative != null) {
      const negativeKey = JSON.stringify(w.slots.negative);
      if (negativeKey === promptKey) fail("正向和负向提示词不能绑定同一字段");
      if (!options.negative.some((x) => x.id === negativeKey)) missing.push("负向提示词");
    }
    const imgs = Array.isArray(w.slots.images) ? w.slots.images : [];
    const seen = new Set();
    for (const pair of imgs) {
      const encoded = Array.isArray(pair) && pair[0] && pair[1] ? JSON.stringify(pair) : "";
      if (!encoded || seen.has(encoded) || !options.image.some((x) => x.id === encoded)) {
        missing.push("参考图");
        break;
      }
      seen.add(encoded);
    }
  } else {
    if (!options.image.some((x) => x.id === w.image)) {
      missing.push("参考图");
    }
  }

  if (!options.output.some((x) => x.id === outputId)) {
    missing.push("输出节点");
  }

  if (missing.length || !w.confirmed) {
    fail(w.name + " 绑定无效，请重新选择并确认：" + (missing.join("、") || "全部槽位"));
  }
}

export const validate = validateWorkflow;

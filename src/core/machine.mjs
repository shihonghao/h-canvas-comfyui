import { check, client, getQueueStatus } from "./comfy-client.mjs";

// About ten minutes at five-second intervals. Manual refreshes share the same bound.
export const SAMPLE_LIMIT = 120;

export function appendSample(previous, sample) {
  return [...previous.slice(1 - SAMPLE_LIMIT), sample];
}

export const modelCategories = [
  ["Checkpoint", "checkpoints", "CheckpointLoaderSimple", "ckpt_name"],
  ["LoRA", "loras", "LoraLoader", "lora_name"],
  ["VAE", "vae", "VAELoader", "vae_name"],
  ["ControlNet", "controlnet", "ControlNetLoader", "control_net_name"],
  ["UNet", "diffusion_models", "UNETLoader", "unet_name"],
];

// Empty arrays are valid. A missing endpoint or an unrecognized schema is not zero.
export async function modelCounts(config, secret, signal) {
  const request = client(config, secret, signal);
  return Promise.all(modelCategories.map(async ([, category, loader, field]) => {
    try {
      const items = await request("/api/experiment/models/" + category, {}, 15000);
      if (Array.isArray(items) && items.every((item) => typeof item?.name === "string" && item.name.trim())) {
        return items.length;
      }
    } catch (error) {
      if (signal?.aborted || /鉴权失败/.test(error.message)) return null;
    }
    try {
      const info = await request("/object_info/" + loader, {}, 15000);
      const input = info?.[loader]?.input;
      const list = (input?.required?.[field] ?? input?.optional?.[field])?.[0];
      return Array.isArray(list) && list.every((name) => typeof name === "string") ? list.length : null;
    } catch {
      return null;
    }
  }));
}

function usage(total, free) {
  if (!Number.isFinite(total) || !Number.isFinite(free) || total <= 0 || free < 0 || free > total) return null;
  return { total, used: total - free, free, percent: Math.round(100 * (total - free) / total) };
}

export async function readMachine(config, secret, signal) {
  const [stats, queue] = await Promise.all([
    check(config, secret, signal),
    getQueueStatus(config, secret, signal).catch(() => null),
  ]);
  const gpu = stats.devices[0];
  const { ram_total, ram_free } = stats.raw.system;
  const valid = Array.isArray(queue?.raw?.queue_running) && Array.isArray(queue?.raw?.queue_pending);
  // Do not retain queue payloads (graphs, inputs or client metadata).
  return {
    gpu: stats.gpuName,
    os: stats.os,
    vram: usage(gpu?.vram_total, gpu?.vram_free),
    ram: usage(ram_total, ram_free),
    queue: valid ? {
      running: queue.runningCount,
      pending: queue.pendingCount,
      rows: ["queue_running", "queue_pending"].flatMap((key) => queue.raw[key].map((row, i) => ({
        running: key === "queue_running",
        number: Number.isFinite(row?.[0]) ? row[0] : null,
        order: i + 1,
      }))),
    } : null,
    at: Date.now(),
  };
}

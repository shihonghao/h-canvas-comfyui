import assert from "node:assert/strict";
import fs from "node:fs";
import {
  Notice,
  adaptWorkflowModelPaths,
  address,
  applyRuntimeBindings,
  cancelRemotePrompt,
  check,
  choices,
  client,
  detectComfyuiHostOs,
  fetchRemoteModels,
  findModelParamNodes,
  findStepNode,
  freeMemory,
  generate,
  generateWithWorkflow,
  inferDefaultSlots,
  isMixedContentUrl,
  parse,
  recoverPromptResult,
  syncSlotMetaTitles,
  validate,
} from "../src/core/index.mjs";

const a = {
  id: "stable",
  name: "image-A",
  graph: parse(fs.readFileSync(new URL("../samples/image-A.json", import.meta.url), "utf8")),
  prompt: '["10","text"]',
  image: '["11","image"]',
  output: "13",
  confirmed: true,
};
const config = { flows: [a], base: "http://127.0.0.1:3138", mode: "none" };

// 1. 原有 26 条核心回归用例（100% 保留）
for (const s of [
  "",
  "{}",
  "[]",
  "{",
  '{"nodes":[],"links":[]}',
  '{"1":{"class_type":"X","inputs":{"api_key":"x"}}}',
]) {
  assert.throws(() => parse(s), /API JSON|凭据/);
}
for (const s of [
  "https://name:pass@host",
  "http://local/?x=3",
  "file:///tmp",
  "http://127.0.0.1:8188?",
  "http://127.0.0.1:8188#",
  "http://127.0.0.1:8188/?",
  "http://127.0.0.1:8188/#",
  "http://127.0.0.1:8188?#",
  "https://host.local/sub?",
  "https://host.local/sub#",
]) {
  assert.throws(() => address(s), (e) => e instanceof Notice && /无凭据、无查询参数/.test(e.message));
}
assert.equal(address("http://127.0.0.1:8188/"), "http://127.0.0.1:8188");
assert.equal(address("https://host.local/sub/"), "https://host.local/sub");
assert.equal(isMixedContentUrl("http://127.0.0.1:8188", "https:"), true);
assert.equal(isMixedContentUrl("https://studio.example.com", "https:"), false);
assert.equal(isMixedContentUrl("http://127.0.0.1:8188", "http:"), false);
console.log("PASS address bare ?/# rejection & mixed-content check");

for (const change of [
  { prompt: "" },
  { image: "" },
  { image: "", prompt: "" },
  { output: "404" },
  { prompt: a.image },
  { confirmed: false },
  { name: " " },
]) {
  assert.throws(() => validate({ ...a, ...change }, []));
}
assert.throws(() => validate(a, [{ ...a, id: "other" }]));
console.log("PASS 2.2-2.5 invalid fields & duplicate");

const qwenPath = new URL("../samples/qwen21-synthetic.json", import.meta.url);
const qwenGraph = parse(fs.readFileSync(qwenPath, "utf8"));
assert.equal(Object.keys(qwenGraph).length, 25);
const qwenChoices = choices(qwenGraph);
const qwenEncode = qwenChoices.prompt.find((x) => x.id === '["encode","prompt"]');
const qwenPos = qwenChoices.prompt.find((x) => x.id === '["p_pos","text"]');
const qwenNeg = qwenChoices.negative.find((x) => x.id === '["p_neg","text"]');
assert.ok(qwenEncode, "encode.prompt must be present");
assert.ok(qwenPos, "p_pos.text must be present");
assert.ok(qwenNeg, "p_neg.text must be present");
assert.equal(qwenChoices.prompt.find((x) => x.id === '["encode","negative_prompt"]'), undefined);
assert.ok(qwenEncode.score >= 96, `encode.prompt score should be >=96, got ${qwenEncode.score}`);
assert.ok(qwenChoices.negative.some((x) => x.id === '["encode","negative_prompt"]'));
assert.equal(qwenChoices.prompt[0].id, '["encode","prompt"]');
assert.ok(!qwenChoices.prompt.some((x) => x.nodeId === "p_neg"));
assert.ok(qwenChoices.image.some((x) => x.id === '["ref_1","image"]'));
const qwenOutIds = qwenChoices.output.map((x) => x.id);
assert.ok(qwenOutIds.includes("save"), "SaveImageAdvanced node save must be in output choices");
assert.ok(qwenOutIds.includes("p_save"), "SaveImage node p_save must be in output choices");
assert.equal(qwenChoices.output.find((x) => x.id === "save").score, 90);
assert.equal(qwenChoices.output.find((x) => x.id === "p_save").score, 90);
validate(
  { id: "qwen", name: "Qwen-Synthetic", graph: qwenGraph, prompt: '["encode","prompt"]', image: '["ref_1","image"]', output: "save", confirmed: true },
  [],
);
validate(
  { id: "qwen", name: "Qwen-Synthetic", graph: qwenGraph, prompt: '["encode","prompt"]', image: '["ref_1","image"]', output: "p_save", confirmed: true },
  [],
);
console.log("PASS qwen21 workflow parse, dual-output prompt scoring & SaveImageAdvanced");

const linkedDual = choices({
  pos_s: { class_type: "PrimitiveString", inputs: { value: "hello" } },
  neg_s: { class_type: "PrimitiveString", inputs: { value: "bad" } },
  p_pos: { class_type: "CLIPTextEncode", inputs: { text: "polish" } },
  enc: { class_type: "TextEncodeQwenImage21", inputs: { prompt: ["pos_s", 0], negative_prompt: ["neg_s", 0] } },
  guider: { class_type: "CFGGuider", inputs: { positive: ["enc", 0], negative: ["enc", 1] } },
  ks: { class_type: "KSampler", inputs: { positive: ["p_pos", 0] } },
  prev: { class_type: "PreviewImageAdvanced", inputs: {} },
  adv: { class_type: "SaveImageAdvanced", inputs: {}, _meta: { title: "output_image" } },
});
assert.equal(linkedDual.prompt.find((x) => x.id === '["pos_s","value"]').score, 96);
assert.ok(!linkedDual.prompt.some((x) => x.nodeId === "neg_s"));
assert.ok(linkedDual.negative.some((x) => x.id === '["neg_s","value"]'));
assert.equal(linkedDual.output.find((x) => x.id === "adv").score, 99);
assert.equal(linkedDual.output.find((x) => x.id === "prev").score, 50);
console.log("PASS dual-output upstream positive/negative isolation & PreviewImageAdvanced");

let now = 0;
let mode;
let paths = [];
let jobs = [];
Object.defineProperty(performance, "now", { value: () => now, configurable: true });
globalThis.FileReader = class {
  readAsDataURL() {
    this.result = "data:image/png;base64,AA==";
    this.onload();
  }
};

const baseFetch = async (url, init) => {
  const path = new URL(url).pathname;
  paths.push(path);
  assert.equal(init.redirect, "error");
  assert.equal(init.credentials, "omit");
  assert.equal(init.cache, "no-store");
  assert.equal(init.referrerPolicy, "no-referrer");
  if (mode === "denied") return Response.json({}, { status: 403 });
  if (path === "/system_stats") return Response.json({ system: { os: "linux" }, devices: [] });
  if (path === "/upload/image") return Response.json({ name: "upload.png" });
  if (path === "/prompt") {
    if (mode === "lost") throw Error("reset");
    if (mode === "missing") return Response.json({ error: { type: "missing_node_type" } }, { status: 400 });
    if (mode === "missing-node-errors")
      return Response.json(
        {
          error: { type: "prompt_outputs_failed_validation" },
          node_errors: {
            "10": {
              class_type: "TextEncodeQwenImage21",
              errors: [{ type: "missing_node_type", message: "Node TextEncodeQwenImage21 does not exist" }],
            },
          },
        },
        { status: 400 },
      );
    if (mode === "missing-node-extra")
      return Response.json(
        {
          error: { type: "prompt_outputs_failed_validation" },
          node_errors: {
            "10": { errors: [{ type: "missing_node_type", extra_info: { class_type: "CustomNodeX" } }] },
          },
        },
        { status: 400 },
      );
    if (mode === "missing-model-win")
      return Response.json(
        {
          error: { type: "prompt_outputs_failed_validation" },
          node_errors: {
            vae: {
              class_type: "VAELoader",
              errors: [
                {
                  type: "value_not_in_list",
                  extra_info: {
                    input_name: "vae_name",
                    received_value: "qwen\\qwen_image_2.1_vae_bf16.safetensors",
                  },
                },
              ],
            },
          },
        },
        { status: 400 },
      );
    if (mode === "missing-model-linux")
      return Response.json(
        {
          error: { type: "prompt_outputs_failed_validation" },
          node_errors: {
            vae: {
              class_type: "VAELoader",
              errors: [
                {
                  type: "value_not_in_list",
                  extra_info: {
                    input_name: "vae_name",
                    received_value: "qwen/qwen_image_2.1_vae_bf16.safetensors",
                  },
                },
              ],
            },
          },
        },
        { status: 400 },
      );
    if (mode === "missing-model-empty")
      return Response.json(
        {
          error: { type: "prompt_outputs_failed_validation" },
          node_errors: {
            vae: {
              class_type: "VAELoader",
              errors: [{ type: "value_not_in_list", extra_info: { input_name: "vae_name", received_value: "" } }],
            },
          },
        },
        { status: 400 },
      );
    if (mode === "missing-model-secret")
      return Response.json(
        {
          error: { type: "prompt_outputs_failed_validation" },
          node_errors: {
            vae: {
              class_type: "VAELoader",
              errors: [
                {
                  type: "value_not_in_list",
                  extra_info: { input_name: "vae_name", received_value: "top-secret-token.safetensors" },
                },
              ],
            },
          },
        },
        { status: 400 },
      );
    return Response.json({ prompt_id: "job-1" });
  }
  if (path === "/history/job-1") {
    assert.equal(jobs.length, 1);
    if (now >= 599999 && mode === "edge")
      return Response.json({ "job-1": { outputs: { 13: { images: [{ filename: "done.png" }] } } } });
    if (mode === "error") return Response.json({ "job-1": { status: { status_str: "error" } } });
    if (mode === "empty") return Response.json({ "job-1": { status: { completed: true } } });
    return Response.json({});
  }
  if (path === "/view") return new Response(new Blob(["1"], { type: "image/png" }));
  throw Error("unexpected " + path);
};

globalThis.fetch = baseFetch;
const p = {
  baseUrl: config.base,
  model: a.name,
  prompt: "abc",
  images: ["test"],
  utils: {
    toBlob: () => new Blob(["1"], { type: "image/png" }),
    sleep: (ms) => {
      now += now === 598000 ? 1999 : ms;
    },
  },
};

for (const [name, pattern, count, params = {}, cfg = config] of [
  ["zero", /导入/, 0, {}, { ...config, flows: [] }],
  ["ambiguous", /唯一/, 0, {}, { ...config, flows: [a, a] }],
  ["invalid", /正向提示词/, 0, {}, { ...config, flows: [{ ...a, prompt: "404" }] }],
  ["wrong-origin", /渠道地址/, 0, { baseUrl: "http://127.0.0.1:3139" }],
  ["blank", /提示词/, 0, { prompt: "  " }],
  ["no image", /参考图/, 0, { images: [] }],
  ["neither", /提示词、一张参考图/, 0, { images: [], prompt: "" }],
  ["denied", /鉴权失败/, 0],
  ["missing", /^缺少工作流依赖：缺失节点，请检查服务环境$/, 1],
  ["missing-node-errors", /^缺少工作流依赖：节点 TextEncodeQwenImage21，请检查服务环境$/, 1],
  ["missing-node-extra", /^缺少工作流依赖：节点 CustomNodeX，请检查服务环境$/, 1],
  ["missing-model-win", /^缺少工作流依赖：模型 qwen\\qwen_image_2\.1_vae_bf16\.safetensors，请检查服务环境$/, 1],
  ["missing-model-linux", /^缺少工作流依赖：模型 qwen\/qwen_image_2\.1_vae_bf16\.safetensors，请检查服务环境$/, 1],
  ["missing-model-empty", /^缺少工作流依赖：缺失模型，请检查服务环境$/, 1],
  ["missing-model-secret", /^缺少工作流依赖：缺失模型，请检查服务环境$/, 1, {}, { ...config, mode: "bearer" }],
  ["lost", /状态未知/, 1],
  ["error", /执行失败/, 1],
  ["empty", /未取得图片/, 1],
  ["timeout", /超时.*job-1/, 1],
  ["edge", null, 1],
]) {
  mode = name;
  paths = [];
  jobs = [];
  now = 0;
  const secret = name === "missing-model-secret" ? "top-secret-token" : "";
  const work = generate(cfg, secret, { ...p, ...params }, (job) => jobs.push(job));
  if (pattern) {
    await assert.rejects(work, (e) => e instanceof Notice && pattern.test(e.message));
  } else {
    await work;
  }
  assert.equal(paths.filter((k) => k === "/prompt").length, count);
  if (name === "timeout") {
    assert.equal(now, 600000);
    const len = paths.length;
    now += 4000;
    mode = "edge";
    await new Promise((r) => setImmediate(r));
    assert.equal(paths.length, len);
    assert.equal(jobs[0].id, "job-1");
  }
  if (name === "edge") assert.equal(now, 599999);
  console.log("PASS", name);
}

for (const authMode of ["bearer", "key"]) {
  for (const badToken of ["", "   ", "tok en", "tok\nen", "tok\r\nX-Inject: 1", "中文令牌", "tok🚀"]) {
    paths = [];
    assert.throws(() => client({ ...config, mode: authMode }, badToken), (e) => e instanceof Notice && /鉴权失败/.test(e.message));
    await assert.rejects(check({ ...config, mode: authMode }, badToken), (e) => e instanceof Notice && /鉴权失败/.test(e.message));
    assert.equal(paths.length, 0);
  }
  mode = "ok";
  paths = [];
  await check({ ...config, mode: authMode }, "tok-valid_token.123+/=");
  assert.deepEqual(paths, ["/system_stats"]);
}
console.log("PASS auth token non-ASCII/newline/whitespace validation");

// 2. 新增：多参考图动态剪枝 + ReferenceLatent 旁路桥接 + ComfySwitchNode 联动 + 跨平台路径适配
{
  const multiRefGraph = {
    unet: { class_type: "UNETLoader", inputs: { unet_name: "qwen/qwen_2.1.safetensors" } },
    vae: { class_type: "VAELoader", inputs: { vae_name: "qwen/vae_bf16.safetensors" } },
    det: { class_type: "UltralyticsDetectorProvider", inputs: { model_name: "bbox/face_yolov8m.pt" } },
    ref1: { class_type: "LoadImage", inputs: { image: "old1.png" }, _meta: { title: "ref_image_01" } },
    ref2: { class_type: "LoadImage", inputs: { image: "old2.png" }, _meta: { title: "ref_image_02" } },
    ref3: { class_type: "LoadImage", inputs: { image: "old3.png" }, _meta: { title: "ref_image_03" } },
    vaeEnc1: { class_type: "VAEEncode", inputs: { pixels: ["ref1", 0], vae: ["vae", 0] } },
    vaeEnc2: { class_type: "VAEEncode", inputs: { pixels: ["ref2", 0], vae: ["vae", 0] } },
    encode: {
      class_type: "TextEncodeQwenImage21",
      inputs: {
        prompt: "orig",
        image1: ["ref1", 0],
        image2: ["ref2", 0],
        image3: ["ref3", 0],
      },
      _meta: { title: "prompt" },
    },
    refLatent1: { class_type: "ReferenceLatent", inputs: { conditioning: ["encode", 0], latent: ["vaeEnc1", 0] } },
    refLatent2: { class_type: "ReferenceLatent", inputs: { conditioning: ["refLatent1", 0], latent: ["vaeEnc2", 0] } },
    emptyLatent: { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
    sw: { class_type: "ComfySwitchNode", inputs: { switch: true, on_true: ["emptyLatent", 0], on_false: ["vaeEnc1", 0] } },
    ks: {
      class_type: "KSampler",
      inputs: { model: ["unet", 0], positive: ["refLatent2", 0], negative: ["encode", 1], latent_image: ["sw", 0], steps: 20, seed: 42 },
    },
    save: { class_type: "SaveImageAdvanced", inputs: { images: ["ks", 0] }, _meta: { title: "output_image" } },
  };

  const inferred = inferDefaultSlots(multiRefGraph);
  assert.equal(inferred.category, "i2i");
  assert.equal(inferred.slots.images.length, 3);
  assert.equal(findStepNode(multiRefGraph)?.nodeId, "ks");
  assert.ok(findModelParamNodes(multiRefGraph).some((m) => m.nodeId === "unet" && m.category === "diffusion_models"));

  // 只传入 1 张参考图：ref2/ref3 与 vaeEnc2/refLatent2 应被剪枝，ks.positive 应重定向到 refLatent1，encode.image2/3 应被清理，sw.switch 变为 false，路径转为 Windows 反斜杠
  const prunedWin = applyRuntimeBindings(multiRefGraph, inferred.slots, {
    prompt: "sunset lake",
    refImages: ["uploaded_1.png"],
    seed: 999,
    targetOs: "windows",
  });
  assert.equal(prunedWin.ref1.inputs.image, "uploaded_1.png");
  assert.equal(prunedWin.ref2, undefined);
  assert.equal(prunedWin.ref3, undefined);
  assert.equal(prunedWin.vaeEnc2, undefined);
  assert.equal(prunedWin.refLatent2, undefined);
  assert.deepEqual(prunedWin.ks.inputs.positive, ["refLatent1", 0]);
  assert.deepEqual(prunedWin.encode.inputs.image1, ["ref1", 0]);
  assert.equal("image2" in prunedWin.encode.inputs, false);
  assert.equal("image3" in prunedWin.encode.inputs, false);
  assert.equal(prunedWin.sw.inputs.switch, false);
  assert.equal(prunedWin.ks.inputs.seed, 999);
  assert.equal(prunedWin.unet.inputs.unet_name, "qwen\\qwen_2.1.safetensors");
  assert.equal(prunedWin.vae.inputs.vae_name, "qwen\\vae_bf16.safetensors");
  assert.equal(prunedWin.det.inputs.model_name, "bbox\\face_yolov8m.pt");

  // 跨平台 OS 探测 + Linux 反向转换
  assert.equal(detectComfyuiHostOs({ system: { os: "nt" } }), "windows");
  assert.equal(detectComfyuiHostOs({ system: { os: "posix" } }), "linux");
  const backLinux = adaptWorkflowModelPaths(prunedWin, "linux");
  assert.equal(backLinux.unet.inputs.unet_name, "qwen/qwen_2.1.safetensors");
  assert.equal(backLinux.det.inputs.model_name, "bbox/face_yolov8m.pt");

  // 同步 _meta.title
  const synced = syncSlotMetaTitles(multiRefGraph, { ...inferred.slots, images: [["ref1", "image"]] });
  assert.equal(synced.ref1._meta.title, "ref_image_01");
  assert.equal(synced.ref2._meta?.title, undefined);
  console.log("PASS multi-ref pruning, ReferenceLatent bypass, ComfySwitchNode & cross-platform paths");
}

// 3. 新增：选择性 /interrupt（严禁误杀同机其他人的运行任务）
{
  let calls = [];
  let runningQueue = [];
  let pendingQueue = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method || "GET", path, body: init.body });
    if (path === "/queue" && (!init.method || init.method === "GET")) {
      return Response.json({ queue_running: runningQueue, queue_pending: pendingQueue });
    }
    if (path === "/queue" && init.method === "POST") return new Response("", { status: 200 });
    if (path === "/interrupt" && init.method === "POST") return new Response("", { status: 200 });
    throw Error("unexpected " + path);
  };

  // Case A: 我们的任务在排队中，别人的任务正在跑 -> 只删 queue_pending，绝不调 /interrupt！
  calls = [];
  runningQueue = [[1, "other-user-job"]];
  pendingQueue = [[2, "my-pending-job"]];
  const resA = await cancelRemotePrompt(config, "", "my-pending-job");
  assert.deepEqual(resA, { removedFromPending: true, interruptedRunning: false });
  assert.equal(calls.some((c) => c.path === "/interrupt"), false, "MUST NOT interrupt other user's running job");
  assert.equal(calls.some((c) => c.path === "/queue" && c.method === "POST" && String(c.body).includes("my-pending-job")), true);

  // Case B: 明确确认我们的任务正在运行 -> 允许调 /interrupt
  calls = [];
  runningQueue = [[1, "my-running-job"]];
  pendingQueue = [];
  const resB = await cancelRemotePrompt(config, "", "my-running-job");
  assert.deepEqual(resB, { removedFromPending: false, interruptedRunning: true });
  assert.equal(calls.some((c) => c.path === "/interrupt"), true);

  // Case C: 我们的任务既不在排队也不在运行 -> 什么都不杀
  calls = [];
  runningQueue = [[1, "someone-else"]];
  pendingQueue = [];
  const resC = await cancelRemotePrompt(config, "", "already-finished");
  assert.deepEqual(resC, { removedFromPending: false, interruptedRunning: false });
  assert.equal(calls.length, 1);
  console.log("PASS selective cancelRemotePrompt (never kills other users' jobs)");
}

// 4. 新增：WS 实时进度 + WS 异常静默降级为 HTTP 轮询 + 文生图（0 参考图）
{
  const progressEvents = [];
  let wsDisconnected = false;
  let pollCount = 0;

  class MockWebSocket {
    constructor(url) {
      this.url = url;
      queueMicrotask(() => {
        this.onmessage?.({ data: JSON.stringify({ type: "status", data: { status: { exec_info: { queue_remaining: 2 } } } }) });
        this.onmessage?.({ data: JSON.stringify({ type: "executing", data: { prompt_id: "t2i-job", node: "ks" } }) });
        this.onmessage?.({ data: JSON.stringify({ type: "progress", data: { prompt_id: "t2i-job", value: 12, max: 20 } }) });
        // 模拟 WS 中途断开，验证静默降级不破坏主流程
        this.onerror?.(new Event("error"));
      });
    }
    close() {}
  }

  const t2iWorkflow = {
    id: "wf-t2i",
    name: "Flux 文生图",
    category: "t2i",
    graph: {
      pos: { class_type: "CLIPTextEncode", inputs: { text: "default" }, _meta: { title: "prompt" } },
      neg: { class_type: "CLIPTextEncode", inputs: { text: "original" } },
      ks: { class_type: "KSampler", inputs: { positive: ["pos", 0], negative: ["neg", 0], steps: 20, seed: 1 } },
      save: { class_type: "SaveImage", inputs: { images: ["ks", 0] }, _meta: { title: "output_image" } },
    },
    slots: { prompt: ["pos", "text"], negative: ["neg", "text"], images: [], output: "save" },
    negativePrompt: "workflow default",
    overrideSize: false,
    randomizeSeed: true,
    confirmed: true,
  };

  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/prompt") {
      const body = JSON.parse(init.body);
      assert.equal(body.prompt.pos.inputs.text, "a calm mountain lake");
      assert.equal(body.prompt.neg.inputs.text, "workflow default");
      assert.notEqual(body.prompt.ks.inputs.seed, 1);
      return Response.json({ prompt_id: "t2i-job" });
    }
    if (path === "/history/t2i-job") {
      pollCount += 1;
      if (pollCount >= 2) {
        return Response.json({ "t2i-job": { outputs: { save: { images: [{ filename: "out.png" }] } } } });
      }
      return Response.json({});
    }
    if (path === "/view") return new Response(new Blob(["png"], { type: "image/png" }));
    throw Error("unexpected " + path);
  };

  now = 0;
  const recorded = [];
  const imgs = await generateWithWorkflow(
    { base: config.base, mode: "none", channelId: "ch-1" },
    "",
    t2iWorkflow,
    {
      prompt: "a calm mountain lake",
      images: [],
      options: { count: 1 },
      onProgress: (ev) => progressEvents.push(ev),
      utils: { sleep: async () => { now += 2000; } },
    },
    {
      recordJob: async (j) => recorded.push(j),
      WebSocketImpl: MockWebSocket,
      onWsDisconnect: () => { wsDisconnected = true; },
    },
  );
  assert.equal(imgs.length, 1);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].promptId, "t2i-job");
  assert.equal(wsDisconnected, true);
  assert.ok(progressEvents.some((e) => e.phase === "running" && e.percent === 60 && e.label.includes("KSampler 12/20")));
  console.log("PASS WS progress + graceful fallback to HTTP polling + t2i 0-ref flow");
}

// 5. 新增：/free 释放显存 + /object_info 模型拉取回退 + 只读 recoverPromptResult
{
  let freePayload = null;
  let promptSubmitted = 0;
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/free") {
      freePayload = JSON.parse(init.body);
      return new Response("", { status: 200 });
    }
    if (path === "/api/experiment/models/diffusion_models") {
      return Response.json([{ name: "qwen_2.1_fp8.safetensors", size: 21474836480 }]);
    }
    if (path === "/api/experiment/models/checkpoints") {
      return new Response("Not Found", { status: 404 });
    }
    if (path === "/object_info/CheckpointLoaderSimple") {
      return Response.json({
        CheckpointLoaderSimple: {
          input: {
            required: {
              ckpt_name: [["realvisXL_v5.safetensors", "dreamshaperXL.safetensors"]],
            },
          },
        },
      });
    }
    if (path === "/prompt") {
      promptSubmitted += 1;
      return Response.json({ prompt_id: "should-never-happen" });
    }
    if (path === "/history/old-job-1") {
      return Response.json({ "old-job-1": { outputs: { save: { images: [{ filename: "recovered.png" }] } } } });
    }
    if (path === "/view") {
      return new Response(new Blob(["img"], { type: "image/png" }));
    }
    throw Error("unexpected " + path);
  };

  await freeMemory(config, "");
  assert.deepEqual(freePayload, { unload_models: true, free_memory: true });

  const expModels = await fetchRemoteModels(config, "", {
    category: "diffusion_models",
    classType: "UNETLoader",
    inputKey: "unet_name",
  });
  assert.deepEqual(expModels, [{ name: "qwen_2.1_fp8.safetensors", size: 21474836480 }]);

  const fallbackModels = await fetchRemoteModels(config, "", {
    category: "checkpoints",
    classType: "CheckpointLoaderSimple",
    inputKey: "ckpt_name",
  });
  assert.deepEqual(fallbackModels, [
    { name: "realvisXL_v5.safetensors" },
    { name: "dreamshaperXL.safetensors" },
  ]);

  const recovered = await recoverPromptResult(config, "", "old-job-1", "save");
  assert.equal(recovered.status, "completed");
  assert.ok(recovered.imageDataUrl.startsWith("data:image/png"));
  assert.equal(promptSubmitted, 0, "recoverPromptResult must NEVER resubmit /prompt");
  console.log("PASS /free, /object_info fallback & read-only recoverPromptResult");
}

// 6. 阶段 5A 回归：P4（回显凭据的 prompt_id 拦截）、P5（URL 参考图独立无鉴权安全 fetch）、G1（无关 ComfySwitchNode 不被改写）、G2（显式 outputNodeId 不误取其他节点预览）
{
  // P4: /prompt 返回包含当前内存令牌的 prompt_id -> 绝不落盘 recordJob、绝不在错误文案中回显令牌、/prompt 仅调 1 次
  const secretTok = "review-secret-bearer-token-99";
  let promptCalls = 0;
  let recordedJobs = [];
  globalThis.fetch = async (url) => {
    const pathname = new URL(url).pathname;
    if (pathname === "/prompt") {
      promptCalls += 1;
      return Response.json({ prompt_id: secretTok });
    }
    throw Error("P4 must abort before /history or /view, got " + pathname);
  };
  const p4Wf = {
    id: "wf-p4",
    name: "P4 工作流",
    category: "t2i",
    graph: {
      pos: { class_type: "CLIPTextEncode", inputs: { text: "hi" }, _meta: { title: "prompt" } },
      save: { class_type: "SaveImage", inputs: { images: ["pos", 0] }, _meta: { title: "output_image" } },
    },
    slots: { prompt: ["pos", "text"], images: [], output: "save" },
    overrideSize: false,
    randomizeSeed: false,
    confirmed: true,
  };
  await assert.rejects(
    () =>
      generateWithWorkflow(
        { base: config.base, mode: "bearer", channelId: "ch-p4" },
        secretTok,
        p4Wf,
        { prompt: "test p4", images: [], options: { count: 1 } },
        { recordJob: async (j) => recordedJobs.push(j), enableWs: false },
      ),
    (err) => err instanceof Notice && /敏感信息/.test(err.message) && !err.message.includes(secretTok),
  );
  assert.equal(recordedJobs.length, 0, "P4 must NOT persist credential-echoing prompt_id");
  assert.equal(promptCalls, 1, "P4 must NOT resubmit /prompt");
  console.log("PASS P4 credential-echoing prompt_id blocked without persistence or echo");

  // P5: HTTP(S) URL 参考图必须使用独立无鉴权安全 fetch（redirect:error, credentials:omit, cache:no-store, referrerPolicy:no-referrer, signal, 无 Authorization/X-API-Key）
  const p5Fetches = [];
  const ac = new AbortController();
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    p5Fetches.push({ href, init });
    if (href === "https://example.com/ref.png") {
      return new Response(new Blob(["pngbytes"], { type: "image/png" }), { status: 200 });
    }
    const pathname = new URL(href).pathname;
    if (pathname === "/upload/image") return Response.json({ name: "ref.png" });
    if (pathname === "/prompt") return Response.json({ prompt_id: "p5-job" });
    if (pathname === "/history/p5-job") {
      return Response.json({ "p5-job": { outputs: { "13": { images: [{ filename: "ok.png" }] } } } });
    }
    if (pathname === "/view") return new Response(new Blob(["out"], { type: "image/png" }));
    throw Error("unexpected " + href);
  };
  const p5Wf = {
    id: "wf-p5",
    name: "P5 图生图",
    category: "i2i",
    graph: a.graph,
    slots: { prompt: ["10", "text"], images: [["11", "image"]], output: "13" },
    overrideSize: false,
    randomizeSeed: false,
    confirmed: true,
  };
  await generateWithWorkflow(
    { base: config.base, mode: "bearer", channelId: "ch-p5" },
    "channel-secret-token",
    p5Wf,
    {
      prompt: "test p5",
      images: ["https://example.com/ref.png"],
      options: { count: 1 },
      signal: ac.signal,
    },
    { recordJob: async () => {}, enableWs: false },
  );
  const firstCall = p5Fetches[0];
  assert.equal(firstCall.href, "https://example.com/ref.png");
  assert.equal(firstCall.init.redirect, "error");
  assert.equal(firstCall.init.credentials, "omit");
  assert.equal(firstCall.init.cache, "no-store");
  assert.equal(firstCall.init.referrerPolicy, "no-referrer");
  assert.equal(firstCall.init.signal, ac.signal);
  const firstHeaders = new Headers(firstCall.init.headers);
  assert.equal(firstHeaders.has("authorization"), false, "P5 third-party image fetch must NOT leak Authorization");
  assert.equal(firstHeaders.has("x-api-key"), false, "P5 third-party image fetch must NOT leak X-API-Key");
  console.log("PASS P5 URL reference image uses isolated unauthenticated safe fetch");

  // G1: ① 断连无关 ComfySwitchNode（原值 false）在零参考图且未覆写尺寸时必须保持 false
  const g1Graph = {
    pos: { class_type: "CLIPTextEncode", inputs: { text: "hello" }, _meta: { title: "prompt" } },
    styleA: { class_type: "StyleNode", inputs: { mode: "a" } },
    styleB: { class_type: "StyleNode", inputs: { mode: "b" } },
    unrelatedSwitch: {
      class_type: "ComfySwitchNode",
      inputs: { switch: false, on_true: ["styleA", 0], on_false: ["styleB", 0] },
    },
    save: { class_type: "SaveImage", inputs: { images: ["unrelatedSwitch", 0] }, _meta: { title: "output_image" } },
  };
  const g1Bound = applyRuntimeBindings(
    g1Graph,
    { prompt: ["pos", "text"], images: [], output: "save" },
    { prompt: "hello", refImages: [] },
  );
  assert.equal(g1Bound.unrelatedSwitch.inputs.switch, false, "G1 unrelated ComfySwitchNode must NOT be flipped");

  // G1: ② 解码后效果开关反例（可通过 validateWorkflow 的完整图生图工作流：LoadImage -> VAEEncode -> KSampler -> VAEDecode -> ImageInvert/VAEDecode -> ComfySwitchNode(true) -> SaveImage）
  const g1PostDecodeGraph = {
    unet: { class_type: "UNETLoader", inputs: { unet_name: "model.safetensors" } },
    vae: { class_type: "VAELoader", inputs: { vae_name: "vae.safetensors" } },
    pos: { class_type: "CLIPTextEncode", inputs: { text: "orig" }, _meta: { title: "prompt" } },
    ref: { class_type: "LoadImage", inputs: { image: "placeholder.png" }, _meta: { title: "ref_image_01" } },
    enc: { class_type: "VAEEncode", inputs: { pixels: ["ref", 0], vae: ["vae", 0] } },
    ks: { class_type: "KSampler", inputs: { model: ["unet", 0], positive: ["pos", 0], latent_image: ["enc", 0], steps: 20, seed: 1 } },
    dec: { class_type: "VAEDecode", inputs: { samples: ["ks", 0], vae: ["vae", 0] } },
    inv: { class_type: "ImageInvert", inputs: { image: ["dec", 0] } },
    postSwitch: {
      class_type: "ComfySwitchNode",
      inputs: { switch: true, on_true: ["inv", 0], on_false: ["dec", 0] },
    },
    save: { class_type: "SaveImage", inputs: { images: ["postSwitch", 0] }, _meta: { title: "output_image" } },
  };
  const g1PostSlots = { prompt: ["pos", "text"], images: [["ref", "image"]], output: "save" };
  validate(
    { id: "g1-post", name: "G1-PostDecode", graph: g1PostDecodeGraph, slots: g1PostSlots, confirmed: true },
    [],
  );
  const g1PostBound = applyRuntimeBindings(g1PostDecodeGraph, g1PostSlots, {
    prompt: "keep invert effect",
    refImages: ["uploaded_1.png"],
  });
  assert.equal(g1PostBound.ref.inputs.image, "uploaded_1.png");
  assert.equal(
    g1PostBound.postSwitch.inputs.switch,
    true,
    "G1 post-VAEDecode ImageInvert ComfySwitchNode MUST stay true when 1 ref image is passed",
  );

  // G1: ③ 同图对比用例（同时存在「空潜图 vs 参考图编码潜空间」潜空间开关 + 解码后 ImageInvert 开关）
  const g1DualAndPostGraph = {
    ...structuredClone(g1PostDecodeGraph),
    emptyLatent: { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
    latentSwitch: {
      class_type: "ComfySwitchNode",
      inputs: { switch: true, on_true: ["emptyLatent", 0], on_false: ["enc", 0] },
    },
    ks: {
      class_type: "KSampler",
      inputs: { model: ["unet", 0], positive: ["pos", 0], latent_image: ["latentSwitch", 0], steps: 20, seed: 1 },
    },
  };
  validate(
    { id: "g1-dual", name: "G1-DualAndPost", graph: g1DualAndPostGraph, slots: g1PostSlots, confirmed: true },
    [],
  );
  const dualWithRef = applyRuntimeBindings(g1DualAndPostGraph, g1PostSlots, {
    prompt: "with ref",
    refImages: ["uploaded_1.png"],
  });
  assert.equal(dualWithRef.latentSwitch.inputs.switch, false, "dual latent switch must select ref VAEEncode branch");
  assert.equal(dualWithRef.postSwitch.inputs.switch, true, "post-decode switch must remain true");

  const dualNoRef = applyRuntimeBindings(g1DualAndPostGraph, g1PostSlots, {
    prompt: "no ref",
    refImages: [],
  });
  assert.equal(dualNoRef.latentSwitch.inputs.switch, true, "dual latent switch must select EmptyLatentImage when 0 refs");
  assert.equal(dualNoRef.postSwitch.inputs.switch, true, "post-decode switch must remain true when 0 refs");

  const dualCustomSize = applyRuntimeBindings(g1DualAndPostGraph, g1PostSlots, {
    prompt: "custom size",
    refImages: ["uploaded_1.png"],
    width: 1280,
    height: 768,
  });
  assert.equal(dualCustomSize.latentSwitch.inputs.switch, true, "dual latent switch must select EmptyLatentImage on custom size");
  assert.equal(dualCustomSize.postSwitch.inputs.switch, true, "post-decode switch must remain true on custom size");

  // G1: ④ 串联开关反例（开关 A 选空潜图/参考图编码，下游开关 B 选 LatentFlip(A)/A，初始均 true 且未显式绑定）
  const g1ChainedSwitchGraph = {
    unet: { class_type: "UNETLoader", inputs: { unet_name: "model.safetensors" } },
    vae: { class_type: "VAELoader", inputs: { vae_name: "vae.safetensors" } },
    pos: { class_type: "CLIPTextEncode", inputs: { text: "orig" }, _meta: { title: "prompt" } },
    ref: { class_type: "LoadImage", inputs: { image: "placeholder.png" }, _meta: { title: "ref_image_01" } },
    enc: { class_type: "VAEEncode", inputs: { pixels: ["ref", 0], vae: ["vae", 0] } },
    emptyLatent: { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
    switchA: {
      class_type: "ComfySwitchNode",
      inputs: { switch: true, on_true: ["emptyLatent", 0], on_false: ["enc", 0] },
    },
    flip: { class_type: "LatentFlip", inputs: { samples: ["switchA", 0], flip_method: "x-axis" } },
    switchB: {
      class_type: "ComfySwitchNode",
      inputs: { switch: true, on_true: ["flip", 0], on_false: ["switchA", 0] },
    },
    ks: {
      class_type: "KSampler",
      inputs: { model: ["unet", 0], positive: ["pos", 0], latent_image: ["switchB", 0], steps: 20, seed: 1 },
    },
    dec: { class_type: "VAEDecode", inputs: { samples: ["ks", 0], vae: ["vae", 0] } },
    save: { class_type: "SaveImage", inputs: { images: ["dec", 0] }, _meta: { title: "output_image" } },
  };
  validate(
    { id: "g1-chained", name: "G1-ChainedSwitch", graph: g1ChainedSwitchGraph, slots: g1PostSlots, confirmed: true },
    [],
  );
  const chainedWithRef = applyRuntimeBindings(g1ChainedSwitchGraph, g1PostSlots, {
    prompt: "keep flip",
    refImages: ["uploaded_1.png"],
  });
  assert.equal(chainedWithRef.switchA.inputs.switch, false, "chained switch A must select ref VAEEncode");
  assert.equal(chainedWithRef.switchB.inputs.switch, true, "chained switch B (LatentFlip/A) must stay true");

  const chainedNoRef = applyRuntimeBindings(g1ChainedSwitchGraph, g1PostSlots, {
    prompt: "no ref",
    refImages: [],
  });
  assert.equal(chainedNoRef.switchA.inputs.switch, true, "chained switch A must select EmptyLatentImage when 0 refs");
  assert.equal(chainedNoRef.switchB.inputs.switch, true, "chained switch B must stay true when 0 refs");

  const chainedCustomSize = applyRuntimeBindings(g1ChainedSwitchGraph, g1PostSlots, {
    prompt: "custom size",
    refImages: ["uploaded_1.png"],
    width: 1280,
    height: 768,
  });
  assert.equal(chainedCustomSize.switchA.inputs.switch, true, "chained switch A must select EmptyLatentImage on custom size");
  assert.equal(chainedCustomSize.switchB.inputs.switch, true, "chained switch B must stay true on custom size");

  // G1: ⑤ 半混合来源反例（一侧接 EmptyLatentImage，另一侧接同时含空潜与参考图的上游开关 A，下游开关 C 必须保留原值 false）
  const g1SemiMixedGraph = {
    ...structuredClone(g1ChainedSwitchGraph),
    emptyLatent2: { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
    switchC: {
      class_type: "ComfySwitchNode",
      inputs: { switch: false, on_true: ["emptyLatent2", 0], on_false: ["switchA", 0] },
    },
    ks: {
      class_type: "KSampler",
      inputs: { model: ["unet", 0], positive: ["pos", 0], latent_image: ["switchC", 0], steps: 20, seed: 1 },
    },
  };
  validate(
    { id: "g1-semi-mixed", name: "G1-SemiMixed", graph: g1SemiMixedGraph, slots: g1PostSlots, confirmed: true },
    [],
  );
  const semiMixedNoRef = applyRuntimeBindings(g1SemiMixedGraph, g1PostSlots, {
    prompt: "semi mixed",
    refImages: [],
  });
  assert.equal(semiMixedNoRef.switchA.inputs.switch, true, "upstream pure dual-latent switch A still toggles");
  assert.equal(semiMixedNoRef.switchC.inputs.switch, false, "semi-mixed downstream switch C must preserve original false");
  console.log("PASS G1 unrelated, post-decode, chained & semi-mixed ComfySwitchNode preserved while pure dual-latent switch toggles");

  // G2: 显式指定 outputNodeId="13" 无图而节点 "4" 有图时，必须报错且绝不误取节点 "4" 的图片；旧记录无 outputNodeId 时才回退扫描
  globalThis.fetch = async (url) => {
    const pathname = new URL(url).pathname;
    if (pathname === "/history/g2-job") {
      return Response.json({
        "g2-job": {
          status: { completed: true, status_str: "success" },
          outputs: {
            "4": { images: [{ filename: "preview_4.png" }] },
          },
        },
      });
    }
    if (pathname === "/view") return new Response(new Blob(["preview"], { type: "image/png" }));
    throw Error("unexpected " + pathname);
  };
  await assert.rejects(
    () => recoverPromptResult(config, "", "g2-job", "13"),
    (err) => err instanceof Notice && /#13/.test(err.message) && /未取得图片/.test(err.message),
  );
  const legacyRecovered = await recoverPromptResult(config, "", "g2-job", "");
  assert.equal(legacyRecovered.status, "completed");
  assert.equal(legacyRecovered.filename, "preview_4.png");
  console.log("PASS G2 recoverPromptResult strictly honors explicit outputNodeId");
}

import test from "node:test";
import assert from "node:assert/strict";
import { appendSample, modelCounts, readMachine } from "../src/core/machine.mjs";
import { check, fetchRemoteModels } from "../src/core/comfy-client.mjs";
import { importHistoryImage } from "../src/core/canvas-import.mjs";

const config = { base: "https://machine.invalid" };
test("dashboard keeps only queue positions and valid memory measurements", async (t) => {
  const stats = {
    system: { os: "linux", ram_total: 100, ram_free: 60 },
    devices: [{ name: "GPU", vram_total: 80, vram_free: 40 }],
  };
  let queue = { queue_running: [[4, "id", { private: true }]], queue_pending: [[5, "id2"]] };
  t.mock.method(globalThis, "fetch", async (url) => Response.json(url.endsWith("/queue") ? queue : stats));
  const snapshot = await readMachine(config);
  assert.equal(snapshot.ram.percent, 40);
  assert.equal(snapshot.vram.percent, 50);
  assert.deepEqual(snapshot.queue, { running: 1, pending: 1, rows: [
    { running: true, number: 4, order: 1 }, { running: false, number: 5, order: 1 },
  ] });
  queue = {};
  delete stats.system.ram_free;
  delete stats.devices[0].vram_free;
  const incomplete = await readMachine(config);
  assert.equal(incomplete.ram, null);
  assert.equal(incomplete.vram, null);
  assert.equal(incomplete.queue, null);
});

test("model counts distinguish empty, failed and fallback queries per category", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/checkpoints")) return Response.json([{ name: "a" }]);
    if (url.endsWith("/loras")) return Response.json([]);
    if (url.endsWith("/VAELoader")) return Response.json({ VAELoader: { input: { required: { vae_name: [["a", "b"]] } } } });
    if (url.endsWith("/controlnet")) return Response.json([{}]);
    return new Response("", { status: 404 });
  });
  assert.deepEqual(await modelCounts(config), [1, 0, 2, null, null]);
});

test("canvas import uses current project, center and files only, with no replacement target", async (t) => {
  const controller = new AbortController();
  const scope = { projectId: "current", signal: controller.signal };
  const file = new File(["image"], "mock.png", { type: "image/png" });
  const command = { id: "builtin:canvas-import-media" };
  const calls = [];
  let projectId = "current";
  const ctx = {
    extensions: { query: () => [{ id: command.id, value: { command } }] },
    capabilities: { get: () => ({ snapshot: () => ({ projectId, viewport: { x: 20, y: 30, k: 2 } }) }) },
    commands: { execute: async (...args) => calls.push(args) },
  };
  globalThis.window = { innerWidth: 1000, innerHeight: 800 };
  t.after(() => { delete globalThis.window; });
  await importHistoryImage(ctx, scope, file);
  assert.deepEqual(calls, [[command, { files: [file], position: { x: 240, y: 185 } }, { scope, signal: scope.signal }]]);
  projectId = "other";
  await assert.rejects(importHistoryImage(ctx, scope, file), /切换/);
  controller.abort();
  await assert.rejects(importHistoryImage(ctx, scope, file), { name: "AbortError" });
  assert.equal(calls.length, 1);
});

test("successful system stats never echo the credential into GPU or OS labels", async (t) => {
  const secret = ["mock", "echo", "token"].join("-");
  const stats = { system: { os: "Linux " + secret }, devices: [{ name: "cuda:0 GPU " + secret }] };
  t.mock.method(globalThis, "fetch", async (url) => Response.json(url.endsWith("/queue") ? {} : stats));
  const auth = { ...config, mode: "bearer" };
  const snapshot = await readMachine(auth, secret);
  const probe = await check(auth, secret);
  const labels = [snapshot.gpu, snapshot.os, probe.gpuName, probe.os];
  assert.deepEqual(labels.map((label) => label.includes(secret)), [false, false, false, false]);
  stats.system.os = "Linux";
  stats.devices[0].name = "cuda:0 GPU (test)";
  const clean = await readMachine(auth, secret);
  assert.equal(clean.gpu, stats.devices[0].name);
  assert.equal(clean.os, stats.system.os);
});

test("successful model responses never offer token-bearing filenames for display or persistence", async (t) => {
  const secret = ["mock", "api", "key"].join("-");
  const names = ["model (v1).safetensors", secret + ".safetensors"];
  const descriptor = { category: "vae", classType: "VAELoader", inputKey: "vae_name" };
  let fallback = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/vae")) return Response.json(fallback ? [] : names.map((name) => ({ name })));
    return Response.json({ VAELoader: { input: { required: { vae_name: [names] } } } });
  });
  for (fallback of [false, true]) {
    const models = await fetchRemoteModels({ ...config, mode: "key" }, secret, descriptor);
    assert.equal(models.length, 1);
    assert.equal(models[0].name, names[0]);
  }
});

test("the trend keeps the latest 120 real samples in order across repeated rollovers", () => {
  let samples = [];
  const input = Array.from({ length: 375 }, (_, i) => ({ at: i * 5000, used: i % 10 }));
  for (const sample of input) {
    samples = appendSample(samples, sample);
    assert.ok(samples.length <= 120);
  }
  assert.deepEqual(samples, input.slice(-120));
});

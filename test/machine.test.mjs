import test from "node:test";
import assert from "node:assert/strict";
import { modelCounts, readMachine } from "../src/core/machine.mjs";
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

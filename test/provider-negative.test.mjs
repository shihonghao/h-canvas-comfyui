import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Exercise the actual TS provider, storage and drawer without installing the host or rendering React.
const bundle = await build({
  stdin: {
    contents: `
      export { comfyChannelProvider as provider } from "./src/channel/provider";
      export * from "./src/store/workspace-store";
      export { applySlotOverride } from "./src/components/flow-graph/flow-node-drawer";
      export { computeDagLayout } from "./src/components/flow-graph/dag-layout";
    `,
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
  },
  write: false,
  bundle: true,
  format: "esm",
  plugins: [{
    name: "no-render",
    setup(builder) {
      builder.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "mock" }));
      builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: "module.exports = { createElement: () => null }",
      }));
    },
  }],
});
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const channel = { id: "ch", name: "Test", baseUrl: "https://fixture.invalid" };
const workflow = {
  channelId: channel.id, id: "legacy", name: "Legacy", confirmed: true,
  graph: {
    enc: { class_type: "TextEncodeQwenImage21", inputs: { prompt: "p", negative_prompt: "original" } },
    ks: { class_type: "KSampler", inputs: { positive: ["enc", 0], negative: ["enc", 1] } },
    save: { class_type: "SaveImage", inputs: { images: ["ks", 0] } },
  },
  slots: { prompt: ["enc", "prompt"], images: [], output: "save" },
};

test("drawer assigns and clears the negative field independently of prompt, DAG displays both", () => {
  const slots = api.applySlotOverride(workflow, "enc", "negative:negative_prompt");
  assert.deepEqual(slots.negative, ["enc", "negative_prompt"]);
  const node = api.computeDagLayout(workflow.graph, slots).nodes.find((item) => item.id === "enc");
  assert.match(node.slotBadge, /negative/);
  assert.deepEqual(api.applySlotOverride({ ...workflow, slots }, "enc", "negative:"), workflow.slots);
});

test("saved models advertise bindings and apply canvas > default > original through provider", async (t) => {
  const data = new Map();
  const storage = {
    async get(key) { return structuredClone(data.get(key)); },
    async set(key, value) { data.set(key, structuredClone(value)); },
  };
  await api.initWorkspaceStore(storage);
  t.after(api.disposeWorkspaceStore);
  await api.saveWorkflowRecord(workflow);
  const slots = { ...workflow.slots, negative: ["enc", "negative_prompt"] };
  await api.saveWorkflowRecord({ ...workflow, id: "bound", name: "Bound", slots, negativePrompt: "default" });
  await api.saveWorkflowRecord({ ...workflow, id: "blank", name: "Blank", slots, negativePrompt: "  " });
  api.disposeWorkspaceStore();
  await api.initWorkspaceStore(storage);
  const models = api.provider.listModels(channel);
  assert.deepEqual(Object.fromEntries(models.map((m) => [m.id, m.supportsNegativePrompt])),
    { bound: true, blank: true, legacy: false });

  const submitted = [];
  const originalWS = globalThis.WebSocket;
  globalThis.WebSocket = undefined;
  t.after(() => { globalThis.WebSocket = originalWS; });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    switch (new URL(url).pathname) {
      case "/system_stats": return Response.json({ system: { os: "linux" }, devices: [] });
      case "/prompt":
        submitted.push(JSON.parse(init.body).prompt.enc.inputs.negative_prompt);
        return Response.json({ prompt_id: "fixture" });
      case "/history/fixture":
        return Response.json({ fixture: { outputs: { save: { images: [{ filename: "image.png" }] } } } });
      case "/view": return new Response(new Blob(["png"], { type: "image/png" }));
      default: throw new Error("Unexpected endpoint");
    }
  });
  const input = { channel, prompt: "p", images: [], options: { count: 1 } };
  for (const params of [
    { modelId: "bound", negativePrompt: "canvas" },
    { modelId: "bound", negativePrompt: "  " },
    { modelId: "bound" },
    { modelId: "blank" },
    { modelId: "legacy", negativePrompt: "ignored" },
  ]) await api.provider.generateImages({ ...input, ...params });
  assert.deepEqual(submitted, ["canvas", "default", "default", "original", "original"]);
});

test("local history isolates identical prompt IDs by channel and address", async (t) => {
  const data = new Map();
  await api.initWorkspaceStore({
    async get(key) { return data.get(key); },
    async set(key, value) { data.set(key, value); },
  });
  t.after(api.disposeWorkspaceStore);
  const job = { promptId: "same", channelId: "a", baseUrl: "https://one.invalid", status: "submitted" };
  await api.recordAcceptedJob(job);
  await api.recordAcceptedJob({ ...job, channelId: "b" });
  await api.recordAcceptedJob({ ...job, baseUrl: "https://two.invalid" });
  await api.updateJobStatus("a", job.baseUrl, "same", "completed");
  assert.deepEqual(api.getJobsByChannel("a", job.baseUrl + "/"), [{ ...job, status: "completed" }]);
  assert.equal(api.getJobsByChannel("b", job.baseUrl)[0].status, "submitted");
  assert.equal(api.getJobsByChannel("a", "https://two.invalid")[0].status, "submitted");
  assert.deepEqual(api.getJobsByChannel("a", "https://other.invalid"), []);
});

for (const scenario of ["empty", "missing", "unreadable"]) {
  test("history ignores legacy jobs when jobs_v2 is " + scenario, async (t) => {
    const legacy = { promptId: "old", channelId: channel.id, baseUrl: channel.baseUrl };
    const reads = [];
    const writes = [];
    await api.initWorkspaceStore({
      async get(key) {
        reads.push(key);
        if (key === "jobs") return [legacy];
        if (key !== "jobs_v2") return;
        if (scenario === "unreadable") throw new Error("read failed");
        return scenario === "empty" ? [] : undefined;
      },
      async set(key, value) { writes.push([key, value]); },
    });
    t.after(api.disposeWorkspaceStore);
    const visible = api.getJobsByChannel(channel.id, channel.baseUrl);
    await api.updateJobStatus(channel.id, channel.baseUrl, "old", "completed");
    assert.deepEqual({ legacyRead: reads.includes("jobs"), visible, writes }, { legacyRead: false, visible: [], writes: [] });
    const fresh = { ...legacy, promptId: "new", status: "submitted" };
    if (scenario === "unreadable") {
      await assert.rejects(api.recordAcceptedJob(fresh), /read failed/);
      assert.deepEqual(writes, []);
    } else {
      await api.recordAcceptedJob(fresh);
      assert.deepEqual(writes, [["jobs_v2", [fresh]]]);
    }
  });
}

test("status updates use current jobs_v2 and never restore a removed record from memory", async (t) => {
  const job = { channelId: channel.id, baseUrl: channel.baseUrl, promptId: "id", status: "submitted" };
  const data = new Map([["jobs_v2", [job]]]);
  await api.initWorkspaceStore({
    async get(key) { return structuredClone(data.get(key)); },
    async set(key, value) { data.set(key, value); },
  });
  t.after(api.disposeWorkspaceStore);
  await api.updateJobStatus(channel.id, channel.baseUrl, "id", "completed");
  assert.deepEqual(data.get("jobs_v2"), [{ ...job, status: "completed" }]);
  data.delete("jobs_v2");
  await api.updateJobStatus(channel.id, channel.baseUrl, "id", "failed");
  assert.equal(data.has("jobs_v2"), false);
  assert.deepEqual(api.getJobsByChannel(channel.id, channel.baseUrl), []);
});

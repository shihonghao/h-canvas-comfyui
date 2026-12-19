import assert from "node:assert/strict";
import test from "node:test";
import { applyRuntimeBindings, choices, inferDefaultSlots, validateWorkflow } from "../src/core/index.mjs";

const switchNode = (a, b) => ({
  class_type: "ComfySwitchNode",
  inputs: { switch: ["578", 0], on_false: [a, 0], on_true: [b, 0] },
});
const graph = {
  578: { class_type: "PrimitiveBoolean", inputs: { value: true } },
  580: { class_type: "PrimitiveStringMultiline", inputs: { value: "p" } },
  585: switchNode("584", "583"),
  588: switchNode("586", "587"),
  589: { class_type: "LoraLoaderModelOnly", inputs: { model: ["585", 0], strength_model: ["588", 0] } },
  592: { class_type: "CLIPTextEncode", inputs: { text: ["580", 0] } },
  593: { class_type: "CLIPTextEncode", inputs: { text: "a" } },
  594: { class_type: "CLIPTextEncode", inputs: { text: "b" }, _meta: { title: "负面" } },
  595: switchNode("593", "594"),
  601: { class_type: "KSampler", inputs: { positive: ["592", 0], negative: ["595", 0], model: ["589", 0] } },
  603: { class_type: "SaveImage", inputs: { images: ["601", 0] } },
};
const { slots } = inferDefaultSlots(graph);
const bound = { ...slots, negative: ["594", "text"] };

test("negative follows both switch branches, never the switch control, and leaves ambiguity unbound", () => {
  const opts = choices(graph);
  assert.deepEqual(opts.prompt.map((x) => x.nodeId), ["580"]);
  assert.deepEqual(opts.negative.map((x) => x.nodeId).sort(), ["593", "594"]);
  assert.deepEqual(slots.prompt, ["580", "value"]);
  assert.equal(slots.negative, undefined);
  const untitled = structuredClone(graph);
  delete untitled[594]._meta;
  untitled[578].inputs.value = false;
  assert.deepEqual(choices(untitled).negative.map((x) => x.nodeId).sort(), ["593", "594"]);
  const updated = applyRuntimeBindings(untitled, bound, { negativePrompt: "inactive" });
  assert.equal(updated[594].inputs.text, "inactive");
  assert.equal(updated[593].inputs.text, "a");
  assert.equal(updated[578].inputs.value, false);
  const cycle = { ...graph, 595: switchNode("593", "595"), 594: { class_type: "Other", inputs: {} } };
  assert.deepEqual(inferDefaultSlots(cycle).slots.negative, ["593", "text"]);
});

test("negative_prompt and 负面 are excluded from positive candidates, dual fields can coexist", () => {
  const dual = {
    enc: { class_type: "TextEncodeQwenImage21", inputs: { prompt: "p", negative_prompt: "n" } },
    ks: { class_type: "KSampler", inputs: { positive: ["enc", 0], negative: ["enc", 1] } },
    out: { class_type: "SaveImage", inputs: {} },
  };
  const inferred = inferDefaultSlots(dual).slots;
  assert.deepEqual(inferred.negative, ["enc", "negative_prompt"]);
  assert.deepEqual(inferred.prompt, ["enc", "prompt"]);
  validateWorkflow({ name: "dual", graph: dual, slots: inferred, confirmed: true });
  const titled = choices({ 594: graph[594] });
  assert.equal(titled.prompt.length, 0);
  assert.equal(titled.negative[0].nodeId, "594");
});

test("unbound, empty and legacy defaults preserve original graph and all switch links", () => {
  for (const [binding, negativePrompt] of [[slots, "new"], [bound, undefined], [bound, ""], [bound, "   "]]) {
    assert.deepEqual(applyRuntimeBindings(graph, binding, { negativePrompt }), graph);
  }
});

test("explicit negative changes only the selected string and never a link or boolean", () => {
  const expected = structuredClone(graph);
  expected[594].inputs.text = "new";
  assert.deepEqual(applyRuntimeBindings(graph, bound, { negativePrompt: "new" }), expected);
  assert.equal(graph[594].inputs.text, "b");
  for (const negative of [["595", "switch"], ["578", "value"], ["592", "text"]]) {
    assert.deepEqual(applyRuntimeBindings(graph, { ...slots, negative }, { negativePrompt: "new" }), graph);
  }
});

test("conflicting or stale bindings cannot be confirmed or overwrite the positive prompt", () => {
  const workflow = { name: "fixture", graph, slots: bound, confirmed: true };
  validateWorkflow(workflow);
  const bad = { ...slots, negative: slots.prompt };
  assert.throws(() => validateWorkflow({ ...workflow, slots: bad }), /同一字段/);
  assert.throws(() => applyRuntimeBindings(graph, bad, { prompt: "p", negativePrompt: "n" }), /同一字段/);
  assert.throws(() => validateWorkflow({ ...workflow, slots: { ...slots, negative: ["595", "switch"] } }), /负向/);
});

test("ConditioningZeroOut leaves the shared positive prompt valid without creating a negative slot", () => {
  const shared = {
    enc: { class_type: "CLIPTextEncode", inputs: { text: "p" } },
    zero: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["enc", 0] } },
    sampler: { class_type: "KSampler", inputs: { positive: ["enc", 0], negative: ["zero", 0] } },
    save: { class_type: "SaveImage", inputs: { images: ["sampler", 0] } },
  };
  const original = { prompt: ["enc", "text"], output: "save", images: [] };
  validateWorkflow({ name: "prior", graph: shared, slots: original, confirmed: true });
  assert.deepEqual(inferDefaultSlots(shared).slots, original);
  assert.deepEqual(choices(shared).negative, []);

  const mixed = {
    ...shared,
    neg: { class_type: "CLIPTextEncode", inputs: { text: "n" } },
    choose: switchNode("zero", "neg"),
    sampler: { class_type: "KSampler", inputs: { positive: ["enc", 0], negative: ["choose", 0] } },
  };
  assert.deepEqual(choices(mixed).prompt.map((x) => x.nodeId), ["enc"]);
  assert.deepEqual(inferDefaultSlots(mixed).slots.negative, ["neg", "text"]);
});

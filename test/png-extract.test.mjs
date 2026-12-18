import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { Notice, extractComfyMetadataFromBytes, importWorkflowSource } from "../src/core/index.mjs";

const SAMPLE_PROMPT = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "golden hour alpine lake" }, _meta: { title: "prompt" } },
  "2": { class_type: "KSampler", inputs: { positive: ["1", 0], steps: 20, seed: 42 } },
  "3": { class_type: "SaveImageAdvanced", inputs: { images: ["2", 0] }, _meta: { title: "output_image" } },
};

const SAMPLE_UI_WORKFLOW = {
  nodes: [{ id: 1, type: "CLIPTextEncode" }],
  links: [[1, 1, 0, 2, 0, "CONDITIONING"]],
};

const CREDENTIAL_PROMPT = {
  "1": { class_type: "CustomAuthNode", inputs: { api_key: "dummy-secret-val", text: "hi" } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } },
};

function makePngChunk(type, dataBytes) {
  const typeBytes = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBytes.length, 0);
  const crcBuf = Buffer.alloc(4); // parser skips CRC bytes
  return Buffer.concat([lenBuf, typeBytes, dataBytes, crcBuf]);
}

function buildPng(chunks) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = makePngChunk("IHDR", Buffer.alloc(13));
  const iend = makePngChunk("IEND", Buffer.alloc(0));
  return new Uint8Array(Buffer.concat([sig, ihdr, ...chunks, iend]));
}

function buildWebpWithExif(exifText) {
  const payload = Buffer.from(exifText, "utf8");
  const pad = payload.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write("EXIF", 0, 4, "ascii");
  chunkHeader.writeUInt32LE(payload.length, 4);
  const body = Buffer.concat([Buffer.from("WEBP", "ascii"), chunkHeader, payload, pad]);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write("RIFF", 0, 4, "ascii");
  riffHeader.writeUInt32LE(body.length, 4);
  return new Uint8Array(Buffer.concat([riffHeader, body]));
}

// 1. PNG tEXt prompt 提取
{
  const textPayload = Buffer.concat([
    Buffer.from("prompt", "utf8"),
    Buffer.from([0]),
    Buffer.from(JSON.stringify(SAMPLE_PROMPT), "utf8"),
  ]);
  const png = buildPng([makePngChunk("tEXt", textPayload)]);
  const extracted = await extractComfyMetadataFromBytes(png);
  assert.equal(extracted.format, "png");
  assert.deepEqual(extracted.metadata.prompt, SAMPLE_PROMPT);

  const imported = await importWorkflowSource({ name: "gen.png", bytes: png });
  assert.equal(imported.sourceKind, "png");
  assert.deepEqual(imported.graph, SAMPLE_PROMPT);
  console.log("PASS PNG tEXt prompt extraction");
}

// 2. PNG zTXt (zlib 压缩) prompt 提取
{
  const compressed = deflateSync(Buffer.from(JSON.stringify(SAMPLE_PROMPT), "utf8"));
  const ztxtPayload = Buffer.concat([Buffer.from("prompt", "utf8"), Buffer.from([0, 0]), compressed]);
  const png = buildPng([makePngChunk("zTXt", ztxtPayload)]);
  const imported = await importWorkflowSource({ name: "compressed.png", bytes: png });
  assert.equal(imported.sourceKind, "png");
  assert.deepEqual(imported.graph, SAMPLE_PROMPT);
  console.log("PASS PNG zTXt zlib prompt extraction");
}

// 3. WebP RIFF EXIF prompt 提取
{
  const webp = buildWebpWithExif("Exif\0\0prompt:" + JSON.stringify(SAMPLE_PROMPT));
  const imported = await importWorkflowSource({ name: "gen.webp", bytes: webp });
  assert.equal(imported.sourceKind, "webp");
  assert.deepEqual(imported.graph, SAMPLE_PROMPT);
  console.log("PASS WebP EXIF prompt extraction");
}

// 4. 仅含 UI workflow 的 PNG 必须给出清晰中文提示并拦截
{
  const textPayload = Buffer.concat([
    Buffer.from("workflow", "utf8"),
    Buffer.from([0]),
    Buffer.from(JSON.stringify(SAMPLE_UI_WORKFLOW), "utf8"),
  ]);
  const png = buildPng([makePngChunk("tEXt", textPayload)]);
  await assert.rejects(
    () => importWorkflowSource({ name: "ui-only.png", bytes: png }),
    (e) => e instanceof Notice && /Export \(API\)/.test(e.message),
  );
  console.log("PASS PNG with UI-only workflow rejected cleanly");
}

// 5. 直接导入 UI JSON 拦截
{
  await assert.rejects(
    () => importWorkflowSource({ name: "ui.json", text: JSON.stringify(SAMPLE_UI_WORKFLOW) }),
    (e) => e instanceof Notice && /Export \(API\)/.test(e.message),
  );
  console.log("PASS direct UI JSON rejected cleanly");
}

// 6. 含凭据字段的 JSON 与 PNG 拦截
{
  await assert.rejects(
    () => importWorkflowSource({ name: "cred.json", text: JSON.stringify(CREDENTIAL_PROMPT) }),
    (e) => e instanceof Notice && /凭据/.test(e.message),
  );
  const bearerValPrompt = {
    "1": { class_type: "HTTPNode", inputs: { custom_header: "Bearer dummy-token-value" } },
    "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } },
  };
  await assert.rejects(
    () => importWorkflowSource({ name: "bearer.json", text: JSON.stringify(bearerValPrompt) }),
    (e) => e instanceof Notice && /凭据/.test(e.message),
  );
  const textPayload = Buffer.concat([
    Buffer.from("prompt", "utf8"),
    Buffer.from([0]),
    Buffer.from(JSON.stringify(CREDENTIAL_PROMPT), "utf8"),
  ]);
  const png = buildPng([makePngChunk("tEXt", textPayload)]);
  await assert.rejects(
    () => importWorkflowSource({ name: "cred.png", bytes: png }),
    (e) => e instanceof Notice && /凭据/.test(e.message),
  );
  console.log("PASS credential-bearing JSON & PNG rejected cleanly");
}

// 7. 阶段 5A 回归 P3：samples/image-A.json 注入 _meta.token 与 inputs.headers["X-API-Key"]（JSON / PNG / WebP 全路径拦截）
{
  const fs = await import("node:fs");
  const baseImageA = JSON.parse(fs.readFileSync(new URL("../samples/image-A.json", import.meta.url), "utf8"));

  const withMetaToken = structuredClone(baseImageA);
  withMetaToken["10"]._meta = { ...(withMetaToken["10"]._meta || {}), token: "dummy-meta-token-val" };

  const withHeaderApiKey = structuredClone(baseImageA);
  withHeaderApiKey["10"].inputs.headers = { "X-API-Key": "dummy-header-apikey-val" };

  for (const [label, mutated] of [
    ["_meta.token", withMetaToken],
    ['inputs.headers["X-API-Key"]', withHeaderApiKey],
  ]) {
    await assert.rejects(
      () => importWorkflowSource({ name: `${label}.json`, text: JSON.stringify(mutated) }),
      (e) => e instanceof Notice && /凭据/.test(e.message),
      `JSON import must reject ${label}`,
    );
    const pngChunk = Buffer.concat([
      Buffer.from("prompt", "utf8"),
      Buffer.from([0]),
      Buffer.from(JSON.stringify(mutated), "utf8"),
    ]);
    await assert.rejects(
      () => importWorkflowSource({ name: `${label}.png`, bytes: buildPng([makePngChunk("tEXt", pngChunk)]) }),
      (e) => e instanceof Notice && /凭据/.test(e.message),
      `PNG import must reject ${label}`,
    );
    const webp = buildWebpWithExif("Exif\0\0prompt:" + JSON.stringify(mutated));
    await assert.rejects(
      () => importWorkflowSource({ name: `${label}.webp`, bytes: webp }),
      (e) => e instanceof Notice && /凭据/.test(e.message),
      `WebP import must reject ${label}`,
    );
  }
  console.log("PASS P3 recursive node credential guard (_meta.token & inputs.headers[X-API-Key]) across JSON/PNG/WebP");
}

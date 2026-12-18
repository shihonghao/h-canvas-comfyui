import { useState, useEffect } from "react";
import { address, parse, choices, check, validate, generate, Notice } from "./core.mjs";
const bridge = Symbol.for("h-canvas-comfyui.run.v1");
let credential,
  listing,
  queue = Promise.resolve();
const initial = { base: "", mode: "none", flows: [] };
const load = async (storage) => (await storage.get("config")) ?? initial;
function record(storage, job) {
  const write = queue.then(async () => storage.set("jobs", [job, ...((await storage.get("jobs")) || [])]));
  queue = write.catch(() => {});
  return write;
}
export function setup({ storage }) {
  const run = async (p) => {
    const config = await load(storage);
    const secret =
      credential?.base === config.base && credential.mode === config.mode ? credential.token : "";
    return generate(config, secret, p, (job) => record(storage, job));
  };
  globalThis[bridge] = run;
  return () => {
    if (globalThis[bridge] === run) delete globalThis[bridge];
    credential = null;
    if (listing) URL.revokeObjectURL(listing);
  };
}
const blank = () => ({
  id: crypto.randomUUID(),
  name: "",
  graph: {},
  prompt: "",
  image: "",
  output: "",
  confirmed: false,
});
export function Panel({ ctx: { storage } }) {
  const [cfg, set] = useState(initial),
    [draft, edit] = useState(blank),
    [token, key] = useState(""),
    [msg, say] = useState(""),
    [jobs, history] = useState([]),
    [url, link] = useState(""),
    [ready, start] = useState(false),
    [busy, wait] = useState(false);
  async function action(fn) {
    wait(true);
    say("");
    try {
      await fn();
    } catch (e) {
      say(e instanceof Notice ? e.message : "操作失败，请检查文件或插件存储空间");
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    action(async () => {
      set(await load(storage));
      history((await storage.get("jobs")) || []);
      start(true);
    });
  }, []);
  const change = (patch) => edit({ ...draft, ...patch, confirmed: false });
  const connection = (patch) => {
    set({ ...cfg, ...patch });
    key("");
    say("地址或鉴权已更改，请测试并保存");
  };
  const options = choices(draft.graph);
  const button = { padding: "5px 10px", border: "1px solid #8888", borderRadius: 7, cursor: "pointer" };
  const field = {
    ...button,
    background: "Canvas",
    color: "CanvasText",
    width: "100%",
    minWidth: 0,
    cursor: "auto",
  };
  const row = { display: "grid", gridTemplateColumns: "2fr 1fr 2fr auto", gap: 8 };
  return (
    <fieldset
      disabled={!ready || busy}
      style={{
        display: "grid",
        gap: 12,
        padding: 16,
        fontSize: 14,
        minWidth: 0,
        overflowY: "auto",
        maxHeight: "70vh",
      }}
    >
      <strong>1　连接 ComfyUI</strong>
      <div style={row}>
        <input
          style={field}
          aria-label="原生地址"
          placeholder="http://127.0.0.1:8188"
          value={cfg.base}
          onChange={(e) => connection({ base: e.target.value })}
        />
        <select
          style={field}
          aria-label="鉴权方式"
          value={cfg.mode}
          onChange={(e) => connection({ mode: e.target.value })}
        >
          <option value="none">免鉴权</option>
          <option value="bearer">Bearer</option>
          <option value="key">X-API-Key</option>
        </select>
        <input
          style={field}
          type="password"
          autoComplete="off"
          aria-label="临时令牌"
          disabled={cfg.mode === "none"}
          value={token}
          onChange={(e) => key(e.target.value)}
          placeholder="仅当前页有效，刷新后重填"
        />
        <button
          style={button}
          onClick={() =>
            action(async () => {
              const base = address(cfg.base),
                next = { ...cfg, base };
              await check(next, token);
              await storage.set("config", next);
              credential = { base, mode: cfg.mode, token };
              key("");
              set(next);
              say("连接成功，地址已保存");
            })
          }
        >
          测试并保存
        </button>
      </div>
      <div
        role="status"
        style={{ fontWeight: 600, color: "inherit", borderLeft: "3px solid #499b88", paddingLeft: 10 }}
      >
        {busy ? "处理中…" : msg || "令牌仅留内存。修改地址前请确认目标可信。"}
      </div>
      <strong>2　工作流 → 同名模型</strong>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {cfg.flows.map((w) => (
          <button
            style={button}
            key={w.id}
            onClick={() => {
              edit(w);
              say("已保存 · " + w.id);
            }}
          >
            {w.name}
          </button>
        ))}
        <button
          style={button}
          onClick={() => {
            edit(blank());
            say("请选择 API JSON");
          }}
        >
          ＋ 新建工作流
        </button>
      </div>
      <div style={{ ...row, gridTemplateColumns: "1fr 1fr" }}>
        <input
          style={field}
          aria-label="工作流名称"
          placeholder="模型名，例如 image-A"
          value={draft.name}
          onChange={(e) => change({ name: e.target.value })}
        />
        <input
          style={field}
          aria-label="导入 API JSON"
          type="file"
          accept=".json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file)
              action(async () => {
                const graph = parse(await file.text());
                edit({ ...blank(), graph, name: file.name.replace(/\.json$/i, "") });
                say("已读入 " + Object.keys(graph).length + " 个节点，请逐项选择。分数仅供参考");
              });
          }}
        />
      </div>
      {Object.entries({ prompt: "正向提示词", image: "参考图", output: "输出节点" }).map(([slot, title]) => (
        <label key={slot} style={{ ...row, gridTemplateColumns: "100px 1fr", alignItems: "center" }}>
          {title} *
          <select
            aria-label={title}
            style={field}
            value={draft[slot]}
            onChange={(e) => change({ [slot]: e.target.value })}
          >
            <option value="">请选择节点与字段</option>
            {options[slot].map((x) => (
              <option key={x.id} value={x.id}>
                {x.score}%　{x.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <label>
          <input
            type="checkbox"
            checked={draft.confirmed}
            onChange={(e) => edit({ ...draft, confirmed: e.target.checked })}
          />{" 我已核对三个槽位"}
        </label>
        <button
          style={button}
          onClick={() =>
            action(async () => {
              const saved = await load(storage);
              validate(draft, saved.flows);
              const flows = [...saved.flows.filter((w) => w.id !== draft.id), draft];
              await storage.set("config", { ...saved, flows });
              set({ ...cfg, flows });
              link("");
              say("已保存 " + draft.name + " · " + draft.id);
            })
          }
        >
          保存工作流
        </button>
        <button
          style={button}
          onClick={() => {
            if (!cfg.flows.length) return say("请先导入工作流");
            if (listing) URL.revokeObjectURL(listing);
            listing = URL.createObjectURL(
              new Blob([JSON.stringify({ data: cfg.flows.map((w) => ({ id: w.name })) })], {
                type: "application/json",
              }),
            );
            link(listing + "#");
            say("临时清单仅当前页面有效，复制完整地址含 #");
          }}
        >
          生成本地模型清单
        </button>
      </div>
      {url && (
        <input aria-label="清单地址" style={field} readOnly onFocus={(e) => e.target.select()} value={url} />
      )}
      <p>
        3　新增 ComfyUI 渠道，填清单地址和占位值 local-only，拉取后换回原生地址。逐个选择生图和「ComfyUI
        原生生图」。请用新空图片节点引用一张原图，张数选 1。原地生成会覆盖显示。
      </p>
      <details>
        <summary>已受理的任务（重新打开刷新） · {jobs.length}</summary>
        {jobs.map((j) => (
          <p key={j.id + j.time}>
            {j.time}　{j.model}　{j.id}　{j.base}
          </p>
        ))}
      </details>
    </fieldset>
  );
}

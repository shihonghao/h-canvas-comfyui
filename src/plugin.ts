import { Panel, setup } from "./panel";

export default {
  setup,
  contributions: [
    {
      point: { id: "builtin:settings" },
      id: "comfy-bridge:config",
      value: { id: "comfy-bridge:config", title: "工作流与任务", Content: Panel },
    },
    {
      point: { id: "builtin:call-scripts" },
      id: "comfy-bridge:image",
      value: {
        name: "ComfyUI 原生生图",
        description: "选单张，在新空图片节点引用原图。模型名须与已确认工作流一致。",
        capability: "image",
        source:
          'async function main({model,baseUrl,prompt,systemPrompt,images,signal,utils}){return globalThis[Symbol.for("comfy-bridge.run.v1")]({model,baseUrl,prompt,systemPrompt,images,signal,utils})}',
      },
    },
  ],
};

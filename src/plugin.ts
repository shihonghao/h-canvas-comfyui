import { Panel, setup } from "./panel";

export default {
  setup,
  contributions: [
    {
      point: { id: "builtin:settings" },
      id: "h-canvas-comfyui:config",
      value: { id: "h-canvas-comfyui:config", title: "工作流与任务", Content: Panel },
    },
    {
      point: { id: "builtin:call-scripts" },
      id: "h-canvas-comfyui:image",
      value: {
        name: "ComfyUI 原生生图",
        description: "选单张，在新空图片节点引用原图。模型名须与已确认工作流一致。",
        capability: "image",
        source:
          'async function main({model,baseUrl,prompt,systemPrompt,images,signal,utils}){return globalThis[Symbol.for("h-canvas-comfyui.run.v1")]({model,baseUrl,prompt,systemPrompt,images,signal,utils})}',
      },
    },
  ],
};

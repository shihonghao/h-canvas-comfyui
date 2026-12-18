import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { settings, callScripts } from "@infinite-canvas/plugin-sdk/builtin";
import { Panel, setup } from "./panel";
export default definePlugin({
  setup,
  contributions: [
    contribute(settings, {
      id: "comfy-bridge:config",
      value: { id: "comfy-bridge:config", title: "工作流与任务", Content: Panel },
    }),
    contribute(callScripts, {
      id: "comfy-bridge:image",
      value: {
        name: "ComfyUI 原生生图",
        description: "选单张，在新空图片节点引用原图。模型名须与已确认工作流一致。",
        capability: "image",
        source:
          'async function main({model,baseUrl,prompt,systemPrompt,images,signal,utils}){return globalThis[Symbol.for("comfy-bridge.run.v1")]({model,baseUrl,prompt,systemPrompt,images,signal,utils})}',
      },
    }),
  ],
});

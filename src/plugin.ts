import { createElement } from "react";
import { comfyChannelProvider, COMFY_PROVIDER_ID } from "./channel/provider";
import { WorkflowIcon } from "./components/icons";
import { ComfyMonitorAction } from "./components/monitor-action";
import { WORKFLOWS_PAGE_ID } from "./components/navigation";
import { Dashboard } from "./pages/dashboard";
import { setup } from "./setup";
import styles from "./styles.css?inline";
import type { CanvasScope, PluginContext } from "./types";

const MONITOR_ACTION_ID = "h-canvas-comfyui:monitor";

type ApplicationActionTarget = {
  canvasScope?: CanvasScope;
  variant?: "default" | "canvas";
  region?: "status" | "canvas-leading";
};

export default {
  setup,
  css: styles,
  contributions: [
    {
      point: { id: "builtin:channel-providers" },
      id: COMFY_PROVIDER_ID,
      value: comfyChannelProvider,
    },
    {
      point: { id: "builtin:pages" },
      id: WORKFLOWS_PAGE_ID,
      value: {
        id: WORKFLOWS_PAGE_ID,
        title: "ComfyUI",
        icon: createElement(WorkflowIcon, { size: 16 }),
        navigation: true,
        Content: Dashboard,
      },
    },
    {
      point: { id: "builtin:application-actions" },
      id: MONITOR_ACTION_ID,
      value: {
        transform({
          ctx,
          target,
          items,
        }: {
          ctx: PluginContext;
          target: ApplicationActionTarget;
          items: readonly any[];
        }) {
          if (target?.variant !== "canvas" || target?.region !== "status") {
            return items;
          }
          const monitorItem = {
            id: MONITOR_ACTION_ID,
            title: "ComfyUI 显存与队列监控",
            type: "content" as const,
            content: createElement(ComfyMonitorAction, { ctx, canvasScope: target.canvasScope }),
          };
          return [monitorItem, ...items.filter((item) => item?.id !== MONITOR_ACTION_ID)];
        },
      },
    },
  ],
};

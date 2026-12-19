import { createElement } from "react";
import { address, generateWithWorkflow, Notice, validateToken, validateWorkflow } from "../core/index.mjs";
import { getChannelToken, subscribeVault } from "../store/credential-vault";
import {
  findWorkflow,
  getProviderModelsForChannel,
  getWorkflowsByChannel,
  recordAcceptedJob,
  subscribeWorkspace,
  syncChannelMeta,
  syncLiveChannels,
  updateJobStatus,
} from "../store/workspace-store";
import { readAuthMode, type PluginChannelProvider } from "../types";
import { WorkflowIcon } from "../components/icons";
import { ComfyChannelEditor } from "./channel-editor";

export const COMFY_PROVIDER_ID = "h-canvas-comfyui:provider";

export const comfyChannelProvider: PluginChannelProvider = {
  title: "ComfyUI",
  description: "接入本地或远程原生 ComfyUI 工作流",
  icon: createElement(WorkflowIcon, { size: 16 }),
  authMode: "managed",

  createDefaultChannel() {
    return {
      name: "ComfyUI",
      baseUrl: "http://127.0.0.1:8188",
      providerConfig: { authMode: "none" },
    };
  },

  listModels(channel) {
    return getProviderModelsForChannel(channel);
  },

  subscribe(listener) {
    const unsubStore = subscribeWorkspace(listener);
    const unsubVault = subscribeVault(listener);
    return () => {
      unsubStore();
      unsubVault();
    };
  },

  onChannelsSync(channels) {
    syncLiveChannels(channels);
  },

  validateModel(channel, modelId) {
    syncChannelMeta(channel);
    const authMode = readAuthMode(channel.providerConfig);
    try {
      address(channel.baseUrl);
    } catch (err) {
      return err instanceof Notice ? err.message : "请先在渠道设置填写合法的 ComfyUI 服务地址";
    }

    if (authMode !== "none") {
      const secret = getChannelToken(channel.id, channel.baseUrl, authMode);
      try {
        validateToken(authMode, secret);
      } catch (err) {
        return err instanceof Notice ? err.message : "请在渠道设置输入当前会话的访问令牌";
      }
    }

    const wf = findWorkflow(channel.id, modelId);
    if (!wf) {
      return "未找到该 ComfyUI 工作流，请在工作流管理页重新导入或切换模型";
    }
    try {
      validateWorkflow(wf, getWorkflowsByChannel(channel.id));
    } catch (err) {
      return err instanceof Notice ? err.message : "该工作流尚未核对槽位，请先在工作流管理页确认";
    }

    return null;
  },

  Editor: ComfyChannelEditor,

  async generateImages(input) {
    const { channel, modelId, prompt, negativePrompt, systemPrompt, images, options, signal, onProgress } = input;
    syncChannelMeta(channel);

    const authMode = readAuthMode(channel.providerConfig);
    const secret = getChannelToken(channel.id, channel.baseUrl, authMode);
    const wf = findWorkflow(channel.id, modelId);
    if (!wf) {
      throw new Notice("未找到该 ComfyUI 工作流，请先在工作流管理页确认");
    }

    return generateWithWorkflow(
      {
        base: channel.baseUrl,
        mode: authMode,
        channelId: channel.id,
      },
      secret,
      wf,
      {
        prompt,
        negativePrompt,
        systemPrompt,
        images,
        options,
        signal,
        onProgress,
      },
      {
        allWorkflows: getWorkflowsByChannel(channel.id),
        probeHostOs: true,
        recordJob: (job) =>
          recordAcceptedJob({
            promptId: job.promptId,
            channelId: channel.id,
            workflowId: wf.id,
            workflowName: wf.name,
            outputNodeId: wf.slots.output,
            baseUrl: job.baseUrl,
            status: "submitted",
            createdAt: job.createdAt,
          }),
        onJobStatus: (promptId, status) => {
          void updateJobStatus(channel.id, address(channel.baseUrl), promptId, status);
        },
      },
    );
  },
};

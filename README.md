# infinite-canvas-comfyui-bridge

面向 [Infinite Canvas](https://github.com/shihonghao/infinite-canvas) 的独立 ComfyUI 渠道桥接插件（`canvas-plugin-comfy-bridge`）。无需修改宿主代码，即可在纯 Web 端 Infinite Canvas 中导入 ComfyUI API JSON 工作流、绑定提示词/参考图/输出节点槽位，并以标准模型渠道的方式发起单张图生图调用。

## Infinite Canvas 集合

本仓库属于 `infinite-canvas-suite` 三仓集合：

| 仓库 | 角色 | 说明 |
| --- | --- | --- |
| [shihonghao/infinite-canvas](https://github.com/shihonghao/infinite-canvas) | 画布本体 | 开源 AI 创作无限画布工作台（Web / CLI / Desktop） |
| [shihonghao/infinite-canvas-comfyui-bridge](https://github.com/shihonghao/infinite-canvas-comfyui-bridge) | ComfyUI 渠道独立插件（本仓库） | 零宿主改动接入原生 ComfyUI API 工作流 |
| [shihonghao/infinite-canvas-muse-bridge](https://github.com/shihonghao/infinite-canvas-muse-bridge) | 远端白名单代理与 Flow 伴侣 | 面向远程 Agent 的白名单安全代理与 Google Flow 手动伴侣插件 |

## 核心功能

- **零宿主改动**：通过 Infinite Canvas 插件 API v3 注册设置面板（`settings`）与生图调用脚本（`callScripts`）。
- **原生 ComfyUI 接入**：支持免鉴权、`Bearer`、`X-API-Key` 三种连接模式，启动前通过 `/system_stats` 连通性校验。
- **工作流槽位识别与复核**：导入 ComfyUI **API JSON**（非编辑器 JSON），自动启发式排序正向提示词、参考图（`LoadImage`）与输出节点（`SaveImage` / `SaveImageAdvanced` / `PreviewImage*`），支持双输出编码节点（如 `TextEncodeQwenImage21`）的正负向隔离，须人工逐项核对确认后保存。
- **本地模型清单桥接**：在插件内生成临时 `blob:` 清单供宿主 `/v1/models` 拉取模型名，拉取后切回原生服务地址，不要求 ComfyUI 服务端实现 OpenAI 模型列表接口。
- **任务受理记录与清晰报错**：收到 `prompt_id` 即串行写入插件存储（可在插件设置「已受理的任务」查看）；对缺失节点、缺失模型、鉴权失败、超时与断流提供明确中文提示，不泄露凭据。

## 目录结构

```text
.
├── src/
│   ├── plugin.ts       # 插件入口：注册设置面板与「ComfyUI 原生生图」调用脚本
│   ├── panel.tsx       # 设置面板：连接测试、工作流导入与槽位映射、本地清单、任务记录
│   └── core.mjs        # 核心纯逻辑：地址校验、图解析、启发式槽位评分、上传/提交/轮询/取图
├── test/
│   └── core.mjs        # 脱离浏览器的单元测试（含脱敏合成 Qwen 2.1 工作流夹具）
├── samples/            # 脱敏合成测试夹具（工作流 JSON 与合成渐变 PNG）
├── build.mjs           # 基于 @infinite-canvas/plugin-sdk/build 的构建脚本
├── package.json        # 插件包定义
└── plugin.json         # 插件元信息
```

## 构建与打包

构建依赖 Infinite Canvas 仓库内的 `@infinite-canvas/plugin-sdk`（与宿主工作台保持一致的 SDK 构建工具）。

1. 先在本地克隆并安装 [shihonghao/infinite-canvas](https://github.com/shihonghao/infinite-canvas) 的依赖：

```bash
git clone https://github.com/shihonghao/infinite-canvas.git
cd infinite-canvas
pnpm install --frozen-lockfile
```

2. 在本仓库根目录链接宿主的 `node_modules`（包含 `@infinite-canvas/plugin-sdk`），然后构建并打包 `.tgz`：

```bash
ln -s /path/to/infinite-canvas/packages/workbench/node_modules node_modules
node build.mjs && npm pack
```

执行成功后会在当前目录生成可上传安装的插件包 `canvas-plugin-comfy-bridge-1.0.0.tgz`（以及构建产物 `dist/client.js` 和 `dist/client.js.files.json`）。

## 单元测试

无需浏览器或真实 ComfyUI 服务，任意环境（Node.js 22+）直接运行：

```bash
node test/core.mjs
```

测试覆盖地址校验、API JSON 与凭据字段拦截、槽位校验、脱敏合成 Qwen 2.1 25 节点工作流解析与双输出正负向评分、缺失节点/缺失模型错误提取、600 秒轮询边界与鉴权令牌字符校验。

## 在 Infinite Canvas 中安装与使用

### 1. 安装插件

打开 Infinite Canvas（纯 Web 版），进入 **设置 → 插件 → 插件安装 → 上传插件包**，选择构建生成的 `canvas-plugin-comfy-bridge-1.0.0.tgz`。安装后进入 **我的插件 → ComfyUI 工作流 → 设置**。

### 2. 配置 ComfyUI 连接

- 输入可信的 ComfyUI 原生根地址（如 `http://127.0.0.1:8188`，不带 `/v1`、用户名、密码、查询参数 `?` 或片段 `#`）。
- 选择鉴权方式：`免鉴权`、`Bearer` 或 `X-API-Key`（后两者仅填写令牌值）。
- 点击 **测试并保存**。
- 服务需允许浏览器直连及当前精确来源（Origin）的 CORS，跨站预检须放行所选鉴权头；跨机器传输凭据时应使用 HTTPS，避免开启全局通配或将令牌放入 URL。

### 3. 导入工作流并确认槽位

- 仅导入自己信任、已脱敏的 ComfyUI **API JSON**（在 ComfyUI 中通过 *Export (API)* 导出；普通编辑器工作流 JSON 不适用）。
- 填写唯一模型名（如 `image-A`），依次选择 **正向提示词**、**参考图**（单张 `LoadImage`）与 **输出节点**（最终 `SaveImage` / `SaveImageAdvanced`）。
- 候选分数仅用于排序，务必按节点号和字段人工复核，不要误选负提示词、干扰图或预览节点。
- 勾选「我已核对三个槽位」并点击 **保存工作流**。
- 修改已有工作流映射时，先点击工作流名称加载，再调整槽位、勾选确认并保存；下一次调用自动生效。

### 4. 在宿主中绑定模型渠道

1. 在插件设置中点击 **生成本地模型清单**，复制完整的 `blob:` 地址（包含末尾 `#`），此时不要刷新页面。
2. 前往 **设置 → 渠道 → ＋** 新增渠道：
   - 名称填写 `ComfyUI`
   - 服务地址暂时粘贴上面的 `blob:` 清单地址
   - 密钥填写非敏感占位值 `local-only`（**切勿填入真实服务令牌**，宿主配置导出会包含渠道密钥）
   - 列表格式选 `/v1/models`，点击拉取模型列表
3. 拉取成功后，**立即将渠道服务地址改回第 2 步的 ComfyUI 原生根地址**。
4. 为每个拉取到的模型选择能力 **生图**，并将调用方式改为 **ComfyUI 原生生图**。

### 5. 画布操作

- 每轮生成建议 **新建一个空图片节点**，点击「从画布选择参考节点」仅选 **1 张** 参考图，选择 ComfyUI 分组下的同名模型，填写非空提示词，张数选 **1 张** 再提交。
- 在已有图片节点上原地生成会替换该节点显示；多张设置会被宿主拆成多次调用。
- 工作流内的尺寸、种子、连线及其他参数保持原值，仅替换确认的提示词与参考图字段，并取确认输出节点的第 1 张结果图。

### 6. 停用与卸载

- 停用或卸载前请等待在途任务完成。
- 在 **我的插件** 中切换开关即可停用（保留已保存的工作流与任务记录，重新启用可恢复）；点击卸载可移除插件。
- 宿主可能保留此前创建的渠道与模型脚本引用，不再使用时可手动切回其他模型或删除自行添加的 ComfyUI 渠道。

## 已知限制与注意事项

- **仅限纯 Web 浏览器环境**：调用脚本通过同页 JS 环境的 `Symbol.for("comfy-bridge.run.v1")` 与插件共享运行时与内存令牌，不支持将脚本转交跨进程服务端（如 CLI / Desktop 后端模型服务）执行。
- **单服务配置与内存令牌**：同一浏览器来源仅保存一个 ComfyUI 服务地址与鉴权模式；令牌仅驻留当前页面内存，刷新页面、停用或卸载后需重新输入。插件与同页代码共享运行环境，请勿混装不可信插件。
- **HTTP/1.1 复用连接断流重放风险**：复用 HTTP/1.1 连接向 `/prompt` 提交时，如果服务端收单后未返回任何响应字节即断开连接，Chromium 可能透明重放该请求导致重复入队。若遇到「提交状态未知」或超时，请先核对服务端队列与历史记录，**切勿直接重试**。
- **在途切离节点回填限制**：生成在途期间请勿切离当前节点。在原版画布中切离在途生成节点后，刷新前不会自动回填结果（界面停留在「生成中」，刷新后变为中断）；如已切离，可在插件设置「已受理的任务」查看 `prompt_id` 并到服务端核对。
- **超时与任务语义**：连接测试 10 秒，上传与取图各 60 秒，提交等待 30 秒，历史轮询间隔约 2 秒、总超时默认 600 秒（含排队）。本地超时仅停止轮询，远端任务可能继续执行；插件不提供自动续跑、取消远端任务、清空队列或自动重发逻辑。
- **数据导出边界**：已导入的工作流与任务记录保存在插件私有存储，不随普通画布导出，请自行保留原始 API JSON 文件。`samples/` 中的 JSON 与 PNG 均为脱敏合成测试夹具，不可直接在真实 ComfyUI 推理环境执行。

## 开源协议

[MIT License](LICENSE)

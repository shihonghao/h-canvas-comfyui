# h-canvas-comfyui

面向 H-Canvas 的独立 ComfyUI 原生渠道插件（`h-canvas-comfyui` v2.0.0）。基于宿主通用扩展点 `builtin:channel-providers`、`builtin:pages` 与 `builtin:application-actions`，提供 1:1 完整原生 ComfyUI 创作工作台体验，零依赖私有 SDK 包、零 `antd`、彻底告别 `blob:` 模型清单与占位密钥绕路。

## 核心能力

1. **原生渠道提供方（`builtin:channel-providers` · `h-canvas-comfyui:provider`）**
   - 直接在「设置 → 渠道 → ＋」新增一个或多个 ComfyUI 实例（如本机 4090、工作室主机）。
   - 支持 **免鉴权 / Bearer / X-API-Key** 三种模式；访问令牌仅驻留当前页面内存（`credential-vault.ts`），刷新页面或停用插件即刻清零，绝不写入 `providerConfig` 或磁盘。
   - 一键 **测试连接**（`GET /system_stats`，10s 超时）展示 OS / GPU 信息；HTTPS 混合内容自动提示并提供仅放行当前精确 Origin 的 CORS 启动命令。
   - 渠道内直接查看按 **文生图 / 图生图** 分组的已绑定工作流矩阵、设为默认，一键关闭设置弹窗并直达独立工作流管理页。
   - **已受理任务抽屉**：展示持久化 `prompt_id`，支持一键只读查回（仅查 `/history/{id}` 与 `/view`，绝不重发 `/prompt`）。

2. **独立工作流管理与可视化节点流图页（`builtin:pages` · `h-canvas-comfyui:workflows`）**
   - 支持 `?channelId=&id=&category=` 深链定位、多机实例切换、分类筛选与关键词搜索。
   - **API JSON 与 PNG/WebP 原图导入**：支持拖拽或粘贴 ComfyUI `Export (API)` JSON，以及直接拖入 ComfyUI 生成的 PNG（`tEXt`/`zTXt`/`iTXt`）或 WebP（`EXIF`/`XMP`）原图提取内嵌 `prompt`；自动拦截编辑器 UI JSON（`nodes`/`links`）与含凭据字段 JSON。
   - **启发式槽位识别与人工复核**：100% 保留 Qwen 2.1 双输出正负向隔离与 `SaveImageAdvanced` / `PreviewImage*` 识别；支持 0 张参考图（文生图）与 1~N 张参考图（图生图）动态增删、尺寸/种子策略开关，须人工勾选确认并保存后才同步至画布 `ModelPicker`。
   - **常用参数可视化编辑**：支持采样步数（`step` / 主采样器 `steps`）数字微调，以及 Checkpoint / UNet / CLIP / VAE / LoRA 远端模型权重下拉选择（优先 `/api/experiment/models/{cat}`，自动回退标准 ComfyUI `/object_info/{class_type}`）。
   - **交互式 DAG 节点流图 / JSON 双视图**：支持缩放、居中、全屏、拖拽节点、分色槽位边框；点击任意节点滑出右侧 `FlowNodeDrawer`，查看上下游连线跳转、切换模型权重，并直接在流图上指派槽位与表单实时联动。

3. **画布顶栏显存与队列监控（`builtin:application-actions` · `h-canvas-comfyui:monitor`）**
   - 极简扁平无底色状态微件，常驻展示在线状态圆点与 VRAM 占用 / 队列数，页面切后台自动暂停轮询。
   - 点击弹出面板查看 GPU 型号、显存进度条、运行/排队数、多机切换与一键 **卸载模型并释放显存**（`POST /free`）。

4. **运行时执行与安全红线**
   - 多参考图未连线分支自动动态剪枝（含 `ReferenceLatent` 旁路重定向与 `ComfySwitchNode` 联动）与 Windows/Linux 跨平台模型路径适配。
   - WebSocket `/ws?clientId=...` 实时节点与步数进度推送，异常自动静默降级为 2s `/history` 轮询；600s 总等待超时绝不自动重发。
   - 画布点击停止触发选择性远端取消：`POST /queue` 移除排队项，**仅确认该 `prompt_id` 正在执行时才调用 `POST /interrupt`**，绝不误杀同机其他用户的任务。
   - 全部 `fetch` 固定 `redirect: "error"`、`credentials: "omit"`、`cache: "no-store"`、`referrerPolicy: "no-referrer"`；令牌严格校验可打印 ASCII 并在错误展示前过滤回显。

## 构建与打包

仅需 Node.js 22+ 与公开依赖 `esbuild`：

```bash
npm install
npm run build
npm pack
```

构建后生成 `dist/client.js`、`dist/client.js.files.json` 及可上传安装的 `h-canvas-comfyui-2.0.0.tgz`。

## 自动化测试

```bash
npm test
```

覆盖核心回归测试（`test/core.test.mjs`：Qwen 2.1 双输出隔离、`SaveImageAdvanced`、Windows 反斜杠路径、5 类异常翻译、600s 超时防重发、多图剪枝、跨平台路径适配、选择性 `/interrupt`、WS 进度与降级、`/free`、`/object_info` 回退）以及 PNG/WebP 提取与安全拦截测试（`test/png-extract.test.mjs`）。

## 开源协议

[MIT License](LICENSE)

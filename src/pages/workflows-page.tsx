import { Dropdown } from "../components/dropdown";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  address,
  fetchRemoteModels,
  findModelParamNodes,
  inferDefaultSlots,
  Notice,
  syncSlotMetaTitles,
  validateWorkflow,
} from "../core/index.mjs";
import { getChannelToken } from "../store/credential-vault";
import {
  deleteWorkflowRecord,
  saveWorkflowRecord,
  setDefaultWorkflow,
  useWorkspaceState,
} from "../store/workspace-store";
import type { ComfyWorkflowRecord } from "../types";
import { FlowGraph } from "../components/flow-graph/flow-graph";
import {
  CopyIcon,
  DownloadIcon,
  FolderOpenIcon,
  ImageIcon,
  ImagesIcon,
  PlusIcon,
  RotateCcwIcon,
  SaveIcon,
  SearchIcon,
  StarIcon,
  TrashIcon,
  WorkflowIcon,
} from "../components/icons";
import { modelCacheKey, ModelParamCards, type RemoteModelCache } from "../components/model-param-cards";
import { buildWorkflowsUrl, readWorkflowsQuery } from "../components/navigation";
import { SlotBindingForm } from "../components/slot-binding-form";
import { WorkflowImportDialog } from "../components/workflow-import-dialog";

type CategoryFilter = "all" | "t2i" | "i2i";

export function ComfyWorkflowsPage({ embedded, onBack }: {
  embedded?: ReturnType<typeof readWorkflowsQuery>;
  onBack?: () => void;
}) {
  const ws = useWorkspaceState();
  const initialQuery = useMemo(() => embedded ?? readWorkflowsQuery(), [embedded]);

  const [channelId, setChannelId] = useState<string>(initialQuery.channelId);
  const [activeId, setActiveId] = useState<string>(initialQuery.id);
  const [category, setCategory] = useState<CategoryFilter>(initialQuery.category);
  const [searchQuery, setSearchQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ComfyWorkflowRecord>>({});
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [modelCache, setModelCache] = useState<RemoteModelCache>({});
  const [toastMsg, setToastMsg] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(""), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  // 监听浏览历史 query 变更（深链跳转）
  useEffect(() => {
    if (embedded) return;
    const onPop = () => {
      const q = readWorkflowsQuery();
      if (q.channelId) setChannelId(q.channelId);
      if (q.id) setActiveId(q.id);
      if (q.category) setCategory(q.category);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [embedded]);

  // 推断所有可用 ComfyUI 实例列表（来自镜像渠道 + 已有工作流的 channelId 兜底）
  const availableChannels = useMemo(() => {
    const map = new Map(ws.channels.map((c) => [c.id, c]));
    for (const wf of ws.workflows) {
      if (wf.channelId && !map.has(wf.channelId)) {
        map.set(wf.channelId, {
          id: wf.channelId,
          name: `ComfyUI (${wf.channelId.slice(0, 6)})`,
          baseUrl: "",
          authMode: "none",
        });
      }
    }
    return Array.from(map.values()).filter((c) => !embedded || c.id === embedded.channelId);
  }, [ws.channels, ws.workflows, embedded]);

  const currentChannel = useMemo(
    () => availableChannels.find((c) => c.id === channelId) || availableChannels[0] || null,
    [availableChannels, channelId],
  );

  useEffect(() => {
    if (currentChannel && currentChannel.id !== channelId) {
      setChannelId(currentChannel.id);
    }
  }, [currentChannel, channelId]);

  const channelWorkflows = useMemo(
    () => (currentChannel ? ws.workflows.filter((w) => w.channelId === currentChannel.id) : []),
    [ws.workflows, currentChannel],
  );

  const filteredWorkflows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return channelWorkflows.filter((w) => {
      if (category !== "all" && w.category !== category) return false;
      if (q && !w.name.toLowerCase().includes(q) && !(w.description || "").toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [channelWorkflows, category, searchQuery]);

  const currentSaved = useMemo(
    () => filteredWorkflows.find((w) => w.id === activeId) || filteredWorkflows[0] || null,
    [filteredWorkflows, activeId],
  );

  useEffect(() => {
    if (currentSaved && currentSaved.id !== activeId) {
      setActiveId(currentSaved.id);
      setSelectedNodeId(null);
    }
  }, [currentSaved, activeId]);

  // 同步当前状态到 URL query（replaceState，不污染后退栈）
  useEffect(() => {
    if (embedded || typeof window === "undefined" || !currentChannel) return;
    const nextUrl = buildWorkflowsUrl({
      channelId: currentChannel.id,
      id: currentSaved?.id || "",
      category,
    });
    if (window.location.pathname + window.location.search !== nextUrl) {
      try {
        window.history.replaceState(null, "", nextUrl);
      } catch {
        // ignore
      }
    }
  }, [embedded, currentChannel, currentSaved?.id, category]);

  const work: ComfyWorkflowRecord | null = currentSaved ? drafts[currentSaved.id] || currentSaved : null;
  const isDirty = Boolean(currentSaved && drafts[currentSaved.id]);

  // 更新草稿并可选取消核对状态
  const updateDraft = useCallback(
    (updater: (prev: ComfyWorkflowRecord) => ComfyWorkflowRecord) => {
      if (!currentSaved) return;
      setDrafts((prev) => {
        const base = prev[currentSaved.id] || structuredClone(currentSaved);
        return { ...prev, [currentSaved.id]: updater(base) };
      });
    },
    [currentSaved],
  );

  // 拉取远端模型权重（支持 /api/experiment/models/{cat} + /object_info 回退）
  const weightsController = useRef<AbortController | null>(null);
  const loadRemoteWeights = useCallback(
    async (targetWorkflow: ComfyWorkflowRecord | null, force = false) => {
      if (!targetWorkflow || !currentChannel?.baseUrl) return;
      try {
        address(currentChannel.baseUrl);
      } catch {
        return;
      }
      const nodes = findModelParamNodes(targetWorkflow.graph);
      if (!nodes.length) return;

      const uniqueTargets = new Map<string, { category: string; classType: string; inputKey: string }>();
      for (const n of nodes) {
        const k = modelCacheKey(n.category, n.classType, n.inputKey);
        if (!uniqueTargets.has(k)) {
          uniqueTargets.set(k, { category: n.category, classType: n.classType, inputKey: n.inputKey });
        }
      }

      const secret = getChannelToken(currentChannel.id, currentChannel.baseUrl, currentChannel.authMode);
      const pendingKeys: string[] = [];
      for (const key of uniqueTargets.keys()) {
        if (force || !weightsController.current || !modelCache[key] || modelCache[key].status === "idle") {
          pendingKeys.push(key);
        }
      }
      if (!pendingKeys.length) return;
      const controller = weightsController.current ??= new AbortController();
      const { signal } = controller;

      setModelCache((prev) => {
        const next = { ...prev };
        for (const k of pendingKeys) {
          next[k] = { status: "loading", items: prev[k]?.items || [] };
        }
        return next;
      });

      await Promise.all(
        pendingKeys.map(async (key) => {
          const target = uniqueTargets.get(key)!;
          try {
            const items = await fetchRemoteModels(
              { base: currentChannel.baseUrl, mode: currentChannel.authMode },
              secret,
              target,
              signal,
            );
            if (signal.aborted) return;
            setModelCache((prev) => ({ ...prev, [key]: { status: "ok", items } }));
          } catch (err) {
            if (signal.aborted) return;
            const msg = err instanceof Notice ? err.message : "拉取模型失败";
            setModelCache((prev) => ({ ...prev, [key]: { status: "error", items: [], error: msg } }));
          }
        }),
      );
    },
    [currentChannel, modelCache],
  );

  useEffect(() => {
    setModelCache({});
    return () => {
      weightsController.current?.abort();
      weightsController.current = null;
    };
  }, [currentChannel?.id, currentChannel?.baseUrl, currentChannel?.authMode]);

  useEffect(() => {
    void loadRemoteWeights(work, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work?.id, currentChannel?.id, currentChannel?.baseUrl, currentChannel?.authMode]);

  const handleImport = async (record: ComfyWorkflowRecord) => {
    setImportOpen(false);
    await saveWorkflowRecord(record);
    setCategory("all");
    setSearchQuery("");
    setActiveId(record.id);
    setSelectedNodeId(null);
    showToast(`已导入「${record.name}」，请核对槽位并保存生效`);
  };

  const handleSave = async () => {
    if (!work || !currentSaved) return;
    const trimmedName = work.name.trim();
    const candidate: ComfyWorkflowRecord = {
      ...work,
      name: trimmedName,
      category: work.slots.images.length > 0 ? "i2i" : "t2i",
      graph: syncSlotMetaTitles(work.graph, work.slots),
    };

    if (!trimmedName || trimmedName.includes("::")) {
      showToast("请输入合法的工作流名称，且不能包含 ::");
      return;
    }
    if (channelWorkflows.some((w) => w.id !== candidate.id && w.name === trimmedName)) {
      showToast("同一 ComfyUI 渠道内工作流名称重复，请改名");
      return;
    }

    if (candidate.confirmed) {
      try {
        validateWorkflow(candidate, channelWorkflows);
      } catch (err) {
        showToast(err instanceof Notice ? err.message : "槽位校验失败");
        return;
      }
    }

    await saveWorkflowRecord(candidate);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[currentSaved.id];
      return next;
    });
    showToast(
      candidate.confirmed
        ? "已保存变更，画布模型选择器已即时同步"
        : "已保存（待核对工作流暂不在画布显示）",
    );
  };

  const handleResetOriginal = () => {
    if (!work) return;
    const restoredGraph = structuredClone(work.originalGraph || work.graph);
    const { slots, category: nextCat } = inferDefaultSlots(restoredGraph);
    updateDraft((prev) => ({
      ...prev,
      graph: syncSlotMetaTitles(restoredGraph, slots),
      slots,
      negativePrompt: "",
      category: nextCat,
      confirmed: false,
    }));
    showToast("已还原为导入原稿，请重新核对槽位后保存");
  };

  const handleExportJson = () => {
    if (!work) return;
    const blob = new Blob([JSON.stringify(work.graph, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${work.name.replace(/[^\w\u4e00-\u9fa5.-]+/g, "_")}_api.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("已导出标准 API JSON");
  };

  const handleCopyJson = async () => {
    if (!work) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(work.graph, null, 2));
      showToast("已复制工作流 JSON 到剪贴板");
    } catch {
      showToast("复制失败，请检查剪贴板权限");
    }
  };

  const handleDelete = async () => {
    if (!currentSaved) return;
    const removedName = currentSaved.name;
    const removedId = currentSaved.id;
    setConfirmDeleteOpen(false);
    setSelectedNodeId(null);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[removedId];
      return next;
    });
    await deleteWorkflowRecord(removedId);
    showToast(`已删除工作流「${removedName}」`);
  };

  const handleUpdateNodeInput = (nodeId: string, inputKey: string, value: unknown) => {
    updateDraft((prev) => {
      const nextGraph = structuredClone(prev.graph);
      if (nextGraph[nodeId]?.inputs) {
        nextGraph[nodeId].inputs[inputKey] = value;
      }
      return { ...prev, graph: nextGraph };
    });
  };

  const handleChangeSlots = (nextSlots: ComfyWorkflowRecord["slots"]) => {
    updateDraft((prev) => ({
      ...prev,
      slots: nextSlots,
      category: nextSlots.images.length > 0 ? "i2i" : "t2i",
      graph: syncSlotMetaTitles(prev.graph, nextSlots),
      confirmed: false,
    }));
  };

  return (
    <div className="hcc-root hcc-page">
      {/* 顶栏 */}
      <header className="hcc-page-header">
        <div className="hcc-row" style={{ gap: 8 }}>
          <WorkflowIcon size={18} />
          <strong style={{ fontSize: 16 }}>ComfyUI 工作流</strong>
        </div>

        {onBack && <button type="button" className="hcc-btn hcc-btn-outline" onClick={onBack}>{embedded ? "返回工作流" : "返回驾驶舱"}</button>}
        {embedded ? <strong>{currentChannel?.name}</strong> : availableChannels.length > 0 ? (
          <Dropdown
            className="hcc-select hcc-select-fit"
            aria-label="切换 ComfyUI 实例"
            value={currentChannel?.id || ""}
            onChange={(value) => {
              setChannelId(value);
              setSelectedNodeId(null);
            }}
          >
            {availableChannels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Dropdown>
        ) : null}

        <div className="hcc-push" />

        <div className="hcc-seg hcc-seg-pill" role="group" aria-label="分类筛选">
          {(
            [
              ["all", "全部"],
              ["t2i", "文生图"],
              ["i2i", "图生图"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              className="hcc-seg-btn"
              data-active={category === val}
              onClick={() => setCategory(val)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="hcc-search-wrap">
          <SearchIcon size={14} />
          <input
            type="search"
            className="hcc-input"
            aria-label="搜索工作流"
            placeholder="搜索工作流"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <button
          type="button"
          className="hcc-btn hcc-btn-primary"
          disabled={!currentChannel}
          onClick={() => setImportOpen(true)}
        >
          <PlusIcon size={15} />
          导入工作流
        </button>
      </header>

      {/* 主体：无渠道提示 or 左列表右工作台 */}
      {!currentChannel ? (
        <div className="hcc-empty hcc-grow">
          <FolderOpenIcon size={34} />
          <strong>尚未配置 ComfyUI 渠道</strong>
          <span className="hcc-small">
            请先在右上角「设置 → 渠道」中点击 + 新增一个 ComfyUI 渠道，再回来导入与管理工作流。
          </span>
        </div>
      ) : (
        <div className="hcc-page-body">
          {/* 左栏工作流列表 */}
          <aside className="hcc-library">
            <div className="hcc-row hcc-small hcc-muted" style={{ padding: "4px 6px" }}>
              <strong>工作流列表</strong>
              <span className="hcc-push">{filteredWorkflows.length}</span>
            </div>

            {filteredWorkflows.length === 0 ? (
              <div className="hcc-small hcc-muted" style={{ padding: "12px 6px" }}>
                暂无工作流
              </div>
            ) : (
              filteredWorkflows.map((item) => {
                const itemDirty = Boolean(drafts[item.id]);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="hcc-library-item"
                    data-active={currentSaved?.id === item.id}
                    onClick={() => {
                      setActiveId(item.id);
                      setSelectedNodeId(null);
                    }}
                  >
                    {item.category === "i2i" ? <ImagesIcon size={15} /> : <ImageIcon size={15} />}
                    <div className="hcc-col hcc-grow" style={{ gap: 3 }}>
                      <span className="hcc-cut" style={{ fontWeight: 500, fontSize: 13 }}>
                        {item.name}
                      </span>
                      <div className="hcc-row hcc-small hcc-muted" style={{ gap: 5 }}>
                        <span>{item.category === "i2i" ? "图生图" : "文生图"}</span>
                        {item.isDefault ? <span>· 默认</span> : null}
                        {!item.confirmed ? <span className="hcc-warn">· 待复核</span> : null}
                        {itemDirty ? <i className="hcc-dot hcc-red" title="有未保存修改" /> : null}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </aside>

          {/* 右栏编辑工作台 */}
          <div className="hcc-col hcc-grow" style={{ overflow: "hidden" }}>
            {!work || !currentSaved ? (
              <div className="hcc-empty hcc-grow">
                <FolderOpenIcon size={32} />
                <span>{searchQuery || category !== "all" ? "没有匹配的工作流" : "该实例还没有工作流"}</span>
                {searchQuery || category !== "all" ? (
                  <button
                    type="button"
                    className="hcc-btn hcc-btn-outline"
                    onClick={() => {
                      setSearchQuery("");
                      setCategory("all");
                    }}
                  >
                    清空筛选
                  </button>
                ) : (
                  <button type="button" className="hcc-btn hcc-btn-primary" onClick={() => setImportOpen(true)}>
                    <PlusIcon size={15} />
                    导入工作流
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="hcc-workhead">
                  <input
                    className="hcc-title-input hcc-grow"
                    aria-label="工作流名称"
                    value={work.name}
                    onChange={(e) => updateDraft((prev) => ({ ...prev, name: e.target.value }))}
                  />
                  <span className="hcc-tag hcc-muted">{work.category === "i2i" ? "图生图" : "文生图"}</span>
                  {isDirty ? (
                    <span className="hcc-row hcc-small hcc-red" style={{ gap: 5 }}>
                      <i className="hcc-dot" /> 未保存
                    </span>
                  ) : null}

                  <div className="hcc-push" />

                  <button
                    type="button"
                    className="hcc-btn hcc-btn-tiny"
                    disabled={work.isDefault || isDirty || !work.confirmed}
                    title={isDirty ? "请先保存变更" : !work.confirmed ? "请先核对槽位并保存" : "设为该分类默认工作流"}
                    onClick={() => {
                      void setDefaultWorkflow(currentChannel.id, currentSaved.id).then(() =>
                        showToast("已设为默认工作流"),
                      );
                    }}
                  >
                    <StarIcon size={13} />
                    {work.isDefault ? "默认" : "设为默认"}
                  </button>

                  <i className="hcc-sep" />

                  <button
                    type="button"
                    className="hcc-btn hcc-btn-icon"
                    title="还原导入原稿"
                    aria-label="还原导入原稿"
                    onClick={handleResetOriginal}
                  >
                    <RotateCcwIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="hcc-btn hcc-btn-icon"
                    title="导出 JSON"
                    aria-label="导出 JSON"
                    onClick={handleExportJson}
                  >
                    <DownloadIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="hcc-btn hcc-btn-icon"
                    title="复制 JSON"
                    aria-label="复制 JSON"
                    onClick={() => void handleCopyJson()}
                  >
                    <CopyIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="hcc-btn hcc-btn-icon hcc-red"
                    title="删除工作流"
                    aria-label="删除工作流"
                    onClick={() => setConfirmDeleteOpen(true)}
                  >
                    <TrashIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="hcc-btn hcc-btn-primary"
                    disabled={!isDirty}
                    onClick={() => void handleSave()}
                  >
                    <SaveIcon size={14} />
                    保存变更
                  </button>
                </div>

                <div className="hcc-grow hcc-workflow-scroll">
                  <div className="hcc-cards">
                    <SlotBindingForm
                      workflow={work}
                      onChangeSlots={handleChangeSlots}
                      onChangeMeta={(patch) => updateDraft((prev) => ({ ...prev, ...patch }))}
                      onLocateNode={(id) => setSelectedNodeId(id)}
                    />

                    <ModelParamCards
                      workflow={work}
                      channelName={currentChannel.name}
                      modelCache={modelCache}
                      onRefreshModels={() => void loadRemoteWeights(work, true)}
                      onUpdateNodeInput={handleUpdateNodeInput}
                      onChangeDescription={(description) => updateDraft((prev) => ({ ...prev, description }))}
                    />

                    <FlowGraph
                      workflow={work}
                      selectedNodeId={selectedNodeId}
                      modelCache={modelCache}
                      onSelectNode={setSelectedNodeId}
                      onChangeSlots={handleChangeSlots}
                      onUpdateNodeInput={handleUpdateNodeInput}
                      onCopyJson={() => void handleCopyJson()}
                      onBackToBinding={() => {
                        document.getElementById("hcc-slot-binding")?.scrollIntoView({ behavior: "smooth" });
                      }}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 导入弹窗 */}
      {currentChannel ? (
        <WorkflowImportDialog
          open={importOpen}
          channelId={currentChannel.id}
          channelName={currentChannel.name}
          existingNames={channelWorkflows.map((w) => w.name)}
          onClose={() => setImportOpen(false)}
          onImport={(rec) => void handleImport(rec)}
        />
      ) : null}

      {/* 删除确认弹窗 */}
      {confirmDeleteOpen && currentSaved ? (
        <div
          className="hcc-portal hcc-backdrop"
          onClick={() => setConfirmDeleteOpen(false)}
          role="presentation"
        >
          <div
            className="hcc-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="删除工作流确认"
            onClick={(e) => e.stopPropagation()}
          >
            <strong style={{ fontSize: 16 }}>删除工作流？</strong>
            <p className="hcc-muted" style={{ margin: 0, fontSize: 13 }}>
              确定删除「{currentSaved.name}」吗？删除后该工作流将立即从画布模型选择器移除。
            </p>
            <div className="hcc-row">
              <button
                type="button"
                className="hcc-btn hcc-btn-outline hcc-push"
                onClick={() => setConfirmDeleteOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="hcc-btn hcc-btn-primary"
                onClick={() => void handleDelete()}
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toastMsg ? (
        <div className="hcc-portal hcc-toast" role="status">
          {toastMsg}
        </div>
      ) : null}
    </div>
  );
}

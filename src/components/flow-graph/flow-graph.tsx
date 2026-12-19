import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { ComfyWorkflowRecord } from "../../types";
import { CopyIcon, MaximizeIcon, MinimizeIcon, MinusIcon, PlusIcon, ScanIcon } from "../icons";
import type { RemoteModelCache } from "../model-param-cards";
import { computeDagLayout, NODE_HEIGHT, NODE_WIDTH, type FlowNodeRole } from "./dag-layout";
import { bindViewportWheel } from "./viewport-wheel.mjs";
import { applySlotOverride, FlowNodeDrawer } from "./flow-node-drawer";

type FlowGraphProps = {
  workflow: ComfyWorkflowRecord;
  selectedNodeId: string | null;
  modelCache: RemoteModelCache;
  onSelectNode: (nodeId: string | null) => void;
  onChangeSlots: (nextSlots: ComfyWorkflowRecord["slots"]) => void;
  onUpdateNodeInput: (nodeId: string, inputKey: string, value: unknown) => void;
  onCopyJson: () => void;
  onBackToBinding: () => void;
};

const ROLE_CLASS: Record<FlowNodeRole, string> = {
  prompt: "hcc-blue",
  negative: "hcc-red",
  reference: "hcc-violet",
  model: "hcc-warn",
  output: "hcc-good",
  general: "hcc-muted",
};

export function FlowGraph({
  workflow,
  selectedNodeId,
  modelCache,
  onSelectNode,
  onChangeSlots,
  onUpdateNodeInput,
  onCopyJson,
  onBackToBinding,
}: FlowGraphProps) {
  const [viewMode, setViewMode] = useState<"graph" | "json">("graph");
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<[number, number]>([0, 0]);
  const [customPositions, setCustomPositions] = useState<Record<string, [number, number]>>({});
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<[number, number]>([860, 420]);

  const dragRef = useRef<{
    type: "pan" | "node";
    nodeId?: string;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const layout = useMemo(
    () => computeDagLayout(workflow.graph, workflow.slots),
    [workflow.graph, workflow.slots],
  );

  // 切换工作流时重置拖拽偏移与缩放
  useEffect(() => {
    setCustomPositions({});
    setZoom(1);
    setPan([0, 0]);
  }, [workflow.id]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) return bindViewportWheel(viewport, setZoom);
  }, [viewMode, fullscreen]);

  // 监听视口尺寸以居中自适应
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setViewportSize([el.clientWidth, el.clientHeight]);
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode, fullscreen]);

  const positions = useMemo(() => {
    const map: Record<string, [number, number]> = {};
    for (const node of layout.nodes) {
      map[node.id] = customPositions[node.id] ?? [node.x, node.y];
    }
    return map;
  }, [layout.nodes, customPositions]);

  const { scale, offsetX, offsetY } = useMemo(() => {
    const vals = Object.values(positions);
    if (!vals.length) return { scale: 1, offsetX: 40, offsetY: 40 };
    const xs = vals.map((p) => p[0]);
    const ys = vals.map((p) => p[1]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const width = Math.max(...xs) - minX + NODE_WIDTH;
    const height = Math.max(...ys) - minY + NODE_HEIGHT;
    const [vw, vh] = viewportSize;
    const fit = Math.min((vw - 44) / Math.max(1, width), (vh - 36) / Math.max(1, height), 1.25);
    const s = Math.max(0.25, Math.min(2.5, fit * zoom));
    return {
      scale: s,
      offsetX: vw / 2 - (minX + width / 2) * s + pan[0],
      offsetY: vh / 2 - (minY + height / 2) * s + pan[1],
    };
  }, [positions, viewportSize, zoom, pan]);

  const handleViewportPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const nodeBtn = target.closest<HTMLElement>("[data-flow-node]");
    if (nodeBtn) {
      const id = nodeBtn.dataset.flowNode!;
      const [ox, oy] = positions[id] ?? [0, 0];
      dragRef.current = {
        type: "node",
        nodeId: id,
        startX: e.clientX,
        startY: e.clientY,
        originX: ox,
        originY: oy,
        moved: false,
      };
    } else {
      dragRef.current = {
        type: "pan",
        startX: e.clientX,
        startY: e.clientY,
        originX: pan[0],
        originY: pan[1],
        moved: false,
      };
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handleViewportPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) > 4) d.moved = true;
    if (!d.moved) return;

    if (d.type === "pan") {
      setPan([d.originX + dx, d.originY + dy]);
    } else if (d.type === "node" && d.nodeId) {
      setCustomPositions((prev) => ({
        ...prev,
        [d.nodeId!]: [d.originX + dx / scale, d.originY + dy / scale],
      }));
    }
  };

  const handleViewportPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d && d.type === "node" && d.nodeId && !d.moved) {
      onSelectNode(d.nodeId);
    }
  };

  const handleFitCenter = () => {
    setZoom(1);
    setPan([0, 0]);
  };

  const prettyJson = useMemo(() => JSON.stringify(workflow.graph, null, 2), [workflow.graph]);

  return (
    <section className="hcc-card hcc-graph-card" data-full={fullscreen}>
      <div className="hcc-row hcc-wrap">
        <div className="hcc-seg">
          <button
            type="button"
            className="hcc-seg-btn"
            data-active={viewMode === "graph"}
            onClick={() => setViewMode("graph")}
          >
            节点流图
          </button>
          <button
            type="button"
            className="hcc-seg-btn"
            data-active={viewMode === "json"}
            onClick={() => setViewMode("json")}
          >
            JSON 代码
          </button>
        </div>

        <span className="hcc-small hcc-muted">
          {layout.nodes.length} 个节点 · {layout.edges.length} 条连线
        </span>

        <div className="hcc-row hcc-push">
          {viewMode === "json" ? (
            <button type="button" className="hcc-btn hcc-btn-outline hcc-btn-tiny" onClick={onCopyJson}>
              <CopyIcon size={13} />
              复制 JSON
            </button>
          ) : (
            <>
              <button
                type="button"
                className="hcc-btn hcc-btn-icon"
                title="缩小"
                aria-label="缩小"
                onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.15).toFixed(2)))}
              >
                <MinusIcon size={14} />
              </button>
              <span className="hcc-small hcc-muted" style={{ minWidth: 38, textAlign: "center" }}>
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                className="hcc-btn hcc-btn-icon"
                title="放大"
                aria-label="放大"
                onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}
              >
                <PlusIcon size={14} />
              </button>
              <button
                type="button"
                className="hcc-btn hcc-btn-icon"
                title="自适应居中"
                aria-label="自适应居中"
                onClick={handleFitCenter}
              >
                <ScanIcon size={14} />
              </button>
            </>
          )}

          <button
            type="button"
            className="hcc-btn hcc-btn-icon"
            title={fullscreen ? "退出全屏" : "全屏查看"}
            aria-label={fullscreen ? "退出全屏" : "全屏查看"}
            onClick={() => setFullscreen((f) => !f)}
          >
            {fullscreen ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
          </button>
        </div>
      </div>

      {viewMode === "json" ? (
        <pre className="hcc-pre hcc-code-view" tabIndex={0}>
          {prettyJson}
        </pre>
      ) : (
        <>
          <div
            ref={viewportRef}
            className="hcc-viewport"
            onPointerDown={handleViewportPointerDown}
            onPointerMove={handleViewportPointerMove}
            onPointerUp={handleViewportPointerUp}
          >
            <div
              className="hcc-plane"
              style={{ transform: `translate(${offsetX}px, ${offsetY}px) scale(${scale})` }}
            >
              <svg style={{ position: "absolute", overflow: "visible", pointerEvents: "none" }}>
                {layout.edges.map((edge) => {
                  const fromPos = positions[edge.fromId];
                  const toPos = positions[edge.toId];
                  if (!fromPos || !toPos) return null;
                  const x1 = fromPos[0] + NODE_WIDTH;
                  const y1 = fromPos[1] + NODE_HEIGHT / 2;
                  const x2 = toPos[0];
                  const y2 =
                    toPos[1] +
                    NODE_HEIGHT / 2 +
                    (edge.toKey === "negative" ? 8 : edge.toKey === "positive" ? -8 : 0);
                  const d = Math.max(28, Math.abs(x2 - x1) / 2);
                  const fromNode = layout.nodes.find((n) => n.id === edge.fromId);
                  const edgeColor = edge.isNegative
                    ? "hcc-red"
                    : ROLE_CLASS[fromNode?.role || "general"];

                  return (
                    <path
                      key={edge.id}
                      className={edgeColor}
                      d={`M${x1} ${y1} C${x1 + d} ${y1}, ${x2 - d} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke="currentColor"
                      strokeOpacity={0.65}
                      strokeWidth={1.8}
                      strokeDasharray={edge.isNegative ? "4 3" : undefined}
                    />
                  );
                })}
              </svg>

              {layout.nodes.map((node) => {
                const pos = positions[node.id] ?? [node.x, node.y];
                const colorCls = ROLE_CLASS[node.role];
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-flow-node={node.id}
                    data-selected={selectedNodeId === node.id}
                    className={`hcc-node ${colorCls}`}
                    style={{ left: pos[0], top: pos[1] }}
                    title={`#${node.id} · ${node.classType}`}
                  >
                    <span className="hcc-small hcc-cut" style={{ fontWeight: 500 }}>
                      #{node.id} · {node.slotBadge || (node.role === "model" ? "权重" : "节点")}
                    </span>
                    <strong className="hcc-cut" style={{ color: "var(--hcc-fg)", fontSize: 13 }}>
                      {node.classType}
                    </strong>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="hcc-row hcc-wrap hcc-small">
            <span className="hcc-row hcc-blue" style={{ gap: 5 }}>
              <i className="hcc-dot" /> 正向提示词
            </span>
            <span className="hcc-row hcc-red" style={{ gap: 5 }}>
              <i className="hcc-dot" /> 负向提示词
            </span>
            <span className="hcc-row hcc-violet" style={{ gap: 5 }}>
              <i className="hcc-dot" /> 参考图
            </span>
            <span className="hcc-row hcc-warn" style={{ gap: 5 }}>
              <i className="hcc-dot" /> 权重
            </span>
            <span className="hcc-row hcc-good" style={{ gap: 5 }}>
              <i className="hcc-dot" /> 输出
            </span>
            <span className="hcc-muted hcc-push">拖动节点可微调布局 · 点击节点查看连线与指派槽位</span>
          </div>
        </>
      )}

      <FlowNodeDrawer
        nodeId={selectedNodeId}
        workflow={workflow}
        edges={layout.edges}
        modelCache={modelCache}
        onClose={() => onSelectNode(null)}
        onSelectNode={(id) => onSelectNode(id)}
        onOverrideSlot={(id, roleValue) => {
          const nextSlots = applySlotOverride(workflow, id, roleValue);
          onChangeSlots(nextSlots);
        }}
        onUpdateNodeInput={onUpdateNodeInput}
        onBackToBinding={onBackToBinding}
      />
    </section>
  );
}

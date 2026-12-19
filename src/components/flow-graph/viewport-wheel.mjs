// React 的委托 wheel 监听可能是 passive，须在视口上直接取消组合滚轮的默认动作。
export function bindViewportWheel(viewport, setZoom) {
  const onWheel = (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
    const step = Math.sign(event.deltaY) * 0.12;
    setZoom((zoom) => Math.max(0.4, Math.min(2.2, +(zoom - step).toFixed(2))));
  };
  viewport.addEventListener("wheel", onWheel, { passive: false });
  return () => viewport.removeEventListener("wheel", onWheel);
}

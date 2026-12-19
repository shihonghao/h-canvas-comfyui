import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { freeMemory, Notice } from "../core/index.mjs";
import { appendSample, modelCounts, readMachine } from "../core/machine.mjs";
import { getChannelToken, subscribeVault } from "../store/credential-vault";
import type { ComfyChannelMeta } from "../types";

export const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
export const machineKey = (c: ComfyChannelMeta) => JSON.stringify([c.id, c.baseUrl, c.authMode]);

type Snapshot = Awaited<ReturnType<typeof readMachine>>;
export type Sample = { at: number; used: number };

// Callers key the view by machineKey. Timers, credentials and in-flight operations belong to that view.
export function useMachine(channel: ComfyChannelMeta, dashboard = false) {
  const { id, baseUrl: base, authMode: mode } = channel;
  const token = useSyncExternalStore(subscribeVault, () => getChannelToken(id, base, mode));
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [samples, setSamples] = useState<Sample[]>([]);
  const [counts, setCounts] = useState<(number | null)[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [freeing, setFreeing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const pending = useRef<AbortController | null>(null);
  const catalog = useRef<AbortController | null>(null);
  const release = useRef<AbortController | null>(null);

  const refresh = useCallback(async (manual = true) => {
    if (!manual && pending.current) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    try {
      const data = await readMachine({ base, mode }, token, signal);
      if (signal.aborted) return;
      setSnapshot(data);
      setError("");
      if (dashboard && data.vram) {
        const sample = { at: data.at, used: data.vram.used };
        setSamples((previous) => appendSample(previous, sample));
      }
      if (dashboard && (manual || !catalog.current)) {
        catalog.current?.abort();
        const request = new AbortController();
        catalog.current = request;
        setCounts(null);
        void modelCounts({ base, mode }, token, request.signal).then((result) => {
          if (!request.signal.aborted) setCounts(result);
        });
      }
    } catch (err) {
      if (signal.aborted) return;
      controller.abort();
      catalog.current?.abort();
      catalog.current = null;
      setCounts(null);
      setSnapshot(null);
      setError(err instanceof Notice ? err.message : "无法获取机器状态");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, [base, mode, token, dashboard]);

  useEffect(() => {
    setFreeing(false);
    setFeedback("");
    setCounts(null);
    setSnapshot(null);
    setError("");
    setSamples([]);
    const poll = () => { if (!document.hidden) void refresh(false); };
    poll();
    const timer = setInterval(poll, dashboard ? 5000 : 15000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      pending.current?.abort();
      catalog.current?.abort();
      release.current?.abort();
      pending.current = catalog.current = release.current = null;
    };
  }, [refresh, dashboard]);

  async function free() {
    if (!snapshot || release.current) return;
    const controller = new AbortController();
    release.current = controller;
    setFreeing(true);
    setFeedback("");
    try {
      await freeMemory({ base, mode }, token, undefined, controller.signal);
      if (!controller.signal.aborted) {
        setFeedback("已请求卸载模型并释放显存");
        void refresh(false);
      }
    } catch (err) {
      if (!controller.signal.aborted) setFeedback(err instanceof Notice ? err.message : "释放显存失败");
    } finally {
      if (release.current === controller) {
        release.current = null;
        setFreeing(false);
      }
    }
  }
  return { snapshot, error, busy, refresh, free, freeing, feedback, samples, counts };
}

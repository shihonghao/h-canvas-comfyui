import assert from "node:assert/strict";
import test from "node:test";
import { bindViewportWheel } from "../src/components/flow-graph/viewport-wheel.mjs";

test("native wheel cancels only Ctrl/Meta and detaches exactly once across view changes", () => {
  const handlers = new Set();
  const viewport = {
    addEventListener(type, handler, options) {
      assert.equal(type, "wheel");
      assert.equal(options.passive, false);
      handlers.add(handler);
    },
    removeEventListener(type, handler) {
      assert.equal(type, "wheel");
      assert.ok(handlers.delete(handler));
    },
  };
  let zoom = 1;
  for (let i = 0; i < 2; i++) {
    const cleanup = bindViewportWheel(viewport, (update) => { zoom = update(zoom); });
    assert.equal(handlers.size, 1);
    for (const [keys, deltaY, expected] of [[{}, 10, 1], [{ ctrlKey: true }, -10, 1.12], [{ metaKey: true }, 10, 1]]) {
      let prevented = false;
      let stopped = false;
      for (const handler of handlers) {
        handler({ ...keys, deltaY, cancelable: true,
          preventDefault() { prevented = true; },
          stopPropagation() { stopped = true; },
        });
      }
      assert.equal(prevented, !!(keys.ctrlKey || keys.metaKey));
      assert.equal(stopped, prevented);
      assert.equal(zoom, expected);
    }
    cleanup();
    assert.equal(handlers.size, 0);
  }
});

import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

let build;
let context;
try {
  ({ build, context } = await import("esbuild"));
} catch (error) {
  if (error?.code === "ERR_MODULE_NOT_FOUND") {
    console.error("缺少构建依赖 esbuild，请先在仓库根目录执行 `npm install`（或 `pnpm install`）后再构建。");
    process.exit(1);
  }
  throw error;
}

const root = dirname(fileURLToPath(import.meta.url));
const clientEntry = "dist/client.js";
const watch = process.argv.includes("--watch");

// 校验插件清单文件存在且为合法 JSON
JSON.parse(await readFile(join(root, "package.json"), "utf8"));
JSON.parse(await readFile(join(root, "plugin.json"), "utf8"));

const assets = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".svg",
  ".webp",
  ".avif",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".mp4",
  ".webm",
  ".mp3",
  ".wav",
];

/**
 * 与 H-Canvas 插件 SDK 构建器保持一致：
 * - 生成原生 ESM 分片产物到 dist/client.js
 * - 写入 dist/client.js.files.json（{ files, styles }）供宿主浏览器/服务端加载器校验与挂载
 */
const clientFiles = {
  name: "client-files",
  setup(builder) {
    builder.onResolve({ filter: /\.css\?inline$/ }, (args) => ({
      path: resolve(args.resolveDir, args.path.slice(0, -7)),
      namespace: "inline-css",
    }));
    builder.onLoad({ filter: /.*/, namespace: "inline-css" }, async (args) => ({
      contents: await readFile(args.path, "utf8"),
      loader: "text",
      watchFiles: [args.path],
    }));
    builder.onResolve({ filter: /\.(png|jpe?g|gif|svg|webp|avif|woff2?|[ot]tf|mp4|webm|mp3|wav)$/i }, async (args) => {
      if (args.kind !== "import-statement" || args.path.startsWith("client-file:")) return;
      const result = await builder.resolve(args.path, { resolveDir: args.resolveDir, kind: "url-token" });
      if (result.errors.length) return { errors: result.errors };
      return { path: result.path, namespace: "client-file-url" };
    });
    builder.onLoad({ filter: /.*/, namespace: "client-file-url" }, (args) => ({
      contents: `import path from ${JSON.stringify("client-file:" + args.path)}; export default new URL(path, import.meta.url).href;`,
    }));
    builder.onResolve({ filter: /^client-file:/ }, (args) => ({
      path: args.path.slice(12),
      namespace: "file",
    }));
    builder.onEnd(async (result) => {
      if (result.errors.length) return;
      const files = Object.keys(result.metafile.outputs)
        .map((file) => relative(root, resolve(root, file)).split(sep).join("/"))
        .filter((file) => !file.endsWith(".map"))
        .sort();
      const styles = files.filter((file) => file.endsWith(".css"));
      await writeFile(join(root, clientEntry + ".files.json"), JSON.stringify({ files, styles }));
    });
  },
};

/**
 * 将 react / react-dom / jsx-runtime 桥接到宿主注入的 globalThis.InfiniteCanvasRuntime，
 * 确保与原版 H-Canvas 插件运行时共享同一 React 实例。
 */
const reactBridge = {
  name: "host-react",
  setup(builder) {
    builder.onResolve({ filter: /^react-dom$/ }, () => ({ path: "react-dom", namespace: "host-react-dom" }));
    builder.onLoad({ filter: /.*/, namespace: "host-react-dom" }, () => ({
      contents:
        "const ReactDOM = globalThis.InfiniteCanvasRuntime.reactDom; export default ReactDOM; export const { createPortal, flushSync, unstable_batchedUpdates, preconnect, prefetchDNS, preload, preloadModule, preinit, preinitModule, requestFormReset, useFormState, useFormStatus, version } = ReactDOM;",
    }));
    builder.onResolve({ filter: /^react(?:\/jsx-runtime|\/jsx-dev-runtime)?$/ }, (args) => ({
      path: args.path,
      namespace: "host-react",
    }));
    builder.onLoad({ filter: /^react\/jsx-runtime$/, namespace: "host-react" }, () => ({
      contents: "export const { jsx, jsxs, Fragment } = globalThis.InfiniteCanvasRuntime.jsxRuntime;",
    }));
    builder.onLoad({ filter: /^react\/jsx-dev-runtime$/, namespace: "host-react" }, () => ({
      contents: "export const { jsxDEV, Fragment } = globalThis.InfiniteCanvasRuntime.jsxDevRuntime;",
    }));
    builder.onLoad({ filter: /.*/, namespace: "host-react" }, () => ({
      contents:
        "const React = globalThis.InfiniteCanvasRuntime.React; export default React; export const { Children, Component, Fragment, PureComponent, StrictMode, Suspense, cloneElement, createContext, createElement, createRef, forwardRef, isValidElement, lazy, memo, startTransition, use, useActionState, useCallback, useContext, useDebugValue, useDeferredValue, useEffect, useId, useImperativeHandle, useInsertionEffect, useLayoutEffect, useMemo, useOptimistic, useReducer, useRef, useState, useSyncExternalStore, useTransition } = React;",
    }));
  },
};

const outdir = dirname(join(root, clientEntry));
const options = {
  absWorkingDir: root,
  entryPoints: [join(root, "src/plugin.ts")],
  outdir,
  entryNames: basename(clientEntry, extname(clientEntry)),
  chunkNames: "chunk-[hash]",
  assetNames: "assets/[name]-[hash]",
  outExtension: { ".js": extname(clientEntry) },
  splitting: true,
  metafile: true,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "react",
  loader: Object.fromEntries(assets.map((ext) => [ext, "file"])),
  minify: !watch,
  plugins: [reactBridge, clientFiles],
};

if (watch) {
  await (await context(options)).watch();
} else {
  await rm(outdir, { recursive: true, force: true });
  await build(options);
}

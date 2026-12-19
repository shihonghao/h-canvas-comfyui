import { fail } from "./errors.mjs";

// Use the registered command descriptor so the host validates the File and position with its own schema.
export async function importHistoryImage(ctx, scope, file) {
  scope.signal.throwIfAborted();
  const commands = ctx.extensions.query({ id: "builtin:commands", scope: "application" }, scope);
  const canvasImportMedia = commands.find((entry) => entry.id === "builtin:canvas-import-media")?.value.command;
  const session = ctx.capabilities.get({ id: "builtin:canvas-session", scope: "project" }, scope);
  if (!canvasImportMedia || !session) fail("当前画布不支持导入图片");
  const { viewport, projectId } = await session.snapshot();
  scope.signal.throwIfAborted();
  if (projectId !== scope.projectId || !(viewport.k > 0)) fail("画布已切换，请重新打开历史记录");
  const position = {
    x: (window.innerWidth / 2 - viewport.x) / viewport.k,
    y: (window.innerHeight / 2 - viewport.y) / viewport.k,
  };
  // Omitting nodeId and sourceNodeId always creates a standalone node.
  await ctx.commands.execute(canvasImportMedia, { files: [file], position }, { scope, signal: scope.signal });
}

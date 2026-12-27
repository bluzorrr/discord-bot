// Lets Node load what Workers loads natively: "cloudflare:workers", .wasm and .ttf files.
import { register } from "node:module";
const hooks = `
import { fileURLToPath } from "node:url";
const shim = "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
export const resolve = (s, c, next) => s === "cloudflare:workers" ? { url: shim, shortCircuit: true } : next(s, c);
export function load(url, context, next) {
  const kind = url.endsWith(".wasm") ? "new WebAssembly.Module(bytes)" : url.endsWith(".ttf") ? "new Uint8Array(bytes).buffer" : null;
  if (!kind) return next(url, context);
  const source = 'import { readFileSync } from "node:fs"; const bytes = readFileSync(' + JSON.stringify(fileURLToPath(url)) + '); export default ' + kind + ';';
  return { format: "module", source, shortCircuit: true };
}`;
register("data:text/javascript," + encodeURIComponent(hooks));

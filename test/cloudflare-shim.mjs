// Lets Node load code that imports "cloudflare:workers".
import { register } from "node:module";
const shim = "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
register("data:text/javascript," + encodeURIComponent(
  `export const resolve = (s, c, next) => s === "cloudflare:workers" ? { url: ${JSON.stringify(shim)}, shortCircuit: true } : next(s, c);`,
));

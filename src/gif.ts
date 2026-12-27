/** /gif: a random funny GIF, for moderators. */
import { type Env, type Interaction, type Result, defer, reply, isOwner, no, PERM } from "./discord.ts";

const MODERATOR = PERM.KICK | PERM.BAN | PERM.MANAGE_GUILD | PERM.MANAGE_MESSAGES | PERM.MODERATE | (1n << 3n);

async function randomGif(env: Env): Promise<Result> {
  const key = env.GIPHY_API_KEY?.trim();
  if (key) {
    const res = await fetch(`https://api.giphy.com/v1/gifs/random?api_key=${encodeURIComponent(key)}&tag=funny&rating=pg`);
    const url = res.ok ? ((await res.json()) as { data?: { images?: { original?: { url?: string } } } }).data?.images?.original?.url : undefined;
    if (url) return { kind: "plain", text: "", image: url, footer: "Powered by GIPHY" };
    console.error(`GIPHY answered ${res.status}`);
  }
  // Needs no key: a random cat GIF. The number stops Discord reusing an old one.
  return { kind: "plain", text: "", image: `https://cataas.com/cat/gif?n=${crypto.randomUUID()}` };
}

export function gifCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response {
  if (!isOwner(env, i) && (BigInt(i.member!.permissions) & MODERATOR) === 0n) return reply("Only moderators can use this.");
  return defer(env, ctx, i, () => randomGif(env).catch((err) => (console.error(err), no("I couldn't get a GIF. Try again."))));
}

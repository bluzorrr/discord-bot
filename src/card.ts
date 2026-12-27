/** Draws the level-up and leaderboard images. Runs inside the Durable Object, which has CPU time to spare. */
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import semiBold from "../assets/Montserrat-600SemiBold.ttf";
import bold from "../assets/Montserrat-700Bold.ttf";
import serif from "../assets/Merriweather-Bold.ttf";

export interface Entry { place: number; name: string; avatar: string; level: number; progress: number }

let ready: Promise<void> | null = null;

async function png(svg: string): Promise<Uint8Array> {
  await (ready ??= initWasm(wasm));
  const renderer = new Resvg(svg, { font: { fontBuffers: [new Uint8Array(semiBold), new Uint8Array(bold), new Uint8Array(serif)], defaultFontFamily: "Montserrat" } });
  const image = renderer.render();
  const bytes = image.asPng();
  image.free();
  renderer.free();
  return bytes;
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Returns the avatar as a data URI, or null so that the card is still drawn without it. */
async function picture(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = "";
    for (let n = 0; n < bytes.length; n += 0x8000) binary += String.fromCharCode(...bytes.subarray(n, n + 0x8000));
    return `data:image/png;base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

const avatar = (data: string | null, x: number, y: number, size: number, radius: number, id: string) =>
  `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}"/></clipPath>` +
  `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}" fill="#4e5058"/>` +
  (data ? `<image href="${data}" x="${x}" y="${y}" width="${size}" height="${size}" clip-path="url(#${id})"/>` : "");

const svg = (width: number, height: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Montserrat" font-weight="700">${body}</svg>`;

export async function levelUpCard(avatarUrl: string, from: number, to: number): Promise<Uint8Array> {
  return png(svg(560, 180,
    `<rect width="560" height="180" rx="20" fill="#232428"/>` +
    avatar(await picture(avatarUrl), 28, 28, 124, 62, "a") +
    `<text x="357" y="92" font-size="56" fill="#ffffff" text-anchor="middle">Level-up!</text>` +
    `<text x="357" y="144" font-size="36" fill="#ffffff" text-anchor="middle">${from} • ${to}</text>`));
}

const PLACE_COLORS = ["#ffd700", "#a8abb0", "#cd7f32"];

export async function leaderboardCard(entries: Entry[]): Promise<Uint8Array> {
  const pictures = await Promise.all(entries.map((e) => picture(e.avatar)));
  const rows = entries.map((e, n) => {
    const y = n * 108;
    // Long names are shortened so the level stays on the card.
    const name = e.name.length > 18 ? `${e.name.slice(0, 17)}…` : e.name;
    return `<rect y="${y}" width="900" height="100" rx="14" fill="#232428"/>` +
      avatar(pictures[n], 0, y, 100, 14, `a${n}`) +
      `<text x="116" y="${y + 60}" font-size="36" fill="#ffffff">` +
      `<tspan fill="${PLACE_COLORS[e.place - 1] ?? "#ffffff"}">#${e.place}</tspan>` +
      `<tspan fill="#949ba4" dx="12">•</tspan><tspan dx="12" font-weight="600">@${escape(name)}</tspan>` +
      `<tspan fill="#949ba4" dx="12">•</tspan><tspan dx="12" font-weight="600">LVL: ${e.level}</tspan></text>` +
      `<rect x="116" y="${y + 82}" width="766" height="5" rx="2" fill="#b5bac1"/>` +
      `<rect x="116" y="${y + 82}" width="${Math.round(766 * e.progress)}" height="5" rx="2" fill="#3fbfbb"/>`;
  });
  return png(svg(900, entries.length * 108 - 8, rows.join("")));
}

export interface Rank { name: string; avatar: string; level: number; into: number; need: number; place: number }

export async function rankCard(r: Rank): Promise<Uint8Array> {
  const name = r.name.length > 18 ? `${r.name.slice(0, 17)}…` : r.name;
  const filled = Math.round(566 * Math.min(1, r.into / r.need));
  const stat = (label: string, value: string, gap: number) =>
    `<tspan fill="#949ba4" dx="${gap}">${label}: </tspan><tspan fill="#ffffff">${value}</tspan>`;
  return png(svg(732, 180,
    `<clipPath id="card"><rect width="732" height="180" rx="20"/></clipPath>` +
    `<g clip-path="url(#card)"><rect width="732" height="180" fill="#232428"/>` +
    `<polygon points="486,0 732,0 732,180 622,180" fill="#3fbfbb"/></g>` +
    avatar(await picture(r.avatar), 18, 16, 112, 56, "a") +
    `<g font-family="Merriweather">` +
    `<text x="142" y="62" font-size="32" fill="#ffffff">@${escape(name)}</text>` +
    `<rect x="142" y="76" width="160" height="4" rx="2" fill="#3fbfbb"/>` +
    `<text x="142" y="116" font-size="20">${stat("Level", String(r.level), 0)}${stat("XP", `${r.into} / ${r.need}`, 18)}${stat("Rank", `#${r.place}`, 18)}</text></g>` +
    `<rect x="18" y="138" width="566" height="28" rx="14" fill="#ffffff"/>` +
    (filled ? `<rect x="18" y="138" width="${Math.max(filled, 28)}" height="28" rx="14" fill="#3fbfbb"/>` : "")));
}

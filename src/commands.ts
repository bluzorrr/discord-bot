import { MODULES } from "./modules.ts";

const MANAGE_GUILD = "32";
const moduleOption = { type: 3, name: "module", description: "Module", required: true, choices: MODULES.map((m) => ({ name: m, value: m })) };
const base = { default_member_permissions: MANAGE_GUILD, contexts: [0] };

export const commands = [
  { ...base, name: "setup", description: "Set up the bot", options: [
    { type: 1, name: "tickets", description: "Set up tickets", options: [
      { type: 7, name: "category", description: "Category for new tickets", required: true, channel_types: [4] },
      { type: 8, name: "staff_role", description: "Role that handles tickets", required: true },
      { type: 7, name: "log_channel", description: "Where transcripts go", required: true, channel_types: [0] },
      { type: 8, name: "oncall_role", description: "Pinged in new tickets (created if empty)" },
      { type: 3, name: "welcome_message", description: "First message in a ticket (\\n for new line)", max_length: 2000 },
    ] },
  ] },
  { ...base, name: "panel", description: "Post a custom ticket panel", options: [
    { type: 3, name: "title", description: "Panel title", max_length: 256 },
    { type: 3, name: "description", description: "Panel text (\\n for new line)", max_length: 4000 },
    { type: 3, name: "color", description: "Hex like #ff8800, or a color name" },
    { type: 3, name: "button_label", description: "Button text", max_length: 80 },
    { type: 3, name: "button_color", description: "Button color", choices: ["blue", "grey", "green", "red"].map((c) => ({ name: c, value: c })) },
    { type: 3, name: "footer", description: "Small text at the bottom", max_length: 2048 },
    { type: 3, name: "image", description: "Large image link (https)" },
    { type: 3, name: "thumbnail", description: "Small corner image link (https)" },
    { type: 7, name: "channel", description: "Where to post (default: here)", channel_types: [0] },
  ] },
  { ...base, name: "panels", description: "List and edit your ticket panels" },
  { ...base, name: "modules", description: "Turn features on or off", options: [
    { type: 1, name: "list", description: "Show modules" },
    { type: 1, name: "enable", description: "Turn a module on", options: [moduleOption] },
    { type: 1, name: "disable", description: "Turn a module off", options: [moduleOption] },
  ] },
  { contexts: [0], name: "oncall", description: "Staff: go on or off call", options: [
    { type: 1, name: "on", description: "Get pinged for new tickets" },
    { type: 1, name: "off", description: "Stop getting pinged" },
    { type: 1, name: "status", description: "Check whether you are on call" },
  ] },
  { contexts: [0], name: "add", description: "Staff: add someone to this ticket", options: [{ type: 6, name: "user", description: "Who to add", required: true }] },
  { contexts: [0], name: "remove", description: "Staff: remove someone from this ticket", options: [{ type: 6, name: "user", description: "Who to remove", required: true }] },
  { contexts: [0], name: "claim", description: "Staff: claim this ticket" },
  { contexts: [0], name: "unclaim", description: "Staff: release this ticket" },
  { contexts: [0], name: "rename", description: "Staff: rename this ticket", options: [{ type: 3, name: "name", description: "New channel name", required: true, max_length: 90 }] },
  { contexts: [0], name: "close", description: "Close this ticket and save a transcript" },
  { contexts: [0], name: "help", description: "List the commands" },
];

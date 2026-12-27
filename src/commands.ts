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
    ] },
  ] },
  { ...base, name: "panel", description: "Post the ticket panel here" },
  { ...base, name: "modules", description: "Turn features on or off", options: [
    { type: 1, name: "list", description: "Show modules" },
    { type: 1, name: "enable", description: "Turn a module on", options: [moduleOption] },
    { type: 1, name: "disable", description: "Turn a module off", options: [moduleOption] },
  ] },
];

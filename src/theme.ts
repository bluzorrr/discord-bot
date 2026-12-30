/** The look of every web page the bot serves, matching bluzor.dev. No scripts: the content policy forbids them. */

export const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const SITE = "https://bluzor.dev";
export const COMMANDS_URL = `${SITE}/bot/commands`;
export const DASHBOARD_LINK = `${SITE}/bot/dashboard`;
export const TOS_URL = `${SITE}/bot/tos`;
export const POLICY_URL = `${SITE}/bot/policy`;

// The same drifting red embers as the home page, drawn with gradients instead of a script.
const embers = (spots: string) => spots.split(" ").map((s) => {
  const [x, y, r, a] = s.split(",");
  return `radial-gradient(${r}px ${r}px at ${x}px ${y}px,rgba(239,68,68,${a}),transparent 100%)`;
}).join(",");

const CSS = `
:root{--base:#09090b;--surface:#121216;--elevated:#18181f;--line:rgba(255,255,255,.09);--red:#dc2626;--red5:#ef4444;--red4:#f87171;--text:#fafafa;--dim:#a1a1aa;
--display:"Space Grotesk",Inter,system-ui,sans-serif;--mono:"JetBrains Mono",ui-monospace,monospace;--ease:cubic-bezier(.16,1,.3,1)}
*{box-sizing:border-box}
html{color-scheme:dark}
body{margin:0;background:var(--base);color:var(--text);font:15px/1.65 Inter,system-ui,sans-serif;overflow-x:hidden;min-height:100vh}
body::before{content:"";position:fixed;inset:0;pointer-events:none;background:radial-gradient(70% 45% at 50% -5%,rgba(220,38,38,.20),transparent 70%),radial-gradient(40% 35% at 95% 60%,rgba(127,29,29,.22),transparent 70%),radial-gradient(35% 30% at 0% 90%,rgba(127,29,29,.18),transparent 70%)}
body::after{content:"";position:fixed;inset:0;pointer-events:none;opacity:.65;background-image:${embers("40,60,2,.5 180,300,1.5,.35 320,140,1,.5 90,420,1.2,.3 260,520,2,.25 370,340,1.3,.4 150,180,1,.3")};background-size:410px 590px;animation:rise 40s linear infinite}
@keyframes rise{to{background-position:40px -590px}}
@keyframes up{from{opacity:0;transform:translateY(22px);filter:blur(5px)}to{opacity:1;transform:none;filter:none}}
a{color:var(--red4);text-decoration:none}a:hover{color:#fff}
::selection{background:var(--red);color:#fff}
::-webkit-scrollbar{width:6px}::-webkit-scrollbar-thumb{background:#27272a;border-radius:3px}::-webkit-scrollbar-thumb:hover{background:var(--red)}
header{position:sticky;top:0;z-index:10;background:rgba(9,9,11,.8);backdrop-filter:blur(20px);border-bottom:1px solid var(--line)}
header div{max-width:1000px;margin:auto;height:64px;padding:0 20px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;align-items:center;gap:10px;font:700 18px var(--display);color:#fff;letter-spacing:-.02em}.brand img{width:30px;height:30px}.brand b{color:var(--red5)}
nav{display:flex;gap:22px;font-weight:500;font-size:14px}nav a{color:var(--dim);position:relative;padding:4px 0}
nav a::after{content:"";position:absolute;left:0;bottom:0;width:0;height:2px;background:var(--red5);transition:width .3s}nav a:hover::after{width:100%}
main{position:relative;z-index:1;max-width:1000px;margin:auto;padding:52px 20px 80px}
main>*{animation:up .85s var(--ease) both}main>:nth-child(2){animation-delay:.08s}main>:nth-child(3){animation-delay:.16s}main>:nth-child(4){animation-delay:.24s}main>:nth-child(n+5){animation-delay:.32s}
.eyebrow{display:flex;align-items:center;gap:10px;font:500 12px var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--red5);margin:0 0 8px}
.eyebrow::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--red5);box-shadow:0 0 12px var(--red5);animation:pulse 2s infinite}
@keyframes pulse{50%{opacity:.35}}
h1{font:700 clamp(2rem,6vw,3.4rem)/1.08 var(--display);letter-spacing:-.03em;margin:0 0 18px;overflow-wrap:anywhere}
h1 span{background:linear-gradient(90deg,var(--red4),var(--red5),var(--red));-webkit-background-clip:text;background-clip:text;color:transparent}
h2{font:700 20px var(--display);letter-spacing:-.01em;margin:32px 0 12px}
p{color:var(--dim)}b{color:var(--text)}
code{font:12.5px var(--mono);background:var(--elevated);border:1px solid var(--line);border-radius:5px;padding:2px 6px;color:#e4e4e7;overflow-wrap:anywhere}
.panel,details,.card{background:rgba(18,18,22,.92);border:1px solid var(--line);border-radius:14px;transition:transform .42s var(--ease),border-color .35s,box-shadow .42s var(--ease)}
.panel:hover,.card:hover,details:hover{border-color:rgba(220,38,38,.55);box-shadow:0 20px 44px -18px rgba(220,38,38,.35)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:18px;margin:26px 0}
.card{display:flex;align-items:center;gap:16px;padding:18px;color:#fff;font:700 17px var(--display);min-width:0}
.card:hover{transform:translateY(-6px);color:#fff}
.card img,.card i{width:54px;height:54px;border-radius:14px;flex:none;border:1px solid var(--line)}
.card i{display:grid;place-items:center;background:linear-gradient(135deg,#7f1d1d,#450a0a);font-style:normal}
.card span{flex:1;min-width:0;overflow-wrap:anywhere;line-height:1.3}
.grid.two{grid-template-columns:repeat(auto-fit,minmax(min(420px,100%),1fr))}
.card em{font:normal 12px var(--mono);color:var(--red4)}
.panel{padding:22px}.panel h2{margin:0 0 4px}.panel>p{margin:0 0 6px;font-size:13px}.wide{grid-column:1/-1}
.module>div{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:28px}.module h2{margin:0}.module>p{margin:8px 0 14px;font-size:13px}.module form{margin:0}
.module{display:flex;flex-direction:column;align-items:stretch}.module .button{align-self:flex-start;margin-top:auto}.button.small{padding:8px 18px;font-size:13px}
button.switch{width:44px;height:24px;padding:0;border-radius:12px;background:#3f3f46;box-shadow:none;flex:none}button.switch::after{top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transform:none;transition:left .3s var(--ease)}
button.switch:hover{background:#52525b}button.switch[aria-checked=true]{background:var(--red)}button.switch[aria-checked=true]::after,button.switch[aria-checked=true]:hover::after{left:23px}button.switch:hover::after{left:3px}
.item{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:12px 0;border-bottom:1px solid var(--line)}.item>div:first-child{min-width:0;flex:1}.item p{margin:0;font-size:13px;overflow-wrap:anywhere}
.actions{display:flex;gap:8px;align-items:center;margin:0}.actions form{margin:0}.end{justify-content:flex-end;margin-top:18px}.button.quiet{background:var(--surface);border-color:var(--line);box-shadow:none}
button.small{padding:8px 16px;font-size:13px;margin-top:12px}.actions button.small{margin:0}
.checks{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:0 16px;max-height:360px;overflow:auto}
input[type=file]{display:block;margin-top:8px;font:13px Inter,system-ui,sans-serif;text-transform:none;letter-spacing:0;color:var(--dim);max-width:100%}
img.avatar{display:block;width:80px;height:80px;border-radius:50%;margin-top:8px}img.banner{display:block;width:100%;max-width:420px;border-radius:10px;margin-top:8px}
.panel+.panel{margin-top:14px}.grid .panel+.panel{margin-top:0}
.prose{font-size:14.5px;line-height:1.65}.panel.prose p{margin:0 0 12px;color:inherit;font-size:inherit}.prose ul{margin:0;padding-left:20px}.prose li{margin:0 0 8px}.prose>:last-child,.prose li:last-child{margin-bottom:0}
.fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:0 16px}.fields label:first-child{margin-top:16px}
.where{display:flex;align-items:center;gap:14px}.where img,.where i{width:48px;height:48px;border-radius:14px;border:1px solid var(--line)}.where i{display:grid;place-items:center;background:linear-gradient(135deg,#7f1d1d,#450a0a);font:700 18px var(--display);font-style:normal;color:#fff}
label{display:block;margin:16px 0 0;font:500 11.5px var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--dim)}
select,textarea,input[type=text],input[type=number]{display:block;width:100%;margin-top:7px;background:var(--base);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:11px 12px;font:14px Inter,system-ui,sans-serif;text-transform:none;letter-spacing:0;transition:border-color .25s,box-shadow .25s}
textarea{resize:vertical}
select:focus,textarea:focus,input:focus{outline:none;border-color:var(--red5);box-shadow:0 0 0 3px rgba(239,68,68,.18)}
label.check{display:flex;align-items:center;gap:12px;cursor:pointer;font:500 14px Inter,system-ui,sans-serif;text-transform:none;letter-spacing:0;color:var(--text)}
.check input{appearance:none;width:44px;height:24px;border-radius:12px;background:#27272a;position:relative;cursor:pointer;flex:none;transition:background .3s;margin:0}
.check input::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:transform .3s var(--ease)}
.check input:checked{background:var(--red)}.check input:checked::after{transform:translateX(20px)}.check input:focus-visible{box-shadow:0 0 0 3px rgba(239,68,68,.35)}
button,.button{position:relative;overflow:hidden;display:inline-flex;align-items:center;gap:10px;background:var(--red);color:#fff;border:1px solid transparent;border-radius:8px;padding:13px 24px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 10px 26px -10px rgba(220,38,38,.6);transition:transform .3s,background .3s}
button:hover,.button:hover{background:var(--red5);color:#fff;transform:translateY(-2px)}button:active,.button:active{transform:scale(.96)}
button::after,.button::after{content:"";position:absolute;top:0;left:-120%;width:80%;height:100%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.22),transparent);transform:skewX(-22deg);transition:left .65s var(--ease)}
button:hover::after,.button:hover::after{left:150%}
button.quiet{background:var(--surface);border-color:var(--line);box-shadow:none;color:#e4e4e7}button.quiet:hover{border-color:rgba(239,68,68,.45);background:var(--elevated)}
.save{position:sticky;bottom:24px;z-index:5;display:flex;justify-content:flex-end;margin:24px 0 0}
.save[hidden]{display:none}.save button{animation:up .35s var(--ease) both}
.saved{border:1px solid rgba(52,211,153,.4);background:rgba(6,78,59,.35);color:#a7f3d0;border-radius:10px;padding:11px 16px;font:500 13px var(--mono)}
details{padding:14px 18px;margin:10px 0}summary{cursor:pointer;color:var(--dim)}summary b{font-family:var(--display);margin-right:6px}
@media(max-width:560px){nav{gap:14px;font-size:13px}.brand span{display:none}.grid{grid-template-columns:1fr}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
`;

// The one script: Save shows only while the form differs from what is saved. Without scripts it always shows.
const SAVE_SCRIPT = `for(const form of document.forms){const bar=form.querySelector(".save");if(!bar)continue;const read=()=>new URLSearchParams([...new FormData(form)].filter(e=>typeof e[1]==="string")).toString();const fields=[...form.elements];
const saved=new URLSearchParams(fields.flatMap(f=>!f.name||f.type==="file"?[]:f.type==="checkbox"?(f.defaultChecked?[[f.name,f.value]]:[]):f.tagName==="SELECT"?[[f.name,([...f.options].find(o=>o.defaultSelected)||f.options[0]).value]]:[[f.name,f.defaultValue]])).toString();
const check=()=>{bar.hidden=read()===saved&&!fields.some(f=>f.type==="file"&&f.files.length)};form.addEventListener("input",check);form.addEventListener("change",check);addEventListener("pageshow",check);check()}`;

export function page(title: string, body: string, status = 200, eyebrow = "Discord bot"): Response {
  // The last word of the heading takes the red gradient.
  const words = escape(title).split(" ");
  const last = words.pop()!;
  const nonce = crypto.randomUUID().replaceAll("-", "");
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · BluzorDev</title>
<link rel="icon" href="${SITE}/favicon.ico">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&family=Space+Grotesk:wght@600;700&display=swap">
<style>${CSS}</style>
<header><div><a class="brand" href="${SITE}/home"><img src="${SITE}/verified.png" alt=""><span>Bluzor<b>Dev</b></span></a>
<nav><a href="${SITE}/home">Home</a><a href="${COMMANDS_URL}">Commands</a><a href="${DASHBOARD_LINK}">Dashboard</a></nav></div></header>
<main><p class="eyebrow">${escape(eyebrow)}</p><h1>${words.length ? `${words.join(" ")} ` : ""}<span>${last}</span></h1>${body}</main><script nonce="${nonce}">${SAVE_SCRIPT}</script></html>`, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src ${SITE} https://cdn.discordapp.com; form-action 'self'; frame-ancestors 'none'`,
    },
  });
}

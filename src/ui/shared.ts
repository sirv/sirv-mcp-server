/**
 * Shared chrome for every Sirv widget.
 *
 * Widgets run inside a sandboxed iframe in the host (ChatGPT, or any MCP Apps
 * compatible client) with a strict CSP, so everything must be inline: no CDN
 * scripts, no web fonts, no build step. Each component is a plain HTML string
 * that reads its data from window.openai.toolOutput.
 */

/** Design tokens + primitives shared by all widgets. Light and dark aware. */
export const BASE_CSS = `
:root {
  color-scheme: light dark;
  --sv-fg:#14161a; --sv-muted:#5b6472; --sv-line:#e4e8ee; --sv-card:#fff;
  --sv-bg:transparent; --sv-accent:#0a7cff; --sv-accent-fg:#fff; --sv-chip:#f1f4f8;
  --sv-radius:10px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --sv-fg:#e7eaee; --sv-muted:#98a2b0; --sv-line:#272d37; --sv-card:#171b22;
    --sv-chip:#1f242d;
  }
}
* { box-sizing:border-box; }
/* Without this, any rule that sets display (e.g. on a stage image) beats the
   hidden attribute and the element stays visible. */
[hidden] { display:none !important; }
body {
  margin:0; padding:0; background:var(--sv-bg); color:var(--sv-fg);
  font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  -webkit-font-smoothing:antialiased;
}
.sv-root { padding:2px; }
.sv-head { display:flex; align-items:baseline; gap:8px; margin:0 0 10px; flex-wrap:wrap; }
.sv-title { margin:0; font-size:14px; font-weight:650; }
.sv-sub { color:var(--sv-muted); font-size:12.5px; }
.sv-empty { padding:22px; text-align:center; color:var(--sv-muted); font-size:13px;
  border:1px dashed var(--sv-line); border-radius:var(--sv-radius); }
.sv-chip { display:inline-block; padding:2px 7px; border-radius:99px; background:var(--sv-chip);
  color:var(--sv-muted); font-size:11.5px; font-variant-numeric:tabular-nums; }
.sv-btn { padding:6px 11px; font:inherit; font-size:12.5px; font-weight:600; cursor:pointer;
  color:var(--sv-fg); background:var(--sv-card); border:1px solid var(--sv-line);
  border-radius:8px; }
.sv-btn:hover { border-color:var(--sv-accent); color:var(--sv-accent); }
.sv-btn--primary { background:var(--sv-accent); border-color:var(--sv-accent); color:var(--sv-accent-fg); }
.sv-btn--primary:hover { color:var(--sv-accent-fg); filter:brightness(1.06); }
.sv-mono { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; }
.sv-scroll { overflow-x:auto; -webkit-overflow-scrolling:touch; }
`;

/**
 * Bootstrap that wires a render(data) function to whichever host is running us.
 *
 * Two transports, because the ecosystem has two:
 *
 * 1. OpenAI Apps SDK (ChatGPT) - data arrives on `window.openai.toolOutput`,
 *    refreshed with an `openai:set_globals` event.
 * 2. MCP Apps / SEP-1865 (Claude and other MCP hosts) - JSON-RPC 2.0 over
 *    postMessage: the view sends `ui/initialize`, then
 *    `ui/notifications/initialized`, and the host pushes the result as
 *    `ui/notifications/tool-result` with `params.structuredContent`.
 *
 * The MCP Apps side has no way to pull a cached result, so the handshake has to
 * complete before the host sends one - hence initialising as early as possible
 * and rendering whenever data lands.
 */
export const BOOTSTRAP_JS = `
var SV_PROTOCOL = "2026-01-26";
var svRpcId = 0;
var svParent = null;
var svResult = null;
var svToolInput = null;
var svRender = null;

function svHost() { return window.openai || {}; }
function svData() {
  if (svResult) return svResult;
  var h = svHost();
  return h.toolOutput || h.output || null;
}
function svInput() { return svToolInput || svHost().toolInput || {}; }
function svState() { return svHost().widgetState || {}; }
function svSetState(next) {
  var h = svHost();
  if (typeof h.setWidgetState === "function") h.setWidgetState(next);
}

/** Fire-and-forget JSON-RPC to the MCP Apps host, if we have one. */
function svRpc(method, params) {
  if (!svParent) return false;
  try {
    svParent.postMessage({ jsonrpc: "2.0", id: ++svRpcId, method: method, params: params }, "*");
    return true;
  } catch (e) { return false; }
}

/** Ask the host to put a message in the conversation. */
function svSay(text) {
  var h = svHost();
  if (typeof h.sendFollowUpMessage === "function") { h.sendFollowUpMessage({ prompt: text }); return; }
  svRpc("ui/message", { role: "user", content: { type: "text", text: text } });
}

/** Open a URL through the host, since a sandboxed iframe cannot navigate. */
function svOpen(url) {
  if (svRpc("ui/open-link", { url: url })) return;
  try { window.open(url, "_blank", "noopener"); } catch (e) {}
}

/**
 * Copy text to the clipboard and report whether it really got there.
 *
 * Widgets run in a sandboxed iframe, where the host often has not granted
 * clipboard access: navigator.clipboard.writeText then rejects. The old code
 * ignored that and flashed "Copied" regardless. Fall back to the selection
 * based copy, which needs no permission, and only then report failure.
 */
function svCopy(text, done) {
  function viaSelection() {
    var ok = false;
    try {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      ok = document.execCommand("copy");
      document.body.removeChild(area);
    } catch (e) { ok = false; }
    done(ok);
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, viaSelection);
      return;
    }
  } catch (e) {}
  viaSelection();
}

/**
 * Wire a Copy button. When copying is impossible, select the text for the user
 * and tell them the keystroke, instead of claiming success.
 */
function svWireCopy(button, getText, textElement) {
  button.addEventListener("click", function () {
    svCopy(getText(), function (ok) {
      if (!ok && textElement && window.getSelection) {
        var range = document.createRange();
        range.selectNodeContents(textElement);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      var mac = /Mac|iPhone|iPad/.test((navigator && navigator.platform) || "");
      button.textContent = ok ? "Copied" : "Press " + (mac ? "Cmd" : "Ctrl") + "+C";
      setTimeout(function () { button.textContent = "Copy"; }, ok ? 1400 : 4000);
    });
  });
}

function svEsc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}

/**
 * A byte count the way the Sirv app writes it: decimal units (1 MB = 1,000,000
 * bytes) and two decimals, so 3,610,000 bytes is "3.61 MB" here and there.
 * One copy for every widget: the file browser had its own that divided by
 * 1024 and showed the same file as "3.4 MB". Whole values stay bare ("500 MB").
 * Returns "" when there is no usable number.
 */
function svBytes(n) {
  if (typeof n !== "number" || !isFinite(n) || n < 0) return "";
  var u = ["B","KB","MB","GB","TB","PB"], i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  if (i === 0) return Math.round(n) + " B";
  var r = Math.round(n * 100) / 100;
  // 999.996 rounds up to 1000 of this unit, which is 1 of the next.
  if (r >= 1000 && i < u.length - 1) { r = 1; i++; }
  return (r % 1 === 0 ? String(r) : r.toFixed(2)) + " " + u[i];
}

var svSettled = false;
var svPaintedKey = null;

/**
 * Write a status message WITHOUT destroying the widget's own markup - every
 * component renders into #sv-out, so clobbering the tree above it would make
 * the later real render throw.
 */
function svStatus(html) {
  var slot = document.getElementById("sv-out") || document.getElementById("sv-root");
  if (slot) slot.innerHTML = '<div class="sv-empty">' + html + "</div>";
}

/**
 * Paint, or show why we cannot yet. A widget whose data never arrives used to
 * leave the host showing a blank bordered box with no explanation; now it says
 * what it is waiting for, and eventually that it gave up.
 */
function svPaint() {
  if (!svRender) return;
  var data = svData();
  if (!data && !svSettled) {
    svStatus("Loading&hellip;");
    return;
  }
  // Hosts re-announce globals and results for reasons that have nothing to do
  // with our data (a resize, a theme change). Rendering again on those tears
  // down a live viewer - and with size reporting it never stops: render ->
  // new height -> host event -> render.
  var key = JSON.stringify([data, svState()]);
  if (svSettled && key === svPaintedKey) return;
  svPaintedKey = key;
  svSettled = true;
  try { svRender(data); } catch (e) {
    svStatus("Could not render this result.");
  }
}

/** If no host ever talks to us, say so rather than sitting blank forever. */
function svGiveUp() {
  if (svSettled || svData()) return;
  svSettled = true;
  svStatus("This view did not receive its data from the app.<br>The result is in the message above.");
}

function svOnHostMessage(event) {
  var msg = event && event.data;
  if (!msg || msg.jsonrpc !== "2.0") return;
  if (msg.method === "ui/notifications/tool-result") {
    var p = msg.params || {};
    svResult = p.structuredContent || p.content || null;
    svPaint();
  } else if (msg.method === "ui/notifications/tool-input") {
    svToolInput = (msg.params || {}).arguments || {};
  } else if (msg.method && msg.id !== undefined) {
    // A request expects a reply; left unanswered, the host sits waiting on this
    // view until its own timeout.
    if (!svParent) return;
    var known = msg.method === "ping" || msg.method === "ui/resource-teardown";
    svParent.postMessage(known
      ? { jsonrpc: "2.0", id: msg.id, result: {} }
      : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }, "*");
  } else if (msg.id === 1 && msg.result) {
    // ui/initialize answered - the host is live, complete the handshake.
    var ctx = msg.result.hostContext || {};
    if (ctx.theme) document.documentElement.style.colorScheme = ctx.theme;
    if (svParent) svParent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*");
    svWatchSize();
  }
}

var svLastHeight = 0;

/** Report content height, which is how an MCP Apps host sizes the iframe. */
function svReportSize() {
  if (!svParent) return;
  var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
  if (!height || height === svLastHeight) return;
  svLastHeight = height;
  svParent.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: height }
  }, "*");
}

function svWatchSize() {
  svReportSize();
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(svReportSize).observe(document.documentElement);
  }
}

function svBoot(render) {
  svRender = render;
  window.addEventListener("message", svOnHostMessage);
  window.addEventListener("openai:set_globals", svPaint);

  if (window.parent && window.parent !== window) {
    svParent = window.parent;
    svRpcId = 0;
    // These are MCP Apps' field names, not core MCP's clientInfo/capabilities.
    // A host validates this request: without appInfo it answers with an error,
    // never treats the view as initialized, and the user sees a timeout.
    svParent.postMessage({
      jsonrpc: "2.0", id: ++svRpcId, method: "ui/initialize",
      params: {
        appInfo: { name: "sirv-mcp-ui", version: "1" },
        appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
        protocolVersion: SV_PROTOCOL
      }
    }, "*");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", svPaint);
  } else {
    svPaint();
  }
  setTimeout(svGiveUp, 5000);
}
`;

/** Assemble one self-contained widget document. */
export function widgetHtml(options: {
  title: string;
  css: string;
  body: string;
  js: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${options.title}</title>
<style>${BASE_CSS}${options.css}</style>
</head>
<body>
<div class="sv-root" id="sv-root">${options.body}</div>
<script>${BOOTSTRAP_JS}${options.js}</script>
</body>
</html>`;
}

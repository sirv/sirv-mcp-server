import { widgetHtml } from "../shared.js";

/**
 * 360 spin viewer for sirv_get_spin_embed_code.
 *
 * The real viewer is sirv.js loaded from the account CDN. Hosts differ in how
 * strictly they sandbox third-party scripts, so this degrades in one step: if
 * sirv.js has not initialised shortly after load, the widget shows the embed
 * snippet with a copy button instead. Either way the user gets something useful.
 */
export const SPIN_HTML = widgetHtml({
  title: "Sirv 360 spin",
  css: `
.sv-viewer { position:relative; width:100%; height:340px; border:1px solid var(--sv-line);
  border-radius:var(--sv-radius); overflow:hidden; background:var(--sv-chip);
  display:flex; align-items:center; justify-content:center; }
.sv-fallback-gif { max-width:100%; max-height:100%; object-fit:contain; display:block; }
.sv-hint { margin:8px 0 0; font-size:12px; color:var(--sv-muted); text-align:center; }
.sv-code { margin:12px 0 0; padding:10px 12px; background:var(--sv-chip);
  border:1px solid var(--sv-line); border-radius:var(--sv-radius); }
.sv-code pre { margin:0; white-space:pre; overflow-x:auto; font-size:11.5px; line-height:1.5; }
.sv-codehead { display:flex; justify-content:space-between; align-items:center; gap:8px;
  margin:0 0 8px; font-size:11.5px; font-weight:600; color:var(--sv-muted); }
`,
  body: '<div id="sv-out"></div>',
  js: `
function svRenderSpin(data) {
  var root = document.getElementById("sv-out");
  if (!data || !data.src) {
    root.innerHTML = '<div class="sv-empty">No spin to display.</div>';
    return;
  }

  root.innerHTML =
    '<div class="sv-head"><h2 class="sv-title sv-mono">' + svEsc(data.filePath || data.src) + "</h2>" +
      '<span class="sv-chip">360 spin</span></div>' +
    '<div class="sv-viewer"><div class="Sirv" id="sv-spin" data-src="' + svEsc(data.src) +
      '" style="width:100%;height:100%"></div></div>' +
    '<p class="sv-hint" id="sv-hint">Loading the interactive viewer&hellip;</p>' +
    '<div class="sv-code" id="sv-embed" hidden>' +
      '<div class="sv-codehead"><span>Embed code</span>' +
        '<button class="sv-btn" id="sv-copy" type="button">Copy</button></div>' +
      "<pre class=\\"sv-mono\\">" + svEsc(data.embed || "") + "</pre></div>";

  document.getElementById("sv-copy").addEventListener("click", function () {
    if (navigator.clipboard) navigator.clipboard.writeText(data.embed || "");
    var btn = document.getElementById("sv-copy");
    btn.textContent = "Copied";
    setTimeout(function () { btn.textContent = "Copy"; }, 1400);
  });

  var settled = false;
  function fallback(message) {
    if (settled) return;
    settled = true;
    // Swap the dead viewer for Sirv's animated GIF of the same spin, so the
    // user still sees the rotation instead of an empty frame.
    var viewer = document.querySelector(".sv-viewer");
    if (viewer && data.animatedPreviewUrl) {
      viewer.innerHTML = '<img class="sv-fallback-gif" alt="' + svEsc(data.filePath || "360 spin") +
        '" src="' + svEsc(data.animatedPreviewUrl) + '">';
    } else if (viewer) {
      viewer.remove();
    }
    document.getElementById("sv-hint").textContent = message;
    document.getElementById("sv-embed").hidden = false;
  }

  if (!data.scriptUrl) {
    fallback("Paste this snippet into your page to embed the spin.");
    return;
  }

  var script = document.createElement("script");
  script.src = data.scriptUrl;
  script.async = true;
  script.onerror = function () {
    fallback("The viewer script could not load here. Use the embed code on your own page.");
  };
  document.head.appendChild(script);

  // sirv.js fills the placeholder once it initialises. A missing mount means
  // something removed it, which is a failure - never report success on it.
  setTimeout(function () {
    if (settled) return;
    var mount = document.getElementById("sv-spin");
    if (!mount || mount.children.length === 0) {
      fallback("Interactive preview is not available in this view. Use the embed code below.");
      return;
    }
    settled = true;
    document.getElementById("sv-hint").textContent = "Drag to rotate.";
    document.getElementById("sv-embed").hidden = false;
  }, 2500);
}

svBoot(svRenderSpin);
`,
});

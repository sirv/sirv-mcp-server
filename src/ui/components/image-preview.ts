import { widgetHtml } from "../shared.js";

/**
 * Live transformation preview for sirv_build_image_url. The controls rebuild
 * the CDN URL in the browser and let the image reload - which is exactly how
 * Sirv dynamic imaging works, so what the user sees is the real output, not a
 * simulation. Nothing here calls the API.
 */
export const IMAGE_PREVIEW_HTML = widgetHtml({
  title: "Sirv image URL",
  css: `
.sv-stage { display:flex; align-items:center; justify-content:center; padding:12px;
  min-height:180px; background:var(--sv-chip); border:1px solid var(--sv-line);
  border-radius:var(--sv-radius); overflow:hidden; }
.sv-stage img { max-width:100%; max-height:340px; display:block; border-radius:4px; }
.sv-imgerror { padding:18px; text-align:center; color:var(--sv-muted); font-size:13px; line-height:1.5; }
.sv-controls { display:grid; gap:10px 16px; margin:12px 0 0;
  grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); }
.sv-field { min-width:0; }
.sv-label { display:flex; justify-content:space-between; gap:8px; margin:0 0 4px;
  font-size:11.5px; font-weight:600; color:var(--sv-muted); }
.sv-label b { font-weight:600; color:var(--sv-fg); font-variant-numeric:tabular-nums; }
input[type=range] { width:100%; accent-color:var(--sv-accent); }
select { width:100%; padding:5px 7px; font:inherit; font-size:12.5px; color:var(--sv-fg);
  background:var(--sv-card); border:1px solid var(--sv-line); border-radius:7px; }
.sv-toggles { display:flex; gap:14px; align-items:center; flex-wrap:wrap; margin-top:6px; }
.sv-notes { margin:0 0 10px; padding:7px 10px; background:var(--sv-chip); border-radius:8px;
  font-size:12.5px; line-height:1.45; }
.sv-qhint { margin:6px 0 0; font-size:11.5px; color:var(--sv-muted); }
.sv-more { margin:8px 0 0; font-size:12.5px; }
.sv-more summary { cursor:pointer; color:var(--sv-muted); font-weight:600; font-size:11.5px; }
.sv-toggle { display:flex; align-items:center; gap:5px; font-size:12.5px; }
.sv-urlbar { display:flex; gap:8px; align-items:center; margin:12px 0 0; }
.sv-url { flex:1; min-width:0; padding:7px 9px; background:var(--sv-chip);
  border:1px solid var(--sv-line); border-radius:8px; overflow-x:auto;
  white-space:nowrap; }
`,
  body: '<div id="sv-out"></div>',
  js: `
var SV_FORMATS = ["", "optimal", "webp", "jpg", "png", "original"];

// Sirv's default quality when the URL has no q. The slider rests here, so an
// untouched preview keeps the clean URL the tool returned.
var SV_DEFAULT_Q = 80;

function svQualityLabel(q) { return q === 0 ? "original" : String(q); }

function svBuildUrl(data, overrides) {
  var params = new URLSearchParams();
  var base = data.query || {};
  Object.keys(base).forEach(function (k) { params.set(k, String(base[k])); });

  if (overrides.w) params.set("w", String(overrides.w)); else params.delete("w");
  // q=0 is a real Sirv setting (keep the source image's own quality), so it
  // must be written out. Only the default is left off, and only when the
  // original URL did not spell it out either.
  if (overrides.q === SV_DEFAULT_Q && base.q == null) params.delete("q");
  else params.set("q", String(overrides.q));
  if (overrides.format) params.set("format", overrides.format); else params.delete("format");
  if (overrides.grayscale) params.set("grayscale", "true");
  else if (base.grayscale !== "false") params.delete("grayscale");
  if (overrides.sharpen || base.sharpen != null) params.set("sharpen", String(overrides.sharpen)); else params.delete("sharpen");

  var qs = params.toString();
  return data.origin + (qs ? "?" + qs : "");
}

function svRenderPreview(data) {
  var root = document.getElementById("sv-out");
  if (!data || !data.url) {
    root.innerHTML = '<div class="sv-empty">No image URL to preview.</div>';
    return;
  }

  var previous = svState();
  var saved = previous.sourceUrl === data.url && previous.controls || {};
  var q0 = data.query || {};
  var state = {
    w: Number(saved.w != null ? saved.w : q0.w || 0) || 0,
    q: svNumber(saved.q != null ? saved.q : q0.q, SV_DEFAULT_Q),
    format: saved.format != null ? saved.format : (q0.format || ""),
    grayscale: saved.grayscale != null ? saved.grayscale : q0.grayscale === "true",
    sharpen: Number(saved.sharpen != null ? saved.sharpen : q0.sharpen || 0) || 0
  };

  root.innerHTML =
    '<div class="sv-head"><h2 class="sv-title sv-mono">' + svEsc(data.filePath || "") + "</h2>" +
      '<span class="sv-chip">' + svEsc(data.summary || "original") + "</span></div>" +
    // About the URL as it was built, so it goes once a control is moved.
    (data.notes && data.notes.length && saved.w == null
      ? '<p class="sv-notes" id="sv-notes">' + data.notes.map(svEsc).join("<br>") + "</p>" : "") +
    '<div class="sv-stage"><img id="sv-img" alt="Preview">' +
      '<div class="sv-imgerror" id="sv-imgerror" hidden>Sirv could not serve this image.<br>' +
      "Check that the file exists at this path on this account, or undo the last setting change.</div></div>" +
    '<div class="sv-controls">' +
      svField("w", "Width", "range", state.w, 'min="0" max="' + Math.max(3000, state.w) + '" step="1"', state.w ? state.w + " px" : "auto") +
      svField("q", "Quality", "range", state.q, 'min="0" max="' + Math.max(90, state.q) + '" step="1" title="0 keeps the original image quality"', svQualityLabel(state.q)) +
      svField("sharpen", "Sharpen", "range", state.sharpen, 'min="0" max="100" step="1"', state.sharpen ? String(state.sharpen) : "off") +
      '<div class="sv-field"><div class="sv-label"><span>Format</span></div>' +
        '<select id="sv-format">' + SV_FORMATS.map(function (f) {
          return '<option value="' + f + '"' + (f === state.format ? " selected" : "") + ">" +
            (f || "auto (AVIF/WebP)") + "</option>";
        }).join("") + "</select></div>" +
    "</div>" +
    '<p class="sv-qhint">Quality 0 = the original image quality.</p>' +
    '<details class="sv-more"' + (state.grayscale ? " open" : "") + "><summary>More</summary>" +
      '<div class="sv-toggles"><label class="sv-toggle"><input type="checkbox" id="sv-gray"' +
      (state.grayscale ? " checked" : "") + "> Grayscale</label></div></details>" +
    '<div class="sv-urlbar"><code class="sv-url sv-mono" id="sv-urltext"></code>' +
      '<button class="sv-btn sv-btn--primary" id="sv-copy" type="button">Copy</button></div>';

  var img = document.getElementById("sv-img");
  var urlText = document.getElementById("sv-urltext");

  var started = false;
  function apply() {
    var notes = document.getElementById("sv-notes");
    if (notes && started) notes.hidden = true;
    started = true;
    var url = svBuildUrl(data, state);
    img.src = url;
    urlText.textContent = url;
    svSetState({ sourceUrl: data.url, controls: state, url: url });
  }

  ["w", "q", "sharpen"].forEach(function (key) {
    var el = document.getElementById("sv-" + key);
    el.addEventListener("input", function () {
      state[key] = Number(el.value);
      var out = document.getElementById("sv-val-" + key);
      out.textContent = key === "q" ? svQualityLabel(state.q)
        : state[key] ? (key === "w" ? state[key] + " px" : String(state[key]))
        : (key === "sharpen" ? "off" : "auto");
      apply();
    });
  });
  document.getElementById("sv-format").addEventListener("change", function (e) {
    state.format = e.target.value; apply();
  });
  document.getElementById("sv-gray").addEventListener("change", function (e) {
    state.grayscale = e.target.checked; apply();
  });
  svWireCopy(document.getElementById("sv-copy"), function () {
    return svBuildUrl(data, state);
  }, urlText);

  // A missing file or a setting Sirv rejects used to leave the browser's
  // broken-image icon with no explanation.
  var problem = document.getElementById("sv-imgerror");
  img.addEventListener("error", function () {
    img.hidden = true;
    problem.hidden = false;
  });
  img.addEventListener("load", function () {
    img.hidden = false;
    problem.hidden = true;
  });

  apply();
}

/** A number from a saved or query value, where 0 is a value and not "missing". */
function svNumber(value, fallback) {
  if (value == null || value === "") return fallback;
  var n = Number(value);
  return isFinite(n) ? n : fallback;
}

function svField(id, label, type, value, attrs, display) {
  return '<div class="sv-field"><div class="sv-label"><span>' + label +
    '</span><b id="sv-val-' + id + '">' + svEsc(display) + "</b></div>" +
    '<input id="sv-' + id + '" type="' + type + '" value="' + svEsc(value) + '" ' + attrs + "></div>";
}

svBoot(svRenderPreview);
`,
});

import { widgetHtml } from "../shared.js";

/**
 * Asset browser for sirv_search_files and sirv_list_folder, switchable between
 * a thumbnail grid and a plain list of names and sizes. Thumbnails come
 * straight from the account's CDN with ?thumbnail=, so the widget never needs
 * the API or a proxy - the images are already public URLs.
 */
export const GALLERY_HTML = widgetHtml({
  title: "Sirv assets",
  css: `
.sv-grid { display:grid; gap:10px; grid-template-columns:repeat(auto-fill,minmax(120px,1fr)); }
.sv-tile { border:1px solid var(--sv-line); border-radius:var(--sv-radius); overflow:hidden;
  background:var(--sv-card); cursor:pointer; text-align:left; padding:0; font:inherit;
  color:inherit; display:flex; flex-direction:column; }
.sv-tile:hover { border-color:var(--sv-accent); }
.sv-tile:focus-visible { outline:2px solid var(--sv-accent); outline-offset:1px; }
.sv-thumb { position:relative; aspect-ratio:1; background:var(--sv-chip); display:flex;
  align-items:center; justify-content:center; overflow:hidden; }
.sv-thumb img { width:100%; height:100%; object-fit:cover; display:block; }
.sv-folder { width:42%; height:auto; color:var(--sv-muted); opacity:.75; }
.sv-ext { font-size:11px; font-weight:700; letter-spacing:.06em; color:var(--sv-muted); }
/* These must be block: as inline spans, overflow/ellipsis do not apply and the
   name ran straight into the size on one line. min-width:0 lets a flex child
   actually shrink instead of being sized by its longest word. */
.sv-meta { display:block; padding:7px 8px 8px; min-width:0; }
.sv-name { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;
  overflow:hidden; font-size:12px; font-weight:600; line-height:1.3;
  overflow-wrap:anywhere; }
.sv-dim { display:block; margin-top:3px; color:var(--sv-muted); font-size:11px; }
.sv-more { margin:12px 0 0; text-align:center; }
.sv-views { margin-left:auto; display:inline-flex; border:1px solid var(--sv-line);
  border-radius:8px; overflow:hidden; }
.sv-view { padding:4px 11px; border:0; background:transparent; font:inherit; font-size:12px;
  font-weight:600; color:var(--sv-muted); cursor:pointer; }
.sv-view + .sv-view { border-left:1px solid var(--sv-line); }
.sv-view[aria-pressed="true"] { background:var(--sv-chip); color:var(--sv-fg); }
.sv-view:focus-visible { outline:2px solid var(--sv-accent); outline-offset:-2px; }
.sv-list { border:1px solid var(--sv-line); border-radius:var(--sv-radius); overflow:hidden;
  background:var(--sv-card); }
.sv-row { display:flex; align-items:center; gap:10px; width:100%; padding:7px 10px; border:0;
  border-top:1px solid var(--sv-line); background:transparent; font:inherit; color:inherit;
  text-align:left; cursor:pointer; }
.sv-row:first-child { border-top:0; }
.sv-row:hover { background:var(--sv-chip); }
.sv-row:focus-visible { outline:2px solid var(--sv-accent); outline-offset:-2px; }
.sv-rkind { flex:none; width:40px; font-size:10px; font-weight:700; letter-spacing:.05em;
  color:var(--sv-muted); display:flex; align-items:center; }
.sv-rkind .sv-folder { width:18px; }
/* min-width:0 so a long name truncates instead of pushing the size off-screen. */
.sv-rname { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  font-size:13px; }
.sv-rcol { flex:none; width:72px; text-align:right; color:var(--sv-muted); font-size:12px;
  font-variant-numeric:tabular-nums; }
.sv-rdate { width:88px; }
@media (max-width:440px) { .sv-rdate { display:none; } }
`,
  body: '<div id="sv-out"></div>',
  js: `
var SV_FOLDER_SVG = '<svg class="sv-folder" viewBox="0 0 72 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
  '<path d="M34.5 3C37 5 37 6 43 6H59C65 6 68 6 70 8C72 10 72 13 72 19V51C72 57 72 60 70 62C68 64 65 64 59 64H13C7 64 4 64 2 62C1.19209e-07 60 0 57 0 51V13C0 7 1.19209e-07 4 2 2C4 0 6.71461 0 13 0H24C30 0 32 1 34.5 3Z" fill="currentColor"></path></svg>';

function svEncodePath(p) {
  return String(p).split("/").map(encodeURIComponent).join("/");
}
function svIsImage(item) {
  return /^image\\//.test(item.contentType || "") ||
    /\\.(jpe?g|png|gif|webp|avif|svg|bmp|tiff?)$/i.test(item.name || "");
}
// Sirv renders a still for these rather than serving the file itself:
// video -> JPEG poster, 3D model -> PNG render, spin -> animated GIF.
function svThumbUrl(base, item) {
  var p = base + svEncodePath(item.path);
  if (/\\.spin$/i.test(item.name || "")) return p + "?w=320&h=320&image=37&q=50";
  if (/\\.(mp4|mov|webm|m4v|avi|mkv|glb|gltf|usdz|pdf)$/i.test(item.name || "")) {
    return p + "?thumbnail=320&q=50";
  }
  if (svIsImage(item)) return p + "?thumbnail=320";
  return null;
}
function svExt(name) {
  var m = /\\.([a-z0-9]+)$/i.exec(name || "");
  return m ? m[1].toUpperCase() : "FILE";
}

var svView = null;
function svGalleryView() {
  return (svView || svState().view) === "list" ? "list" : "grid";
}
function svViewButton(view, label, current) {
  return '<button class="sv-view" type="button" data-view="' + view + '" aria-pressed="' +
    (view === current) + '">' + label + "</button>";
}
function svDate(value) {
  var d = value ? new Date(isNaN(Number(value)) ? value : Number(value)) : null;
  return d && !isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : "";
}

function svGridHtml(items, base) {
  var html = '<div class="sv-grid">';
  items.forEach(function (item, index) {
    var thumb;
    var thumbUrl = base ? svThumbUrl(base, item) : null;
    if (item.isDirectory) {
      thumb = SV_FOLDER_SVG;
    } else if (thumbUrl) {
      // Fall back to the extension badge if the preview does not come back.
      thumb = '<img loading="lazy" alt="' + svEsc(item.name) + '" src="' + svEsc(thumbUrl) +
        '" onerror="this.parentNode.innerHTML=\\'<span class=&quot;sv-ext&quot;>' +
        svEsc(svExt(item.name)) + '</span>\\'">';
    } else {
      thumb = '<span class="sv-ext">' + svEsc(svExt(item.name)) + "</span>";
    }
    var sub = item.isDirectory ? "folder" : svBytes(item.size) || svExt(item.name);
    // title= so a name too long for two lines is still readable on hover.
    html += '<button class="sv-tile" type="button" data-index="' + index +
      '" title="' + svEsc(item.path) + '">' +
      '<span class="sv-thumb">' + thumb + "</span>" +
      '<span class="sv-meta"><span class="sv-name">' + svEsc(item.name) + "</span>" +
      '<span class="sv-dim">' + svEsc(sub) + "</span></span></button>";
  });
  return html + "</div>";
}

// Names and sizes only, no images: for scanning or copying a folder's contents.
function svListHtml(items) {
  var html = '<div class="sv-list">';
  items.forEach(function (item, index) {
    html += '<button class="sv-row" type="button" data-index="' + index +
      '" title="' + svEsc(item.path) + '">' +
      '<span class="sv-rkind">' + (item.isDirectory ? SV_FOLDER_SVG : svEsc(svExt(item.name))) + "</span>" +
      '<span class="sv-rname">' + svEsc(item.name) + "</span>" +
      '<span class="sv-rcol sv-rdate">' + svEsc(svDate(item.mtime)) + "</span>" +
      '<span class="sv-rcol">' + svEsc(item.isDirectory ? "folder" : svBytes(item.size)) + "</span></button>";
  });
  return html + "</div>";
}

function svRenderGallery(data) {
  var root = document.getElementById("sv-out");
  if (!data || !Array.isArray(data.items) || (data.items.length === 0 && !data.continuation)) {
    root.innerHTML = '<div class="sv-empty">No matching files.</div>';
    return;
  }

  var base = data.cdnBase || "";
  var head = data.source === "folder"
    ? 'Contents of <span class="sv-mono">' + svEsc(data.dirname || "/") + "</span>"
    : "Search results";
  var counts = data.total && data.total > data.items.length
    ? data.items.length + " of " + data.total
    : String(data.items.length);

  var view = svGalleryView();
  var html = '<div class="sv-head"><h2 class="sv-title">' + head + "</h2>" +
    '<span class="sv-chip">' + svEsc(counts) + "</span>" +
    '<span class="sv-views" role="group" aria-label="View">' +
      svViewButton("grid", "Grid", view) + svViewButton("list", "List", view) +
    "</span></div>";

  html += view === "list" ? svListHtml(data.items) : svGridHtml(data.items, base);

  if (data.continuation) {
    html += '<div class="sv-more"><button class="sv-btn" id="sv-next" type="button">' +
      "Load the next page</button></div>";
  }

  root.innerHTML = html;

  root.querySelectorAll(".sv-view").forEach(function (el) {
    el.addEventListener("click", function () {
      var next = el.getAttribute("data-view");
      if (next === svGalleryView()) return;
      svView = next;
      // Remembered by hosts that keep widget state; the local variable covers
      // the ones that do not.
      svSetState(Object.assign({}, svState(), { view: next }));
      svRenderGallery(data);
    });
  });

  root.querySelectorAll("[data-index]").forEach(function (el) {
    el.addEventListener("click", function () {
      var item = data.items[Number(el.getAttribute("data-index"))];
      if (!item) return;
      svSetState(Object.assign({}, svState(), { selected: item.path }));
      svSay(item.isDirectory
        ? "List the contents of " + item.path
        : "Show me the details for " + item.path);
    });
  });

  var next = document.getElementById("sv-next");
  if (next) {
    next.addEventListener("click", function () {
      svSay("Show the next page of " + (data.dirname || "/") + " (continuation " + data.continuation + ")");
    });
  }
}

svBoot(svRenderGallery);
`,
});

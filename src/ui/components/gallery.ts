import { widgetHtml } from "../shared.js";

/**
 * Asset grid for sirv_search_files and sirv_list_folder. Thumbnails come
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
`,
  body: '<div id="sv-out"></div>',
  js: `
var SV_FOLDER_SVG = '<svg class="sv-folder" viewBox="0 0 72 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
  '<path d="M34.5 3C37 5 37 6 43 6H59C65 6 68 6 70 8C72 10 72 13 72 19V51C72 57 72 60 70 62C68 64 65 64 59 64H13C7 64 4 64 2 62C1.19209e-07 60 0 57 0 51V13C0 7 1.19209e-07 4 2 2C4 0 6.71461 0 13 0H24C30 0 32 1 34.5 3Z" fill="currentColor"></path></svg>';

function svBytes(n) {
  if (typeof n !== "number" || !isFinite(n) || n < 0) return "";
  var u = ["B","KB","MB","GB","TB"], i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)) + " " + u[i];
}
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

function svRenderGallery(data) {
  var root = document.getElementById("sv-out");
  if (!data || !Array.isArray(data.items) || data.items.length === 0) {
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

  var html = '<div class="sv-head"><h2 class="sv-title">' + head + "</h2>" +
    '<span class="sv-chip">' + svEsc(counts) + "</span></div>";

  html += '<div class="sv-grid">';
  data.items.forEach(function (item, index) {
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
  html += "</div>";

  if (data.continuation) {
    html += '<div class="sv-more"><button class="sv-btn" id="sv-next" type="button">' +
      "Load the next page</button></div>";
  }

  root.innerHTML = html;

  root.querySelectorAll(".sv-tile").forEach(function (el) {
    el.addEventListener("click", function () {
      var item = data.items[Number(el.getAttribute("data-index"))];
      if (!item) return;
      svSetState({ selected: item.path });
      svSay(item.isDirectory
        ? "List the contents of " + item.path
        : "Show me the details for " + item.path);
    });
  });

  var next = document.getElementById("sv-next");
  if (next) {
    next.addEventListener("click", function () {
      svSay("Show the next page of results (continuation " + data.continuation + ")");
    });
  }
}

svBoot(svRenderGallery);
`,
});

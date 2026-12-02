import { widgetHtml } from "../shared.js";

/**
 * Storage and bandwidth summary for sirv_get_usage. Charts are hand-drawn SVG -
 * no charting library, so the widget stays inside the sandbox CSP and weighs
 * nothing.
 */
export const USAGE_HTML = widgetHtml({
  title: "Sirv usage",
  css: `
.sv-cards { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); }
.sv-card { padding:14px; border:1px solid var(--sv-line); border-radius:var(--sv-radius);
  background:var(--sv-card); }
.sv-cardhead { margin:0 0 10px; font-size:12px; font-weight:650; color:var(--sv-muted);
  text-transform:uppercase; letter-spacing:.05em; }
.sv-donut { display:flex; align-items:center; gap:14px; }
.sv-big { font-size:19px; font-weight:680; font-variant-numeric:tabular-nums; }
.sv-note { margin-top:3px; font-size:12px; color:var(--sv-muted); }
.sv-bars { display:block; width:100%; height:110px; }
.sv-bars rect { fill:var(--sv-accent); opacity:.85; }
.sv-bars rect:hover { opacity:1; }
.sv-axis { fill:var(--sv-muted); font-size:9px; }
`,
  body: '<div id="sv-out"></div>',
  js: `
function svBytes(n) {
  if (typeof n !== "number" || !isFinite(n) || n < 0) return "n/a";
  var u = ["B","KB","MB","GB","TB","PB"], i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)) + " " + u[i];
}

function svDonut(fraction) {
  var r = 30, c = 2 * Math.PI * r;
  var used = Math.max(0, Math.min(1, fraction)) * c;
  return '<svg width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">' +
    '<circle cx="38" cy="38" r="' + r + '" fill="none" stroke="var(--sv-line)" stroke-width="9"/>' +
    '<circle cx="38" cy="38" r="' + r + '" fill="none" stroke="var(--sv-accent)" stroke-width="9"' +
      ' stroke-linecap="round" stroke-dasharray="' + used.toFixed(1) + " " + c.toFixed(1) + '"' +
      ' transform="rotate(-90 38 38)"/></svg>';
}

function svBars(series) {
  var w = 300, h = 110, pad = 14, n = series.length;
  var max = series.reduce(function (m, p) { return Math.max(m, p.bytes || 0); }, 0) || 1;
  var slot = (w - pad * 2) / n;
  var bw = Math.max(1, Math.min(slot - 2, 26));
  var bars = series.map(function (p, i) {
    var bh = Math.max(1, ((p.bytes || 0) / max) * (h - pad * 2));
    var x = pad + i * slot + (slot - bw) / 2;
    return '<rect x="' + x.toFixed(1) + '" y="' + (h - pad - bh).toFixed(1) +
      '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2">' +
      "<title>" + svEsc(p.label) + ": " + svBytes(p.bytes) + "</title></rect>";
  }).join("");
  var first = series[0], last = series[n - 1];
  var labels = n > 1
    ? '<text class="sv-axis" x="' + pad + '" y="' + (h - 2) + '">' + svEsc(first.label) + "</text>" +
      '<text class="sv-axis" x="' + (w - pad) + '" y="' + (h - 2) + '" text-anchor="end">' +
      svEsc(last.label) + "</text>"
    : "";
  return '<svg class="sv-bars" viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none">' +
    bars + labels + "</svg>";
}

function svRenderUsage(data) {
  var root = document.getElementById("sv-out");
  if (!data || (!data.storage && !data.transfer)) {
    root.innerHTML = '<div class="sv-empty">No usage figures returned.</div>';
    return;
  }

  var html = '<div class="sv-cards">';

  if (data.storage) {
    var s = data.storage;
    var frac = s.total ? s.used / s.total : 0;
    html += '<div class="sv-card"><div class="sv-cardhead">Storage</div><div class="sv-donut">' +
      svDonut(frac) + "<div><div class=\\"sv-big\\">" + svEsc(svBytes(s.used)) + "</div>" +
      '<div class="sv-note">' +
        (s.total ? "of " + svBytes(s.total) + " (" + Math.round(frac * 100) + "%)" : "used") +
      "</div>" +
      (s.files != null ? '<div class="sv-note">' + Number(s.files).toLocaleString() + " files</div>" : "") +
      "</div></div></div>";
  }

  if (data.transfer) {
    var t = data.transfer;
    html += '<div class="sv-card"><div class="sv-cardhead">Data transfer</div>' +
      '<div class="sv-big">' + svEsc(svBytes(t.total)) + "</div>" +
      '<div class="sv-note">' + svEsc(t.from || "") +
        (t.to ? " &rarr; " + svEsc(t.to) : "") + "</div>" +
      (Array.isArray(t.series) && t.series.length ? svBars(t.series) : "") +
      "</div>";
  }

  html += "</div>";
  root.innerHTML = html;
}

svBoot(svRenderUsage);
`,
});

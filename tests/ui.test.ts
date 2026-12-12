import vm from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { ok, withImage } from "../src/tools/result.js";
import { WIDGETS, widgetMeta, widgetsEnabled } from "../src/ui/index.js";
import {
  galleryFromReaddir,
  galleryFromSearch,
  sortGalleryItems,
  usagePayload,
} from "../src/ui/payloads.js";

const CDN = "https://demo.sirv.com";

describe("gallery payloads", () => {
  it("normalizes a flat search response", () => {
    const payload = galleryFromSearch(
      {
        total: 42,
        hits: [
          { filename: "/a/look.jpg", contentType: "image/jpeg", size: 1234 },
          { filename: "/a/sub", isDirectory: true },
        ],
      },
      CDN,
      "extension:.jpg",
    );

    expect(payload.total).toBe(42);
    expect(payload.cdnBase).toBe(CDN);
    // Folders sort ahead of files - see the "gallery ordering" block below.
    expect(payload.items).toEqual([
      {
        path: "/a/sub",
        name: "sub",
        isDirectory: true,
        contentType: undefined,
        size: undefined,
        mtime: undefined,
      },
      {
        path: "/a/look.jpg",
        name: "look.jpg",
        isDirectory: false,
        contentType: "image/jpeg",
        size: 1234,
        mtime: undefined,
      },
    ]);
  });

  it("unwraps an Elasticsearch-style nested response", () => {
    const payload = galleryFromSearch(
      { hits: { total: { value: 7 }, hits: [{ _source: { filename: "/x.png", size: 10 } }] } },
      CDN,
      "q",
    );
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]?.path).toBe("/x.png");
  });

  it("joins bare readdir filenames onto the folder path", () => {
    const payload = galleryFromReaddir(
      {
        contents: [
          { filename: "hero.jpg", contentType: "image/jpeg", size: 5 },
          { filename: "raw", isDirectory: true },
        ],
        continuation: "next",
      },
      CDN,
      "/aw26",
    );

    expect(payload.items.map((i) => i.path)).toEqual(["/aw26/raw", "/aw26/hero.jpg"]);
    expect(payload.continuation).toBe("next");
    expect(payload.dirname).toBe("/aw26");
  });

  it("degrades to an empty list rather than throwing on junk", () => {
    for (const junk of [null, undefined, "a string", 42, [], { unexpected: true }]) {
      const payload = galleryFromSearch(junk, undefined, "q");
      expect(payload.items).toEqual([]);
      expect(payload.cdnBase).toBeNull();
    }
  });

  it("skips entries with no usable path", () => {
    const payload = galleryFromSearch(
      { hits: [{ size: 1 }, null, "x", { filename: "/ok.jpg" }] },
      CDN,
      "q",
    );
    expect(payload.items.map((i) => i.path)).toEqual(["/ok.jpg"]);
  });
});

// Fixtures are real responses from the Sirv API (values trimmed), because the
// first version of these parsers was written against guessed shapes and showed
// "0 B" of transfer for an account that had served hundreds of megabytes.
describe("usage payload", () => {
  const STORAGE = {
    plan: 500000000,
    burstable: 5000000000,
    extra: 0,
    used: 126149154,
    files: 413,
    quotaExceededDate: null,
  };
  const TRANSFER = {
    "1794268800000": { total: { count: 30, size: 1000 } },
    "1794096000000": { total: { count: 881, size: 5120840 } },
    "1794182400000": { total: { count: 12, size: 250 } },
  };

  it("takes the storage allowance from plan + extra, not the burst buffer", () => {
    expect(usagePayload(STORAGE, undefined).storage).toEqual({
      used: 126149154,
      total: 500000000,
      files: 413,
    });
    expect(usagePayload({ ...STORAGE, extra: 250000000 }, undefined).storage?.total).toBe(
      750000000,
    );
  });

  it("sums Sirv's per-day transfer records, which carry no period total", () => {
    const transfer = usagePayload(undefined, TRANSFER).transfer;
    expect(transfer?.total).toBe(5120840 + 250 + 1000);
    expect(transfer?.requests).toBe(881 + 12 + 30);
    expect(transfer?.series).toEqual([
      { label: "2026-11-08", bytes: 5120840 },
      { label: "2026-11-09", bytes: 250 },
      { label: "2026-11-10", bytes: 1000 },
    ]);
    expect(transfer?.from).toBe("2026-11-08");
    expect(transfer?.to).toBe("2026-11-10");
  });

  it("shows no transfer figure, rather than zero, for a shape it cannot read", () => {
    expect(
      usagePayload(undefined, { stats: [{ date: "2026-07-01", size: 100 }] }).transfer,
    ).toBeNull();
    expect(usagePayload(undefined, {}).transfer).toBeNull();
    const payload = usagePayload("nope", 12);
    expect(payload.storage).toBeNull();
    expect(payload.transfer).toBeNull();
  });
});

// The parser being right is not enough: what reaches the user is the rendered
// widget. This runs the real widget script against a real-shaped payload.
describe("usage widget rendering", () => {
  it("shows the transfer total, request count and allowance in Sirv's decimal units", () => {
    const html = WIDGETS.usage.html;
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
    const out = { innerHTML: "" };
    const context = vm.createContext({
      window: {
        addEventListener() {},
        openai: {
          toolOutput: usagePayload(
            { plan: 100e9, extra: 0, used: 6.674e9, files: 6835 },
            { "1794096000000": { total: { count: 3272, size: 126_150_000 } } },
          ),
        },
      },
      document: {
        readyState: "complete",
        documentElement: { style: {} },
        getElementById: (id: string) => (id === "sv-out" ? out : null),
        addEventListener() {},
      },
      setTimeout: () => 0,
    });
    vm.runInContext(script, context);
    const text = out.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    // Two decimals like the Sirv app; a whole allowance stays "100 GB".
    expect(text).toContain("6.67 GB");
    expect(text).toContain("of 100 GB (7%)");
    expect(text).toContain("6,835 files");
    expect(text).toContain("126.15 MB");
    expect(text).toContain("3,272 requests");
    expect(text).not.toContain("0 B");
  });
});

describe("widget wiring", () => {
  it("every widget is a self-contained document with no external subresources", () => {
    for (const widget of Object.values(WIDGETS)) {
      expect(widget.html.startsWith("<!doctype html>")).toBe(true);
      expect(widget.uri.startsWith("ui://sirv/")).toBe(true);
      // No <script src>, <link href> or @import: the sandbox CSP would block them.
      expect(widget.html).not.toMatch(/<script[^>]+src=/i);
      expect(widget.html).not.toMatch(/<link[^>]+href=/i);
      expect(widget.html).not.toMatch(/@import/i);
    }
  });

  it("emits both the MCP Apps key and the OpenAI alias", () => {
    const meta = widgetMeta("gallery");
    expect((meta?.ui as { resourceUri: string }).resourceUri).toBe(WIDGETS.gallery.uri);
    expect(meta?.["openai/outputTemplate"]).toBe(WIDGETS.gallery.uri);
  });

  it("can be switched off entirely", () => {
    expect(widgetsEnabled({ SIRV_MCP_WIDGETS: "off" })).toBe(false);
    expect(widgetsEnabled({})).toBe(true);
  });
});

describe("widget resource _meta over the wire", () => {
  async function connect() {
    const server = createServer({
      clientId: "id",
      clientSecret: "secret",
      baseUrl: "https://api.sirv.com/v2",
    });
    const client = new Client({ name: "test", version: "0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  const DOMAINS = ["https://*.sirv.com", "https://*.sirvcdn.com"];

  const expectCsp = (meta: unknown) => {
    const ui = (meta as { ui?: Record<string, unknown> } | undefined)?.ui;
    const csp = ui?.csp as Record<string, string[]> | undefined;
    // Nested, per the MCP Apps spec...
    expect(csp?.resourceDomains).toEqual(DOMAINS);
    // The spin viewer fetches its frame list from the account domain; with no
    // connect domains Claude's sandbox blocked those requests.
    expect(csp?.connectDomains).toEqual(DOMAINS);
    // ...and flat on `ui`, which is where the Apps SDK docs put it. Emitting
    // only the nested form is what made ChatGPT report "CSP off".
    expect(ui?.resourceDomains).toEqual(DOMAINS);
    expect(ui?.connectDomains).toEqual(DOMAINS);
    // ChatGPT reads the same declaration under its own snake_case key.
    expect((meta as Record<string, unknown>)["openai/widgetCSP"]).toEqual({
      connect_domains: DOMAINS,
      resource_domains: DOMAINS,
    });
  };

  it("declares the sandbox CSP on the resources/list entry", async () => {
    const client = await connect();
    const { resources } = await client.listResources();
    const gallery = resources.find((r) => r.uri === WIDGETS.gallery.uri);
    expect(gallery).toBeDefined();
    expectCsp(gallery?._meta);
  });

  // Hosts read the declaration off the contents item they are about to render,
  // so a listing-only declaration leaves the widget sandboxed with no domains.
  it("repeats it on the resources/read contents item", async () => {
    const client = await connect();
    const { contents } = await client.readResource({ uri: WIDGETS.gallery.uri });
    expect(contents).toHaveLength(1);
    expect(contents[0]?.mimeType).toBe("text/html;profile=mcp-app");
    expectCsp(contents[0]?._meta);
  });
});

describe("image content blocks", () => {
  // A markdown image URL is only a link: Claude Desktop shows a click-to-load
  // "Show Image" placeholder rather than fetching a remote host. Real image
  // bytes in the result are displayed outright.
  it("puts the image first so the host leads with it", () => {
    const base = ok({ a: 1 });
    const withPic = withImage(base, { type: "image", data: "AAA=", mimeType: "image/gif" });
    expect(withPic.content[0]).toEqual({ type: "image", data: "AAA=", mimeType: "image/gif" });
    expect(withPic.content[1]?.type).toBe("text");
  });

  it("leaves the original result untouched", () => {
    const base = ok({ a: 1 });
    withImage(base, { type: "image", data: "AAA=", mimeType: "image/gif" });
    expect(base.content).toHaveLength(1);
  });
});

describe("gallery ordering", () => {
  const item = (name: string, isDirectory = false) => ({ path: `/${name}`, name, isDirectory });

  it("puts folders before files", () => {
    const sorted = sortGalleryItems([item("b.jpg"), item("a-folder", true), item("a.jpg")]);
    expect(sorted.map((i) => i.name)).toEqual(["a-folder", "a.jpg", "b.jpg"]);
  });

  it("orders numbers naturally, not lexically", () => {
    const sorted = sortGalleryItems([item("file10"), item("file2"), item("file1")]);
    expect(sorted.map((i) => i.name)).toEqual(["file1", "file2", "file10"]);
  });

  it("ignores case", () => {
    const sorted = sortGalleryItems([item("Zebra"), item("apple"), item("Banana")]);
    expect(sorted.map((i) => i.name)).toEqual(["apple", "Banana", "Zebra"]);
  });

  it("does not mutate the input", () => {
    const input = [item("b"), item("a")];
    sortGalleryItems(input);
    expect(input.map((i) => i.name)).toEqual(["b", "a"]);
  });

  it("sorts a folder listing", () => {
    const payload = galleryFromReaddir(
      {
        contents: [
          { filename: "z.jpg" },
          { filename: "sub", isDirectory: true },
          { filename: "a.jpg" },
        ],
      },
      CDN,
      "/x",
    );
    expect(payload.items.map((i) => i.name)).toEqual(["sub", "a.jpg", "z.jpg"]);
  });

  it("leaves search results alone when an explicit sort was requested", () => {
    const raw = { hits: [{ filename: "/z.jpg" }, { filename: "/a.jpg" }] };
    expect(galleryFromSearch(raw, CDN, "q").items.map((i) => i.name)).toEqual(["a.jpg", "z.jpg"]);
    expect(galleryFromSearch(raw, CDN, "q", { sorted: false }).items.map((i) => i.name)).toEqual([
      "z.jpg",
      "a.jpg",
    ]);
  });
});

describe("gallery views", () => {
  const data = {
    kind: "gallery",
    source: "folder",
    dirname: "/demo",
    cdnBase: "https://demo.sirv.com",
    total: 3,
    items: [
      { path: "/demo/sub", name: "sub", isDirectory: true },
      {
        path: "/demo/look.jpg",
        name: "look.jpg",
        isDirectory: false,
        // The file from the bug report: Sirv calls it 3.61 MB. Dividing by
        // 1024 showed it as "3.4 MB".
        size: 3_610_000,
        mtime: "2026-11-20T10:11:00.000Z",
      },
      { path: "/demo/notes.txt", name: "notes.txt", isDirectory: false, size: 912 },
    ],
  };

  function render(widgetState: Record<string, unknown>) {
    const html = WIDGETS.gallery.html;
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
    const out = { innerHTML: "", querySelectorAll: () => [] };
    const context = vm.createContext({
      window: { addEventListener() {}, openai: { toolOutput: data, widgetState } },
      document: {
        readyState: "complete",
        documentElement: { style: {} },
        getElementById: (id: string) => (id === "sv-out" ? out : null),
        addEventListener() {},
      },
      setTimeout: () => 0,
    });
    vm.runInContext(script, context);
    return out.innerHTML;
  }

  it("shows file sizes in Sirv's decimal units in the grid too", () => {
    const text = render({}).replace(/<[^>]+>/g, " ");
    expect(text).toContain("3.61 MB");
    expect(text).not.toContain("3.4 MB");
  });

  it("opens as a thumbnail grid and offers both views", () => {
    const html = render({});
    expect(html).toContain('class="sv-grid"');
    expect(html).toContain("<img");
    expect(html).toMatch(/data-view="grid" aria-pressed="true"/);
    expect(html).toMatch(/data-view="list" aria-pressed="false"/);
  });

  // The list is for scanning or copying a folder's contents: every name with
  // its size and date, and no images to load.
  it("shows names, dates and sizes without images in list view", () => {
    const html = render({ view: "list" });
    expect(html).toContain('class="sv-list"');
    expect(html).not.toContain("<img");
    expect(html).toMatch(/data-view="list" aria-pressed="true"/);
    const text = html
      .replace(/<svg.*?<\/svg>/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    expect(text).toContain("sub folder");
    expect(text).toContain("JPG look.jpg 2026-11-20 3.61 MB");
    expect(text).toContain("TXT notes.txt 912 B");
  });
});

describe("image preview", () => {
  /** The widget's own URL builder, run outside a browser. */
  function previewUrl(query: Record<string, string>, controls: Record<string, unknown>): string {
    const html = WIDGETS.imagePreview.html;
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
    const context = vm.createContext({
      window: { addEventListener() {} },
      document: {
        readyState: "complete",
        documentElement: { style: {} },
        getElementById: () => null,
        addEventListener() {},
      },
      setTimeout: () => 0,
      URLSearchParams,
      input: { data: { origin: "https://demo.sirv.com/look.jpg", query }, controls },
    });
    vm.runInContext(script, context);
    return vm.runInContext("svBuildUrl(input.data, input.controls)", context) as string;
  }
  const controls = { w: 400, q: 80, format: "", grayscale: false, sharpen: 0 };

  // Sirv serves quality 80 when the URL has no q, so the slider resting at 80
  // must not add a parameter the tool did not put there.
  it("leaves the URL alone while quality rests at Sirv's default", () => {
    expect(previewUrl({ w: "400" }, controls)).toBe("https://demo.sirv.com/look.jpg?w=400");
    // ...but keeps a q=80 the user asked for explicitly.
    expect(previewUrl({ w: "400", q: "80" }, controls)).toBe(
      "https://demo.sirv.com/look.jpg?w=400&q=80",
    );
  });

  // q=0 is a real setting: Sirv keeps the source image's own quality. Dropping
  // the parameter instead would silently serve quality 80.
  it("writes q=0 for the original quality and other values as given", () => {
    expect(previewUrl({ w: "400" }, { ...controls, q: 0 })).toBe(
      "https://demo.sirv.com/look.jpg?w=400&q=0",
    );
    expect(previewUrl({ w: "400" }, { ...controls, q: 90 })).toBe(
      "https://demo.sirv.com/look.jpg?w=400&q=90",
    );
  });

  it("offers Sharpen instead of Blur, and leaves a blur the tool set untouched", () => {
    expect(previewUrl({ w: "400", blur: "20" }, { ...controls, sharpen: 30 })).toBe(
      "https://demo.sirv.com/look.jpg?w=400&blur=20&sharpen=30",
    );
    const html = WIDGETS.imagePreview.html;
    expect(html).toContain('svField("sharpen", "Sharpen"');
    expect(html).not.toContain('"Blur"');
  });

  it("stops the quality slider at 90 and keeps Grayscale under More", () => {
    const html = WIDGETS.imagePreview.html;
    expect(html).toContain('min="0" max="90" step="5"');
    expect(html).toContain("Quality 0 = the original image quality.");
    expect(html).toMatch(/<details class="sv-more".*<summary>More<\/summary>.*Grayscale/s);
  });

  it("has a message for an image that fails to load, hidden until needed", () => {
    const html = WIDGETS.imagePreview.html;
    expect(html).toContain('id="sv-imgerror" hidden');
    expect(html).toContain("Sirv could not serve this image");
    // The stage image sets display, which would otherwise beat `hidden`.
    expect(html).toContain("[hidden] { display:none !important; }");
  });
});

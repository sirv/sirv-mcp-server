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

describe("usage payload", () => {
  it("derives the quota from used + remaining when no total is given", () => {
    const payload = usagePayload({ used: 100, remaining: 300, files: 9 }, undefined);
    expect(payload.storage).toEqual({ used: 100, total: 400, files: 9 });
    expect(payload.transfer).toBeNull();
  });

  it("builds a transfer series and sums it when no total is given", () => {
    const payload = usagePayload(undefined, {
      from: "2026-07-01",
      to: "2026-07-03",
      stats: [
        { date: "2026-07-01T00:00:00Z", size: 100 },
        { date: "2026-07-02T00:00:00Z", size: 200 },
      ],
    });
    expect(payload.transfer?.total).toBe(300);
    expect(payload.transfer?.series).toEqual([
      { label: "2026-07-01", bytes: 100 },
      { label: "2026-07-02", bytes: 200 },
    ]);
  });

  it("returns nulls rather than throwing on unrecognised shapes", () => {
    const payload = usagePayload("nope", 12);
    expect(payload.storage).toBeNull();
    expect(payload.transfer).toBeNull();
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
    expect(csp?.connectDomains).toEqual([]);
    // ...and flat on `ui`, which is where the Apps SDK docs put it. Emitting
    // only the nested form is what made ChatGPT report "CSP off".
    expect(ui?.resourceDomains).toEqual(DOMAINS);
    expect(ui?.connectDomains).toEqual([]);
    // ChatGPT reads the same declaration under its own snake_case key.
    expect((meta as Record<string, unknown>)["openai/widgetCSP"]).toEqual({
      connect_domains: [],
      resource_domains: ["https://*.sirv.com", "https://*.sirvcdn.com"],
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

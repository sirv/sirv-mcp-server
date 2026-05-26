import { describe, expect, it } from "vitest";
import { buildImageUrl, cdnBase, encodePath, imageParams } from "../src/url.js";

describe("cdnBase", () => {
  it("builds the default sirv.com domain from an alias", () => {
    expect(cdnBase({ accountAlias: "demo" })).toBe("https://demo.sirv.com");
  });

  it("accepts a full URL override and strips trailing slashes", () => {
    expect(cdnBase({ accountAlias: "demo" }, "https://cdn.example.com/")).toBe(
      "https://cdn.example.com",
    );
  });

  it("returns undefined when no alias is available", () => {
    expect(cdnBase({})).toBeUndefined();
  });
});

describe("encodePath", () => {
  it("encodes spaces and special chars but preserves slashes", () => {
    expect(encodePath("/aw26/jacket blue.jpg")).toBe("/aw26/jacket%20blue.jpg");
  });
});

describe("imageParams", () => {
  it("maps high-level options to Sirv params and omits format=auto", () => {
    const p = imageParams({ width: 800, height: 800, quality: 80, format: "auto", scale_mode: "fill" });
    expect(p.get("w")).toBe("800");
    expect(p.get("h")).toBe("800");
    expect(p.get("q")).toBe("80");
    expect(p.has("format")).toBe(false);
    expect(p.get("scale.option")).toBe("fill");
  });

  it("emits explicit formats and watermark params", () => {
    const p = imageParams({
      format: "webp",
      watermark: { image: "/logo.png", position: "southeast", opacity: 30 },
    });
    expect(p.get("format")).toBe("webp");
    expect(p.get("watermark.image")).toBe("/logo.png");
    expect(p.get("watermark.position")).toBe("southeast");
    expect(p.get("watermark.opacity")).toBe("30");
  });
});

describe("buildImageUrl", () => {
  it("composes base + encoded path + query", () => {
    const url = buildImageUrl("https://demo.sirv.com", "/a b.jpg", { width: 100, format: "webp" });
    expect(url).toBe("https://demo.sirv.com/a%20b.jpg?w=100&format=webp");
  });

  it("omits the query string when there are no transforms", () => {
    expect(buildImageUrl("https://demo.sirv.com", "/x.jpg", {})).toBe("https://demo.sirv.com/x.jpg");
  });
});

import { describe, expect, it } from "vitest";
import {
  buildImageUrl,
  cdnBase,
  encodePath,
  imageParams,
  isSirvOrigin,
  normalizeCdnBase,
} from "../src/url.js";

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

  it("falls back to config when override is blank", () => {
    expect(cdnBase({ accountAlias: "demo" }, "")).toBe("https://demo.sirv.com");
    expect(cdnBase({ accountAlias: "demo" }, "   ")).toBe("https://demo.sirv.com");
  });
});

describe("isSirvOrigin", () => {
  it("accepts only https://*.sirv.com origins on the default port", () => {
    expect(isSirvOrigin("https://demo.sirv.com")).toBe(true);
    expect(isSirvOrigin("https://my-shop-1.sirv.com")).toBe(true);
    expect(isSirvOrigin("http://demo.sirv.com")).toBe(false);
    expect(isSirvOrigin("https://demo.sirv.com:8443")).toBe(false);
    expect(isSirvOrigin("https://sirv.com.evil.test")).toBe(false);
    expect(isSirvOrigin("http://169.254.169.254")).toBe(false);
  });
});

describe("encodePath", () => {
  it("encodes spaces and special chars but preserves slashes", () => {
    expect(encodePath("/aw26/jacket blue.jpg")).toBe("/aw26/jacket%20blue.jpg");
  });
});

describe("imageParams", () => {
  it("maps resize, quality and scale to exact Sirv params", () => {
    const p = imageParams({
      width: 800,
      height: 800,
      quality: 80,
      format: "optimal",
      scale_mode: "fill",
    });
    expect(p.get("w")).toBe("800");
    expect(p.get("h")).toBe("800");
    expect(p.get("q")).toBe("80");
    expect(p.get("format")).toBe("optimal");
    expect(p.get("scale.option")).toBe("fill");
  });

  it("maps crop, colour and effect params", () => {
    const p = imageParams({
      crop_width: 200,
      crop_height: 100,
      crop_x: "center",
      crop_type: "face",
      grayscale: true,
      colortone: "sepia",
      brightness: 10,
      blur: 5,
      flip: true,
      rotate: 90,
    });
    expect(p.get("cw")).toBe("200");
    expect(p.get("ch")).toBe("100");
    expect(p.get("cx")).toBe("center");
    expect(p.get("crop.type")).toBe("face");
    expect(p.get("grayscale")).toBe("true");
    expect(p.get("colortone")).toBe("sepia");
    expect(p.get("brightness")).toBe("10");
    expect(p.get("blur")).toBe("5");
    expect(p.get("flip")).toBe("yes");
    expect(p.get("rotate")).toBe("90");
  });

  it("uses the documented watermark param names", () => {
    const p = imageParams({
      format: "webp",
      watermark: { image: "/logo.png", position: "southeast", scale_width: 120, opacity: 30 },
    });
    expect(p.get("format")).toBe("webp");
    expect(p.get("watermark")).toBe("/logo.png");
    expect(p.get("watermark.position")).toBe("southeast");
    expect(p.get("watermark.scale.width")).toBe("120");
    expect(p.get("watermark.opacity")).toBe("30");
    expect(p.has("watermark.image")).toBe(false);
  });
});

describe("buildImageUrl", () => {
  it("composes base + encoded path + query", () => {
    const url = buildImageUrl("https://demo.sirv.com", "/a b.jpg", { width: 100, format: "webp" });
    expect(url).toBe("https://demo.sirv.com/a%20b.jpg?w=100&format=webp");
  });

  it("omits the query string when there are no transforms", () => {
    expect(buildImageUrl("https://demo.sirv.com", "/x.jpg", {})).toBe(
      "https://demo.sirv.com/x.jpg",
    );
  });
});

describe("CDN base normalization", () => {
  it("accepts a bare account alias", () => {
    expect(normalizeCdnBase("igor")).toBe("https://igor.sirv.com");
  });

  it("adds the missing scheme that GET /account omits", () => {
    // cdnURL comes back as "igor.sirv.com" - without this the URL builders
    // emitted relative-looking, unusable links.
    expect(normalizeCdnBase("igor.sirv.com")).toBe("https://igor.sirv.com");
    expect(normalizeCdnBase("//igor.sirv.com")).toBe("https://igor.sirv.com");
  });

  it("leaves an absolute URL alone, minus trailing slashes", () => {
    expect(normalizeCdnBase("https://cdn.example.com/")).toBe("https://cdn.example.com");
    expect(normalizeCdnBase("http://localhost:8080")).toBe("http://localhost:8080");
  });

  it("treats blank input as absent", () => {
    for (const v of [undefined, "", "   "]) expect(normalizeCdnBase(v)).toBeUndefined();
  });
});

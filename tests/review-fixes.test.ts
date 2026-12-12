import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeHttpError } from "../src/errors.js";
import { type ServerOptions, createServer } from "../src/server.js";
import { fitVideoSize } from "../src/tools/spin-video.js";
import { transferPeriod } from "../src/tools/usage.js";

const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://api.test/v2" };

type Reply = { status?: number; body?: unknown };
type Handler = (path: string, init?: RequestInit, url?: URL) => Reply | undefined;
type Cdn = (url: URL) => unknown;

/** A fake Sirv API (and CDN). Unhandled API paths answer 404. */
function fakeSirv(
  handler: Handler,
  token: Reply = { body: { token: "tok", expiresIn: 1200 } },
  cdn?: Cdn,
) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const json = (reply: Reply) =>
      new Response(JSON.stringify(reply.body ?? ""), {
        status: reply.status ?? 200,
        headers: { "Content-Type": "application/json" },
      });
    if (url.host !== "api.test") {
      const info = cdn?.(url);
      return info === undefined
        ? new Response("gif", { headers: { "Content-Type": "image/gif" } })
        : json({ body: info });
    }
    const path = url.pathname.replace("/v2", "");
    if (path === "/token") return json(token);
    if (path === "/account") return json({ body: { alias: "demo", cdnURL: "demo.sirv.com" } });
    calls.push(`${init?.method ?? "GET"} ${path}`);
    return json(handler(path, init, url) ?? { status: 404, body: { message: "Not Found" } });
  });
  return calls;
}

async function connect(options?: ServerOptions) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(config, options).connect(serverSide);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientSide);
  return mcp;
}

async function call(name: string, args: Record<string, unknown>, options?: ServerOptions) {
  const mcp = await connect(options);
  const result = await mcp.callTool({ name, arguments: args });
  await mcp.close();
  const text = (result.content as Array<{ type: string; text?: string }>).find(
    (c) => c.type === "text",
  )?.text;
  return { isError: Boolean(result.isError), body: JSON.parse(text ?? "{}") };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("tool annotations", () => {
  // App-store reviews reject a server whose tools do not say whether they
  // read, write or destroy.
  it("every tool declares readOnlyHint and destructiveHint", async () => {
    fakeSirv(() => undefined);
    const mcp = await connect();
    const { tools } = await mcp.listTools();
    await mcp.close();
    expect(tools.length).toBeGreaterThan(20);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBeTypeOf("boolean");
      expect(tool.annotations?.destructiveHint, tool.name).toBeTypeOf("boolean");
      expect(tool.annotations?.openWorldHint, tool.name).toBeTypeOf("boolean");
      // A tool cannot be both.
      expect(tool.annotations?.readOnlyHint && tool.annotations?.destructiveHint, tool.name).toBe(
        false,
      );
    }
  });

  it("classifies representative tools correctly", async () => {
    fakeSirv(() => undefined);
    const mcp = await connect();
    const { tools } = await mcp.listTools();
    await mcp.close();
    const hints = (name: string) => tools.find((t) => t.name === name)?.annotations;
    for (const name of [
      "sirv_list_folder",
      "sirv_search_files",
      "sirv_build_image_url",
      "sirv_get_usage",
    ]) {
      expect(hints(name), name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    for (const name of [
      "sirv_delete_folder",
      "sirv_delete_file",
      "sirv_move_file",
      "sirv_upload_file",
    ]) {
      expect(hints(name), name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    expect(hints("sirv_create_folder")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(hints("sirv_fetch_url")?.openWorldHint).toBe(true);
    expect(hints("sirv_delete_folder")?.openWorldHint).toBe(false);
  });
});

describe("error messages", () => {
  it("reports wrong credentials as an auth problem, not an internal error", async () => {
    fakeSirv(() => undefined, { status: 401, body: { message: "Unauthorized" } });
    const { isError, body } = await call("sirv_list_folder", { dirname: "/" });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("AUTH_FAILED");
    expect(body.error.message).toContain("Client ID or Client Secret");
    expect(body.error.hint).toContain("reconnect");
  });

  it("drops Sirv's stray 'undefined:' prefix", () => {
    const error = describeHttpError(400, '{"message":"undefined: Supplied data is not valid"}');
    expect(error.message).toBe("Supplied data is not valid");
    expect(error.hint).toBeTruthy();
  });

  it("keeps the field that failed validation", () => {
    const raw = JSON.stringify({
      name: "ApiDataValidationError",
      message: "Supplied data is not valid",
      validationErrors: [
        { message: "Additional properties not allowed", params: { properties: ["thumbnail"] } },
      ],
    });
    expect(describeHttpError(400, raw).message).toBe(
      "Supplied data is not valid (Additional properties not allowed: thumbnail)",
    );
  });

  it("says a failed request never reached Sirv when the network is down", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND api.test") });
    });
    const { body } = await call("sirv_list_folder", { dirname: "/" });
    expect(body.error.code).toBe("NETWORK_ERROR");
    expect(body.error.message).toContain("ENOTFOUND");
  });

  // Sirv accepts the request, then fails the job with a bare validation error.
  it("names the paths that do not exist when a zip fails", async () => {
    fakeSirv((path, init) => {
      if (path === "/files/zip" && init?.method === "POST") return { body: { id: "job1" } };
      if (path === "/files/zip") {
        return { status: 400, body: { message: "undefined: Supplied data is not valid" } };
      }
      if (path === "/files/stat") return undefined;
      return undefined;
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const pending = call("sirv_zip_files", { filenames: ["/gone.jpg"] });
    await vi.advanceTimersByTimeAsync(2500);
    const { isError, body } = await pending;
    vi.useRealTimers();
    expect(isError).toBe(true);
    expect(body.error.code).toBe("ZIP_SOURCE_NOT_FOUND");
    expect(body.error.message).toContain("/gone.jpg");
  });
});

describe("upload from the user's computer", () => {
  it("is not offered by the hosted server, which explains what to do instead", async () => {
    fakeSirv(() => undefined);
    const mcp = await connect({ localFiles: false });
    const { tools } = await mcp.listTools();
    await mcp.close();
    expect(tools.map((t) => t.name)).not.toContain("sirv_upload_file");
    const fetchTool = tools.find((t) => t.name === "sirv_fetch_url");
    expect(fetchTool?.description).toContain("CANNOT read files from the user's computer");
    expect(fetchTool?.description).toContain("https://my.sirv.com");
    // No description may send the model to a tool that is not there.
    for (const tool of tools) expect(tool.description, tool.name).not.toContain("sirv_upload_file");
  });

  it("is offered locally, and a missing file is explained plainly", async () => {
    const calls = fakeSirv(() => undefined);
    const { isError, body } = await call("sirv_upload_file", {
      local_path: "/definitely/not/here.png",
      dest_path: "/x/here.png",
    });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("LOCAL_FILE_NOT_FOUND");
    expect(body.error.message).toContain("/definitely/not/here.png");
    expect(body.error.message).not.toContain("ENOENT");
    expect(calls).toEqual([]);
  });
});

describe("spin tools", () => {
  it("refuse a file that is not a spin", async () => {
    fakeSirv(() => undefined);
    const { isError, body } = await call("sirv_get_spin_embed_code", { filename: "/x/sample.jpg" });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("NOT_A_SPIN");
  });

  // ?thumbnail= is a video form; Sirv answers it with HTTP 400 for a spin.
  it("returns a poster URL in the form Sirv accepts for spins", async () => {
    fakeSirv(() => undefined);
    const { body } = await call("sirv_get_spin_embed_code", { filename: "/x/earth.spin" });
    expect(body.poster_url).toBe("https://demo.sirv.com/x/earth.spin?thumb&w=400&q=50");
    expect(body.poster_url).not.toContain("thumbnail");
  });

  // People paste the address from the browser. A tool that only took a path
  // left the model to download the URL itself, which loses the inline viewer.
  it("accepts the spin's full Sirv URL and shows that spin", async () => {
    fakeSirv(() => undefined);
    const { isError, body } = await call("sirv_get_spin_embed_code", {
      filename: "https://other-account.sirv.com/Spins/My%20Trainers/Trainers.spin?w=200",
    });
    expect(isError).toBe(false);
    expect(body.viewer_url).toBe(
      "https://other-account.sirv.com/Spins/My%20Trainers/Trainers.spin",
    );
  });

  // The server downloads the preview from the base it resolves, so a pasted
  // URL must never be able to point that download at an arbitrary host.
  it("does not take a host from a URL that is not on sirv.com", async () => {
    fakeSirv(() => undefined);
    for (const filename of [
      "https://cdn.example.com/Spins/Trainers.spin",
      "https://sirv.com.evil.test/Spins/Trainers.spin",
      "http://internal.sirv.com/Spins/Trainers.spin",
    ]) {
      const { body } = await call("sirv_get_spin_embed_code", { filename });
      expect(body.viewer_url).toBe("https://demo.sirv.com/Spins/Trainers.spin");
    }
  });

  it("still refuses a URL that is not a spin", async () => {
    fakeSirv(() => undefined);
    const { isError, body } = await call("sirv_get_spin_embed_code", {
      filename: "https://demo.sirv.com/look.jpg",
    });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("NOT_A_SPIN");
  });

  // The Sirv app's own embed code has no inline style; ours added
  // width:100%;height:500px, so the two did not match.
  it("gives the same embed snippet as the Sirv app, with no inline style", async () => {
    fakeSirv(() => undefined);
    const { body } = await call("sirv_get_spin_embed_code", { filename: "/x/earth.spin" });
    expect(body.embed).toBe(
      '<div class="Sirv" data-src="https://demo.sirv.com/x/earth.spin"></div>\n<script src="https://scripts.sirv.com/sirvjs/v3/sirv.js"></script>',
    );
  });

  it("adds a size to the embed snippet only when one is asked for", async () => {
    fakeSirv(() => undefined);
    const { body } = await call("sirv_get_spin_embed_code", {
      filename: "/x/earth.spin",
      height: "400px",
    });
    expect(body.embed).toContain(
      'data-src="https://demo.sirv.com/x/earth.spin" style="height:400px;">',
    );
  });

  // Sirv's API answers HTTP 500 when the request has no "options" object at
  // all, so a conversion with default settings failed every time.
  it("converts a spin to video with default settings", async () => {
    let sent: unknown;
    fakeSirv((path, init) => {
      if (path !== "/files/spin2video") return undefined;
      sent = JSON.parse(String(init?.body));
      return { body: { filename: "/x/earth_single_800x600.mp4" } };
    });
    const { isError, body } = await call("sirv_spin_to_video", { filename: "/x/earth.spin" });
    expect(isError).toBe(false);
    expect(sent).toEqual({ filename: "/x/earth.spin", options: {} });
    expect(body.filename).toBe("/x/earth_single_800x600.mp4");
    expect(body.url).toBe("https://demo.sirv.com/x/earth_single_800x600.mp4");
  });

  // "row" is 'single' or 'all' in Sirv's API; the tool used to ask for a number,
  // which Sirv rejects.
  it("passes the given video settings, with row as Sirv names it", async () => {
    let sent: unknown;
    fakeSirv((path, init) => {
      if (path !== "/files/spin2video") return undefined;
      sent = JSON.parse(String(init?.body));
      return { body: { filename: "/x/earth_all_1280x720.mp4" } };
    });
    await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      width: 1280,
      height: 720,
      row: "all",
    });
    expect(sent).toEqual({
      filename: "/x/earth.spin",
      options: { width: 1280, height: 720, row: "all" },
    });
  });

  /**
   * A Sirv account holding /x/earth.spin, whose frames are `frame` pixels, plus
   * whatever files are listed in `existing`. `scaler` stands in for Sirv's image
   * engine: the size it serves a frame at for a requested box.
   */
  function spinAccount(
    frame: { width: number; height: number },
    setup: {
      existing?: string[];
      scaler?: (box: { width: number; height: number }) => { width: number; height: number };
    } = {},
  ) {
    const seen: { options?: Record<string, unknown>; renames: string[]; rendered: number } = {
      renames: [],
      rendered: 0,
    };
    const files = new Set(setup.existing ?? []);
    fakeSirv(
      (path, init, url) => {
        const name = url?.searchParams.get("filename") ?? "";
        if (path === "/files/download") return { body: { layers: { "1": { "1": "f-01.jpg" } } } };
        if (path === "/files/stat") {
          if (name === "/x/f-01.jpg") return { body: { meta: frame } };
          if (!files.has(name)) return undefined;
          const { width, height } = (seen.options ?? {}) as { width?: number; height?: number };
          return { body: { meta: { width, height, duration: 10.8 } } };
        }
        if (path === "/files/spin2video") {
          seen.rendered++;
          seen.options = JSON.parse(String(init?.body)).options;
          const { width = 800, height = 600 } = seen.options as { width?: number; height?: number };
          const video = `/x/earth_single_${width}x${height}.mp4`;
          files.add(video);
          return { body: { filename: video } };
        }
        if (path === "/files/rename") {
          const from = url?.searchParams.get("from") ?? "";
          const to = url?.searchParams.get("to") ?? "";
          seen.renames.push(`${from} -> ${to}`);
          files.delete(from);
          files.add(to);
          return { body: {} };
        }
        return undefined;
      },
      undefined,
      setup.scaler
        ? (url) =>
            setup.scaler?.({
              width: Number(url.searchParams.get("w")),
              height: Number(url.searchParams.get("h")),
            })
        : undefined,
    );
    return seen;
  }

  // Sirv fits the frames into the box and names the file after the box, so a
  // square spin with default settings was 600x600 in "..._800x600.mp4".
  it("asks for the size the video will really have, so its name is true", async () => {
    const seen = spinAccount({ width: 1600, height: 1600 });
    const { body } = await call("sirv_spin_to_video", { filename: "/x/earth.spin" });
    expect(seen.options).toEqual({ width: 600, height: 600 });
    expect(body.filename).toBe("/x/earth_single_600x600.mp4");
    expect(body).toMatchObject({ width: 600, height: 600, duration: 10.8 });
    expect(body.note).toBeUndefined();
  });

  it("explains a video that is not the size that was asked for", async () => {
    const seen = spinAccount({ width: 1600, height: 1600 });
    const { body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      width: 1280,
      height: 720,
      loops: 1,
    });
    expect(seen.options).toEqual({ width: 720, height: 720, loops: 1 });
    expect(body.filename).toBe("/x/earth_single_720x720.mp4");
    expect(body.note).toContain("Asked for 1280x720");
    expect(body.note).toContain("is 720x720");
  });

  it("fits a spin's frames into the box that was asked for", () => {
    const square = { width: 1600, height: 1600 };
    expect(fitVideoSize(square, {})).toEqual({ width: 600, height: 600 });
    expect(fitVideoSize(square, { width: 1280, height: 720 })).toEqual({ width: 720, height: 720 });
    // One side given: that side is used, the other follows.
    expect(fitVideoSize(square, { width: 640 })).toEqual({ width: 640, height: 640 });
    expect(fitVideoSize(square, { height: 480 })).toEqual({ width: 480, height: 480 });
    // ...within Sirv's 1920x1080 maximum.
    expect(fitVideoSize(square, { width: 1920 })).toEqual({ width: 1080, height: 1080 });
    expect(fitVideoSize({ width: 1920, height: 1080 }, {})).toEqual({ width: 800, height: 450 });
    expect(fitVideoSize({ width: 4000, height: 3000 }, {})).toEqual({ width: 800, height: 600 });
    // Video sides are even.
    expect(fitVideoSize({ width: 1500, height: 1000 }, {})).toEqual({ width: 800, height: 532 });
  });

  // Sirv's image engine is not exact: 1400px frames asked for 720 are served at
  // 719, and the video encoder rounds that down to 718. A real video came out
  // 718x718 in a file named ..._1280x720.mp4.
  it("asks Sirv what size it really produces, and requests exactly that", async () => {
    const square = (box: { width: number; height: number }) => {
      const side = Math.min(box.width, box.height);
      return { width: side === 720 ? 719 : side, height: side === 720 ? 719 : side };
    };
    const seen = spinAccount({ width: 1400, height: 1400 }, { scaler: square });
    const { body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      width: 1280,
      height: 720,
    });
    expect(seen.options).toEqual({ width: 718, height: 718 });
    expect(body.filename).toBe("/x/earth_single_718x718.mp4");
    expect(body).toMatchObject({ width: 718, height: 718 });
    expect(body.note).toContain("is 718x718");
  });

  // The name is the same on every run with the same settings, so a second run
  // replaced the first video without a word.
  it("does not render over a video that is already there", async () => {
    const seen = spinAccount(
      { width: 1600, height: 1600 },
      { existing: ["/x/earth_single_600x600.mp4"] },
    );
    const { isError, body } = await call("sirv_spin_to_video", { filename: "/x/earth.spin" });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(body.error.message).toContain("Nothing was created");
    expect(body.error.message).toContain("/x/earth_single_600x600.mp4");
    expect(seen.rendered).toBe(0);
  });

  it("replaces the existing video when overwrite is set, and says so", async () => {
    const seen = spinAccount(
      { width: 1600, height: 1600 },
      { existing: ["/x/earth_single_600x600.mp4"] },
    );
    const { isError, body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      overwrite: true,
    });
    expect(isError).toBe(false);
    expect(seen.rendered).toBe(1);
    expect(body.replaced).toEqual(["/x/earth_single_600x600.mp4"]);
  });

  it("saves the video under the name that was asked for", async () => {
    const seen = spinAccount({ width: 1600, height: 1600 });
    const { body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      output_name: "earth-slow",
      destination_folder: "/videos",
    });
    expect(seen.renames).toEqual(["/x/earth_single_600x600.mp4 -> /videos/earth-slow.mp4"]);
    expect(body.filename).toBe("/videos/earth-slow.mp4");
    expect(body.url).toBe("https://demo.sirv.com/videos/earth-slow.mp4");
    expect(body.moved).toBe(true);
  });

  // A move onto an existing file replaces it on Sirv, so the target is checked
  // before anything is rendered.
  it("does not move a new video onto a file that is already at the target", async () => {
    const seen = spinAccount({ width: 1600, height: 1600 }, { existing: ["/videos/earth.mp4"] });
    const { isError, body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      output_name: "earth.mp4",
      destination_folder: "/videos",
    });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(body.error.message).toContain("/videos/earth.mp4");
    expect(seen.rendered).toBe(0);
    expect(seen.renames).toEqual([]);
  });

  // Sirv renders into its own fixed name first. An earlier video still sitting
  // there would be destroyed even though the new one is saved elsewhere.
  it("protects an earlier video at Sirv's own name when saving under another", async () => {
    const seen = spinAccount(
      { width: 1600, height: 1600 },
      { existing: ["/x/earth_single_600x600.mp4"] },
    );
    const { isError, body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      output_name: "second.mp4",
    });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(body.error.message).toContain("Sirv writes the video to /x/earth_single_600x600.mp4");
    expect(body.error.hint).toContain("sirv_move_file");
    expect(seen.rendered).toBe(0);
  });

  it("rejects an output name that carries a folder", async () => {
    spinAccount({ width: 1600, height: 1600 });
    const mcp = await connect();
    const result = await mcp.callTool({
      name: "sirv_spin_to_video",
      arguments: { filename: "/x/earth.spin", output_name: "../other/earth.mp4" },
    });
    await mcp.close();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("file name only");
  });

  // The ZIP is named after the product identifier, so exporting the same
  // product again replaced the earlier ZIP.
  it("does not export over a ZIP that is already there", async () => {
    const calls = fakeSirv((path, _init, url) => {
      if (path === "/files/stat" && url?.searchParams.get("filename") === "/x/B0TEST.zip") {
        return { body: { size: 1 } };
      }
      return undefined;
    });
    const { isError, body } = await call("sirv_export_spin_360", {
      filename: "/x/earth.spin",
      marketplace: "amazon",
      identifier: "B0TEST",
    });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(body.error.message).toContain("/x/B0TEST.zip");
    expect(calls).not.toContain("POST /files/spin2amazon360");
  });

  // Sirv's API has no destination for these: it always writes next to the
  // spin. Asked for another folder, the tool moves the file there itself.
  it("puts the video in the folder that was asked for", async () => {
    const calls = fakeSirv((path) => {
      if (path === "/files/spin2video")
        return { body: { filename: "/x/earth_single_800x600.mp4" } };
      if (path === "/files/rename") return { body: {} };
      return undefined;
    });
    const { isError, body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      destination_folder: "/mcp-test/",
    });
    expect(isError).toBe(false);
    expect(calls).toContain("POST /files/rename");
    expect(body.filename).toBe("/mcp-test/earth_single_800x600.mp4");
    expect(body.url).toBe("https://demo.sirv.com/mcp-test/earth_single_800x600.mp4");
    expect(body.moved).toBe(true);
  });

  it("does not move anything when no folder is asked for", async () => {
    const calls = fakeSirv((path) =>
      path === "/files/spin2video"
        ? { body: { filename: "/x/earth_single_800x600.mp4" } }
        : undefined,
    );
    const { body } = await call("sirv_spin_to_video", { filename: "/x/earth.spin" });
    expect(calls).not.toContain("POST /files/rename");
    expect(body.filename).toBe("/x/earth_single_800x600.mp4");
    expect(body.moved).toBeUndefined();
  });

  // A file of the same name already there, for instance. The video exists, so
  // this must not read as a failed conversion.
  it("says where the video is when it cannot be moved", async () => {
    fakeSirv((path) => {
      if (path === "/files/spin2video")
        return { body: { filename: "/x/earth_single_800x600.mp4" } };
      if (path === "/files/rename")
        return { status: 400, body: { message: "EEXIST: file exists" } };
      return undefined;
    });
    const { isError, body } = await call("sirv_spin_to_video", {
      filename: "/x/earth.spin",
      destination_folder: "/mcp-test",
    });
    expect(isError).toBe(false);
    expect(body.filename).toBe("/x/earth_single_800x600.mp4");
    expect(body.moved).toBe(false);
    expect(body.note).toContain("could not be moved to /mcp-test");
    expect(body.note).toContain("It is at /x/earth_single_800x600.mp4");
  });

  it("puts a marketplace export in the folder that was asked for", async () => {
    let renamed = "";
    fakeSirv((path) => {
      if (path === "/files/spin2amazon360") return { body: { filename: "/x/B0TEST.zip" } };
      if (path === "/files/rename") {
        renamed = "yes";
        return { body: {} };
      }
      return undefined;
    });
    const { body } = await call("sirv_export_spin_360", {
      filename: "/x/earth.spin",
      marketplace: "amazon",
      identifier: "B0TEST",
      destination_folder: "/mcp-test",
    });
    expect(renamed).toBe("yes");
    expect(body.zip).toBe("/mcp-test/B0TEST.zip");
    expect(body.url).toBe("https://demo.sirv.com/mcp-test/B0TEST.zip");
    expect(body.note).toContain("saved at /mcp-test/B0TEST.zip");
    expect(body.moved).toBe(true);
  });

  it("returns a download link for a marketplace export, not just a path", async () => {
    fakeSirv((path) =>
      path === "/files/spin2amazon360" ? { body: { filename: "/x/B0 TEST.zip" } } : undefined,
    );
    const { body } = await call("sirv_export_spin_360", {
      filename: "/x/earth.spin",
      marketplace: "amazon",
      identifier: "B0 TEST",
    });
    expect(body.zip).toBe("/x/B0 TEST.zip");
    expect(body.url).toBe("https://demo.sirv.com/x/B0%20TEST.zip");
  });
});

describe("signed URLs", () => {
  const JWT = "jwt-secret-value-0123456789";

  // A secret typed into a chat stays in the chat history.
  it("takes no key argument, so the secret can never be asked for in chat", async () => {
    fakeSirv(() => undefined);
    const mcp = await connect();
    const tool = (await mcp.listTools()).tools.find((t) => t.name === "sirv_get_signed_url");
    await mcp.close();
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual([
      "alias",
      "expires_in",
      "filename",
    ]);
    expect(tool?.description).toContain("PER FOLDER");
    expect(tool?.description).not.toContain("enabled on the account");
  });

  it("explains where to add the secret when none is saved, without calling Sirv", async () => {
    const calls = fakeSirv(() => undefined);
    const { isError, body } = await call("sirv_get_signed_url", {
      filename: "/private/a.pdf",
      expires_in: 60,
    });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("JWT_SECRET_NOT_CONFIGURED");
    expect(body.error.hint).toContain("Do NOT ask the user to paste");
    expect(calls).toEqual([]);
  });

  it("signs with the secret saved in the connection and never echoes it", async () => {
    let sent: Record<string, unknown> = {};
    vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
      const path = new URL(String(input)).pathname.replace("/v2", "");
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
      if (path === "/token") return json({ token: "tok", expiresIn: 1200 });
      sent = JSON.parse(String(init?.body ?? "{}"));
      return json({ url: "https://demo.sirv.com/private/my file.pdf?jwt=abc.def.ghi" });
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer({ ...config, jwtSecret: JWT }).connect(serverSide);
    const mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(clientSide);
    const result = await mcp.callTool({
      name: "sirv_get_signed_url",
      arguments: { filename: "/private/my file.pdf", expires_in: 3600 },
    });
    await mcp.close();
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    expect(sent).toMatchObject({ filename: "/private/my file.pdf", key: JWT, expiresIn: 3600 });
    expect(JSON.parse(text).url).toBe(
      "https://demo.sirv.com/private/my%20file.pdf?jwt=abc.def.ghi",
    );
    expect(text).not.toContain(JWT);
  });
});

describe("usage period", () => {
  // The Sirv app's Usage page shows the current calendar month. Sirv's API
  // default is the trailing 30 days, which made the two impossible to compare.
  it("defaults to the current calendar month to date", () => {
    const now = new Date("2026-12-08T09:22:00Z");
    expect(transferPeriod(undefined, undefined, now)).toEqual({
      from: "2026-12-01",
      to: "2026-12-08",
    });
    expect(transferPeriod(undefined, undefined, new Date("2027-01-01T00:30:00Z"))).toEqual({
      from: "2027-01-01",
      to: "2027-01-01",
    });
  });

  it("keeps the dates the caller gave", () => {
    const now = new Date("2026-12-08T09:22:00Z");
    expect(transferPeriod("2026-05-01", "2026-05-26", now)).toEqual({
      from: "2026-05-01",
      to: "2026-05-26",
    });
    // Only an end date: the month it falls in, not the current one.
    expect(transferPeriod(undefined, "2026-05-26", now).from).toBe("2026-05-01");
  });

  it("asks Sirv for that period and reports a ready-made total with the caveat", async () => {
    let asked = "";
    vi.stubGlobal("fetch", async (input: URL | string) => {
      const url = new URL(String(input));
      const path = url.pathname.replace("/v2", "");
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
      if (path === "/token") return json({ token: "tok", expiresIn: 1200 });
      if (path === "/account/storage")
        return json({ plan: 5e9, extra: 0, used: 69350000, files: 122 });
      asked = url.search;
      return json({
        "1796601600000": { total: { count: 1, size: 11450 } },
        "1796688000000": { total: { count: 1913, size: 42470000 } },
      });
    });
    const { body } = await call("sirv_get_usage", {});
    const month = new Date().toISOString().slice(0, 7);
    expect(asked).toContain(`from=${month}-01`);
    expect(body.transferSummary).toMatchObject({
      from: `${month}-01`,
      bytes: 42481450,
      requests: 1914,
    });
    expect(body.transferSummary.note).toMatch(/Sirv app/);
  });
});

describe("image URL for a file that is not there", () => {
  // A user asked for a preview of a file that lived in another of their Sirv
  // accounts and got a link to a 404 and a broken-image icon, with no reason.
  it("refuses to build a dead link and names the account", async () => {
    const calls = fakeSirv(() => undefined);
    const { isError, body } = await call("sirv_build_image_url", {
      file_path: "/products/1/shoe.jpg",
      width: 400,
    });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("FILE_NOT_FOUND");
    expect(body.error.message).toContain('"demo"');
    expect(body.error.hint).toContain("different one");
    expect(calls).toEqual(["GET /files/stat"]);
  });

  it("builds the URL when the file exists", async () => {
    fakeSirv((path) => (path === "/files/stat" ? { body: { isDirectory: false } } : undefined));
    const { isError, body } = await call("sirv_build_image_url", {
      file_path: "/products/1/shoe.jpg",
      width: 400,
      format: "webp",
    });
    expect(isError).toBe(false);
    expect(body.url).toBe("https://demo.sirv.com/products/1/shoe.jpg?w=400&format=webp");
  });

  it("does not check a file on another account, or block when the check cannot run", async () => {
    const calls = fakeSirv(() => undefined);
    const other = await call("sirv_build_image_url", {
      file_path: "/look.jpg",
      account_alias: "someone-else",
    });
    expect(other.body.url).toBe("https://someone-else.sirv.com/look.jpg");
    expect(calls).toEqual([]);

    fakeSirv((path) =>
      path === "/files/stat" ? { status: 403, body: { message: "no scope" } } : undefined,
    );
    const blocked = await call("sirv_build_image_url", { file_path: "/look.jpg" });
    expect(blocked.isError).toBe(false);
  });
});

describe("image URL preview", () => {
  // The model cannot see the widget. Without being told, it answered a request
  // to show the image with "Preview is available via the URL below".
  it("tells the model the image is already displayed to the user", async () => {
    fakeSirv((path) => (path === "/files/stat" ? { body: { filename: "/look.jpg" } } : undefined));
    const { isError, body } = await call("sirv_build_image_url", {
      file_path: "/look.jpg",
      width: 400,
    });
    expect(isError).toBe(false);
    expect(body.url).toBe("https://demo.sirv.com/look.jpg?w=400");
    expect(body.preview).toContain("already sees this image");
    // ChatGPT added its own copy of the image under the widget, which showed
    // as a broken picture.
    expect(body.preview).toContain("Do NOT put the image in your reply");
  });
});

describe("clearing a title or description", () => {
  const meta = (calls: string[]) => calls.filter((c) => c === "POST /files/meta");

  // Sirv's API answers an empty title with HTTP 400 "'title' is not allowed to
  // be empty". The user saw that raw text and a failed step.
  it("explains that it cannot be done, without calling Sirv", async () => {
    const calls = fakeSirv(() => ({ body: {} }));
    for (const args of [{ title: "" }, { description: "" }, { title: " ", description: "" }]) {
      const { isError, body } = await call("sirv_set_file_meta", { filename: "/a.jpg", ...args });
      expect(isError).toBe(true);
      expect(body.error.code).toBe("CANNOT_CLEAR_META");
      expect(body.error.message).toContain("Nothing was changed");
      expect(body.error.hint).toContain("Sirv app");
    }
    expect(meta(calls)).toHaveLength(0);
  });

  it("still applies the other fields and says which were left alone", async () => {
    let sent: unknown;
    const calls = fakeSirv((path, init) => {
      if (path === "/files/meta") sent = JSON.parse(String(init?.body));
      return { body: {} };
    });
    const { isError, body } = await call("sirv_set_file_meta", {
      filename: "/a.jpg",
      tags: ["mcp-a"],
      title: "",
      description: "",
    });
    expect(isError).toBe(false);
    expect(sent).toEqual({ tags: ["mcp-a"] });
    expect(body.set).toEqual(["tags"]);
    expect(body.not_cleared).toEqual(["title", "description"]);
    expect(meta(calls)).toHaveLength(1);
  });

  it("sets a real title as before", async () => {
    let sent: unknown;
    fakeSirv((path, init) => {
      if (path === "/files/meta") sent = JSON.parse(String(init?.body));
      return { body: {} };
    });
    const { body } = await call("sirv_set_file_meta", { filename: "/a.jpg", title: "Blue Lake" });
    expect(sent).toEqual({ title: "Blue Lake" });
    expect(body.not_cleared).toBeUndefined();
  });
});

// ChatGPT asks the user to approve every tool that can change the account, and
// scans that tool's text first. Wording that tells the model how to behave
// ("tell the user...", "only after they approve", "never say...") is shown to
// the user as a "Suspicious Instruction" warning, because it reads like a
// prompt injection. Write tools therefore describe what they do and return.
describe("wording of tools that change the account", () => {
  const ORDERS = [
    /\btell (the user|them)\b/i,
    /\b(do not|don't|never) (say|describe|tell|call it|retry|ask|move|report|claim)\b/i,
    /\balways confirm\b/i,
    /\breport it\b/i,
    /\bexplicit(ly)? approv/i,
    /\bonly after (they|the user)\b/i,
    /\bbefore telling\b/i,
    /\bgive (the user|them)\b/i,
  ];

  it("states what the tool does, without instructing the model", async () => {
    fakeSirv(() => undefined);
    const mcp = await connect();
    const { tools } = await mcp.listTools();
    await mcp.close();
    const writers = tools.filter((tool) => tool.annotations?.readOnlyHint !== true);
    expect(writers.map((tool) => tool.name)).toContain("sirv_delete_folder");
    for (const tool of writers) {
      const text = JSON.stringify([tool.description, tool.inputSchema]);
      for (const order of ORDERS) expect(text, `${tool.name} ${order}`).not.toMatch(order);
    }
  });

  it("keeps the refusal before a delete free of instructions too", async () => {
    fakeSirv(() => undefined);
    for (const [name, args] of [
      ["sirv_delete_folder", { dirname: "/a" }],
      ["sirv_delete_file", { filename: "/a.jpg" }],
    ] as const) {
      const { body } = await call(name, args);
      expect(body.error.code).toBe("CONFIRMATION_REQUIRED");
      // Still says what would go, where, and that it is recoverable.
      expect(body.error.message).toContain('on the Sirv account "demo"');
      expect(body.error.message).toContain("Trash");
      const text = `${body.error.message} ${body.error.hint}`;
      for (const order of ORDERS) expect(text, `${name} ${order}`).not.toMatch(order);
    }
  });
});

describe("server instructions", () => {
  // Hosts hand these to the model with the tool list. Without them a model
  // given a Sirv URL may fetch it with a shell or browser tool instead.
  it("tell the model to use Sirv tools on a Sirv URL", async () => {
    fakeSirv(() => undefined);
    const mcp = await connect();
    const instructions = mcp.getInstructions() ?? "";
    await mcp.close();
    expect(instructions).toContain("sirv_get_spin_embed_code");
    expect(instructions).toContain("instead of downloading the URL yourself");
  });
});

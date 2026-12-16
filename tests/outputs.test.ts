import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { framesUsed } from "../src/tools/spin-video.js";

// Where generated files go, and what happens to the ones already there.
//
// The account below is a small in-memory Sirv. It follows what the REST API
// source does, including the parts that cause trouble: conversions replace
// files without asking, video2spin leaves old frames in the folder and counts
// them, an Amazon export returns the ZIP already there, a rename replaces its
// target (which goes to the Trash), and a folder is only deleted when empty.

type Failure = { status: number; message: string };

function account(
  initial: Record<string, string>,
  setup: {
    frames?: number;
    fail?: Record<string, (q: URLSearchParams) => Failure | undefined>;
  } = {},
) {
  const files = new Map(Object.entries(initial));
  const calls: string[] = [];
  const isDir = (path: string) => [...files.keys()].some((f) => f.startsWith(`${path}/`));
  const dir = (path: string) => path.slice(0, path.lastIndexOf("/"));
  const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const trash = (path: string) => {
    const content = files.get(path) as string;
    files.delete(path);
    if (!path.startsWith("/.Trash/")) files.set(`/.Trash${path}`, content);
  };
  const reply = (body: unknown, status = 200) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

  vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== "api.test") return reply("no", 404);
    const path = url.pathname.replace("/v2", "");
    const q = url.searchParams;
    const name = q.get("filename") ?? "";
    if (path === "/token") return reply({ token: "tok", expiresIn: 1200 });
    if (path === "/account") return reply({ alias: "shop", cdnURL: "shop.sirv.com" });
    calls.push(path);
    const failure = setup.fail?.[path]?.(q);
    if (failure) return reply({ message: failure.message }, failure.status);
    const body = path === "/files/upload" ? undefined : JSON.parse(String(init?.body ?? "{}"));

    switch (path) {
      case "/files/stat":
        if (files.has(name))
          return reply({ isDirectory: false, meta: { width: 600, height: 600 } });
        return isDir(name) ? reply({ isDirectory: true }) : reply({ message: "Not Found" }, 404);
      case "/files/readdir": {
        const within = `${q.get("dirname")}/`;
        return reply({
          contents: [...files.keys()]
            .filter((f) => f.startsWith(within))
            .map((f) => ({ filename: f.slice(within.length) })),
        });
      }
      case "/files/download":
        return files.has(name) ? reply(files.get(name)) : reply({ message: "Not Found" }, 404);
      case "/files/upload":
        files.set(name, String(init?.body));
        return reply("");
      case "/files/copy":
        files.set(q.get("to") as string, files.get(q.get("from") as string) as string);
        return reply("");
      case "/files/delete":
        if (files.has(name)) trash(name);
        else if (isDir(name)) return reply({ message: "ENOTEMPTY: Directory not empty" }, 400);
        return reply("");
      case "/files/rename": {
        const from = q.get("from") as string;
        const to = q.get("to") as string;
        if (files.has(from)) {
          if (files.has(to)) trash(to);
          files.set(to, files.get(from) as string);
          files.delete(from);
          return reply("");
        }
        if (!isDir(from)) return reply({ message: "ENOENT" }, 400);
        if (isDir(to)) return reply({ message: "ENOTEMPTY: Directory not empty" }, 400);
        for (const [file, content] of [...files]) {
          if (!file.startsWith(`${from}/`)) continue;
          files.delete(file);
          files.set(to + file.slice(from.length), content);
        }
        return reply("");
      }
      case "/files/video2spin": {
        const folder = body.filename.replace(/\.[^.]+$/, "");
        const made = body.options?.frames ?? setup.frames ?? 8;
        for (let n = 1; n <= made; n++)
          files.set(`${folder}/${String(n).padStart(3, "0")}.jpg`, "new");
        const frames = [...files.keys()]
          .filter((f) => f.startsWith(`${folder}/`) && /\/\d+\.jpg$/.test(f))
          .sort();
        const row = Object.fromEntries(frames.map((f, i) => [i + 1, base(f)]));
        const spin = `${folder}/${base(folder)}.spin`;
        files.set(spin, JSON.stringify({ layers: { "1": row } }));
        return reply({ filename: spin });
      }
      case "/files/spin2video": {
        const { width = 800, height = 600, row = "single" } = body.options;
        const spin = JSON.parse(files.get(body.filename) as string);
        for (const frame of Object.values(spin.layers["1"]) as string[]) {
          const at = frame.startsWith("/") ? frame : `${dir(body.filename)}/${frame}`;
          if (!files.has(at)) return reply({ message: `No such file: ${at}` }, 404);
        }
        const video = `${body.filename.replace(/\.spin$/, "")}_${row}_${width}x${height}.mp4`;
        files.set(video, "new");
        return reply({ filename: video });
      }
      case "/files/spin2amazon360": {
        const zip = `${dir(body.filename)}/${body.asin}.zip`;
        if (!files.has(zip)) files.set(zip, "new");
        return reply({ filename: zip });
      }
    }
    return reply({ message: `Unplanned ${path}` }, 500);
  });

  const live = () => [...files.keys()].filter((f) => !f.startsWith("/.Trash/")).sort();
  return { files, calls, live };
}

async function call(name: string, args: Record<string, unknown>) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ clientId: "id", clientSecret: "s", baseUrl: "https://api.test/v2" }).connect(
    a,
  );
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(b);
  const result = await mcp.callTool({ name, arguments: args });
  await mcp.close();
  const content = result.content as Array<{ text: string }>;
  return { isError: Boolean(result.isError), body: JSON.parse(content[0]?.text ?? "{}") };
}

/** Nothing of ours may stay behind, in the account or in its Trash. */
function expectNoLeftovers(files: Map<string, string>) {
  expect([...files.keys()].filter((f) => f.includes("mcp-work-"))).toEqual([]);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("video to spin", () => {
  const video = "/v/earth.mp4";
  const oldSpin = {
    [video]: "video",
    "/v/earth/001.jpg": "old",
    "/v/earth/002.jpg": "old",
    "/v/earth/003.jpg": "old",
    "/v/earth/earth.spin": JSON.stringify({ layers: { "1": { 1: "001.jpg" } } }),
  };

  it("says how many frames the spin has", async () => {
    const { files } = account({ [video]: "video" });
    const { body } = await call("sirv_video_to_spin", { filename: video, frames: 12 });
    expect(body).toMatchObject({
      filename: "/v/earth/earth.spin",
      frames: 12,
      url: "https://shop.sirv.com/v/earth/earth.spin",
    });
    expectNoLeftovers(files);
  });

  // A second run used to replace the first spin and all its frames silently.
  it("stops at an existing spin and offers both ways on", async () => {
    const { files, calls } = account(oldSpin);
    const { isError, body } = await call("sirv_video_to_spin", { filename: video });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(body.error.message).toContain("Nothing was created");
    expect(body.error.message).toContain("/v/earth");
    expect(body.error.hint).toContain("the user's choice");
    expect(body.error.hint).toContain("overwrite=true");
    expect(body.error.hint).toContain('output_name="earth-2"');
    expect(calls).not.toContain("/files/video2spin");
    expect(Object.fromEntries(files)).toEqual(oldSpin);
  });

  it("keeps both under the name it offered", async () => {
    const { files } = account(oldSpin);
    const { body } = await call("sirv_video_to_spin", {
      filename: video,
      output_name: "earth-2",
      frames: 8,
    });
    expect(body).toMatchObject({ filename: "/v/earth-2/earth-2.spin", frames: 8 });
    expect(body.replaced).toBeUndefined();
    for (const [path, content] of Object.entries(oldSpin)) expect(files.get(path)).toBe(content);
    expect(files.get("/v/earth-2/008.jpg")).toBe("new");
    expectNoLeftovers(files);
  });

  // Converting over the old spin leaves the frames the new run does not
  // rewrite, and Sirv counts every numbered image in the folder.
  it("replaces the whole spin, without mixing in old frames", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [
        `/v/earth/${String(i + 1).padStart(3, "0")}.jpg`,
        "old",
      ]),
    );
    const { files, live } = account({ ...oldSpin, ...many });
    const { body } = await call("sirv_video_to_spin", {
      filename: video,
      frames: 8,
      overwrite: true,
    });
    expect(body).toMatchObject({
      filename: "/v/earth/earth.spin",
      frames: 8,
      replaced: ["/v/earth"],
    });
    expect(live()).toHaveLength(1 + 8 + 1);
    expect(files.get("/.Trash/v/earth/020.jpg")).toBe("old");
    expect(body.note).toContain("/.Trash/v/earth");
    expectNoLeftovers(files);
  });

  it("does not touch the old spin when the conversion fails", async () => {
    const { files } = account(oldSpin, {
      fail: { "/files/video2spin": () => ({ status: 400, message: "Not a video file" }) },
    });
    const { isError, body } = await call("sirv_video_to_spin", {
      filename: video,
      overwrite: true,
    });
    expect(isError).toBe(true);
    expect(body.error.message).toContain("Not a video file");
    expect(Object.fromEntries(files)).toEqual(oldSpin);
  });

  it("puts the old spin back when the new one cannot take its place", async () => {
    const { files } = account(oldSpin, {
      fail: {
        "/files/rename": (q) =>
          q.get("from")?.includes("mcp-work-") ? { status: 403, message: "Denied" } : undefined,
      },
    });
    const { body } = await call("sirv_video_to_spin", { filename: video, overwrite: true });
    expect(body.filename).toMatch(/^\/v\/mcp-work-\w+\/earth\/earth\.spin$/);
    expect(body.replaced).toBeUndefined();
    expect(body.note).toContain("Denied");
    expect(body.note).toContain("existing spin was left in place");
    for (const [path, content] of Object.entries(oldSpin)) expect(files.get(path)).toBe(content);
    expect(files.has(body.filename)).toBe(true);
  });

  it("says where the spin will be when Sirv does not answer in time", async () => {
    const { files } = account(oldSpin, {
      fail: { "/files/video2spin": () => ({ status: 504, message: "Gateway timeout" }) },
    });
    const { isError, body } = await call("sirv_video_to_spin", {
      filename: video,
      output_name: "later",
    });
    expect(isError).toBe(true);
    const copy = [...files.keys()].find((f) => f.includes("mcp-work-")) as string;
    expect(body.error.hint).toContain(copy.replace("/later.mp4", ""));
  });

  it("makes the spin in another folder", async () => {
    const { files } = account({ [video]: "video" });
    const { body } = await call("sirv_video_to_spin", {
      filename: video,
      destination_folder: "/spins/",
    });
    expect(body.filename).toBe("/spins/earth/earth.spin");
    expectNoLeftovers(files);
  });

  it("does not replace the folder the video itself is in", async () => {
    const { files } = account({ "/v/earth/earth.mp4": "video" });
    const { body } = await call("sirv_video_to_spin", {
      filename: "/v/earth/earth.mp4",
      destination_folder: "/v",
      overwrite: true,
    });
    expect(body.error.code).toBe("SOURCE_IN_OUTPUT");
    expect([...files.keys()]).toEqual(["/v/earth/earth.mp4"]);
  });

  it("stops at a file that has the folder's name, even with overwrite", async () => {
    const { files } = account({ [video]: "video", "/v/earth": "a file" });
    const { body } = await call("sirv_video_to_spin", { filename: video, overwrite: true });
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(files.get("/v/earth")).toBe("a file");
  });
});

const spinFiles = {
  "/s/shoe/f1.jpg": "frame",
  "/s/shoe/shoe.spin": JSON.stringify({ layers: { "1": { 1: "f1.jpg" } } }),
};

for (const { tool, args, usual, suggested } of [
  {
    tool: "sirv_spin_to_video",
    args: { filename: "/s/shoe/shoe.spin", width: 600, height: 600 },
    usual: "/s/shoe/shoe_single_600x600.mp4",
    suggested: "/s/shoe/shoe_single_600x600-2.mp4",
  },
  {
    tool: "sirv_export_spin_360",
    args: { filename: "/s/shoe/shoe.spin", marketplace: "amazon", identifier: "B0TEST" },
    usual: "/s/shoe/B0TEST.zip",
    suggested: "/s/shoe/B0TEST-2.zip",
  },
]) {
  const output = tool === "sirv_spin_to_video" ? "filename" : "zip";
  const before = { ...spinFiles, [usual]: "old" };

  describe(`${tool} when its usual name is taken`, () => {
    it("offers to replace it or to keep both", async () => {
      const { files } = account(before);
      const { body } = await call(tool, args);
      expect(body.error.code).toBe("OUTPUT_EXISTS");
      expect(body.error.message).toContain(usual);
      expect(body.error.hint).toContain("overwrite=true");
      expect(body.error.hint).toContain(`output_name="${suggested.split("/").at(-1)}"`);
      expect(Object.fromEntries(files)).toEqual(before);
    });

    // The offer used to be a dead end: Sirv writes to its usual name first, so
    // a new name was refused as well for as long as the first file was there.
    it("keeps both under the name it offered", async () => {
      const { files, live } = account(before);
      const { isError, body } = await call(tool, {
        ...args,
        output_name: suggested.split("/").at(-1),
      });
      expect(isError).toBe(false);
      expect(body[output]).toBe(suggested);
      expect(body.replaced).toBeUndefined();
      expect(files.get(usual)).toBe("old");
      expect(files.get(suggested)).toBe("new");
      expect(live()).toEqual([...Object.keys(before), suggested].sort());
      expectNoLeftovers(files);
    });

    it("replaces it on request, and the old one goes to the Trash", async () => {
      const { files, live } = account(before);
      const { body } = await call(tool, { ...args, overwrite: true });
      expect(body[output]).toBe(usual);
      expect(body.replaced).toEqual([usual]);
      expect(body.note).toContain("Trash");
      expect(files.get(usual)).toBe("new");
      expect(files.get(`/.Trash${usual}`)).toBe("old");
      expect(live()).toEqual(Object.keys(before).sort());
      expectNoLeftovers(files);
    });

    it("does not claim a replacement when the move is refused", async () => {
      const { files } = account(before, {
        fail: { "/files/rename": () => ({ status: 403, message: "Access denied" }) },
      });
      const { body } = await call(tool, { ...args, overwrite: true });
      expect(body.moved).toBe(false);
      expect(body.replaced).toBeUndefined();
      expect(body.note).toContain("Access denied");
      expect(body.note).not.toContain("Trash");
      expect(files.get(usual)).toBe("old");
      expect(files.get(body[output])).toBe("new");
    });

    it("leaves the old one alone when the new one fails", async () => {
      const denied = () => ({ status: 403, message: "Denied" });
      const { files } = account(before, {
        fail: { "/files/spin2video": denied, "/files/spin2amazon360": denied },
      });
      const { isError } = await call(tool, { ...args, overwrite: true });
      expect(isError).toBe(true);
      expect(Object.fromEntries(files)).toEqual(before);
    });

    it("says which working folder to look in when Sirv does not answer in time", async () => {
      const late = () => ({ status: 504, message: "Gateway timeout" });
      const { files } = account(before, {
        fail: { "/files/spin2video": late, "/files/spin2amazon360": late },
      });
      const { body } = await call(tool, { ...args, overwrite: true });
      expect(body.error.hint).toMatch(/\/s\/shoe\/mcp-work-\w+/);
      expect(files.get(usual)).toBe("old");
    });
  });
}

describe("what a video is made from", () => {
  const row = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, `${i + 1}.jpg`]));

  it("is reported with the video", async () => {
    account({
      ...spinFiles,
      "/s/shoe/shoe.spin": JSON.stringify({ layers: { "1": row(1) } }),
      "/s/shoe/1.jpg": "x",
    });
    const { body } = await call("sirv_spin_to_video", { filename: "/s/shoe/shoe.spin", loops: 2 });
    expect(body).toMatchObject({ spin_frames: 1, rotations: 2 });
    expect(body.summary).toBe("1 spin frame, 2 rotations, 600x600");
  });

  it("counts frames the way Sirv picks them", () => {
    expect(framesUsed({ layers: { "1": row(72) } })).toEqual({ spin_frames: 72, rotations: 3 });
    const rows = { "1": row(36), "2": row(24) };
    expect(framesUsed({ layers: rows, settings: { startRow: 2 } })?.spin_frames).toBe(24);
    expect(framesUsed({ layers: rows }, "all", 5)).toEqual({ spin_frames: 60, rotations: 2 });
    // No row 1: Sirv starts at the lowest one.
    expect(framesUsed({ layers: { "4": row(10), "3": row(8) } })?.spin_frames).toBe(8);
    expect(framesUsed({ layers: { "1": row(600) } })?.spin_frames).toBe(512);
    expect(framesUsed(undefined)).toBeUndefined();
  });
});

describe("MSC exports", () => {
  const staged = "/.Export/MSC-Spins/12345.zip";
  it("says the fixed folder is taken, since no other name helps there", async () => {
    const { calls } = account({ ...spinFiles, [staged]: "old" });
    const { body } = await call("sirv_export_spin_360", {
      filename: "/s/shoe/shoe.spin",
      marketplace: "msc",
      identifier: "12345",
      output_name: "catalog",
    });
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(body.error.message).toContain(staged);
    expect(body.error.hint).toContain("sirv_move_file");
    expect(calls.every((path) => path === "/files/stat")).toBe(true);
  });
});

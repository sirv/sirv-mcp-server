import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeHttpError } from "../src/errors.js";
import { type ServerOptions, createServer } from "../src/server.js";

const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://api.test/v2" };

type Reply = { status?: number; body?: unknown };
type Handler = (path: string, init?: RequestInit) => Reply | undefined;

/** A fake Sirv API (and CDN). Unhandled API paths answer 404. */
function fakeSirv(handler: Handler, token: Reply = { body: { token: "tok", expiresIn: 1200 } }) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const json = (reply: Reply) =>
      new Response(JSON.stringify(reply.body ?? ""), {
        status: reply.status ?? 200,
        headers: { "Content-Type": "application/json" },
      });
    if (url.host !== "api.test")
      return new Response("gif", { headers: { "Content-Type": "image/gif" } });
    const path = url.pathname.replace("/v2", "");
    if (path === "/token") return json(token);
    if (path === "/account") return json({ body: { alias: "demo", cdnURL: "demo.sirv.com" } });
    calls.push(`${init?.method ?? "GET"} ${path}`);
    return json(handler(path, init) ?? { status: 404, body: { message: "Not Found" } });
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

import { once } from "node:events";
import { type IncomingHttpHeaders, createServer as httpServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "vitest";
import { createServer } from "../src/server.js";

type Request = {
  route: string;
  query: Record<string, string>;
  headers: IncomingHttpHeaders;
  body: unknown;
};

async function listen() {
  const requests: Request[] = [];
  const responses: { route: string; status: number }[] = [];
  const replies = new Map<string, (Response | Promise<Response>)[]>();
  const unexpected: string[] = [];
  const server = httpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const body =
      bytes.length && req.headers["content-type"] === "application/json"
        ? JSON.parse(bytes.toString())
        : bytes;
    requests.push({
      route,
      headers: req.headers,
      query: Object.fromEntries(url.searchParams),
      body,
    });
    let response = await replies.get(route)?.shift();
    if (!response && route === "POST /v2/token") {
      response = Response.json({ token: "fixture-token", expiresIn: 1200 });
    }
    if (!response) {
      unexpected.push(route);
      response = Response.json({ message: "Unexpected request" }, { status: 500 });
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    responses.push({ route, status: response.status });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    responses,
    reply(route: string, data: unknown, status = 200, headers?: Record<string, string>) {
      const queue = replies.get(route) ?? [];
      queue.push(
        data instanceof Response
          ? data
          : Promise.resolve(data).then((value) => Response.json(value, { status, headers })),
      );
      replies.set(route, queue);
    },
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
      expect(unexpected, "Unplanned HTTP requests").toEqual([]);
      for (const [route, responses] of replies) expect(responses, route).toHaveLength(0);
    },
  };
}

export type Api = Awaited<ReturnType<typeof listen>>;

export const it = test.extend<{
  api: Api;
  mcp: Client;
}>({
  // biome-ignore lint/correctness/noEmptyPattern: Vitest requires fixture dependencies to be destructured.
  api: async ({}, use) => {
    const api = await listen();
    try {
      await use(api);
    } finally {
      await api.close();
    }
  },
  mcp: async ({ api }, use) => {
    const client = new Client({ name: "integration", version: "1" });
    try {
      await connectMcp(client, api.url);
      await use(client);
    } finally {
      await client.close();
    }
  },
});

export async function connectMcp(client: Client, url: string) {
  const config = {
    baseUrl: `${url}/v2`,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    jwtSecret: "fixture-signing-key",
  };
  const entry = process.env.SIRV_TEST_ENTRY;
  if (entry) {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [entry],
        env: {
          SIRV_API_BASE_URL: config.baseUrl,
          SIRV_CLIENT_ID: config.clientId,
          SIRV_CLIENT_SECRET: config.clientSecret,
          SIRV_JWT_SECRET: config.jwtSecret,
        },
      }),
    );
  } else {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(config).connect(a);
    await client.connect(b);
  }
}

export async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
  error = false,
) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content;
  if (!Array.isArray(content)) throw new Error("Expected MCP content");
  const text = content.find((block) => block.type === "text")?.text;
  expect(Boolean(result.isError), text).toBe(error);
  return { body: JSON.parse(text), ui: result.structuredContent, content };
}

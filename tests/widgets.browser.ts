import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, expect, onTestFinished } from "vitest";
import { type Api, call, it } from "./sirv-fixture.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

async function widget(api: Api, mcp: Client, name: string, output: unknown, blocked = false) {
  const { contents } = await mcp.readResource({ uri: `ui://sirv/${name}.html` });
  const resource = contents[0];
  if (!resource || !("text" in resource)) throw new Error("Missing widget HTML");
  const html = resource.text;
  api.reply(
    "GET /widget",
    new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
        "Permissions-Policy": blocked ? "clipboard-write=()" : "clipboard-write=(self)",
      },
    }),
  );
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  onTestFinished(async () => {
    await page.close();
    expect(errors).toEqual([]);
  });
  if (output === undefined) {
    // An MCP Apps host sends the result after the iframe completes its handshake.
    api.reply(
      "GET /host",
      new Response(
        `<!doctype html><link rel="icon" href="data:,">
      <script>
        window.received = [];
        addEventListener("message", ({source,data})=>{
          received.push(data);
          if(data.method==="ui/initialize")source.postMessage({jsonrpc:"2.0",id:data.id,result:{hostContext:{}}},"*");
        });
      </script>
      <iframe src="/widget"></iframe>`,
        { headers: { "Content-Type": "text/html" } },
      ),
    );
    await page.goto(`${api.url}/host`);
    await page.waitForFunction("received.some(m=>m.method==='ui/notifications/initialized')");
    return page;
  }
  await page.addInitScript((data) => {
    Object.assign(globalThis, { openai: { toolOutput: data } });
  }, output);
  await page.goto(`${api.url}/widget`);
  return page;
}

it("renders decimal MB, request counts and daily bars from the usage tool", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account/storage", { used: 126170000, plan: 400000000, extra: 100000000 });
  api.reply("GET /v2/stats/http", { "1593561600000": { total: { count: 9, size: 900000000 } } });
  const { ui } = await call(mcp, "sirv_get_usage", { from: "2020-07-01", to: "2020-07-02" });
  const page = await widget(api, mcp, "usage", ui);
  const text = await page.locator("body").innerText();
  for (const label of ["126.17 MB", "500 MB", "25%", "900 MB", "9 requests"])
    expect(text).toContain(label);
  expect(await page.locator("rect title").allTextContents()).toEqual(["2020-07-01: 900 MB"]);
});

it("shows the same file size as the Sirv app in search results", async ({ api, mcp }) => {
  api.reply("POST /v2/files/search", {
    total: 1,
    hits: [{ filename: "/Shoe.jpg", size: 3610000 }],
  });
  api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
  const { ui } = await call(mcp, "sirv_search_files", { query: "shoe" });
  const page = await widget(api, mcp, "gallery", ui);
  expect(await page.getByRole("button", { name: /Shoe.jpg/ }).innerText()).toContain("3.61 MB");
});

for (const blocked of [true, false]) {
  for (const spin of [true, false]) {
    const name = spin ? "spin" : "image-preview";
    it(name +
      (blocked
        ? " copies or selects the text when the host blocks clipboard.writeText"
        : " copies the current value to the clipboard"), async ({ api, mcp }) => {
      const { ui, body } = spin
        ? await call(mcp, "sirv_get_spin_embed_code", {
            filename: "/shoe.spin",
            account_alias: "shop",
            inline_preview: false,
          })
        : await call(mcp, "sirv_build_image_url", {
            file_path: "/shoe.jpg",
            width: 400,
            account_alias: "shop",
          });
      const page = await widget(api, mcp, name, ui, blocked);
      if (!spin) await page.locator("#sv-format").selectOption("webp");
      const button = page.getByRole("button", { name: "Copy", exact: true });
      await button.click();
      const expected = spin ? body.embed : "https://shop.sirv.com/shoe.jpg?w=400&format=webp";
      // A host may still support selection-based copy. Check the effect of either path.
      const feedback = page.getByRole("button", {
        name: /^(Copied|Select and copy|Press (Ctrl|Cmd)\+C)$/,
      });
      await feedback.waitFor({ timeout: 1500 });
      if ((await feedback.innerText()) === "Copied") {
        expect(await page.evaluate("navigator.clipboard.readText()")).toBe(expected);
      } else {
        expect(blocked).toBe(true);
        expect(await page.evaluate("getSelection().toString()")).toBe(expected);
      }
    });
  }
}

it("loads a delayed folder result in an MCP Apps iframe and forwards navigation to the host", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/files/readdir", {
    contents: [{ filename: "Shoes", isDirectory: true }],
    continuation: "page+2=",
  });
  api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
  const { ui } = await call(mcp, "sirv_list_folder", { dirname: "/catalog" });
  const page = await widget(api, mcp, "gallery", undefined);
  const frame = page.frames().find((f) => f.url().endsWith("/widget"));
  if (!frame) throw new Error("Missing gallery frame");
  await page.evaluate(
    `frames[0].postMessage(${JSON.stringify({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: ui } })},"*")`,
  );
  await frame.getByRole("button", { name: /Shoes/ }).click();
  await frame.locator("#sv-next").click();
  await page.waitForFunction("received.filter(m=>m.method==='ui/message').length===2");
  expect(
    await page.evaluate(
      "received.filter(m=>m.method==='ui/message').map(m=>m.params.content.text)",
    ),
  ).toEqual([expect.stringContaining("/catalog/Shoes"), expect.stringContaining("page+2=")]);
});

it("restores an edit for the same image result but starts a new result at its requested URL", async ({
  api,
  mcp,
}) => {
  const build = (width: number) =>
    call(mcp, "sirv_build_image_url", { file_path: "/shoe.jpg", account_alias: "shop", width });
  const original = await build(450);
  const next = await build(640);
  const page = await widget(api, mcp, "image-preview", original.ui);
  await page.evaluate("window.openai.setWidgetState = state=>window.openai.widgetState=state");
  await page.locator("#sv-format").selectOption("webp");
  await page.evaluate(`dispatchEvent(new Event('openai:set_globals'))`);
  expect(await page.locator("#sv-urltext").textContent()).toBe(`${original.body.url}&format=webp`);
  await page.evaluate(
    `window.openai.toolOutput=${JSON.stringify(next.ui)};dispatchEvent(new Event('openai:set_globals'))`,
  );
  expect(await page.locator("#sv-urltext").textContent()).toBe(next.body.url);
});

it("makes an empty folder page with a continuation navigable and names the correct folder", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/files/readdir", { contents: [], continuation: "next+1=" });
  api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
  const { ui } = await call(mcp, "sirv_list_folder", { dirname: "/2026 uploads" });
  const page = await widget(api, mcp, "gallery", ui);
  await page.evaluate("window.openai.sendFollowUpMessage = ({prompt})=>window.sent=prompt");
  expect(await page.locator("#sv-next").count()).toBe(1);
  await page.locator("#sv-next").click();
  expect(await page.evaluate("window.sent")).toContain("/2026 uploads");
  expect(await page.evaluate("window.sent")).toContain("next+1=");
});

it("shows the full search total in both layouts and opens the selected file", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/search", {
    hits: {
      total: { value: 72 },
      hits: [{ _source: { filename: "/2026/a & b.jpg", size: 1200 } }],
    },
  });
  api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
  const { body, ui } = await call(mcp, "sirv_search_files", { query: "*", size: 1 });
  expect(body.total).toBe(72);
  const page = await widget(api, mcp, "gallery", ui);
  await page.evaluate("window.openai.sendFollowUpMessage = ({prompt})=>window.sent=prompt");
  for (const mode of ["List", "Grid"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    expect(await page.locator(".sv-chip").first().innerText()).toBe("1 of 72");
    await page.getByRole("button", { name: /a & b.jpg/ }).click();
    expect(await page.evaluate("window.sent")).toContain("/2026/a & b.jpg");
  }
});

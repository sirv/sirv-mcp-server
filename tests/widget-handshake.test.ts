import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_JS } from "../src/ui/shared.js";

type Message = Record<string, unknown> & { params?: Record<string, unknown> };

/**
 * Run the real widget bootstrap inside a fake iframe and capture what it posts
 * to the host. `send` delivers a host message to the widget.
 */
function bootWidget() {
  const posted: Message[] = [];
  const listeners: Record<string, Array<(event: { data: unknown }) => void>> = {};
  const out = { innerHTML: "" };
  const rendered: unknown[] = [];

  const context = vm.createContext({
    window: {
      addEventListener: (type: string, fn: (event: { data: unknown }) => void) => {
        listeners[type] = [...(listeners[type] ?? []), fn];
      },
      parent: { postMessage: (message: Message) => posted.push(message) },
    },
    document: {
      readyState: "complete",
      documentElement: { style: {}, getBoundingClientRect: () => ({ height: 181.2 }) },
      getElementById: (id: string) => (id === "sv-out" ? out : null),
      addEventListener() {},
    },
    setTimeout: () => 0,
    onRender: (data: unknown) => rendered.push(data),
  });
  vm.runInContext(`${BOOTSTRAP_JS}\nsvBoot(onRender);`, context);

  const send = (message: Message) => {
    for (const fn of listeners.message ?? []) fn({ data: { jsonrpc: "2.0", ...message } });
  };
  const fire = (type: string) => {
    for (const fn of listeners[type] ?? []) fn({ data: undefined });
  };
  return { posted, send, fire, rendered };
}

describe("MCP Apps widget handshake", () => {
  // A host validates ui/initialize. Sending core MCP's clientInfo/capabilities
  // here got the request rejected, the view never initialized, and ChatGPT
  // showed "Sirv timed out" over a tool call that had answered in a second.
  it("opens with the MCP Apps field names, not core MCP's", () => {
    const { posted } = bootWidget();
    const init = posted[0];
    expect(init?.method).toBe("ui/initialize");
    expect(init?.params?.appInfo).toEqual({
      name: expect.any(String),
      version: expect.any(String),
    });
    expect(init?.params?.appCapabilities).toBeTypeOf("object");
    expect(init?.params?.protocolVersion).toBeTypeOf("string");
    expect(init?.params).not.toHaveProperty("clientInfo");
    expect(init?.params).not.toHaveProperty("capabilities");
  });

  it("completes the handshake and reports its height once the host answers", () => {
    const { posted, send } = bootWidget();
    send({ id: posted[0]?.id, result: { protocolVersion: "2026-01-26", hostContext: {} } });
    expect(posted.map((m) => m.method)).toEqual([
      "ui/initialize",
      "ui/notifications/initialized",
      "ui/notifications/size-changed",
    ]);
    expect(posted[2]?.params).toEqual({ height: 182 });
  });

  it("renders the result the host pushes", () => {
    const { send, rendered } = bootWidget();
    send({
      method: "ui/notifications/tool-result",
      params: { structuredContent: { kind: "usage" } },
    });
    expect(rendered).toEqual([{ kind: "usage" }]);
  });

  it("answers host requests instead of leaving the host waiting", () => {
    const { posted, send } = bootWidget();
    // Host request ids are the host's own sequence and do start at 0.
    send({ id: 0, method: "ui/resource-teardown", params: {} });
    send({ id: 1, method: "ping" });
    send({ id: 2, method: "tools/list" });
    expect(posted.slice(1)).toEqual([
      { jsonrpc: "2.0", id: 0, result: {} },
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, error: { code: -32601, message: "Method not found" } },
    ]);
  });

  // Rendering tears down and rebuilds the view, which for the spin restarts the
  // viewer. Hosts send events on resize, and the widget reports a new height
  // after it renders, so repainting on every event looped forever in ChatGPT.
  it("does not re-render when the host repeats itself with unchanged data", () => {
    const { send, fire, rendered } = bootWidget();
    const result = {
      method: "ui/notifications/tool-result",
      params: { structuredContent: { kind: "spin", src: "https://demo.sirv.com/a.spin" } },
    };
    send(result);
    send(result);
    fire("openai:set_globals");
    fire("openai:set_globals");
    expect(rendered).toHaveLength(1);
  });

  it("still re-renders when the data really changes", () => {
    const { send, rendered } = bootWidget();
    send({ method: "ui/notifications/tool-result", params: { structuredContent: { n: 1 } } });
    send({ method: "ui/notifications/tool-result", params: { structuredContent: { n: 2 } } });
    expect(rendered).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

// Widgets live in a sandboxed iframe where the host may not have granted
// clipboard access. The Copy button used to flash "Copied" whatever happened.
describe("Copy button", () => {
  function press(clipboard: "works" | "blocked" | "absent", execCommandResult: boolean) {
    const button = { textContent: "Copy", onClick: () => {} };
    let selected = false;
    const context = vm.createContext({
      window: {
        addEventListener() {},
        getSelection: () => ({
          removeAllRanges() {},
          addRange() {
            selected = true;
          },
        }),
      },
      navigator: {
        platform: "Win32",
        clipboard:
          clipboard === "absent"
            ? undefined
            : {
                writeText: () =>
                  clipboard === "works" ? Promise.resolve() : Promise.reject(new Error("denied")),
              },
      },
      document: {
        readyState: "complete",
        documentElement: { style: {} },
        getElementById: () => null,
        addEventListener() {},
        createElement: () => ({ style: {}, setAttribute() {}, select() {} }),
        createRange: () => ({ selectNodeContents() {} }),
        body: { appendChild() {}, removeChild() {} },
        execCommand: () => execCommandResult,
      },
      setTimeout: () => 0,
      button: {
        addEventListener: (_type: string, fn: () => void) => {
          button.onClick = fn;
        },
        get textContent() {
          return button.textContent;
        },
        set textContent(value: string) {
          button.textContent = value;
        },
      },
    });
    vm.runInContext(
      `${BOOTSTRAP_JS}\nsvWireCopy(button, function () { return "https://x/y.jpg"; }, {});`,
      context,
    );
    button.onClick();
    return new Promise<{ label: string; selected: boolean }>((resolve) =>
      setTimeout(() => resolve({ label: button.textContent, selected }), 0),
    );
  }

  it("says Copied when the clipboard accepts the text", async () => {
    expect(await press("works", false)).toEqual({ label: "Copied", selected: false });
  });

  it("falls back to selection copy when the clipboard is blocked", async () => {
    expect(await press("blocked", true)).toEqual({ label: "Copied", selected: false });
    expect(await press("absent", true)).toEqual({ label: "Copied", selected: false });
  });

  it("selects the text and names the keystroke when nothing can copy", async () => {
    expect(await press("blocked", false)).toEqual({ label: "Press Ctrl+C", selected: true });
  });
});

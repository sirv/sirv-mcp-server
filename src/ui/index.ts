import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GALLERY_HTML } from "./components/gallery.js";
import { IMAGE_PREVIEW_HTML } from "./components/image-preview.js";
import { SPIN_HTML } from "./components/spin.js";
import { USAGE_HTML } from "./components/usage.js";

/**
 * Inline UI components (Apps SDK / MCP Apps "widgets").
 *
 * A tool opts in by adding widgetMeta() to its _meta and returning
 * structuredContent shaped for that widget. Hosts that support UI render the
 * component; hosts that don't simply show the text content, so every tool still
 * works everywhere.
 */

/** MIME type that marks a resource as a renderable MCP App component. */
const WIDGET_MIME = "text/html;profile=mcp-app";

/**
 * Widgets load thumbnails and sirv.js from the account's own delivery domain,
 * which is per-account (alias.sirv.com) and only known at runtime - hence the
 * wildcards rather than an exact host.
 */
const CSP_DOMAINS = ["https://*.sirv.com", "https://*.sirvcdn.com"];

export interface WidgetDefinition {
  /** Resource name registered on the server. */
  name: string;
  /** Stable resource URI referenced from tool _meta. */
  uri: string;
  title: string;
  html: string;
  /** Status line shown while the tool runs. */
  invoking: string;
  /** Status line shown once it returns. */
  invoked: string;
}

export const WIDGETS = {
  gallery: {
    name: "sirv-gallery",
    uri: "ui://sirv/gallery.html",
    title: "Sirv asset gallery",
    html: GALLERY_HTML,
    invoking: "Searching your Sirv library",
    invoked: "Showing matching assets",
  },
  imagePreview: {
    name: "sirv-image-preview",
    uri: "ui://sirv/image-preview.html",
    title: "Sirv image preview",
    html: IMAGE_PREVIEW_HTML,
    invoking: "Building the image URL",
    invoked: "Image URL ready",
  },
  spin: {
    name: "sirv-spin",
    uri: "ui://sirv/spin.html",
    title: "Sirv 360 spin",
    html: SPIN_HTML,
    invoking: "Preparing the 360 spin",
    invoked: "Spin ready",
  },
  usage: {
    name: "sirv-usage",
    uri: "ui://sirv/usage.html",
    title: "Sirv account usage",
    html: USAGE_HTML,
    invoking: "Reading account usage",
    invoked: "Usage summary ready",
  },
} as const satisfies Record<string, WidgetDefinition>;

export type WidgetKey = keyof typeof WIDGETS;

/** Widgets can be turned off entirely for hosts where they get in the way. */
export function widgetsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.SIRV_MCP_WIDGETS?.trim().toLowerCase() ?? "on") !== "off";
}

/**
 * _meta to attach to a tool so hosts know which component renders its result.
 * Both the MCP Apps key (`ui.resourceUri`) and the OpenAI alias are emitted, so
 * the same server works in ChatGPT and in other MCP Apps hosts.
 */
export function widgetMeta(key: WidgetKey): Record<string, unknown> | undefined {
  if (!widgetsEnabled()) return undefined;
  const widget = WIDGETS[key];
  return {
    ui: { resourceUri: widget.uri },
    "openai/outputTemplate": widget.uri,
    "openai/toolInvocation/invoking": widget.invoking,
    "openai/toolInvocation/invoked": widget.invoked,
    "openai/widgetAccessible": true,
  };
}

/**
 * Sandbox declaration carried by every widget resource.
 *
 * MCP Apps (SEP-1865) spells the CSP fields camelCase. Getting the shape wrong
 * is not cosmetic: the host then cannot read the declared domains and falls
 * back to `img-src 'self' data:`, which blocks every thumbnail and spin GIF the
 * widgets load from the Sirv CDN. The OpenAI Apps SDK uses snake_case under its
 * own key for the same thing, so both spellings are emitted.
 */
const CSP_FIELDS = {
  // The spin viewer (sirv.js) reads the spin's frame list from the account
  // domain with fetch. Claude's sandbox maps this list to connect-src and
  // blocked those requests while it was empty; the viewer only came up through
  // its slower fallback.
  connectDomains: CSP_DOMAINS,
  resourceDomains: CSP_DOMAINS,
  frameDomains: [] as string[],
  baseUriDomains: [] as string[],
};

export const WIDGET_RESOURCE_META: Record<string, unknown> = {
  ui: {
    prefersBorder: true,
    // Two spellings on purpose. The MCP Apps spec nests the domains under
    // `ui.csp`; the Apps SDK docs put the same fields directly on `ui`. Only
    // the nested form was emitted before, which is why ChatGPT reported
    // "CSP off" - it looks for the flat fields and found none.
    ...CSP_FIELDS,
    csp: CSP_FIELDS,
  },
  "openai/widgetPrefersBorder": true,
  // ...and the OpenAI key uses snake_case for the same thing.
  "openai/widgetCSP": { connect_domains: CSP_DOMAINS, resource_domains: CSP_DOMAINS },
};

/** Register every widget as a readable MCP resource. */
export function registerWidgets(server: McpServer): void {
  if (!widgetsEnabled()) return;

  for (const widget of Object.values(WIDGETS) as WidgetDefinition[]) {
    server.registerResource(
      widget.name,
      widget.uri,
      { title: widget.title, mimeType: WIDGET_MIME, _meta: WIDGET_RESOURCE_META },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: WIDGET_MIME,
            text: widget.html,
            // The same _meta has to ride the resources/read response, not just
            // the resources/list entry: hosts read the sandbox declaration off
            // the contents item they are about to render, and several never
            // look at the listing at all.
            _meta: WIDGET_RESOURCE_META,
          },
        ],
      }),
    );
  }
}

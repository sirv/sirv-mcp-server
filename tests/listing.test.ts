import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";

// What a directory checks in the tool listing before it accepts a server.
// Claude's directory submission rejected two things: tools without
// annotations.title, and a parameter with no "type" of its own.

async function listTools(localFiles: boolean) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://api.test/v2" };
  await createServer(config, { localFiles }).connect(a);
  const client = new Client({ name: "listing", version: "0" });
  await client.connect(b);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

/** Every schema node under `node`, with the path it was found at. */
function schemaNodes(node: unknown, path: string, found: Array<[string, Record<string, unknown>]>) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return found;
  const schema = node as Record<string, unknown>;
  found.push([path, schema]);
  for (const [name, child] of Object.entries((schema.properties ?? {}) as object))
    schemaNodes(child, `${path}.${name}`, found);
  schemaNodes(schema.items, `${path}[]`, found);
  schemaNodes(schema.additionalProperties, `${path}{}`, found);
  for (const key of ["anyOf", "oneOf", "allOf"])
    for (const [index, option] of ((schema[key] ?? []) as unknown[]).entries())
      schemaNodes(option, `${path}.${key}${index}`, found);
  return found;
}

for (const [where, localFiles, count] of [
  ["hosted connector", false, 26],
  ["local install", true, 27],
] as const) {
  describe(`tool listing of the ${where}`, () => {
    it(`has ${count} tools, each with a human-readable name in annotations.title`, async () => {
      const tools = await listTools(localFiles);
      expect(tools).toHaveLength(count);
      for (const tool of tools) {
        const title = tool.annotations?.title;
        expect(title, tool.name).toBeTypeOf("string");
        expect(title?.trim().length, tool.name).toBeGreaterThan(3);
        // A name for people, not the identifier again.
        expect(title, tool.name).not.toContain("sirv_");
        // The spec's two title fields must not disagree.
        expect(title, tool.name).toBe(tool.title);
        // Adding the title must not lose the hints that were there.
        expect(tool.annotations?.readOnlyHint, tool.name).toBeTypeOf("boolean");
        expect(tool.annotations?.destructiveHint, tool.name).toBeTypeOf("boolean");
      }
      expect(new Set(tools.map((tool) => tool.annotations?.title)).size).toBe(count);
    });

    // A schema used for two parameters of one tool came out as
    // {"$ref": "#/properties/from"} for the second, with no type.
    it("gives every parameter its own type, with no references", async () => {
      for (const tool of await listTools(localFiles)) {
        for (const schema of [tool.inputSchema, tool.outputSchema]) {
          expect(JSON.stringify(schema ?? {}), tool.name).not.toContain("$ref");
          for (const [path, node] of schemaNodes(schema, tool.name, [])) {
            const typed = ["type", "anyOf", "oneOf", "allOf", "enum", "const"].some(
              (key) => key in node,
            );
            expect(typed, `${path} has no type`).toBe(true);
          }
        }
      }
    });
  });
}

it("types the second path of a move, a copy and a watermark as a string", async () => {
  const tools = await listTools(true);
  const input = (name: string) =>
    tools.find((tool) => tool.name === name)?.inputSchema.properties as Record<
      string,
      { type?: string; description?: string; properties?: Record<string, { type?: string }> }
    >;
  for (const name of ["sirv_move_file", "sirv_copy_file"]) {
    expect(input(name).to, name).toMatchObject({ type: "string", minLength: 1 });
    expect(input(name).from, name).toMatchObject({ type: "string", minLength: 1 });
    expect(input(name).to?.description, name).not.toBe(input(name).from?.description);
  }
  expect(input("sirv_build_image_url").watermark?.properties?.image?.type).toBe("string");
});

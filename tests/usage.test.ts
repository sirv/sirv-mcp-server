import fc from "fast-check";
import { expect } from "vitest";
import { call, it } from "./sirv-fixture.js";

const storage = "GET /v2/account/storage";
const transfer = "GET /v2/stats/http";
const period = { from: "2024-02-01", to: "2024-02-29" };
const bucket = { total: { size: 1024, count: 8 } };

it("keeps byte and request totals consistent across sparse, out-of-order days including leap day", async ({
  api,
  mcp,
}) => {
  const days = fc.uniqueArray(
    fc.record({
      day: fc.integer({ min: 1, max: 29 }),
      bytes: fc.integer({ min: 0, max: 1000000000 }),
      requests: fc.nat(1000),
    }),
    { selector: (p) => p.day, minLength: 1, maxLength: 29 },
  );
  await fc.assert(
    fc.asyncProperty(days, async (rows) => {
      const raw = Object.fromEntries(
        rows.map(({ day, bytes, requests }) => [
          Date.UTC(2024, 1, day),
          { total: { size: bytes, count: requests } },
        ]),
      );
      api.reply(transfer, raw);
      const { body, ui } = await call(mcp, "sirv_get_usage", { metric: "transfer", ...period });
      const bytes = rows.reduce((a, p) => a + p.bytes, 0);
      const requests = rows.reduce((a, p) => a + p.requests, 0);
      expect(body.transferSummary).toMatchObject({ ...period, bytes, requests });
      expect(ui).toMatchObject({
        storage: null,
        transfer: {
          ...period,
          total: bytes,
          requests,
          series: rows
            .slice()
            .sort((a, b) => a.day - b.day)
            .map((r) => ({ label: `2024-02-${String(r.day).padStart(2, "0")}`, bytes: r.bytes })),
        },
      });
      expect(api.requests.at(-1)?.query).toEqual(period);
    }),
    {
      numRuns: 30,
      seed: 20261212,
      examples: [
        [
          [
            { day: 29, bytes: 0, requests: 2 },
            { day: 1, bytes: 800, requests: 1 },
          ],
        ],
      ],
    },
  );
});

for (const bad of [
  { from: "2023-02-29" },
  { to: "not-a-date" },
  { from: "2024-03-02", to: "2024-03-01" },
]) {
  it(`rejects an invalid transfer period ${JSON.stringify(bad)} before requesting statistics`, async ({
    api,
    mcp,
  }) => {
    const { body } = await call(mcp, "sirv_get_usage", { ...period, ...bad }, true);
    expect(body.error.code).toBe("INVALID_PERIOD");
    expect(api.requests).toHaveLength(0);
  });
}

for (const [label, value] of [
  ["a missing total", {}],
  ["a missing count", { total: { size: 100 } }],
  ["a negative byte count", { total: { size: -1, count: 3 } }],
  ["a nonnumeric count", { total: { size: 1, count: "2" } }],
] as const) {
  it(`keeps storage and refuses misleading partial figures on ${label}`, async ({ api, mcp }) => {
    api.reply(storage, { used: 512, plan: 1024 });
    api.reply(transfer, { [Date.UTC(2024, 1, 2)]: bucket, [Date.UTC(2024, 1, 3)]: value });
    const { body, ui } = await call(mcp, "sirv_get_usage", period);
    expect(body).not.toHaveProperty("transferSummary");
    expect(body.transferError.code).toBe("INVALID_TRANSFER_DATA");
    expect(ui).toMatchObject({ storage: { used: 512 }, transfer: null });
  });
}

it("rejects a timestamp outside the calendar instead of crashing the result renderer", async ({
  api,
  mcp,
}) => {
  api.reply(transfer, { "99999999999999999": bucket });
  const { body } = await call(mcp, "sirv_get_usage", { metric: "transfer", ...period }, true);
  expect(body.error.code).toBe("INVALID_TRANSFER_DATA");
});

it("still gives transfer totals when the storage endpoint is down", async ({ api, mcp }) => {
  api.reply(storage, { message: "Unavailable" }, 503);
  api.reply(transfer, { [Date.UTC(2024, 1, 29)]: bucket });
  const { body, ui } = await call(mcp, "sirv_get_usage", period);
  expect(body.storageError.code).toBe("HTTP_503");
  expect(ui).toMatchObject({ storage: null, transfer: { total: 1024, requests: 8 } });
});

it("requests storage only and reports zero usage without a transfer total", async ({
  api,
  mcp,
}) => {
  api.reply(storage, { used: 0, remaining: 250, files: 0 });
  const { body, ui } = await call(mcp, "sirv_get_usage", { metric: "storage" });
  expect(body).not.toHaveProperty("transferSummary");
  expect(ui).toMatchObject({ storage: { used: 0, total: 250, files: 0 }, transfer: null });
});

for (const raw of [{ used: -1 }, {}, new Response(null, { status: 204 })]) {
  it(`explains unavailable storage data for ${raw instanceof Response ? "no content" : JSON.stringify(raw)}`, async ({
    api,
    mcp,
  }) => {
    api.reply(storage, raw instanceof Response ? raw.clone() : raw);
    api.reply(transfer, { [Date.UTC(2024, 1, 29)]: bucket });
    const { body, ui } = await call(mcp, "sirv_get_usage", period);
    expect(body.storageError.code).toBe("INVALID_STORAGE_DATA");
    expect(body).not.toHaveProperty("storage");
    expect(ui).toMatchObject({ storage: null, transfer: { total: 1024, requests: 8 } });
  });
}

it("rejects an empty transfer response without discarding known storage", async ({ api, mcp }) => {
  api.reply(storage, { used: 10 });
  api.reply(transfer, new Response(null, { status: 204 }));
  const { body } = await call(mcp, "sirv_get_usage", period);
  expect(body.transferError.code).toBe("INVALID_TRANSFER_DATA");
  expect(body.storage.used).toBe(10);
});

it("rejects missing data when no usable measurements came back", async ({ api, mcp }) => {
  api.reply(storage, new Response(null, { status: 204 }));
  const { body } = await call(mcp, "sirv_get_usage", { metric: "storage" }, true);
  expect(body.error.code).toBe("INVALID_STORAGE_DATA");
});

import { describe, expect, it, vi } from "vitest";
import { logger, maskSecrets, registerSecret } from "../src/logger.js";
import { fail, ok } from "../src/tools/result.js";

describe("secret masking", () => {
  it("masks a whole secret even when a shorter part was registered first", () => {
    registerSecret("synthetic");
    registerSecret("longer-synthetic-value");
    expect(maskSecrets("value=longer-synthetic-value")).toBe("value=***");
    for (const result of [
      ok({ value: "longer-synthetic-value" }),
      fail(new Error("longer-synthetic-value")),
    ]) {
      expect(JSON.stringify(result.content)).not.toContain("longer-***-value");
    }
  });

  it("redacts both sides of overlapping values, including repeated matches", () => {
    registerSecret("abcd1234");
    registerSecret("1234efgh");
    registerSecret("zxyzz");
    expect(maskSecrets("first: abcd1234efgh, second: zxyzzxyzz")).toBe("first: ***, second: ***");
  });

  it("retains no bearer token suffix when a registered fragment occurs in the token", () => {
    registerSecret("frag123");
    expect(maskSecrets("Authorization: Bearer abc.frag123.tail")).toBe("Authorization: Bearer ***");
  });

  it("redacts registered secrets anywhere in a string", () => {
    registerSecret("super-secret-value");
    expect(maskSecrets("token is super-secret-value here")).toBe("token is *** here");
  });

  it("redacts bearer tokens even if not registered", () => {
    expect(maskSecrets("Authorization: Bearer abc.def.ghi-123")).toBe("Authorization: Bearer ***");
  });

  it("never leaks a known secret through the logger (CI guard)", () => {
    const secret = "AKIA-leak-test-1234567890";
    registerSecret(secret);
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    logger.info("issuing token", { token: secret, clientSecret: secret });
    logger.error(`raw secret ${secret}`);
    spy.mockRestore();

    const all = written.join("\n");
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain(secret);
  });
});

import { describe, expect, it, vi } from "vitest";
import { logger, maskSecrets, registerSecret } from "../src/logger.js";

describe("secret masking", () => {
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

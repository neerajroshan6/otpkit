import { afterEach, describe, expect, it, vi } from "vitest";
import { consoleProvider } from "@otpkitjs/provider-console";

describe("consoleProvider", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("writes the message body", async () => {
    const lines: string[] = [];
    const provider = consoleProvider({ write: (l) => lines.push(l) });
    await provider.send({ tenantId: "default", requestId: "r1", channel: "sms", purpose: "login", to: "9999900000", body: "code 123456", code: "123456", expiresInSec: 300 });
    expect(lines).toEqual(['[otpkit:sms] to=9999900000 purpose=login body="code 123456"']);
  });

  it("refuses to start in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => consoleProvider()).toThrow(/production/);
  });
});

// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

// The prod Turbopack build inlines lib/db.ts into several server chunks, so the
// module body runs more than once per process. vi.resetModules() reproduces
// that: a second import is a fresh copy of the module. Both copies must hand
// back the SAME clients, or each opens its own connection pools.
describe("lib/db client singleton", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.__prismaWrite = undefined;
    globalThis.__prismaRead = undefined;
  });

  it("reuses one client pair across module copies in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "mysql://u:p@writer.invalid:3306/db");
    vi.stubEnv("DATABASE_URL_RO", "mysql://u:p@reader.invalid:3306/db");
    vi.resetModules();
    const a = await import("@/lib/db");
    vi.resetModules();
    const b = await import("@/lib/db");
    expect(b.db.read).toBe(a.db.read);
    expect(b.db.write).toBe(a.db.write);
    expect(a.db.read).not.toBe(a.db.write);
  });
});

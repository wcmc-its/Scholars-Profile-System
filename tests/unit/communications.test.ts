/**
 * `isCommunications`: an External Affairs grant with either function, read from the
 * registry only while `FUNCTIONAL_ROLES_AUTHZ` is on, fail-closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockRegistryAdmits } = vi.hoisted(() => ({ mockRegistryAdmits: vi.fn() }));
vi.mock("@/lib/auth/functional-role-authz", () => ({
  registryAdmitsExternalAffairs: mockRegistryAdmits,
}));

import { isCommunications, isFundraisingOnly } from "@/lib/auth/communications";

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isCommunications", () => {
  it("is false without a registry read while FUNCTIONAL_ROLES_AUTHZ is off", async () => {
    vi.stubEnv("FUNCTIONAL_ROLES_AUTHZ", "off");
    expect(await isCommunications("com1")).toBe(false);
    expect(mockRegistryAdmits).not.toHaveBeenCalled();
  });

  it("asks the registry for the Communications function while it is on", async () => {
    vi.stubEnv("FUNCTIONAL_ROLES_AUTHZ", "on");
    mockRegistryAdmits.mockResolvedValue(true);
    expect(await isCommunications("com2")).toBe(true);
    expect(mockRegistryAdmits).toHaveBeenCalledWith("com2", "communications");
  });

  it("admits the Development function too, and flags it alone as fundraising-only", async () => {
    vi.stubEnv("FUNCTIONAL_ROLES_AUTHZ", "on");
    mockRegistryAdmits.mockImplementation(async (_c: string, fn: string) => fn === "development");
    expect(await isCommunications("dev1")).toBe(true);
    expect(await isFundraisingOnly("dev1")).toBe(true);
    mockRegistryAdmits.mockResolvedValue(true);
    expect(await isFundraisingOnly("both1")).toBe(false);
  });

  it("fails closed when the registry read throws", async () => {
    vi.stubEnv("FUNCTIONAL_ROLES_AUTHZ", "on");
    mockRegistryAdmits.mockRejectedValue(new Error("down"));
    expect(await isCommunications("com3")).toBe(false);
  });
});

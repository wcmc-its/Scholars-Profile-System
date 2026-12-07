import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockFindMany } = vi.hoisted(() => ({ mockFindMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { scholar: { findMany: mockFindMany } } }));

import { GET } from "@/app/api/scholars/route";

const req = (auth?: string) =>
  new NextRequest("http://localhost/api/scholars", {
    headers: auth ? { authorization: auth } : {},
  });

describe("GET /api/scholars (ED profile list)", () => {
  beforeEach(() => {
    process.env.ED_PROFILES_TOKEN = "ed-secret";
    delete process.env.ED_PROFILES_TOKEN_PREVIOUS;
    process.env.SITE_URL = "https://scholars.example.org";
    mockFindMany.mockReset().mockResolvedValue([
      { cwid: "abc1001", slug: "jane-doe", roleCategory: "full_time_faculty" },
      { cwid: "abc1002", slug: "student-x", roleCategory: "doctoral_student_phd" },
    ]);
  });

  it("401s without the token, with a wrong one, and when unconfigured", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer nope"))).status).toBe(401);
    delete process.env.ED_PROFILES_TOKEN;
    expect((await GET(req("Bearer ed-secret"))).status).toBe(401);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("returns cwid + url only, drops hidden roles, is not cacheable", async () => {
    const res = await GET(req("Bearer ed-secret"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual([
      { cwid: "abc1001", url: "https://scholars.example.org/jane-doe" },
    ]);
    expect(mockFindMany.mock.lastCall![0].where).toMatchObject({ deletedAt: null, status: "active" });
  });

  it("accepts the previous token during rotation", async () => {
    process.env.ED_PROFILES_TOKEN = "new";
    process.env.ED_PROFILES_TOKEN_PREVIOUS = "ed-secret";
    expect((await GET(req("Bearer ed-secret"))).status).toBe(200);
  });
});

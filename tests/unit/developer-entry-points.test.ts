import { describe, expect, it } from "vitest";

import { buildConsoleLinks } from "@/lib/auth/console-links";
import { GLOBAL_ROLE_HOME } from "@/lib/auth/global-roles";

// One front door for the development role. The dropdown and the /edit landing each
// name it separately; this pins them together.
describe("development role entry points agree", () => {
  it("dropdown row and role home both lead with Matcha", () => {
    const [row] = buildConsoleLinks({
      isSuperuser: false,
      isCommsSteward: false,
      managesUnits: false,
      isDeveloper: true,
    });
    expect(row.href).toBe("/edit/matcha");
    expect(GLOBAL_ROLE_HOME.development.href).toBe(row.href);
  });
});

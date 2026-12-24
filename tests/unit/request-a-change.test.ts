/**
 * `lib/edit/request-a-change.ts` — the per-item "Request a change" routing
 * config (#160 UI follow-up). Pins the three-shape model + the operator's
 * routing decisions so a future edit can't silently break them.
 */
import { describe, expect, it } from "vitest";

import {
  MENTEE_SOURCE_SYSTEMS,
  REQUEST_A_CHANGE,
  getChangeConfig,
  publicationManagerHref,
  resolveSelfServiceHref,
  type RequestAttribute,
} from "@/lib/edit/request-a-change";

const ATTRS = Object.keys(REQUEST_A_CHANGE) as RequestAttribute[];

describe("REQUEST_A_CHANGE — structure", () => {
  it("covers every request attribute, each with a heading and ≥1 issue", () => {
    expect(ATTRS.sort()).toEqual(
      [
        "appointments",
        "coi",
        "education",
        "funding",
        "funding-reporter",
        "mentees",
        "name-title",
        "org-unit",
        "photo",
        "profile-url",
        "publications",
      ].sort(),
    );
    for (const a of ATTRS) {
      expect(REQUEST_A_CHANGE[a].heading.length).toBeGreaterThan(0);
      expect(REQUEST_A_CHANGE[a].issues.length).toBeGreaterThan(0);
    }
  });

  it("issue ids are globally unique", () => {
    const ids = ATTRS.flatMap((a) => REQUEST_A_CHANGE[a].issues.map((i) => i.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every action is one of the three shapes with its required fields", () => {
    for (const a of ATTRS) {
      for (const { label, action } of REQUEST_A_CHANGE[a].issues) {
        expect(label.length).toBeGreaterThan(0);
        if (action.kind === "self-service") {
          // An external tool (https) or an in-app edit surface (the ORCID item
          // points at the Identifiers & Profiles tab, since ReCiter Manage
          // Profile is campus-only).
          expect(action.href).toMatch(/^(https:\/\/|\/edit\/)/);
          expect(action.tool.length).toBeGreaterThan(0);
          expect(action.instruction.length).toBeGreaterThan(0);
        } else if (action.kind === "route") {
          expect(action.email).toMatch(/@/);
          expect(action.sourceSystem.length).toBeGreaterThan(0);
        } else {
          expect(action.detail.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("routes only ever target the three approved mailboxes", () => {
    const allowed = new Set([
      "support@med.cornell.edu",
      "facultyaffairs@med.cornell.edu",
      "osra-operations@med.cornell.edu",
    ]);
    for (const a of ATTRS) {
      for (const { action } of REQUEST_A_CHANGE[a].issues) {
        if (action.kind === "route") expect(allowed.has(action.email)).toBe(true);
      }
    }
  });
});

describe("operator routing decisions", () => {
  const issue = (attr: RequestAttribute, id: string) =>
    REQUEST_A_CHANGE[attr].issues.find((i) => i.id === id)!;

  it("publication 'not mine' is self-service into Publication Manager — never a Hide", () => {
    const a = issue("publications", "publication-not-mine").action;
    expect(a.kind).toBe("self-service");
    if (a.kind === "self-service") {
      // The scholar's page, not the front door: that opens the administrator's own.
      expect(resolveSelfServiceHref(a.href, "abc1001")).toBe(
        "https://reciter.weill.cornell.edu/curate/abc1001",
      );
      expect(a.instruction.toLowerCase()).toContain("reject");
    }
  });

  it("funding 'wrongly listed' routes to OSRA (cc scholars), not Hide", () => {
    const a = issue("funding", "funding-not-mine").action;
    expect(a.kind).toBe("route");
    if (a.kind === "route") {
      expect(a.email).toBe("osra-operations@med.cornell.edu");
      expect(a.cc).toBe("scholars@weill.cornell.edu");
    }
  });

  it("funding 'active but expired' explains the NCE grace instead of routing", () => {
    const a = issue("funding", "funding-active-expired").action;
    expect(a.kind).toBe("explain");
    if (a.kind === "explain") expect(a.detail.toLowerCase()).toContain("grace");
  });

  it("RePORTER grants are explain-only — never an OSRA/InfoEd route", () => {
    const cfg = REQUEST_A_CHANGE["funding-reporter"];
    expect(cfg.issues.length).toBeGreaterThan(0);
    for (const { action } of cfg.issues) expect(action.kind).toBe("explain");
    // "not mine" points at Hide + the in-app "Is this you?" match, not OSRA.
    const notMine = issue("funding-reporter", "funding-reporter-not-mine").action;
    if (notMine.kind === "explain") {
      expect(notMine.detail.toLowerCase()).toContain("hide");
      expect(notMine.detail).toContain("NIH RePORTER");
    }
  });

  it("non-PubMed missing publication explains the curator path (no route)", () => {
    const a = issue("publications", "publication-missing-nonpubmed").action;
    expect(a.kind).toBe("explain");
    if (a.kind === "explain") {
      expect(a.detail).toContain("library curation team");
      expect(a.detail).not.toContain("can't be displayed");
    }
  });

  it("the 'don't want it on my profile' row POINTS at Hide, never owns a suppress path", () => {
    const a = issue("publications", "publication-unwanted").action;
    // An explain, so the modal keeps no write path of its own: the list's own
    // tick-row + SelectionBar control stays the single place a hide happens.
    expect(a.kind).toBe("explain");
    expect(a.kind === "explain" && a.detail).toContain("Hide from profile");
    expect(a.kind === "explain" && a.fallbackEmail).toBeUndefined();
  });

  it("publication metadata routes to ITS support (operator decision #2)", () => {
    const a = issue("publications", "publication-metadata-wrong").action;
    expect(a.kind === "route" && a.email).toBe("support@med.cornell.edu");
  });

  it("degrees + education route to Faculty Affairs; appointments to support", () => {
    expect((issue("name-title", "degrees-wrong").action as { email?: string }).email).toBe(
      "facultyaffairs@med.cornell.edu",
    );
    expect((issue("education", "education-wrong").action as { email?: string }).email).toBe(
      "facultyaffairs@med.cornell.edu",
    );
    expect((issue("appointments", "appointment-title-wrong").action as { email?: string }).email).toBe(
      "support@med.cornell.edu",
    );
  });

  it("org-unit 'request a new org unit' routes to ITS support (#728 Phase D)", () => {
    const a = issue("org-unit", "request-new-org-unit").action;
    expect(a.kind).toBe("route");
    if (a.kind === "route") {
      expect(a.email).toBe("support@med.cornell.edu");
      expect(a.office).toBe("ITS Support");
      expect(a.sourceSystem).toBe("Enterprise Directory / Scholars");
    }
  });

  it("COI corrections are self-service into the Weill Research Gateway (read-only here)", () => {
    for (const id of ["coi-wrong", "coi-not-mine"]) {
      const a = issue("coi", id).action;
      expect(a.kind).toBe("self-service");
      if (a.kind === "self-service") {
        expect(a.href).toBe("https://wrg.weill.cornell.edu");
        expect(a.tool).toBe("Weill Research Gateway");
      }
    }
  });

  it("COI 'no longer current' routes to ITS support (a mirror/sync gap, not a WRG self-edit)", () => {
    const a = issue("coi", "coi-not-current").action;
    expect(a.kind).toBe("route");
    if (a.kind === "route") {
      expect(a.email).toBe("support@med.cornell.edu");
      expect(a.office).toBe("ITS Support");
    }
  });

  it("mentee corrections route to ITS support, sourced from all three mentee systems", () => {
    for (const id of ["mentee-not-mine", "mentee-missing", "mentee-details-wrong"]) {
      const a = issue("mentees", id).action;
      expect(a.kind).toBe("route");
      if (a.kind === "route") {
        expect(a.email).toBe("support@med.cornell.edu");
        expect(a.sourceSystem).toBe(MENTEE_SOURCE_SYSTEMS);
        expect(a.note).toContain("Medical Education rosters");
      }
    }
  });

  it("name / email / photo / ORCID are self-service", () => {
    for (const [attr, id] of [
      ["name-title", "name-wrong"],
      ["name-title", "email-wrong"],
      ["name-title", "orcid-wrong"],
      ["photo", "photo-wrong"],
    ] as const) {
      expect(issue(attr, id).action.kind).toBe("self-service");
    }
  });
});

describe("helpers", () => {
  it("getChangeConfig returns the attribute's config", () => {
    expect(getChangeConfig("funding")).toBe(REQUEST_A_CHANGE.funding);
  });

  it("resolveSelfServiceHref substitutes {cwid} (ORCID), leaves other hrefs alone", () => {
    expect(resolveSelfServiceHref("https://reciter.weill.cornell.edu/manageprofile/{cwid}", "abc1001")).toBe(
      "https://reciter.weill.cornell.edu/manageprofile/abc1001",
    );
    expect(resolveSelfServiceHref("https://directory.weill.cornell.edu/x", "abc1001")).toBe(
      "https://directory.weill.cornell.edu/x",
    );
  });

  it("publicationManagerHref opens the scholar's curate page, or the front door without a CWID", () => {
    expect(publicationManagerHref("abc1001")).toBe("https://reciter.weill.cornell.edu/curate/abc1001");
    expect(publicationManagerHref()).toBe("https://reciter.weill.cornell.edu/");
  });
});

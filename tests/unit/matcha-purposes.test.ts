import { afterEach, describe, expect, it, vi } from "vitest";

import {
  admitsMatchaCommunications,
  admitsMatchaUnitAdmin,
  briefStyle,
  canOpenMatcha,
  EXTERNAL_AFFAIRS_PURPOSES,
  MATCHA_PURPOSES,
  factPartsFor,
  matchaPurposesFor,
  POSITIVE_RESEARCHER_TYPES,
  toMatchaPurpose,
  type MatchaPurpose,
} from "@/lib/edit/matcha-purposes";
import { MATCHA_EXAMPLES, examplesFor } from "@/lib/edit/matcha-examples";

describe("matcha purposes", () => {
  it("gives every purpose raw examples with unique labels, each opening a purpose that exists", () => {
    for (const p of Object.keys(MATCHA_PURPOSES) as MatchaPurpose[]) {
      expect(MATCHA_EXAMPLES.filter((e) => e.purposes[0] === p).length).toBeGreaterThanOrEqual(6);
    }
    expect(new Set(MATCHA_EXAMPLES.map((e) => e.label)).size).toBe(MATCHA_EXAMPLES.length);
    for (const e of MATCHA_EXAMPLES) {
      expect(e.purposes.every((p) => Object.hasOwn(MATCHA_PURPOSES, p))).toBe(true);
      expect(e.text.trim().length).toBeGreaterThan(150);
    }
  });

  it("examplesFor: falls back to the next purpose held, hides the rest, current purpose first", () => {
    const ea = examplesFor(EXTERNAL_AFFAIRS_PURPOSES, "press");
    expect(ea[0].purpose).toBe("press");
    expect(new Set(ea.map((e) => e.purpose))).toEqual(new Set(EXTERNAL_AFFAIRS_PURPOSES));
    // Industry and Technical examples open General for External Affairs.
    const industry = MATCHA_EXAMPLES.find((e) => e.purposes[0] === "industry")!;
    expect(ea.find((e) => e.example === industry)?.purpose).toBe("general");
    // Nothing falls back to Industry: the Industry-only view sees only Industry's own.
    expect(
      examplesFor(["industry"], "industry").every((e) => e.example.purposes[0] === "industry"),
    ).toBe(true);
  });

  it("is Industry only while the flag is off", () => {
    expect(matchaPurposesFor({ isSuperuser: true }, false)).toMatchObject({
      available: ["industry"],
      opensOn: "industry",
    });
  });

  it("gives each sign-in its permissions, the union over the roles held", () => {
    const perms = (s: Parameters<typeof matchaPurposesFor>[0]) => {
      const { canDownload, canEmail, canReport, canDraft } = matchaPurposesFor(s, true);
      return [canDownload, canEmail, canReport, canDraft];
    };
    expect(perms({ isSuperuser: true })).toEqual([true, true, true, true]);
    expect(perms({ isSuperuser: false, isDeveloper: true })).toEqual([true, true, true, true]);
    expect(perms({ isSuperuser: false, isObserver: true })).toEqual([true, false, true, false]);
    expect(perms({ isSuperuser: false, isCommunications: true })).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(perms({ isSuperuser: false, isObserver: true, isCommunications: true })).toEqual([
      true,
      false,
      true,
      true,
    ]);
    expect(perms({ isSuperuser: false })).toEqual([false, false, false, false]);
    // Communications opens on Press; with the development role too, on Industry.
    expect(matchaPurposesFor({ isSuperuser: false, isCommunications: true }, true).opensOn).toBe(
      "press",
    );
    expect(
      matchaPurposesFor({ isSuperuser: false, isDeveloper: true, isCommunications: true }, true)
        .opensOn,
    ).toBe("industry");
    expect(matchaPurposesFor({ isSuperuser: true, isCommunications: true }, true).opensOn).toBe(
      "general",
    );
  });

  it("gives Communications nothing while the flag is off", () => {
    const comms = matchaPurposesFor({ isSuperuser: false, isCommunications: true }, false);
    expect([comms.canDownload, comms.canEmail, comms.canReport, comms.canDraft]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("gives every sign-in every purpose, and sets only the opening tab by sign-in", () => {
    const su = matchaPurposesFor({ isSuperuser: true, isDeveloper: true }, true);
    const dev = matchaPurposesFor({ isSuperuser: false, isDeveloper: true }, true);
    const observer = matchaPurposesFor({ isSuperuser: false }, true);
    expect(su.available).toEqual(["general", "industry", "donor", "press"]);
    expect(dev.available).toEqual(su.available);
    expect(observer.available).toEqual(su.available);
    expect([su.opensOn, dev.opensOn, observer.opensOn]).toEqual(["general", "industry", "general"]);
  });

  it("gives External Affairs alone General, Donor and Press; any other role adds the rest", () => {
    const ea = (s: Partial<Parameters<typeof matchaPurposesFor>[0]>) =>
      matchaPurposesFor({ isSuperuser: false, isCommunications: true, ...s }, true, true);
    expect(ea({}).available).toEqual(["general", "donor", "press"]);
    expect(ea({}).opensOn).toBe("press");
    expect(ea({ isFundraisingOnly: true }).opensOn).toBe("donor");
    expect(ea({ isFundraisingOnly: true }).available).toEqual(["general", "donor", "press"]);
    const all = ["general", "industry", "donor", "press", "technical"];
    expect(ea({ isObserver: true }).available).toEqual(all);
    expect(ea({ isDeveloper: true }).available).toEqual(all);
    expect(ea({ isSuperuser: true }).available).toEqual(all);
    expect(
      matchaPurposesFor({ isSuperuser: false, isDeveloper: true }, true, true).available,
    ).toEqual(all);
  });

  it("writes briefs in the industry style, except Donor interest and Press comment", () => {
    expect(briefStyle(null)).toBe("industry");
    expect(briefStyle("industry")).toBe("industry");
    expect(briefStyle("general")).toBe("industry");
    expect(briefStyle("donor")).toBe("donor");
    expect(briefStyle("press")).toBe("press");
    expect(briefStyle("clinical")).toBe("clinical");
  });

  it("Donor interest: no fit or angle, briefing pages and copy list, never the sheet", () => {
    const d = MATCHA_PURPOSES.donor;
    expect([d.showFit, d.defaultLaboratoryOnly, d.angle, d.allTypeLabels]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect([d.outputs, d.download, d.copyList, d.report]).toEqual([true, false, true, "briefing"]);
    expect(d.whyLabel).toBe("What they do, in plain language");
    expect(d.rowFlags).toEqual(["leadership", "honor", "reach"]);
    expect(new Set(factPartsFor(d))).toEqual(new Set(["stageMix", "notable", "reach"]));
    expect(d.factFilters).toEqual(["leadership", "patients"]);
    expect(d.defaultFactFilters).toEqual([]);
    expect(d.autoDraft).toBe(false);
    // The Development role still opens on Industry.
    expect(matchaPurposesFor({ isSuperuser: false, isDeveloper: true }, true).opensOn).toBe(
      "industry",
    );
  });

  it("Press comment: no fit or angle, the copy list only, its own filters and auto-drafting", () => {
    const p = MATCHA_PURPOSES.press;
    expect(p.label).toBe("Press comment");
    expect(p.lead).toBe("For finding someone to speak on a news topic.");
    expect(p.blurb).toBe(
      "Shows full-time faculty, clinicians included, who published on the topic in the last five years.",
    );
    expect([p.showFit, p.defaultLaboratoryOnly, p.angle, p.allTypeLabels]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    // The copy list only: no briefing pages or sheet.
    expect([p.outputs, p.download, p.copyList, p.report]).toEqual([true, false, true, null]);
    expect(p.whyLabel).toBe("What they can speak to");
    expect(p.sections.slice(0, 2)).toEqual(["disclosures", "conflicts"]);
    expect(new Set(factPartsFor(p))).toEqual(
      new Set(["disclosures", "conflicts", "pressRecord", "notable", "reach", "quoted"]),
    );
    expect(p.factFilters).toEqual(["onTopicRecent", "quoted", "patients"]);
    expect(p.defaultFactFilters).toEqual(["onTopicRecent"]);
    expect(p.autoDraft).toBe(true);
  });

  it("every purpose opens on full-time faculty, set in the purpose map", () => {
    for (const p of Object.values(MATCHA_PURPOSES)) {
      expect(p.defaultPersonTypes).toEqual(["full_time_faculty"]);
    }
  });

  it("reads a missing or unknown stored purpose as Industry", () => {
    expect(toMatchaPurpose(null)).toBe("industry");
    expect(toMatchaPurpose("toString")).toBe("industry");
    expect(toMatchaPurpose("general")).toBe("general");
  });

  it("General drops the fit label, the laboratory default, the angle and the triage types", () => {
    const g = MATCHA_PURPOSES.general;
    expect([g.showFit, g.defaultLaboratoryOnly, g.angle, g.allTypeLabels]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(g.rowFlags).toEqual([]);
    expect(g.evidenceLabel).toBe("Evidence by concept");
    expect(POSITIVE_RESEARCHER_TYPES.has("unclassified")).toBe(false);
    expect(POSITIVE_RESEARCHER_TYPES.has("basic_scientist")).toBe(true);
  });

  it("General keeps every output; its report is the briefing pages (no fit to tier by)", () => {
    const g = MATCHA_PURPOSES.general;
    expect([g.outputs, g.download, g.copyList, g.report]).toEqual([true, true, true, "briefing"]);
  });

  it("lists each purpose's panel sections, in order", () => {
    const sections = Object.fromEntries(
      Object.entries(MATCHA_PURPOSES).map(([k, cfg]) => [k, cfg.sections]),
    );
    expect(sections).toEqual({
      general: ["stageMix", "notable", "leadership", "openTrials"],
      industry: [
        "stageMix",
        "notable",
        "agreements",
        "technologies",
        "industryTrials",
        "patentsTrials",
        "relationships",
        "methods",
      ],
      donor: [
        "stageMix",
        "notable",
        "openTrials",
        "leadership",
        "honors",
        "guidelines",
        "recentPress",
      ],
      // Disclosures stay right after the brief: a gate.
      press: [
        "disclosures",
        "conflicts",
        "newestPaper",
        "notable",
        "guidelines",
        "openTrials",
        "leadership",
        "honors",
        "clips",
      ],
      technical: ["methods", "notable"],
      clinical: [
        "stageMix",
        "clinicalProfile",
        "topicTrials",
        "guidelines",
        "notable",
        "leadership",
        "honors",
      ],
    });
    // "sees patients" everywhere but Technical.
    expect(
      Object.entries(MATCHA_PURPOSES)
        .filter(([, cfg]) => cfg.seesPatients)
        .map(([k]) => k),
    ).toEqual(["industry", "general", "donor", "press", "clinical"]);
  });

  it("loads only the parts a purpose's sections, row flags and filters read", () => {
    expect(new Set(factPartsFor(MATCHA_PURPOSES.general))).toEqual(
      new Set(["stageMix", "notable", "reach"]),
    );
    expect(new Set(factPartsFor(MATCHA_PURPOSES.industry))).toEqual(
      new Set(["stageMix", "notable", "translational", "disclosures", "tools"]),
    );
    // Press's disclosures and conflicts, never Industry's translational record.
    expect(factPartsFor(MATCHA_PURPOSES.press)).not.toContain("translational");
  });
});

describe("Matcha admission", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("admits Communications only while MATCHA_PURPOSES is on", () => {
    const comms = { isSuperuser: false, isCommunications: true };
    vi.stubEnv("MATCHA_PURPOSES", "on");
    expect(admitsMatchaCommunications(comms)).toBe(true);
    expect(canOpenMatcha(comms)).toBe(true);
    vi.stubEnv("MATCHA_PURPOSES", "off");
    expect(admitsMatchaCommunications(comms)).toBe(false);
    expect(canOpenMatcha(comms)).toBe(false);
  });

  it("admits superuser, developer and observer whatever the flag", () => {
    vi.stubEnv("MATCHA_PURPOSES", "off");
    expect(canOpenMatcha({ isSuperuser: true })).toBe(true);
    expect(canOpenMatcha({ isSuperuser: false, isDeveloper: true })).toBe(true);
    expect(canOpenMatcha({ isSuperuser: false, isObserver: true })).toBe(true);
    expect(canOpenMatcha({ isSuperuser: false })).toBe(false);
  });
});

describe("Matcha for unit administrators (MATCHA_UNIT_ADMINS)", () => {
  afterEach(() => vi.unstubAllEnvs());

  const unitAdmin = { isSuperuser: false, isUnitAdmin: true };
  const perms = (a: ReturnType<typeof matchaPurposesFor>) => [
    a.canDownload,
    a.canEmail,
    a.canReport,
    a.canDraft,
  ];

  it("gives a unit administrator alone General and Technical, opens on General, draft only", () => {
    vi.stubEnv("MATCHA_UNIT_ADMINS", "on");
    const a = matchaPurposesFor(unitAdmin, true, true);
    expect(a.available).toEqual(["general", "technical"]);
    expect(a.opensOn).toBe("general");
    expect(perms(a)).toEqual([false, false, false, true]);
    // Technical only while MATCHA_TECHNICAL is on.
    expect(matchaPurposesFor(unitAdmin, true, false).available).toEqual(["general"]);
  });

  it("admits a unit administrator only while MATCHA_PURPOSES and MATCHA_UNIT_ADMINS are on", () => {
    vi.stubEnv("MATCHA_PURPOSES", "on");
    vi.stubEnv("MATCHA_UNIT_ADMINS", "on");
    expect(admitsMatchaUnitAdmin(unitAdmin)).toBe(true);
    expect(canOpenMatcha(unitAdmin)).toBe(true);
    expect(canOpenMatcha({ isSuperuser: false, isUnitAdmin: false })).toBe(false);

    vi.stubEnv("MATCHA_UNIT_ADMINS", "off");
    expect(canOpenMatcha(unitAdmin)).toBe(false);
    expect(perms(matchaPurposesFor(unitAdmin, true, true))).toEqual([false, false, false, false]);

    vi.stubEnv("MATCHA_UNIT_ADMINS", "on");
    vi.stubEnv("MATCHA_PURPOSES", "off");
    expect(canOpenMatcha(unitAdmin)).toBe(false);
    expect(perms(matchaPurposesFor(unitAdmin, false, true))).toEqual([false, false, false, false]);
  });

  it("unions with External Affairs; superuser, developer and observer keep every purpose", () => {
    vi.stubEnv("MATCHA_UNIT_ADMINS", "on");
    const both = matchaPurposesFor({ ...unitAdmin, isCommunications: true }, true, true);
    expect(both.available).toEqual(["general", "donor", "press", "technical"]);
    // External Affairs' opening tab wins.
    expect(both.opensOn).toBe("press");
    expect(perms(both)).toEqual([false, false, true, true]);

    const all = ["general", "industry", "donor", "press", "technical"];
    const su = matchaPurposesFor({ isSuperuser: true, isUnitAdmin: true }, true, true);
    expect(su.available).toEqual(all);
    expect(su.opensOn).toBe("general");
    expect(perms(su)).toEqual([true, true, true, true]);
    const dev = matchaPurposesFor({ ...unitAdmin, isDeveloper: true }, true, true);
    expect([dev.available, dev.opensOn]).toEqual([all, "industry"]);
    const obs = matchaPurposesFor({ ...unitAdmin, isObserver: true }, true, true);
    expect(obs.available).toEqual(all);
    expect(perms(obs)).toEqual([true, false, true, true]);
  });
});

describe("Clinical expertise purpose (MATCHA_CLINICAL)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is offered only while MATCHA_CLINICAL is on, last in the tabs", () => {
    const su = { isSuperuser: true };
    expect(matchaPurposesFor(su, true, true).available).not.toContain("clinical");
    vi.stubEnv("MATCHA_CLINICAL", "on");
    expect(matchaPurposesFor(su, true, true).available).toEqual([
      "general",
      "industry",
      "donor",
      "press",
      "technical",
      "clinical",
    ]);
    // Never while purposes are off.
    expect(matchaPurposesFor(su, false, true, true).available).toEqual(["industry"]);
  });

  it("is offered to External Affairs and to unit administrators", () => {
    vi.stubEnv("MATCHA_UNIT_ADMINS", "on");
    const ea = { isSuperuser: false, isCommunications: true };
    const ua = { isSuperuser: false, isUnitAdmin: true };
    expect(matchaPurposesFor(ea, true, true, true).available).toEqual([
      "general",
      "donor",
      "press",
      "clinical",
    ]);
    expect(matchaPurposesFor(ua, true, true, true).available).toEqual([
      "general",
      "technical",
      "clinical",
    ]);
    expect(matchaPurposesFor(ea, true, true, false).available).not.toContain("clinical");
    expect(matchaPurposesFor(ua, true, true, false).available).not.toContain("clinical");
  });

  it("shows full-time faculty with a clinical fit, no default filter, and the evidence open", () => {
    const c = MATCHA_PURPOSES.clinical;
    expect([c.showFit, c.fitRule, c.defaultLaboratoryOnly, c.angle, c.allTypeLabels]).toEqual([
      true,
      "clinical",
      false,
      false,
      false,
    ]);
    expect([c.outputs, c.download, c.copyList, c.report]).toEqual([true, true, true, "briefing"]);
    expect(c.rowFlags).toEqual(["clinicalReach", "board", "onTopicYear"]);
    expect(c.factFilters).toEqual(["patients", "board", "onTopicRecent", "leadership"]);
    expect(c.defaultFactFilters).toEqual([]);
    // Open, so the board certification and specialty match lines show.
    expect(c.evidenceOpen).toBe(true);
    expect(new Set(factPartsFor(c))).toEqual(new Set(["stageMix", "clinical", "reach", "notable"]));
  });
});

/**
 * Unit tests for lib/seo/jsonld.ts — Schema.org Person JSON-LD builder.
 *
 * Contract (issue #171):
 *  - @context = "https://schema.org", @type = "Person"
 *  - name from preferredName (postnominal applied upstream)
 *  - url canonicalized to scholars.weill.cornell.edu/<slug>
 *  - image always populated from identityImageEndpoint
 *  - affiliation + worksFor both carry WCM ROR identifier
 *  - worksFor.department nested when primaryDepartment is non-null
 *  - jobTitle conditional on primaryTitle
 *  - description derived from overview (HTML-stripped, entity-decoded, capped)
 *  - sameAs includes clinicalProfileUrl when present; omitted otherwise
 *  - knowsAbout drawn from MeSH keywords, capped, omitted when empty
 *  - ORCID not yet emitted — schema field doesn't exist; tracked in #171
 *
 * #684 name-signal additions:
 *  - mainEntityOfPage always emitted; names the headshot as primary image when there is one
 *  - givenName/additionalName/familyName derived from nameParts (postnominal-free)
 *  - honorificSuffix from the postnominal
 *  - alternateName = bare name, only when it differs from the display name
 *  - all name parts omitted when nameParts is absent/unsplittable
 */
import { describe, expect, it } from "vitest";
import {
  buildDefinedTermJsonLd,
  buildOrganizationJsonLd,
  buildPersonJsonLd,
  overviewToDescription,
  serializeJsonLd,
  splitPersonName,
  type PersonJsonLdInput,
} from "@/lib/seo/jsonld";

const WCM_ROR = "https://ror.org/02r109517";

const baseInput: PersonJsonLdInput = {
  slug: "jane-smith",
  preferredName: "Jane Smith, MD",
  primaryTitle: "Professor of Medicine",
  primaryDepartment: "Medicine",
  overview: "Dr. Smith studies cardiovascular disease.",
  identityImageEndpoint: "https://example.test/img/123.png",
  clinicalProfileUrl: "https://weillcornell.org/janesmith",
  keywords: [
    { displayLabel: "Cardiology" },
    { displayLabel: "Hypertension" },
  ],
};

describe("buildPersonJsonLd", () => {
  it("returns Schema.org @context and @type Person", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld["@context"]).toBe("https://schema.org");
    expect(ld["@type"]).toBe("Person");
  });

  it("uses preferredName as name", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld.name).toBe("Jane Smith, MD");
  });

  it("emits canonical url with slug", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect((ld.url as string).endsWith("/jane-smith")).toBe(true);
    expect(ld.url as string).not.toContain("/scholars/");
  });

  it("emits image from identityImageEndpoint", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld.image).toBe("https://example.test/img/123.png");
  });

  it("affiliation carries WCM ROR identifier", () => {
    const ld = buildPersonJsonLd(baseInput);
    const aff = ld.affiliation as Record<string, unknown>;
    expect(aff["@type"]).toBe("Organization");
    expect(aff.name).toBe("Weill Cornell Medicine");
    expect(aff.url).toBe("https://weill.cornell.edu");
    expect(aff.identifier).toBe(WCM_ROR);
  });

  it("worksFor mirrors WCM with ROR and nests department when present", () => {
    const ld = buildPersonJsonLd(baseInput);
    const wf = ld.worksFor as Record<string, unknown>;
    expect(wf["@type"]).toBe("Organization");
    expect(wf.name).toBe("Weill Cornell Medicine");
    expect(wf.identifier).toBe(WCM_ROR);
    const dept = wf.department as Record<string, unknown>;
    expect(dept["@type"]).toBe("Organization");
    expect(dept.name).toBe("Medicine");
  });

  it("omits worksFor.department when primaryDepartment is null", () => {
    const ld = buildPersonJsonLd({ ...baseInput, primaryDepartment: null });
    const wf = ld.worksFor as Record<string, unknown>;
    expect(wf).not.toHaveProperty("department");
  });

  it("includes jobTitle when primaryTitle is provided", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld.jobTitle).toBe("Professor of Medicine");
  });

  it("omits jobTitle when primaryTitle is null", () => {
    const ld = buildPersonJsonLd({ ...baseInput, primaryTitle: null });
    expect(ld).not.toHaveProperty("jobTitle");
  });

  it("derives description from overview", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld.description).toBe("Dr. Smith studies cardiovascular disease.");
  });

  it("omits description when overview is null", () => {
    const ld = buildPersonJsonLd({ ...baseInput, overview: null });
    expect(ld).not.toHaveProperty("description");
  });

  it("emits sameAs with clinicalProfileUrl when present", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld.sameAs).toEqual(["https://weillcornell.org/janesmith"]);
  });

  it("emits ORCID URL in sameAs when orcid is set", () => {
    const ld = buildPersonJsonLd({ ...baseInput, orcid: "0000-0002-1825-0097" });
    expect(ld.sameAs).toEqual([
      "https://orcid.org/0000-0002-1825-0097",
      "https://weillcornell.org/janesmith",
    ]);
  });

  it("orders sameAs with ORCID first, clinical URL second", () => {
    const ld = buildPersonJsonLd({
      ...baseInput,
      orcid: "0000-0001-2345-678X",
    });
    const same = ld.sameAs as string[];
    expect(same[0].startsWith("https://orcid.org/")).toBe(true);
    expect(same[1].startsWith("https://weillcornell.org/")).toBe(true);
  });

  it("emits ORCID alone when clinicalProfileUrl is null", () => {
    const ld = buildPersonJsonLd({
      ...baseInput,
      clinicalProfileUrl: null,
      orcid: "0000-0002-1825-0097",
    });
    expect(ld.sameAs).toEqual(["https://orcid.org/0000-0002-1825-0097"]);
  });

  it("omits sameAs when clinicalProfileUrl is null and orcid is null/absent", () => {
    const ld = buildPersonJsonLd({ ...baseInput, clinicalProfileUrl: null });
    expect(ld).not.toHaveProperty("sameAs");
    const withNullOrcid = buildPersonJsonLd({
      ...baseInput,
      clinicalProfileUrl: null,
      orcid: null,
    });
    expect(withNullOrcid).not.toHaveProperty("sameAs");
  });

  it("emits knowsAbout from MeSH keywords", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld.knowsAbout).toEqual(["Cardiology", "Hypertension"]);
  });

  it("caps knowsAbout at 20 entries", () => {
    const keywords = Array.from({ length: 30 }, (_, i) => ({
      displayLabel: `Term ${i}`,
    }));
    const ld = buildPersonJsonLd({ ...baseInput, keywords });
    expect((ld.knowsAbout as string[]).length).toBe(20);
  });

  it("omits knowsAbout when keywords is empty or absent", () => {
    const empty = buildPersonJsonLd({ ...baseInput, keywords: [] });
    expect(empty).not.toHaveProperty("knowsAbout");
    const absent = buildPersonJsonLd({ ...baseInput, keywords: undefined });
    expect(absent).not.toHaveProperty("knowsAbout");
  });

  // #684 — name-signal additions.
  it("names the scholar's headshot as the page's primary image", () => {
    const ld = buildPersonJsonLd(baseInput);
    expect(ld.mainEntityOfPage).toEqual({
      "@type": "WebPage",
      "@id": ld.url,
      url: ld.url,
      primaryImageOfPage: baseInput.identityImageEndpoint,
    });
  });

  it("emits mainEntityOfPage as the bare url, and no image, when there is no photo", () => {
    const ld = buildPersonJsonLd({ ...baseInput, identityImageEndpoint: "" });
    expect(ld.mainEntityOfPage).toBe(ld.url);
    expect(ld.image).toBeUndefined();
  });

  it("decomposes nameParts into given/additional/family + honorificSuffix", () => {
    const ld = buildPersonJsonLd({
      ...baseInput,
      preferredName: "Christopher E. Mason, PhD",
      nameParts: "Christopher E. Mason",
      honorificSuffix: "PhD",
    });
    expect(ld.givenName).toBe("Christopher");
    expect(ld.additionalName).toBe("E.");
    expect(ld.familyName).toBe("Mason");
    expect(ld.honorificSuffix).toBe("PhD");
  });

  it("emits the bare-name alternateName when it differs from the display name", () => {
    const ld = buildPersonJsonLd({
      ...baseInput,
      preferredName: "Christopher E. Mason, PhD",
      nameParts: "Christopher E. Mason",
      honorificSuffix: "PhD",
    });
    expect(ld.alternateName).toBe("Christopher E. Mason");
  });

  it("omits alternateName + additionalName + honorificSuffix for a two-token, degreeless name", () => {
    const ld = buildPersonJsonLd({
      ...baseInput,
      preferredName: "Olivier Elemento",
      nameParts: "Olivier Elemento",
      honorificSuffix: null,
    });
    expect(ld.givenName).toBe("Olivier");
    expect(ld.familyName).toBe("Elemento");
    expect(ld).not.toHaveProperty("additionalName");
    expect(ld).not.toHaveProperty("honorificSuffix");
    expect(ld).not.toHaveProperty("alternateName");
  });

  it("omits all name parts when nameParts is absent", () => {
    const ld = buildPersonJsonLd(baseInput); // baseInput carries no nameParts
    expect(ld).not.toHaveProperty("givenName");
    expect(ld).not.toHaveProperty("additionalName");
    expect(ld).not.toHaveProperty("familyName");
    expect(ld).not.toHaveProperty("alternateName");
    expect(ld).not.toHaveProperty("honorificSuffix");
  });
});

describe("splitPersonName", () => {
  it("splits a two-token name into given + family", () => {
    expect(splitPersonName("Olivier Elemento")).toEqual({
      givenName: "Olivier",
      additionalName: null,
      familyName: "Elemento",
    });
  });

  it("puts middle tokens (including initials) in additionalName", () => {
    expect(splitPersonName("Christopher E. Mason")).toEqual({
      givenName: "Christopher",
      additionalName: "E.",
      familyName: "Mason",
    });
    expect(splitPersonName("Mary Jane Watson Parker")).toEqual({
      givenName: "Mary",
      additionalName: "Jane Watson",
      familyName: "Parker",
    });
  });

  it("collapses surrounding/extra whitespace before splitting", () => {
    expect(splitPersonName("  Parag   Goyal ")).toEqual({
      givenName: "Parag",
      additionalName: null,
      familyName: "Goyal",
    });
  });

  it("returns all-null for unsplittable input (empty / single token / nullish)", () => {
    const allNull = { givenName: null, additionalName: null, familyName: null };
    expect(splitPersonName("Madonna")).toEqual(allNull);
    expect(splitPersonName("")).toEqual(allNull);
    expect(splitPersonName("   ")).toEqual(allNull);
    expect(splitPersonName(null)).toEqual(allNull);
    expect(splitPersonName(undefined)).toEqual(allNull);
  });
});

describe("buildOrganizationJsonLd", () => {
  it("emits Organization rolled up to WCM via parentOrganization", () => {
    const ld = buildOrganizationJsonLd({
      slug: "medicine",
      route: "departments",
      name: "Department of Medicine",
      description: "Largest clinical department.",
    });
    expect(ld["@context"]).toBe("https://schema.org");
    expect(ld["@type"]).toBe("Organization");
    expect(ld.name).toBe("Department of Medicine");
    expect((ld.url as string).endsWith("/departments/medicine")).toBe(true);
    const parent = ld.parentOrganization as Record<string, unknown>;
    expect(parent["@type"]).toBe("Organization");
    expect(parent.name).toBe("Weill Cornell Medicine");
    expect(parent.identifier).toBe(WCM_ROR);
  });

  it("includes description when provided, omits when null", () => {
    const withDesc = buildOrganizationJsonLd({
      slug: "x",
      route: "centers",
      name: "X",
      description: "<p>A blurb.</p>",
    });
    expect(withDesc.description).toBe("A blurb.");
    const without = buildOrganizationJsonLd({
      slug: "x",
      route: "centers",
      name: "X",
      description: null,
    });
    expect(without).not.toHaveProperty("description");
  });

  it("routes to /centers/<slug> when route is centers", () => {
    const ld = buildOrganizationJsonLd({
      slug: "meyer-cancer-center",
      route: "centers",
      name: "Meyer Cancer Center",
      description: null,
    });
    expect((ld.url as string).endsWith("/centers/meyer-cancer-center")).toBe(true);
  });
});

describe("buildDefinedTermJsonLd", () => {
  it("emits DefinedTerm with url and inDefinedTermSet", () => {
    const ld = buildDefinedTermJsonLd({
      id: "aging_geroscience",
      label: "Aging & Geroscience",
      description: null,
    });
    expect(ld["@type"]).toBe("DefinedTerm");
    expect(ld.name).toBe("Aging & Geroscience");
    expect((ld.url as string).endsWith("/topics/aging_geroscience")).toBe(true);
    expect((ld.inDefinedTermSet as string).endsWith("/browse")).toBe(true);
  });

  it("includes description when provided", () => {
    const ld = buildDefinedTermJsonLd({
      id: "x",
      label: "X",
      description: "Hallmarks of aging.",
    });
    expect(ld.description).toBe("Hallmarks of aging.");
  });
});

describe("overviewToDescription", () => {
  it("returns null for null/empty overviews", () => {
    expect(overviewToDescription(null)).toBeNull();
    expect(overviewToDescription("")).toBeNull();
    expect(overviewToDescription("   ")).toBeNull();
  });

  it("strips HTML tags", () => {
    expect(overviewToDescription("<p>Dr. Smith <strong>studies</strong> hearts.</p>"))
      .toBe("Dr. Smith studies hearts.");
  });

  it("decodes WCM editor's entities", () => {
    expect(overviewToDescription("A&nbsp;B&amp;C &ndash; D&rsquo;s &ldquo;test&rdquo;"))
      .toBe("A B&C – D’s “test”");
  });

  it("collapses whitespace runs", () => {
    expect(overviewToDescription("a\n\n  b   c"))
      .toBe("a b c");
  });

  it("caps long output at a word boundary with ellipsis", () => {
    const long = "word ".repeat(200);
    const out = overviewToDescription(long);
    expect(out).not.toBeNull();
    expect(out!.length).toBeLessThanOrEqual(301); // cap + ellipsis
    expect(out!.endsWith("…")).toBe(true);
    // No mid-word truncation.
    expect(out!.replace(/…$/, "").endsWith(" word") || out!.replace(/…$/, "").endsWith("word"))
      .toBe(true);
  });

  it("leaves short text uncapped", () => {
    expect(overviewToDescription("Short blurb.")).toBe("Short blurb.");
  });

  // Defense in depth: the description is plain-text meta content and must never
  // carry raw `<`/`>`. `&lt;`/`&gt;` are left as entities rather than decoded
  // back into metacharacters, so nothing here can reopen a markup vector at the
  // inline <script> sink.
  it("does not decode &lt;/&gt; back into raw angle brackets", () => {
    const out = overviewToDescription("A closing tag &lt;/script&gt; stays inert.");
    expect(out).not.toBeNull();
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain("</script>");
    // The entities survive intact for a downstream consumer to interpret.
    expect(out).toContain("&lt;/script&gt;");
  });
});

describe("serializeJsonLd", () => {
  it("escapes <, > and & to their \\uXXXX JSON forms", () => {
    const out = serializeJsonLd({ v: "a<b>c&d" });
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).toContain("\\u003c");
    expect(out).toContain("\\u003e");
    expect(out).toContain("\\u0026");
  });

  it("stays valid, parse-identical JSON after escaping", () => {
    const obj = { a: "x<y", b: "p&q", c: "m>n" };
    expect(JSON.parse(serializeJsonLd(obj))).toEqual(obj);
  });

  // Regression for the JSON-LD output-escaping fix (#1439): an overview a
  // self-editor controls — carrying a `</script>` sequence (entity-encoded) AND
  // a raw `<` that survives tag-stripping — must not produce a literal
  // `</script>` or a raw `<`/`>` in the inline <script type="application/ld+json">
  // payload. Fails against the pre-fix bare `JSON.stringify` sink.
  it("never emits a literal </script> or raw </> for a hostile overview", () => {
    const jsonLd = buildPersonJsonLd({
      ...baseInput,
      // "Risk was < 5%" leaves a lone raw `<` (no closing `>`) that tag-stripping
      // cannot remove; the entity-encoded closer + onerror image is what a naive
      // decode would resurrect into live markup.
      overview:
        "Risk was < 5% in cohorts. &lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;",
    });
    const serialized = serializeJsonLd(jsonLd);
    expect(serialized).not.toContain("</script>");
    expect(serialized).not.toContain("<");
    expect(serialized).not.toContain(">");
    // Escaping is transparent: a JSON-LD consumer round-trips the original text.
    const parsed = JSON.parse(serialized) as { description?: string };
    expect(parsed.description).toContain("< 5%");
    expect(parsed.description).toContain("&lt;/script&gt;");
  });
});

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { renderInlineLinks, stripInlineLinks } from "@/lib/inline-links";

const TEXT = "Partners: [Princeton University](https://www.princeton.edu) and [x](javascript:alert(1)).";

describe("inline description links", () => {
  it("renders https links as anchors and leaves anything else as text", () => {
    const html = renderToStaticMarkup(<p>{renderInlineLinks(TEXT)}</p>);
    expect(html).toContain('<a href="https://www.princeton.edu"');
    expect(html).toContain(">Princeton University</a>");
    expect(html).toContain("[x](javascript:alert(1))");
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it("strips links to their labels for plain-text uses", () => {
    expect(stripInlineLinks(TEXT)).toBe("Partners: Princeton University and [x](javascript:alert(1)).");
  });
});

import { describe, expect, it } from "vitest";
import { breadcrumbLd, datasetLd, ldJson, stockAnswer, stockQuestion } from "../src/lib/seo";

const abs = (path: string) => `https://example.com${path}`;
const base = { asOf: "2026-11-03", prewar: 2330 };

describe("stockAnswer", () => {
  it("gives the count, the share of the prewar stock and the date", () => {
    const h = { ...base, remaining: { low: 672, high: 773 }, pctLeft: { low: 28.8, high: 33.2 }, qualifier: "range" };
    expect(stockAnswer({ name: "Patriot" }, h as never)).toBe(
      "The U.S. has an estimated 672–773 Patriot missiles left as of Nov 3, 2026, 29–33% of the roughly 2,330 it had before the 2026 Iran war.",
    );
  });
  it("says a ceiling is a ceiling, in words", () => {
    const h = { ...base, prewar: 3100, remaining: { low: 2000, high: 2000 }, pctLeft: { low: 64.5, high: 64.5 } };
    const text = stockAnswer({ name: "Tomahawk" }, { ...h, qualifier: "at-most" } as never);
    expect(text).toContain("has no more than an estimated 2,000 Tomahawk missiles left");
    expect(text).toContain("up to 65% of the roughly 3,100");
    expect(text).not.toMatch(/[≤≥~]/);
    expect(stockAnswer({ name: "Tomahawk" }, { ...h, qualifier: "at-least" } as never)).toContain(
      "at least an estimated 2,000",
    );
    expect(stockAnswer({ name: "Tomahawk" }, { ...h, qualifier: "about" } as never)).toContain("about 65% of");
  });
  it("asks the question people type", () => {
    expect(stockQuestion({ name: "THAAD" })).toBe("How many THAAD missiles does the U.S. have left?");
  });
});

describe("structured data", () => {
  it("numbers breadcrumbs from the home page down", () => {
    const { itemListElement } = breadcrumbLd([{ name: "Losses", path: "/losses/" }], abs);
    expect(itemListElement.map((i) => [i.position, i.item])).toEqual([
      [1, "https://example.com/"],
      [2, "https://example.com/losses/"],
    ]);
  });
  it("describes the dataset within Google's 50 to 5,000 characters, with full download links", () => {
    const d = datasetLd({ from: "2026-02-28", to: "2026-11-03", modified: "2026-12-23" }, abs);
    expect(d.description.length).toBeGreaterThanOrEqual(50);
    expect(d.description.length).toBeLessThanOrEqual(5000);
    expect(d.temporalCoverage).toBe("2026-02-28/2026-11-03");
    expect(d.distribution.map((x) => x.contentUrl)).toEqual([
      "https://example.com/data/claims.csv",
      "https://example.com/data/claims.json",
    ]);
  });
  it("can't be closed early by a < in the data", () => {
    const out = ldJson({ name: "</script><b>" });
    expect(out).not.toContain("<");
    expect(JSON.parse(out).name).toBe("</script><b>");
  });
});

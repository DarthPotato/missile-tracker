import { describe, expect, it } from "vitest";
import { getDataset, getDrones, getPerspective } from "../src/lib/data";
import {
  checkQuotes,
  healthLines,
  PERSPECTIVE,
  quoteTargets,
  strictFromChanged,
  strictIdsFromChanged,
  summarize,
  type QuoteTarget,
} from "../scripts/quotes";

const page = (text: string) => async () => text;
const target = (over: Partial<QuoteTarget> = {}): QuoteTarget => ({
  id: "r1",
  url: "https://example.com/a",
  quotes: ["about 700 Patriot interceptors left"],
  manual: false,
  ...over,
});

describe("checkQuotes", () => {
  it("passes when every quote is on its page", async () => {
    const r = await checkQuotes([target()], page("Officials say there are about 700 Patriot interceptors left."));
    expect(r.ok).toBe(true);
    expect(r.found).toBe(1);
  });

  it("fails and names the report and quote when a quote is missing", async () => {
    const r = await checkQuotes([target()], page("Officials say there are roughly 700 Patriots left."));
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual([{ id: "r1", quote: "about 700 Patriot interceptors left" }]);
  });

  it("fails when a fetcher always throws", async () => {
    const r = await checkQuotes([target(), target({ id: "r2", url: "https://example.com/b" })], async () => {
      throw new Error("offline");
    });
    expect(r.ok).toBe(false);
    expect(r.unreachable).toHaveLength(2);
  });

  it("fails when nothing is reachable even if every source is lenient", async () => {
    const r = await checkQuotes(
      [target()],
      async () => {
        throw new Error("offline");
      },
      { strict: () => false },
    );
    expect(r.ok).toBe(false);
  });

  it("lets the escape hatch pass an offline run", async () => {
    const r = await checkQuotes(
      [target()],
      async () => {
        throw new Error("offline");
      },
      { strict: () => false, allowNoneReachable: true },
    );
    expect(r.ok).toBe(true);
    expect(r.unreachable).toHaveLength(1);
  });

  it("tolerates a lenient unreachable source when others were checked", async () => {
    const fetcher = async (url: string) => {
      if (url.endsWith("/b")) throw new Error("HTTP 403");
      return "about 700 Patriot interceptors left";
    };
    const r = await checkQuotes([target(), target({ id: "old", url: "https://example.com/b" })], fetcher, {
      strict: (t) => t.id !== "old",
    });
    expect(r.ok).toBe(true);
    expect(r.unreachable[0]).toMatchObject({ id: "old", strict: false });
  });

  it("skips manual targets without fetching and fetches a shared URL once", async () => {
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return "about 700 Patriot interceptors left";
    };
    const r = await checkQuotes([target(), target({ id: "r2" }), target({ id: "pdf", manual: true })], fetcher);
    expect(calls).toBe(1);
    expect(r.manual).toEqual(["pdf"]);
    expect(summarize(r)).toBe("quotes: 2 found, 0 missing, 0 sources unreachable, 1 manual");
  });

  it("passes trivially when there is nothing to fetch", async () => {
    const r = await checkQuotes([target({ manual: true })], async () => {
      throw new Error("should not be called");
    });
    expect(r.ok).toBe(true);
  });
});

describe("healthLines (the watcher's non-blocking report on old sources)", () => {
  it("lists a vanished quote and an unreachable page without failing anything", async () => {
    const fetcher = async (url: string) => {
      if (url.endsWith("/gone")) throw new Error("HTTP 404");
      return "the article was edited";
    };
    const r = await checkQuotes([target(), target({ id: "gone", url: "https://example.com/gone" })], fetcher, {
      strict: () => false,
      allowNoneReachable: true,
    });
    const lines = healthLines(r);
    expect(lines[0]).toMatch(/\*\*r1\*\*: quote no longer found/);
    expect(lines[1]).toMatch(/\*\*gone\*\*: couldn't fetch .*HTTP 404/);
  });
});

describe("quoteTargets / strictIdsFromChanged", () => {
  const ds = getDataset();

  it("includes model-input quotes under the report they cite", () => {
    const t = quoteTargets(ds).find((x) => x.id === "2026-05-27-csis-rebuilding")!;
    expect(t.quotes).toContain("The Army has requested 857 THAAD interceptors in FY 2027.");
  });

  it("adds the perspective page's figures", () => {
    const t = quoteTargets(ds, getPerspective()).filter((x) => x.id === PERSPECTIVE);
    expect(t.length).toBeGreaterThan(0);
  });

  it("gives a perspective figure its archived copy, so a blocked original can still be checked", () => {
    const t = quoteTargets(ds, getPerspective()).find((x) => x.quotes.includes("Total federal cost of $38.1 billion"))!;
    expect(t.archiveUrl).toMatch(/^https:\/\/web\.archive\.org\/web\/\d{14}\//);
  });

  it("maps changed files to the sources that must be reachable", () => {
    const ids = strictIdsFromChanged(
      ["data/reports/2026-07-27-csis-renewed-war.json", "data/perspective.json", "README.md"],
      ds,
    );
    expect([...ids].sort()).toEqual(["2026-07-27-csis-renewed-war", PERSPECTIVE]);
    // munitions.json makes every report it cites strict
    expect(strictIdsFromChanged(["data/munitions.json"], ds).has("2026-05-27-csis-rebuilding")).toBe(true);
  });

  it("holds only the figures a PR adds or changes to account, given the base copy", () => {
    const perspective = getPerspective();
    const drones = getDrones();
    const changed = ["data/perspective.json", "data/drones.json"];
    const figures = quoteTargets(ds, perspective, drones).filter((t) => t.id === PERSPECTIVE || t.id === "drones");

    // No base to compare against: every figure on a changed page is strict.
    expect(figures.every(strictFromChanged(changed, ds))).toBe(true);

    // Same figures as the base (an archiveUrl added, say): none are.
    const edited = structuredClone(perspective);
    edited.comparisons[0].source.archiveUrl = "https://web.archive.org/web/20260101000000/https://example.com/";
    expect(figures.some(strictFromChanged(changed, ds, { perspective: edited, drones }))).toBe(false);

    // One quote changed on the base side: just that figure is strict.
    const before = structuredClone(perspective);
    before.comparisons[0].source.quote = "an older wording of the figure";
    const strict = strictFromChanged(changed, ds, { perspective: before, drones });
    expect(figures.filter(strict).map((t) => t.quotes[0])).toEqual([perspective.comparisons[0].source.quote]);

    // A page the PR didn't touch stays lenient, and reports keep their own rule.
    const onlyDrones = strictFromChanged(["data/drones.json"], ds, { drones });
    expect(figures.filter((t) => t.id === PERSPECTIVE).some(onlyDrones)).toBe(false);
    const report = quoteTargets(ds).find((t) => t.id === "2026-07-27-csis-renewed-war")!;
    expect(strictFromChanged(["data/reports/2026-07-27-csis-renewed-war.json"], ds, { perspective })(report)).toBe(
      true,
    );
  });
});

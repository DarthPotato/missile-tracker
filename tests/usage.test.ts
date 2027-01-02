import { describe, expect, it } from "vitest";
import {
  interceptorsAtLeast,
  mergeUsage,
  roundIntercepts,
  roundUsage,
  usageId,
  type UsageEntry,
} from "../src/lib/usage";
import { quoteHasCount, validateUsage } from "../scripts/live/usage";
import type { LiveEvent } from "../src/lib/live";

const FROM = "2027-01-01T22:30:00Z";
const entry = (over: Partial<UsageEntry> = {}, src: Partial<UsageEntry["sources"][0]> = {}): UsageEntry => {
  const e = {
    id: "",
    date: "2027-01-01",
    munition: "tomahawk" as const,
    label: "Tomahawk",
    role: "strike" as const,
    firedBy: "United States",
    cumulative: false,
    from: null,
    sources: [
      {
        kind: "news" as const,
        name: "a.com",
        url: "https://a.com/1",
        posted: "2027-01-01T23:30:00Z",
        count: 40,
        qualifier: "exact" as const,
        quote: "fired 40 Tomahawk missiles",
        ...src,
      },
    ],
    ...over,
  };
  e.id = usageId(e);
  return e;
};

describe("munitions fired this round", () => {
  it("compares two reports of the same day as a range, never adds them", () => {
    const merged = mergeUsage([entry()], [entry({}, { name: "b.com", url: "https://b.com/1", count: 50 })]);
    expect(merged).toHaveLength(1);
    expect(roundUsage(merged, FROM)[0].count).toEqual({ low: 40, high: 50 });
    expect(roundUsage(merged, FROM)[0].corroborated).toBe(true);
  });
  it("adds separate days, and lets a running total replace the sum, not add to it", () => {
    const day2 = entry({ date: "2027-01-02" }, { url: "https://a.com/2", posted: "2027-01-02T12:00:00Z", count: 30 });
    const total = entry(
      { date: "2027-01-02", cumulative: true, from: "2027-01-01" },
      { url: "https://c.com/1", name: "c.com", posted: "2027-01-02T18:00:00Z", count: 100, qualifier: "at-least" },
    );
    expect(roundUsage(mergeUsage([entry(), day2], []), FROM)[0].count).toEqual({ low: 70, high: 70 });
    expect(roundUsage(mergeUsage([entry(), day2, total], []), FROM)[0].count).toEqual({ low: 100, high: 100 });
  });
  it("leaves out reports from before the round and totals since the war began", () => {
    const before = entry({}, { posted: "2027-01-01T15:00:00Z" });
    const warTotal = entry({ cumulative: true, from: "2026-02-28" }, { url: "https://d.com/1", count: 1000 });
    expect(roundUsage([before, warTotal], FROM)).toEqual([]);
  });
  it("keeps one story on one day", () => {
    const again = entry({ date: "2027-01-02" });
    expect(mergeUsage([entry(), again], [])).toHaveLength(1);
  });
  it("counts at least one interceptor per missile shot down, or the stated number if higher", () => {
    const ev = (threat: LiveEvent["threat"], n: number): LiveEvent => ({
      id: `e-${threat}`,
      date: "2027-01-01",
      theater: "israel",
      defender: "Israel",
      threat,
      systems: [],
      usInvolved: false,
      sources: [
        {
          kind: "news",
          name: "x.com",
          url: `https://x.com/${threat}`,
          posted: "2027-01-01T23:40:00Z",
          official: false,
          launched: null,
          intercepted: n,
          quote: "quote text here",
        },
      ],
    });
    const round = roundIntercepts([ev("ballistic", 30), ev("drone", 50)], FROM);
    expect(round.intercepted).toEqual({ low: 80, high: 80 });
    expect(round.missilesDown).toEqual({ low: 30, high: 30 });
    expect(interceptorsAtLeast([], round)).toBe(30);
    const thaad = entry({ munition: "thaad", label: "THAAD", role: "intercept" }, { count: 45 });
    expect(interceptorsAtLeast(roundUsage([thaad], FROM), round)).toBe(45);

    // News times run hours off, so a later day counts as this round whatever its time. Jordan is
    // under the same fire; Iran shooting down a drone isn't an intercept of Iran's fire.
    const late = { ...ev("ballistic", 5), date: "2027-01-02" };
    late.sources = [{ ...late.sources[0], posted: "2027-01-01T14:16:00Z" }];
    const jordan = { ...ev("ballistic", 7), theater: "other" as const, defender: "Jordan" };
    const iran = { ...ev("drone", 1), theater: "gulf" as const, defender: "Iran" };
    expect(roundIntercepts([late, jordan, iran], FROM).intercepted).toEqual({ low: 12, high: 12 });
  });
});

describe("validateUsage", () => {
  const item = {
    kind: "news" as const,
    name: "a.com",
    url: "https://a.com/9",
    posted: "2027-01-01T23:50:00Z",
    official: false,
    text: "US officials say the Navy fired more than 40 Tomahawk cruise missiles at Iran",
  };
  const raw = {
    item: 1,
    date: "2027-01-01",
    munition: "tomahawk",
    label: "Tomahawk",
    role: "strike" as const,
    firedBy: "U.S.",
    count: 40,
    qualifier: "at-least" as const,
    cumulative: false,
    from: null,
    countFrom: "US officials",
    quote: "fired more than 40 Tomahawk cruise missiles",
  };
  it("keeps a verbatim count and names the side the usual way", () => {
    const out = validateUsage(raw, [item]);
    expect(typeof out).toBe("object");
    expect(out).toMatchObject({ firedBy: "United States", role: "strike" });
  });
  it("throws out a count the quote doesn't hold", () => {
    expect(validateUsage({ ...raw, count: 50 }, [item])).toMatch(/count/);
    expect(quoteHasCount("fired two missiles", 2)).toBe(true);
    expect(quoteHasCount("fired two missiles", 40)).toBe(false);
    expect(quoteHasCount("fired 1,200 interceptors", 1200)).toBe(true);
  });
});

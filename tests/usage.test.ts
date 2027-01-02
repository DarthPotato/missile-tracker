import { describe, expect, it } from "vitest";
import {
  interceptorsAtLeast,
  mergeUsage,
  roundIntercepts,
  roundUsage,
  UsageSource,
  usageId,
  type UsageEntry,
} from "../src/lib/usage";
import { readUsedBetween } from "../scripts/live/reread";
import { mentionsMunitionsFired, quoteHasCount, validateUsage } from "../scripts/live/usage";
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
    const day2 = entry({ date: "2027-01-03" }, { url: "https://a.com/2", posted: "2027-01-03T12:00:00Z", count: 30 });
    const total = entry(
      { date: "2027-01-03", cumulative: true, from: "2027-01-01" },
      { url: "https://c.com/1", name: "c.com", posted: "2027-01-03T18:00:00Z", count: 100, qualifier: "at-least" },
    );
    expect(roundUsage(mergeUsage([entry(), day2], []), FROM)[0].count).toEqual({ low: 70, high: 70 });
    expect(roundUsage(mergeUsage([entry(), day2, total], []), FROM)[0].count).toEqual({ low: 100, high: 100 });
  });
  it("leaves out reports from before the round and totals since the war began", () => {
    const before = entry({}, { posted: "2027-01-01T15:00:00Z" });
    const warTotal = entry({ cumulative: true, from: "2026-02-28" }, { url: "https://d.com/1", count: 1000 });
    expect(roundUsage([before, warTotal], FROM)).toEqual([]);
  });
  it("counts the opening night once when outlets date it either side of midnight", () => {
    const late = entry({ date: "2027-01-02" }, { url: "https://b.com/2", name: "b.com", count: 50 });
    expect(roundUsage(mergeUsage([entry(), late], []), FROM)[0].count).toEqual({ low: 50, high: 50 });
  });
  it("counts a report carried into the next day once, and new firing after it again", () => {
    const on = (date: string, count: number, url: string) =>
      entry({ date }, { url: `https://${url}/1`, name: url, posted: `${date}T12:00:00Z`, count });
    const list = [on("2027-01-04", 20, "a.com"), on("2027-01-05", 20, "b.com"), on("2027-01-06", 20, "c.com")];
    expect(roundUsage(list, FROM)[0].count).toEqual({ low: 40, high: 40 });
  });
  it("keeps a count for one target as a floor under the fuller count, never added to it", () => {
    const merged = mergeUsage([entry({}, { count: 2, part: true, url: "https://m.com/1", name: "m.com" })], [entry()]);
    expect(roundUsage(merged, FROM)[0]).toMatchObject({ count: { low: 40, high: 40 }, partial: false });
    expect(roundUsage([entry({}, { count: 2, part: true })], FROM)[0]).toMatchObject({ partial: true });
  });
  it("shows a weapon used with no number without ever counting it", () => {
    const several = { count: null, qualifier: "unstated" as const, amount: "several", url: "https://cbs.com/1" };
    const [only] = roundUsage([entry({}, several)], FROM);
    expect(only).toMatchObject({ count: { low: 0, high: 0 }, unstated: ["several"], partial: false });
    const [both] = roundUsage(mergeUsage([entry({}, { count: 2, part: true })], [entry({}, several)]), FROM);
    expect(both).toMatchObject({ count: { low: 2, high: 2 }, unstated: ["several"], partial: true });
    expect(roundUsage([entry()], FROM)[0].unstated).toBeUndefined();
  });
  it("counts one MOAB once, however many stories and days report it, and never as an interceptor", () => {
    const moab = (date: string, url: string, count: number | null) =>
      entry(
        { date, munition: "bomb", label: "MOAB (GBU-43)" },
        {
          url,
          name: url.slice(8, 13),
          count,
          qualifier: count === null ? "unstated" : "exact",
          quote: "dropped a GBU-43",
        },
      );
    const list = mergeUsage(
      [moab("2027-01-01", "https://a.com/1", 1), moab("2027-01-02", "https://b.com/1", 1)],
      [
        moab("2027-01-02", "https://c.com/1", null),
        moab("2027-01-03", "https://d.com/1", 1),
        // Explainers keep coming, dated the day they ran.
        moab("2027-01-04", "https://e.com/1", 1),
        moab("2027-01-09", "https://f.com/1", 1),
      ],
    );
    const lines = roundUsage(list, FROM);
    expect(lines).toHaveLength(1);
    expect(lines[0].count).toEqual({ low: 1, high: 1 });
    expect(interceptorsAtLeast(lines, roundIntercepts([], FROM))).toBe(0);
  });
  it("rejects a null count dressed as a number, and the other way round", () => {
    const src = entry().sources[0];
    expect(UsageSource.safeParse({ ...src, count: null }).success).toBe(false);
    expect(UsageSource.safeParse({ ...src, qualifier: "unstated" }).success).toBe(false);
    expect(UsageSource.safeParse({ ...src, amount: "several" }).success).toBe(false);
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
    count: 40 as number | null,
    amount: null as string | null,
    part: false,
    qualifier: "at-least" as "at-least" | "exact" | "unstated",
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

  const moabText = "CENTCOM: U.S. forces dropped a GBU-43 Massive Ordnance Air Blast munition on an Iranian island";
  const bomb = {
    ...raw,
    munition: "bomb",
    label: "GBU-43",
    count: 1,
    qualifier: "exact" as const,
    countFrom: "CENTCOM",
  };
  it("logs a named big bomb under one name, and no others", () => {
    const at = [{ ...item, text: moabText }];
    expect(validateUsage({ ...bomb, quote: moabText.slice(9) }, at)).toMatchObject({
      munition: "bomb",
      label: "MOAB (GBU-43)",
      role: "strike",
      sources: [{ count: 1 }],
    });
    // The 43 in its name is not a count.
    expect(validateUsage({ ...bomb, count: 43, quote: moabText.slice(9) }, at)).toMatch(/count/);
    const plain = { ...item, text: "US dropped 500 bombs on Iran" };
    expect(validateUsage({ ...bomb, count: 500, quote: plain.text }, [plain])).toMatch(/big bombs/);
    const headline = { ...item, text: "U.S. drops 'mother of all bombs' on Iranian island" };
    // One isn't in the words, so the drop is logged with no number.
    expect(validateUsage({ ...bomb, quote: headline.text }, [headline])).toMatchObject({
      sources: [{ count: null, qualifier: "unstated" }],
    });
    // As Tabz wrote it, which the first re-read threw out.
    const slash = {
      ...item,
      text: "A U.S. Air Force C-130 transport aircraft dropped a GBU/43 MOAB, the USAF's most powerful",
    };
    expect(validateUsage({ ...bomb, quote: slash.text }, [slash])).toMatchObject({
      label: "MOAB (GBU-43)",
      sources: [{ count: 1 }],
    });
    expect(validateUsage({ ...bomb, count: 43, quote: slash.text }, [slash])).toMatch(/count/);
    expect(validateUsage({ ...bomb, count: null, quote: headline.text }, [headline])).toMatchObject({
      sources: [{ count: null, qualifier: "unstated" }],
    });
  });
  it("keeps 'several Tomahawks' as the word, and needs the quote to say they were fired", () => {
    const text = "Video shows Navy destroyers launching several Tomahawk Land Attack Missiles";
    const out = validateUsage({ ...raw, count: null, amount: "dozens", quote: text }, [{ ...item, text }]);
    expect(out).toMatchObject({ sources: [{ count: null, amount: "several", qualifier: "unstated" }] });
    const stock = "The Navy is short of Tomahawk missiles after the spring";
    expect(validateUsage({ ...raw, count: null, quote: stock }, [{ ...item, text: stock }])).toMatch(/used/);
    const vague = "Patriot interceptors were fired over Riyadh";
    expect(
      validateUsage({ ...raw, munition: "patriot", count: null, quote: vague }, [{ ...item, text: vague }]),
    ).toMatch(/no number/);
  });
  it("reads posts with the number in words, a Tomahawk fired or a MOAB dropped", () => {
    expect(mentionsMunitionsFired("The United States launched two Tomahawk missiles")).toBe(true);
    expect(mentionsMunitionsFired("Destroyers launching several Tomahawks")).toBe(true);
    expect(mentionsMunitionsFired("US drops the Mother of All Bombs on an Iranian island")).toBe(true);
    expect(mentionsMunitionsFired("Seven THAAD interceptors were launched")).toBe(true);
    expect(mentionsMunitionsFired('The impact of a US "Mother of All Bombs" MOAB on an island')).toBe(true);
    expect(mentionsMunitionsFired("The Navy wants more Tomahawks")).toBe(false);
    expect(mentionsMunitionsFired("SM-3 stocks are low")).toBe(false);
  });
});

describe("re-reading a few hours for munitions used", () => {
  const WINDOW = ["2027-01-01T22:30Z", "2027-01-02T10:00Z"] as const;
  const channel = [{ handle: "chan", name: "Chan", official: false }];
  const post = (id: number, posted: string, text: string) => ({
    handle: "chan",
    id,
    url: `https://t.me/chan/${id}`,
    posted,
    text,
    video: false,
    reply: false,
  });
  const posts = [
    post(1, "2027-01-01T21:00:00+00:00", "US launched nine Tomahawk missiles"),
    post(2, "2027-01-01T23:10:00+00:00", "US launched twenty Tomahawk missiles"),
    post(3, "2027-01-02T07:54:00+00:00", "US launched two Tomahawk missiles at a school"),
    post(4, "2027-01-02T11:00:00+00:00", "US launched fifty Tomahawk missiles"),
  ];
  const fetch = async () => posts;
  const counts: Record<number, number> = { 1: 9, 2: 20, 3: 2, 4: 50 };
  const extract = async (items: { url: string; name: string; posted: string; text: string }[]) => ({
    entries: items.map((it) => {
      const id = Number(it.url.split("/").at(-1));
      return entry(
        { date: it.posted.slice(0, 10) },
        { kind: "telegram", name: it.name, url: it.url, posted: it.posted, count: counts[id], quote: it.text },
      );
    }),
    dropped: [],
  });
  const logged = [
    entry(
      { date: "2027-01-02" },
      { kind: "telegram", name: "Chan", url: posts[2].url, posted: posts[2].posted, count: 2, part: true },
    ),
  ];
  it("reads only the window, and adds nothing for a post already logged or a second pass", async () => {
    const once = await readUsedBetween(channel, ...WINDOW, logged, { fetch, extract });
    expect(once.entries.flatMap((e) => e.sources.map((s) => s.url)).sort()).toEqual([posts[1].url, posts[2].url]);
    expect(roundUsage(once.entries, FROM)[0].count).toEqual({ low: 20, high: 20 });
    const twice = await readUsedBetween(channel, ...WINDOW, once.entries, { fetch, extract });
    expect(twice.changed).toBe(false);
    expect(twice.entries).toEqual(once.entries);
  });
  it("refuses a window that is backwards, missing or longer than two days", async () => {
    for (const [from, to] of [
      ["", ""],
      ["2027-01-02T00:00Z", "2027-01-01T00:00Z"],
      ["2026-12-01T00:00Z", "2027-01-02T00:00Z"],
    ])
      await expect(readUsedBetween(channel, from, to, logged, { fetch, extract })).rejects.toThrow();
  });
});

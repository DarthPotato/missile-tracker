import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchChannel,
  parseChannelPage,
  looksLikeIntercept,
  looksLikeTally,
  worthSending,
} from "../scripts/live/telegram";
import { validate, type Item } from "../scripts/live/extract";
import {
  LiveFile,
  dailySeries,
  defenderName,
  eventCount,
  latestTotals,
  mergeEvents,
  mergeTotals,
  nightOf,
  totalCount,
  whoseTotal,
  type RunningTotal,
  reliability,
  totals,
  whoseCounts,
  type LiveEvent,
  type LiveSource,
} from "../src/lib/live";

const html = readFileSync(new URL("./fixtures/tme-channel.html", import.meta.url), "utf8");

describe("parseChannelPage", () => {
  const posts = parseChannelPage(html, "kpszsu");
  it("keeps text posts from this channel, oldest first", () => {
    expect(posts.map((p) => p.id)).toEqual([30119, 30120]);
  });
  it("reads the text, link and time", () => {
    const p = posts[1];
    expect(p.url).toBe("https://t.me/kpszsu/30120");
    expect(p.posted).toBe("2026-11-23T06:41:12+00:00");
    expect(p.text).toContain("збито/подавлено 71 ворожий БпЛА");
    expect(posts[0].text).toContain("& техніка");
  });
  it("reads a reply's own words, not the snippet of the post it answers", () => {
    const reply = `<div class="tgme_widget_message_wrap"><div data-post="chan/7">
      <a class="tgme_widget_message_reply" href="https://t.me/chan/5"><div class="tgme_widget_message_author">Chan</div>
      <div class="tgme_widget_message_text js-message_reply_text" dir="auto">US used a MOAB</div></a>
      <div class="tgme_widget_message_text js-message_text" dir="auto">Saudi Arabia intercepted five missiles</div>
      <time datetime="2027-01-02T01:14:13+00:00"></time></div></div>`;
    expect(parseChannelPage(reply, "chan")[0]).toMatchObject({
      text: "Saudi Arabia intercepted five missiles",
      reply: true,
    });
    expect(posts.some((p) => p.reply)).toBe(false);
    // A photo posted as a reply has no words of its own.
    const photo = reply.replace(/<div class="tgme_widget_message_text js-message_text"[\s\S]*?<\/div>/, "");
    expect(parseChannelPage(photo, "chan")).toEqual([]);
  });
});

describe("looksLikeIntercept", () => {
  it("passes intercept posts in English and Ukrainian", () => {
    expect(looksLikeIntercept("Bahrain says it intercepted 4 drones")).toBe(true);
    expect(looksLikeIntercept("збито 71 БпЛА")).toBe(true);
    expect(looksLikeIntercept("Weather update for Kyiv")).toBe(false);
  });
});

describe("looksLikeTally", () => {
  it("wants a shot-down word and a number", () => {
    expect(looksLikeTally("збито/подавлено 71 ворожий БпЛА")).toBe(true);
    expect(looksLikeTally("Bahrain intercepted 4 drones")).toBe(true);
    expect(looksLikeTally("Група ударних БпЛА курсом на Конотоп")).toBe(false);
    expect(looksLikeTally("drones were shot down over the city")).toBe(false);
  });
});

describe("worthSending", () => {
  const alert = "Група ударних БпЛА на Сумщині, курсом на Конотоп";
  const tally = "протиповітряною обороною збито/подавлено 88 ворожих БпЛА";
  it("sends only tallies from an official channel", () => {
    expect(worthSending(alert, true)).toBe(false);
    expect(worthSending(tally, true)).toBe(true);
  });
  it("keeps the looser filter for other channels", () => {
    expect(worthSending("Saudi air defenses intercept three Houthi drones", false)).toBe(true);
    expect(worthSending("Weather update", false)).toBe(false);
  });
});

describe("fetchChannel", () => {
  // Three pages of ten posts, one a day, newest page first, like t.me/s/<handle>?before=<id>.
  const post = (id: number) => {
    const day = String(id).padStart(2, "0");
    return `<div class="tgme_widget_message_wrap"><div data-post="kpszsu/${id}"><div class="tgme_widget_message_text">збито ${id}</div><time datetime="2026-11-${day}T07:00:00+00:00"></time></div></div>`;
  };
  const page = (ids: number[]) => ids.map(post).join("");
  const pages: Record<string, string> = {
    "": page([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]),
    "?before=21": page([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]),
    "?before=11": page([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
  };
  const calls: string[] = [];
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    calls.length = 0;
  });
  const stub = () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        const q = url.split("kpszsu")[1];
        return new Response(pages[q] ?? "", { status: 200 });
      }),
    );
  };
  const run = async (p: Promise<unknown>) => {
    await vi.runAllTimersAsync();
    return p;
  };

  it("stops at the last post it has already read", async () => {
    stub();
    const posts = (await run(fetchChannel("kpszsu", 25))) as { id: number }[];
    expect(posts.map((p) => p.id)).toEqual([26, 27, 28, 29, 30]);
    expect(calls).toHaveLength(1);
  });

  it("pages back as far as it takes to reach the last post it read", async () => {
    stub();
    const posts = (await run(fetchChannel("kpszsu", 5))) as { id: number }[];
    expect(posts.map((p) => p.id)).toEqual([
      6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
    ]);
    expect(calls).toHaveLength(3);
  });

  it("says so when the page limit stops it short of the last post it read", async () => {
    stub();
    const gaps: number[] = [];
    await run(fetchChannel("kpszsu", 5, { maxPages: 2, onGap: (id) => gaps.push(id) }));
    expect(gaps).toEqual([11]);
    gaps.length = 0;
    await run(fetchChannel("kpszsu", 5, { onGap: (id) => gaps.push(id) }));
    expect(gaps).toEqual([]);
  });

  it("keeps paging past a page of posts with no text", async () => {
    vi.useFakeTimers();
    const photo = (id: number) =>
      `<div class="tgme_widget_message_wrap"><div data-post="kpszsu/${id}"><time datetime="2026-11-${String(id).padStart(2, "0")}T07:00:00+00:00"></time></div></div>`;
    const photoPages: Record<string, string> = {
      ...pages,
      "?before=21": [11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map(photo).join(""),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return new Response(photoPages[url.split("kpszsu")[1]] ?? "", { status: 200 });
      }),
    );
    const posts = (await run(fetchChannel("kpszsu", 5))) as { id: number }[];
    expect(posts.map((p) => p.id)).toEqual([6, 7, 8, 9, 10, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
    expect(calls).toHaveLength(3);
  });

  it("reads only three pages for a channel it has never read", async () => {
    stub();
    await run(fetchChannel("kpszsu", 0, { maxPages: undefined }));
    expect(calls).toHaveLength(3);
  });

  it("backfills back to a date, past the usual three pages' worth of reading", async () => {
    stub();
    const posts = (await run(fetchChannel("kpszsu", 0, { since: "2026-11-15" }))) as { id: number }[];
    expect(posts.map((p) => p.id)).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
    expect(calls).toHaveLength(2);
  });

  it("stops a backfill at its deadline and keeps what it read", async () => {
    stub();
    const posts = (await run(fetchChannel("kpszsu", 0, { since: "2026-11-01", deadline: 0 }))) as { id: number }[];
    expect(posts.map((p) => p.id)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
    expect(calls).toHaveLength(1);
  });
});

const src = (over: Partial<LiveSource> = {}): LiveSource => ({
  kind: "telegram",
  name: "Ukrainian Air Force",
  url: "https://t.me/kpszsu/1",
  posted: "2026-11-23T06:41:12+00:00",
  official: true,
  launched: 87,
  intercepted: 71,
  quote: "збито/подавлено 71",
  ...over,
});
const ev = (over: Partial<LiveEvent> = {}): LiveEvent => ({
  id: "x",
  date: "2026-11-22",
  theater: "ukraine",
  defender: "Ukraine",
  threat: "drone",
  systems: [],
  usInvolved: false,
  sources: [src()],
  ...over,
});

describe("mergeEvents", () => {
  it("joins the same event from two channels and keeps both sources", () => {
    const b = ev({
      sources: [src({ name: "OSINTdefender", url: "https://t.me/OSINTdefender/9", official: false, intercepted: 80 })],
      systems: ["Patriot"],
    });
    const merged = mergeEvents([ev()], [b, b]);
    expect(merged).toHaveLength(1);
    expect(merged[0].sources).toHaveLength(2);
    expect(merged[0].systems).toEqual(["Patriot"]);
  });
  it("keeps different days or threats apart, newest first", () => {
    const next = src({ url: "https://t.me/kpszsu/2", posted: "2026-11-24T06:02:00+00:00" });
    const merged = mergeEvents([ev()], [ev({ date: "2026-11-23", sources: [next] }), ev({ threat: "ballistic" })]);
    expect(merged.map((e) => e.date)).toEqual(["2026-11-23", "2026-11-22", "2026-11-22"]);
  });
  it("puts an Air Force morning post on the night it reports, so it isn't counted on two days", () => {
    // The same 08:00 post logged once on the night's date and once on the posting date.
    const night = ev({
      date: "2026-11-25",
      sources: [src({ url: "https://t.me/kpszsu/99285", posted: "2026-11-26T06:10:07+00:00", intercepted: 87 })],
    });
    const posting = ev({
      date: "2026-11-26",
      sources: [
        src({ url: "https://t.me/kpszsu/99285", posted: "2026-11-26T06:10:07+00:00", launched: null, intercepted: 87 }),
      ],
    });
    const merged = mergeEvents([night], [posting]);
    expect(merged).toHaveLength(1);
    expect(merged[0].date).toBe("2026-11-25");
    expect(merged[0].sources).toHaveLength(1);
    expect(eventCount(merged[0], "intercepted")).toEqual({ low: 87, high: 87 });
  });
  it("splits an event holding two nights' morning posts", () => {
    const both = ev({
      date: "2026-11-25",
      sources: [
        src({ url: "https://t.me/kpszsu/99065", posted: "2026-11-25T06:01:10+00:00", intercepted: 88 }),
        src({ url: "https://t.me/kpszsu/99285", posted: "2026-11-26T06:10:07+00:00", intercepted: 87 }),
      ],
    });
    const merged = mergeEvents([both], []);
    expect(merged.map((e) => [e.date, eventCount(e, "intercepted")?.high])).toEqual([
      ["2026-11-25", 87],
      ["2026-11-24", 88],
    ]);
  });
  it("leaves evening posts, other channels and other theaters on the date given", () => {
    const evening = src({ url: "https://t.me/kpszsu/3", posted: "2026-11-22T17:35:00+00:00" });
    const osint = src({ name: "OSINTdefender", url: "https://t.me/OSINTdefender/9", official: false });
    const gulf = ev({ theater: "gulf", defender: "UAE", date: "2026-11-23" });
    const merged = mergeEvents([ev({ sources: [evening] }), ev({ date: "2026-11-23", sources: [osint] }), gulf], []);
    expect(merged.map((e) => `${e.date} ${e.theater}`).sort()).toEqual([
      "2026-11-22 ukraine",
      "2026-11-23 gulf",
      "2026-11-23 ukraine",
    ]);
  });
  it("reads Kyiv time, including the summer offset", () => {
    expect(nightOf(src({ posted: "2026-07-10T08:30:00+00:00" }))).toBe("2026-07-09"); // 11:30 in Kyiv
    expect(nightOf(src({ posted: "2026-07-10T09:30:00+00:00" }))).toBeUndefined(); // 12:30 in Kyiv
    expect(nightOf(src({ posted: "2026-11-01T22:30:00+00:00" }))).toBe("2026-11-01"); // 00:30 on Nov 2, same night
    expect(nightOf(src({ posted: "2026-01-01T06:00:00+00:00" }))).toBe("2025-12-31");
    expect(nightOf(src({ official: false }))).toBeUndefined();
    expect(nightOf(src({ posted: "2026-03-01" }))).toBeUndefined();
  });
});

describe("eventCount and reliability", () => {
  it("prefers the official figure when there is one", () => {
    const e = ev({ sources: [src(), src({ official: false, name: "Other", url: "u2", intercepted: 90 })] });
    expect(eventCount(e, "intercepted")).toEqual({ low: 71, high: 71 });
    expect(reliability(e)).toBe("official");
  });
  it("adds up an official channel's separate posts on the same day", () => {
    // Ukraine's Air Force: the daytime wave in the evening, the overnight one next morning.
    const e = ev({
      sources: [
        src({ url: "u1", launched: 168, intercepted: 122 }),
        src({ url: "u2", launched: 433, intercepted: 371 }),
        src({ official: false, name: "Other", url: "u3", intercepted: 90 }),
      ],
    });
    expect(eventCount(e, "intercepted")).toEqual({ low: 493, high: 493 });
    expect(eventCount(e, "launched")).toEqual({ low: 601, high: 601 });
  });
  it("gives no launched count when an official post leaves it out", () => {
    const e = ev({
      sources: [
        src({ url: "u1", launched: 326, intercepted: 274 }),
        src({ url: "u2", launched: null, intercepted: 154 }),
      ],
    });
    expect(eventCount(e, "intercepted")).toEqual({ low: 428, high: 428 });
    expect(eventCount(e, "launched")).toBeUndefined();
  });
  it("gives the range across unofficial sources", () => {
    const e = ev({
      sources: [
        src({ official: false, name: "A", intercepted: 10 }),
        src({ official: false, name: "B", url: "u2", intercepted: 14 }),
      ],
    });
    expect(eventCount(e, "intercepted")).toEqual({ low: 10, high: 14 });
    expect(reliability(e)).toBe("corroborated");
    expect(reliability(ev({ sources: [src({ official: false })] }))).toBe("single");
  });
  it("totals and charts the lower figure", () => {
    const e = ev({
      sources: [
        src({ official: false, name: "A", intercepted: 10 }),
        src({ official: false, name: "B", url: "u2", intercepted: 14 }),
      ],
    });
    expect(totals([e, ev()]).intercepted).toEqual({ low: 81, high: 85 });
    const days = dailySeries([e], "2026-11-23", 3);
    expect(days.map((d) => d.total)).toEqual([0, 10, 0]);
  });
});

describe("validate (live extraction)", () => {
  const items: Item[] = [
    {
      kind: "telegram",
      name: "Ukrainian Air Force",
      url: "https://t.me/kpszsu/30120",
      posted: "2026-11-23T06:41:12+00:00",
      official: true,
      text: "У ніч на 23 листопада противник атакував 87 ударними БпЛА. Збито/подавлено 71 ворожий БпЛА.",
    },
  ];
  const raw = {
    item: 1,
    date: "2026-11-22",
    theater: "ukraine",
    defender: "Ukraine",
    threat: "drone",
    launched: 87,
    intercepted: 71,
    systems: [],
    usInvolved: false,
    countFrom: null,
    quote: "Збито/подавлено 71 ворожий БпЛА",
  };
  it("accepts a quoted count", () => {
    const out = validate(raw, items);
    expect(typeof out).toBe("object");
    expect((out as LiveEvent).id).toBe("2026-11-22-ukraine-ukraine-drone");
  });
  it("allows the attack's local date to be a day after the post's UTC date", () => {
    expect(typeof validate({ ...raw, date: "2026-11-24" }, items)).toBe("object");
  });
  it("throws out made-up quotes, missing counts, impossible counts and odd dates", () => {
    expect(validate({ ...raw, quote: "shot down 71 drones" }, items)).toBe("quote not found verbatim");
    expect(validate({ ...raw, launched: null, intercepted: null }, items)).toBe("no count");
    expect(validate({ ...raw, intercepted: 90 }, items)).toBe("more intercepted than launched");
    expect(validate({ ...raw, date: "2026-11-25" }, items)).toMatch(/doesn't fit/);
    expect(validate({ ...raw, date: "2026-11-01" }, items)).toMatch(/doesn't fit/);
    expect(validate({ ...raw, item: 2 }, items)).toBe("no item 2");
  });
});

describe("whoseCounts", () => {
  const src = (over: Partial<LiveSource>): LiveSource => ({
    kind: "news",
    name: "Gulf News",
    url: `https://example.com/${Math.random()}`,
    posted: "2026-04-03",
    official: false,
    launched: 19,
    intercepted: 19,
    quote: "intercepted 19 ballistic missiles",
    ...over,
  });
  const ev = (defender: string, sources: LiveSource[]): LiveEvent => ({
    id: "x",
    date: "2026-04-02",
    theater: defender === "Israel" ? "israel" : "gulf",
    defender,
    threat: "ballistic",
    systems: [],
    usInvolved: false,
    sources,
  });
  it("credits the government a report quotes, not the outlet", () => {
    expect(whoseCounts([ev("UAE", [src({ countFrom: "UAE Ministry of Defence" })])])).toBe("UAE Ministry of Defence");
  });
  it("credits an official channel's count to the defender, and lists the most frequent first", () => {
    const israel = ev("Israel", [src({ name: "IDF", official: true })]);
    const us = ev("United States", [src({ name: "CENTCOM", official: true })]);
    expect(whoseCounts([us, israel, { ...israel, id: "y" }])).toBe("Israel and the United States");
  });
  it("falls back to the outlet, and ignores sources without a launch count", () => {
    const e = ev("UAE", [src({ name: "OSINTdefender" }), src({ name: "Reuters", launched: null })]);
    expect(whoseCounts([e])).toBe("OSINTdefender");
  });
});

describe("running totals", () => {
  const items: Item[] = [
    {
      kind: "news",
      name: "news.webindia123.com",
      url: "https://news.webindia123.com/a",
      posted: "2026-03-21T18:30:00Z",
      official: false,
      text: "UAE air defences intercepted 341 ballistic missiles since start of West Asia conflict",
    },
  ];
  const raw = {
    item: 1,
    date: "2026-03-21",
    theater: "gulf",
    defender: "UAE",
    threat: "ballistic",
    launched: null,
    intercepted: 341,
    systems: [],
    usInvolved: false,
    countFrom: "UAE Ministry of Defence",
    runningTotal: true,
    since: "the war began",
    quote: "UAE air defences intercepted 341 ballistic missiles",
  };
  it("validate turns a running total into a total, not an event", () => {
    const out = validate(raw, items) as RunningTotal;
    expect(out.asOf).toBe("2026-03-21");
    expect(out.since).toBe("the war began");
    expect(out.id).toBe("total-2026-03-21-gulf-uae-ballistic");
    expect("date" in out).toBe(false);
    expect((validate({ ...raw, runningTotal: false }, items) as LiveEvent).date).toBe("2026-03-21");
  });
  const t = (over: Partial<RunningTotal>, n: number, official = false): RunningTotal => ({
    id: "total-x",
    asOf: "2026-03-21",
    theater: "gulf",
    defender: "UAE",
    threat: "ballistic",
    since: "the war began",
    sources: [
      {
        kind: "news",
        name: official ? "UAE MoD" : "Gulf News",
        url: `https://example.com/${n}-${official}`,
        posted: "2026-03-21",
        official,
        launched: null,
        intercepted: n,
        quote: "intercepted many missiles",
      },
    ],
    ...over,
  });
  it("merges sources on the same total and never adds them up", () => {
    const merged = mergeTotals([t({}, 341)], [t({}, 345)]);
    expect(merged).toHaveLength(1);
    expect(totalCount(merged[0], "intercepted")).toEqual({ low: 341, high: 345 });
    expect(totalCount(merged[0], "launched")).toBeUndefined();
    const withOfficial = mergeTotals(merged, [t({}, 340, true)]);
    expect(totalCount(withOfficial[0], "intercepted")).toEqual({ low: 340, high: 340 });
    expect(whoseTotal(withOfficial[0])).toBe("the UAE");
  });
  it("keeps the newest total per country and weapon, in the theaters asked for", () => {
    const list = [
      t({ asOf: "2026-03-10" }, 200),
      t({ asOf: "2026-03-21" }, 341),
      t({ threat: "drone" }, 1748),
      t({ theater: "ukraine", defender: "Ukraine" }, 5),
    ];
    const latest = latestTotals(list, ["gulf"]);
    expect(latest.map((x) => totalCount(x, "intercepted")!.low).sort((a, b) => a - b)).toEqual([341, 1748]);
  });
  it("credits who the report names, and old files without totals still load", () => {
    expect(whoseTotal(t({}, 1))).toBe("Gulf News");
    expect(LiveFile.parse({ updated: null, events: [] }).totals).toEqual([]);
  });
});

describe("country names", () => {
  it("gives each country one name", () => {
    expect(defenderName("United Arab Emirates")).toBe("UAE");
    expect(defenderName("the UAE")).toBe("UAE");
    expect(defenderName("KSA")).toBe("Saudi Arabia");
    expect(defenderName("U.S.")).toBe("United States");
    expect(defenderName("Saudi-led coalition")).toBe("Saudi-led coalition");
    expect(defenderName("Ukraine")).toBe("Ukraine");
  });
  it("merges an event logged under an older name into the same day's report", () => {
    const base = {
      date: "2026-03-07",
      theater: "gulf" as const,
      threat: "drone" as const,
      systems: [] as string[],
      usInvolved: false,
    };
    const src = (url: string, n: number): LiveSource => ({
      kind: "news",
      name: url,
      url: `https://${url}/a`,
      posted: "2026-03-07",
      official: false,
      launched: null,
      intercepted: n,
      quote: "intercepted many drones",
    });
    const old: LiveEvent = {
      ...base,
      id: "2026-03-07-gulf-united-arab-emirates-drone",
      defender: "United Arab Emirates",
      sources: [src("qna.org.qa", 119)],
    };
    const fresh: LiveEvent = {
      ...base,
      id: "2026-03-07-gulf-uae-drone",
      defender: "UAE",
      sources: [src("gulfnews.com", 119)],
    };
    const merged = mergeEvents([old], [fresh]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("2026-03-07-gulf-uae-drone");
    expect(merged[0].sources).toHaveLength(2);
  });
});

describe("one story counted once", () => {
  it("keeps a news story re-read later on its first day only", () => {
    const story = src({
      kind: "news",
      name: "spa.gov.sa",
      url: "https://spa.gov.sa/N1",
      official: false,
      launched: null,
      intercepted: 3,
    });
    const kuwait = { theater: "gulf" as const, defender: "Kuwait", threat: "ballistic" as const };
    const merged = mergeEvents(
      [ev({ ...kuwait, date: "2026-11-16", sources: [story] })],
      [ev({ ...kuwait, date: "2026-11-30", sources: [{ ...story, posted: "2026-11-30" }] })],
    );
    expect(merged.map((e) => e.date)).toEqual(["2026-11-16"]);
  });
  it("drops sea drones and boats, which aren't shot down in the air", () => {
    const sea = src({
      kind: "news",
      name: "msn.com",
      url: "https://msn.com/x",
      official: false,
      launched: null,
      intercepted: 1,
      quote: "intercepted and destroyed an uncrewed Iranian vessel",
    });
    const air = src({
      kind: "news",
      name: "msn.com",
      url: "https://msn.com/y",
      official: false,
      launched: null,
      intercepted: 4,
      quote: "shot down four Iranian drones",
    });
    const gulf = { theater: "gulf" as const, defender: "United States", date: "2026-11-29" };
    expect(mergeEvents([ev({ ...gulf, sources: [sea] })], [])).toHaveLength(0);
    expect(mergeEvents([ev({ ...gulf, sources: [sea, air] })], [])[0].sources.map((s) => s.url)).toEqual([
      "https://msn.com/y",
    ]);
  });
});

describe("one attack counted once", () => {
  const news = (name: string, intercepted: number, quote: string) =>
    src({
      kind: "news",
      name,
      url: `https://${name}/${intercepted}`,
      official: false,
      launched: null,
      intercepted,
      quote,
    });
  const saudi = { theater: "gulf" as const, defender: "Saudi Arabia", threat: "ballistic" as const };
  const coalition = { ...saudi, defender: "Saudi-led coalition" };
  const five = "intercepted and destroyed five ballistic missiles launched from Iran";

  it("joins an attack dated on two days, on the day a quote names", () => {
    const merged = mergeEvents(
      [ev({ ...saudi, date: "2027-01-01", sources: [news("dawn.com", 5, five)] })],
      [ev({ ...saudi, date: "2027-01-02", sources: [news("newsobserver.com", 5, `said on Saturday it ${five}`)] })],
    );
    expect(merged.map((e) => [e.date, e.id, e.sources.length])).toEqual([
      ["2027-01-02", "2027-01-02-gulf-saudi-arabia-ballistic", 2],
    ]);
    expect(totals(merged).intercepted).toEqual({ low: 5, high: 5 });
    expect(mergeEvents(merged, [])).toEqual(merged);
  });
  it("keeps the earlier day when no quote names one", () => {
    const merged = mergeEvents(
      [ev({ ...saudi, date: "2026-03-12", sources: [news("qna.org.qa", 10, "intercepted 10 ballistic missiles")] })],
      [
        ev({
          ...saudi,
          date: "2026-03-13",
          sources: [news("english.news.cn", 10, "intercepts 10 ballistic missiles")],
        }),
      ],
    );
    expect(merged.map((e) => e.date)).toEqual(["2026-03-12"]);
  });
  it("keeps next-day attacks apart when the counts differ, are one, or each quote names its day", () => {
    const pair = (a: number, qa: string, b: number, qb: string) =>
      mergeEvents(
        [ev({ ...saudi, date: "2027-01-01", sources: [news("a.com", a, qa)] })],
        [ev({ ...saudi, date: "2027-01-02", sources: [news("b.com", b, qb)] })],
      );
    expect(pair(5, five, 4, "intercepted four ballistic missiles")).toHaveLength(2);
    expect(pair(1, "intercepted a ballistic missile", 1, "intercepted a ballistic missile")).toHaveLength(2);
    expect(pair(5, `on Friday ${five}`, 5, `on Saturday ${five}`)).toHaveLength(2);
  });
  it("joins the Saudi-led coalition's count to Saudi Arabia's, and plain missiles to their type", () => {
    const merged = mergeEvents(
      [
        ev({ ...saudi, date: "2026-10-25", sources: [news("a.com", 10, "10 ballistic missiles intercepted")] }),
        ev({ ...coalition, date: "2026-10-25", sources: [news("b.com", 10, "destruction of 10 ballistic missiles")] }),
        ev({ ...saudi, threat: "unknown", date: "2026-10-25", sources: [news("c.com", 10, "intercepts 10 missiles")] }),
      ],
      [],
    );
    expect(merged.map((e) => [e.defender, e.threat, e.sources.length])).toEqual([["Saudi Arabia", "ballistic", 3]]);
  });
  it("never joins drones to missiles, or an official channel's separate waves", () => {
    const day = "2026-12-18";
    expect(
      mergeEvents(
        [
          ev({ ...saudi, threat: "unknown", date: day, sources: [news("a.com", 2, "intercept two missiles")] }),
          ev({ ...saudi, threat: "drone", date: day, sources: [news("a.com", 2, "intercept two drones")] }),
        ],
        [],
      ),
    ).toHaveLength(2);
    const idf = (date: string, id: number) =>
      ev({
        ...saudi,
        theater: "israel",
        defender: "Israel",
        date,
        sources: [
          src({ name: "Israel Defense Forces", url: `https://t.me/idfofficial/${id}`, launched: null, intercepted: 3 }),
        ],
      });
    expect(mergeEvents([idf("2027-01-01", 1)], [idf("2027-01-02", 2)])).toHaveLength(2);
  });
});

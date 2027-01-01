import { describe, expect, it } from "vitest";
import { getDataset, getDroneClaims, getDrones } from "../src/lib/data";
import { ordinal, withArticle } from "../src/lib/format";
import {
  acknowledged,
  jetModel,
  jetSummary,
  claimedTotal,
  fleetEstimate,
  lossSeries,
  lossesBy,
  mergeClaims,
  claimedRange,
  singleSource,
  isAdversaryClaim,
  type DroneClaim,
} from "../src/lib/drones";
import { mentionsUsAircraft, mentionsUsDrone, mentionsUsJet, validateClaim } from "../scripts/live/losses";
import type { Item } from "../scripts/live/extract";
import { DRONES, quoteTargets, strictIdsFromChanged } from "../scripts/quotes";
import { parseChannelPage } from "../scripts/live/telegram";

const { drones } = getDrones();
const mq9 = drones.find((d) => d.id === "mq9")!;
const mq1 = drones.find((d) => d.id === "mq1")!;

function claim(over: Partial<DroneClaim>): DroneClaim {
  return {
    id: "x",
    date: "2026-11-10",
    aircraft: "mq9",
    claimant: "IRGC",
    place: "",
    count: 1,
    tally: null,
    video: false,
    usConfirmed: false,
    sources: [
      {
        kind: "telegram",
        name: "OSINTdefender",
        url: "https://t.me/a/1",
        posted: "2026-11-10T08:00:00Z",
        quote: "quote text",
      },
    ],
    ...over,
  };
}

describe("data/drones.json", () => {
  it("loads, and the claim log parses", () => {
    expect(drones.map((d) => d.id)).toEqual(["mq9", "mq1"]);
    expect(getDroneClaims().claims).toBeInstanceOf(Array);
  });

  it("puts every figure in the quote check", () => {
    const t = quoteTargets(getDataset(), undefined, getDrones()).filter((x) => x.id === DRONES);
    const { jets } = getDrones();
    const n =
      getDrones().warDamage.sources.length +
      jets.losses.length +
      jets.tallies.length +
      drones.reduce((k, d) => k + (d.fleetBefore ? 1 : 0) + d.fleetAfter.length + d.losses.length, 0);
    expect(t).toHaveLength(n);
    expect(strictIdsFromChanged(["data/drones.json"], getDataset()).has(DRONES)).toBe(true);
  });
});

describe("U.S.-acknowledged losses", () => {
  it("takes the highest running total for the MQ-9: at least 45", () => {
    expect(acknowledged(mq9)).toMatchObject({ value: 45, qualifier: "at-least" });
  });
  it("adds September's two MQ-1s to May's one", () => {
    expect(acknowledged(mq1)).toMatchObject({ value: 3, qualifier: "at-least" });
  });
});

describe("claimed total", () => {
  const base = lossesBy(mq9, "adversary").at(-1)!;
  it("starts from the Guards' 56th", () => {
    expect(claimedTotal(base, [], "mq9")).toEqual({ value: 56, asOf: "2026-11-04" });
  });
  it("adds claims without a running count and jumps to a stated one", () => {
    const log = [
      claim({ date: "2026-11-08" }),
      claim({ date: "2026-11-12", tally: 60 }),
      claim({ date: "2026-11-14", count: 2 }),
      claim({ date: "2026-11-01" }), // before the baseline: already in it
      claim({ date: "2026-11-15", aircraft: "mq1" }),
    ];
    expect(claimedTotal(base, log, "mq9")).toEqual({ value: 62, asOf: "2026-11-14" });
  });
  it("never lets a stated count take the total down", () => {
    expect(claimedTotal(base, [claim({ tally: 50 })], "mq9")!.value).toBe(56);
  });
  it("follows the claimant's own count over claims logged without a number", () => {
    const after = [
      claim({ date: "2026-12-12", tally: 59 }),
      claim({ date: "2026-12-13" }),
      claim({ date: "2026-12-17", count: 5 }),
      claim({ date: "2026-12-23", tally: 60 }),
      claim({ date: "2026-12-24", tally: 61 }),
    ];
    expect(claimedTotal(base, after.slice(0, 3), "mq9")!.value).toBe(65);
    expect(claimedTotal(base, after, "mq9")).toEqual({ value: 61, asOf: "2026-12-24" });
  });
});

describe("fleet estimate", () => {
  it("is 165 less at least 45 by U.S. count, and 165 less 56 if every claim holds", () => {
    const e = fleetEstimate(mq9, []);
    expect(e.acknowledged).toMatchObject({ value: 120, qualifier: "at-most" });
    expect(e.ifClaimsTrue).toMatchObject({ value: 109 });
  });
  it("has none for the MQ-1, whose fleet isn't published", () => {
    expect(fleetEstimate(mq1, [])).toEqual({});
  });
  it("charts the drop from 165 to 135 as 30 lost", () => {
    const s = lossSeries(mq9, []);
    expect(s.us.find((p) => p.date === "2026-05-12")!.value).toBe(30);
    expect(s.claimed.at(-1)!.value).toBe(56);
  });
});

describe("mergeClaims", () => {
  it("treats the same running count, or the same drone and day, as one claim", () => {
    const a = claim({ tally: 57, date: "2026-11-10" });
    const b = claim({
      tally: null,
      date: "2026-11-10",
      video: true,
      sources: [{ ...a.sources[0], url: "https://t.me/a/2" }],
    });
    const c = claim({ tally: 57, date: "2026-11-11", sources: [{ ...a.sources[0], url: "https://t.me/a/3" }] });
    const out = mergeClaims([a], [b, c]);
    expect(out).toHaveLength(1);
    expect(out[0].sources).toHaveLength(3);
    expect(out[0].video).toBe(true);
  });
  it("keeps different drones on the same day apart", () => {
    expect(mergeClaims([claim({})], [claim({ aircraft: "mq1" })])).toHaveLength(2);
  });
});

describe("mentionsUsDrone", () => {
  it("finds MQ-9s and MQ-1s in English, Arabic and Persian", () => {
    expect(mentionsUsDrone("IRGC says it shot down an MQ-9 Reaper")).toBe(true);
    expect(mentionsUsDrone("an MQ-1C Gray Eagle was lost")).toBe(true);
    expect(mentionsUsDrone("إسقاط طائرة أمريكية نوع إم كيو 9")).toBe(true);
    expect(mentionsUsDrone("سرنگونی پهپاد ام‌کیو ۹ آمریکایی")).toBe(true);
  });
  it("skips other drones", () => {
    expect(mentionsUsDrone("Bahrain intercepted 4 Shahed drones")).toBe(false);
    expect(mentionsUsDrone("MQ-25 tanker test flight")).toBe(false);
  });
});

describe("validateClaim", () => {
  const item: Item = {
    kind: "telegram",
    name: "OSINTdefender",
    url: "https://t.me/OSINTdefender/1",
    posted: "2026-11-20T09:00:00Z",
    official: false,
    text: "Iran's IRGC claims to have shot down a U.S. MQ-9 Reaper drone over the Strait of Hormuz, its 57th.",
    video: true,
  };
  const raw = {
    item: 1,
    date: "2026-11-20",
    aircraft: "mq9",
    model: "",
    claimant: "IRGC",
    place: "Strait of Hormuz",
    count: 1,
    tally: 57,
    video: false,
    usConfirmed: false,
    quote: "shot down a U.S. MQ-9 Reaper drone over the Strait of Hormuz",
  };
  it("keeps a verbatim claim and marks an attached video", () => {
    const c = validateClaim(raw, [item]);
    expect(typeof c).toBe("object");
    expect((c as DroneClaim).video).toBe(true);
    expect((c as DroneClaim).tally).toBe(57);
  });
  it("throws out a paraphrase, a quote with no drone, and an old date", () => {
    expect(validateClaim({ ...raw, quote: "downed a Reaper near Hormuz" }, [item])).toBe("quote not found verbatim");
    expect(validateClaim({ ...raw, quote: "over the Strait of Hormuz, its 57th" }, [item])).toMatch(/doesn't name/);
    expect(validateClaim({ ...raw, date: "2026-11-01" }, [item])).toMatch(/doesn't fit/);
  });
});

describe("parseChannelPage video flag", () => {
  it("marks posts with a video attached", () => {
    const html = `<div class="tgme_widget_message_wrap"><div data-post="chan/5"><a class="tgme_widget_message_video_player"><video class="tgme_widget_message_video"></video></a><div class="tgme_widget_message_text js-message_text">MQ-9 down</div><time datetime="2026-11-20T09:00:00+00:00"></time></div></div>`;
    expect(parseChannelPage(html, "chan")[0].video).toBe(true);
  });
});

describe("jets", () => {
  const { jets } = getDrones();
  it("counts two shot down by Iran and three by friendly fire, and leaves the damaged F-35 out", () => {
    expect(jetSummary(jets, [])).toEqual({ shotDown: 2, friendlyFire: 3, claimed: 0, claimedTo: undefined });
  });
  it("adds logged jet claims, but not drone claims", () => {
    const log = [
      claim({ aircraft: "jet", model: "F-35", date: "2026-11-20" }),
      claim({ aircraft: "jet", model: "F-15E", date: "2026-11-21", count: 2 }),
      claim({}),
    ];
    expect(jetSummary(jets, log)).toMatchObject({ claimed: 3, claimedTo: "2026-11-21" });
  });
  it("tells claimed jet types apart, and merges the same type on the same day", () => {
    expect(jetModel("F-35A Lightning II")).toBe("f-35");
    expect(jetModel("f35")).toBe("f-35");
    expect(jetModel("F/A-18")).toBe("f/a-18");
    expect(jetModel("fighter jet")).toBe("jet");
    const a = claim({ aircraft: "jet", model: "F-35A", date: "2026-11-20" });
    const b = claim({
      aircraft: "jet",
      model: "F-35",
      date: "2026-11-20",
      sources: [{ ...a.sources[0], url: "https://t.me/a/9" }],
    });
    const c = claim({ aircraft: "jet", model: "F-16", date: "2026-11-20" });
    expect(mergeClaims([a], [b, c])).toHaveLength(2);
  });
  it("finds jets in English, Arabic and Persian, without catching everyday numbers", () => {
    expect(mentionsUsJet("Iran says it shot down a US F-35 over Isfahan")).toBe(true);
    expect(mentionsUsJet("An F/A-18 was lost")).toBe(true);
    expect(mentionsUsJet("إسقاط مقاتلة أمريكية إف 16")).toBe(true);
    expect(mentionsUsJet("سرنگونی جنگنده آمریکایی")).toBe(true);
    expect(mentionsUsJet("Bahrain intercepted 4 Shahed drones")).toBe(false);
    expect(mentionsUsJet("prices rose by A 10 percent in Q3")).toBe(false);
    expect(mentionsUsAircraft("MQ-9 down")).toBe(true);
  });
  it("keeps a jet claim only when its quote names a jet", () => {
    const item: Item = {
      kind: "telegram",
      name: "Middle East Spectator",
      url: "https://t.me/Middle_East_Spectator/1",
      posted: "2026-11-20T09:00:00Z",
      official: false,
      text: "BREAKING: IRGC says its air defenses shot down a US F-35 fighter jet over Bushehr.",
    };
    const raw = {
      item: 1,
      date: "2026-11-20",
      aircraft: "jet",
      model: "F-35",
      claimant: "IRGC",
      place: "Bushehr",
      count: 1,
      tally: null,
      video: false,
      usConfirmed: false,
      quote: "shot down a US F-35 fighter jet over Bushehr",
    };
    const c = validateClaim(raw, [item]) as DroneClaim;
    expect(c.model).toBe("F-35");
    expect(c.id).toBe("jet-2026-11-20-f-35");
    expect(validateClaim({ ...raw, quote: "its air defenses shot down" }, [item])).toBe("quote doesn't name a jet");
  });
});

describe("war damage", () => {
  it("adds up to the 81 aircraft the Congressional Research Service counts", () => {
    const w = getDrones().warDamage;
    expect(w.total).toBe(81);
    expect(w.categories.reduce((n, c) => n + c.value, 0)).toBe(81);
  });
});

describe("aircraftPhotoId", () => {
  it("matches drones, jet models and CRS categories to a photo", async () => {
    const { aircraftPhotoId } = await import("../src/lib/drones");
    expect(aircraftPhotoId("mq9")).toBe("mq9");
    expect(aircraftPhotoId("mq1")).toBe("mq1c");
    expect(aircraftPhotoId("F-15E")).toBe("f15e");
    expect(aircraftPhotoId("F-35A")).toBe("f35a");
    expect(aircraftPhotoId("A-10")).toBe("a10");
    expect(aircraftPhotoId("Drones")).toBe("mq9");
    expect(aircraftPhotoId("Fighters")).toBe("f15e");
    expect(aircraftPhotoId("Refueling planes")).toBe("kc135");
    expect(aircraftPhotoId("Helicopters")).toBe("hh60w");
    expect(aircraftPhotoId("Ground-attack jets")).toBe("a10");
    expect(aircraftPhotoId("Special operations planes")).toBe("mc130j");
    expect(aircraftPhotoId("Reconnaissance planes")).toBe("rc135");
    expect(aircraftPhotoId("fighter jet")).toBeUndefined();
  });
});

describe("claim log tidying", () => {
  it("joins one claim relayed a day later at the same place, keeping the earlier day", () => {
    const a = claim({ date: "2026-03-30", place: "Isfahan, central Iran", count: 2 });
    const b = claim({
      date: "2026-03-31",
      place: "Isfahan, central Iran",
      count: 2,
      sources: [{ ...a.sources[0], url: "https://t.me/a/9" }],
    });
    const out = mergeClaims([], [b, a]);
    expect(out).toHaveLength(1);
    expect(out[0].date).toBe("2026-03-30");
    expect(out[0].count).toBe(2);
  });
  it("folds footage released after a claim into that claim, whichever was logged first", () => {
    const shot = claim({
      id: "mq9-2026-12-13",
      date: "2026-12-13",
      claimant: "Iranian Army",
      place: "eastern Strait of Hormuz",
      tally: null,
      video: true,
    });
    const footage = claim({
      id: "mq9-2026-12-14",
      date: "2026-12-14",
      claimant: "Iran",
      place: "",
      tally: null,
      video: true,
      sources: [
        {
          kind: "news",
          name: "yahoo.com",
          url: "https://www.yahoo.com/news/videos/x",
          posted: "2026-12-14T04:27:00Z",
          quote: "Iran has released new footage claiming to show the destruction of another US MQ-9 Reaper drone",
        },
      ],
    });
    for (const out of [mergeClaims([], [footage, shot]), mergeClaims([shot], [footage])]) {
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ id: "mq9-2026-12-13", date: "2026-12-13", claimant: "Iranian Army", count: 1 });
      expect(out[0].sources).toHaveLength(2);
    }
  });
  it("keeps footage apart when it is two days later, another type, or names its own place", () => {
    const shot = claim({ date: "2026-12-13", place: "", tally: null });
    const footage = (over: Partial<DroneClaim>) =>
      claim({
        date: "2026-12-14",
        place: "",
        tally: null,
        video: true,
        sources: [
          {
            kind: "news",
            name: "x.com",
            url: "https://x.com/v",
            posted: "2026-12-14",
            quote: "footage shows an MQ-9 downed",
          },
        ],
        ...over,
      });
    expect(mergeClaims([shot], [footage({ date: "2026-12-15" })])).toHaveLength(2);
    expect(mergeClaims([shot], [footage({ aircraft: "mq1" })])).toHaveLength(2);
    expect(mergeClaims([shot], [footage({ place: "Bushehr" })])).toHaveLength(2);
    expect(mergeClaims([shot], [footage({ video: false })])).toHaveLength(2);
  });
  it("keeps claims apart when the place differs, it's two days later, or the running counts differ", () => {
    const a = claim({ date: "2026-11-21", place: "Strait of Hormuz" });
    expect(mergeClaims([a], [claim({ date: "2026-11-22", place: "Qeshm Island" })])).toHaveLength(2);
    expect(mergeClaims([a], [claim({ date: "2026-11-23", place: "Strait of Hormuz" })])).toHaveLength(2);
    expect(
      mergeClaims([claim({ ...a, tally: 19 })], [claim({ date: "2026-11-22", place: "Strait of Hormuz", tally: 20 })]),
    ).toHaveLength(2);
    expect(mergeClaims([claim({ place: "" })], [claim({ date: "2026-11-11", place: "" })])).toHaveLength(2);
  });
  it("writes a claimed tally as an ordinal", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 51, 101, 111, 112, 123].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "51st",
      "101st",
      "111th",
      "112th",
      "123rd",
    ]);
  });
  it("tells claims from U.S. and press reports of a loss", () => {
    for (const c of [
      "IRGC",
      "Iranian Army",
      "Houthis",
      "Iranian air defenses (per Tasnim)",
      "Fars News",
      "Tehran Times",
      "Revolutionary Guard Corps",
      "unspecified",
    ])
      expect(isAdversaryClaim({ claimant: c }), c).toBe(true);
    for (const c of [
      "CENTCOM",
      "U.S. official",
      "U.S. President Trump",
      "New York Times",
      "60 Minutes",
      "Qatari forces (suspected friendly fire)",
      "U.S. Coast Guard",
      "Coast Guard",
      "Texas National Guard",
    ])
      expect(isAdversaryClaim({ claimant: c }), c).toBe(false);
  });
});

describe("withArticle", () => {
  it("reads the name aloud", () => {
    expect(["MQ-9", "F-15E", "A-10", "F/A-18", "fighter jet", "KC-135", "HH-60W"].map(withArticle)).toEqual([
      "an MQ-9",
      "an F-15E",
      "an A-10",
      "an F/A-18",
      "a fighter jet",
      "a KC-135",
      "an HH-60W",
    ]);
  });
});

describe("claimedRange", () => {
  it("leaves claims only one source reports out of the low end", () => {
    const two = claim({
      date: "2026-12-13",
      sources: [
        { kind: "telegram", name: "A", url: "https://t.me/a/1", posted: "2026-12-13", quote: "quote text" },
        { kind: "news", name: "B", url: "https://b.com/1", posted: "2026-12-13", quote: "quote text" },
      ],
    });
    const lone = claim({ date: "2026-12-17", count: 5 });
    const counted = claim({ date: "2026-12-12", tally: 59 });
    expect(singleSource(lone)).toBe(true);
    expect(singleSource(counted)).toBe(false);
    expect(claimedRange(undefined, [counted, two, lone], "mq9")).toEqual({ low: 60, value: 65, asOf: "2026-12-17" });
  });
});

describe("one jet, one name", () => {
  it("treats an F-18 and an F/A-18 as the same jet", () => {
    expect(jetModel("F-18")).toBe("f/a-18");
    const a = claim({ aircraft: "jet", model: "F/A-18", date: "2026-03-25" });
    const b = claim({
      aircraft: "jet",
      model: "F-18",
      date: "2026-03-25",
      sources: [{ ...a.sources[0], url: "https://x.com/f18" }],
    });
    expect(mergeClaims([a], [b])).toHaveLength(1);
  });
  it("keeps the same running count apart when the reports are days apart", () => {
    const relay = claim({ date: "2026-12-12", tally: 60 });
    const guards = claim({
      date: "2026-12-23",
      tally: 60,
      sources: [{ ...relay.sources[0], url: "https://x.com/60" }],
    });
    expect(mergeClaims([relay], [guards])).toHaveLength(2);
  });
});

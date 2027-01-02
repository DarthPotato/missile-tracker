import { describe, expect, it } from "vitest";
import { bingItem, isOldNews, looksRelevant, parseRss, worthReading } from "../scripts/pipeline/feeds";
import { canonical } from "../scripts/pipeline/urls";

describe("looksRelevant", () => {
  it("needs a tracked missile and stockpile language", () => {
    expect(looksRelevant("THAAD interceptor stockpile runs low")).toBe(true);
    expect(looksRelevant("Raytheon wins SM-6 contract to replenish inventories")).toBe(true);
    expect(looksRelevant("Patriot fans celebrate playoff win")).toBe(false);
    expect(looksRelevant("Munitions shortfall worries Congress")).toBe(false);
  });
  it("lets through first reports of U.S. missiles fired at Cuba", () => {
    expect(looksRelevant("U.S. fires Tomahawk missiles at targets in Cuba")).toBe(true);
    expect(looksRelevant("Cuba holds air raid drills as U.S. warship nears")).toBe(false);
  });
});

const rss = (items: string) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;
const item = (n: number) =>
  `<item><title>Story ${n}</title><link>https://example.com/${n}</link><pubDate>Tue, 13 Oct 2026 21:00:04 GMT</pubDate><description>About &amp; more</description></item>`;

describe("CSIS through Bing", () => {
  const link = (url: string) => `http://www.bing.com/news/apiclick.aspx?url=${encodeURIComponent(url)}&c=1`;
  it("labels csis.org results as CSIS think-tank pieces", () => {
    const item = bingItem({
      title: "Munitions Shortages After Epic Fury",
      link: link("https://www.csis.org/events/munitions-shortages-after-epic-fury"),
      pubDate: "Mon, 08 Dec 2026 15:00:00 GMT",
    });
    // Bing's date is when it found the page (this event was in August); the watcher reads the real one.
    expect(item).toMatchObject({ outlet: "CSIS", kind: "think-tank", published: "2026-12-08", dateFromPage: true });
    expect(worthReading(item!)).toBe(true);
  });
  it("keeps the strict filter for other outlets and off-topic CSIS pieces", () => {
    const news = bingItem({ title: "Munitions Shortages After Epic Fury", link: link("https://example.com/a") })!;
    expect(news.outlet).toBe("example.com");
    expect(worthReading(news)).toBe(false);
    const repair = bingItem({ title: "Solving the Right to Repair", link: link("https://www.csis.org/analysis/x") })!;
    expect(worthReading(repair)).toBe(false);
  });
});

describe("parseRss", () => {
  it("parses a channel with a single item", () => {
    expect(parseRss(rss(item(1)))).toEqual([
      {
        title: "Story 1",
        link: "https://example.com/1",
        pubDate: "Tue, 13 Oct 2026 21:00:04 GMT",
        description: "About & more",
      },
    ]);
  });

  it("parses many items", () => {
    expect(parseRss(rss(item(1) + item(2) + item(3))).map((i) => i.link)).toEqual([
      "https://example.com/1",
      "https://example.com/2",
      "https://example.com/3",
    ]);
  });

  it("returns nothing for an empty channel", () => {
    expect(parseRss(rss(""))).toEqual([]);
  });
});

describe("canonical", () => {
  it("strips tracking parameters and the hash, keeps real ones", () => {
    expect(canonical("https://ex.com/a?utm_source=x&utm_medium=y&id=7&fbclid=1&gclid=2&cmpid=3#top")).toBe(
      "https://ex.com/a?id=7",
    );
  });
});

describe("isOldNews", () => {
  it("drops stories from months ago and keeps the last two weeks", () => {
    const now = Date.parse("2027-01-02T11:18:00Z");
    expect(isOldNews("Tue, 03 Mar 2026 05:01:38 GMT", now)).toBe(true);
    expect(isOldNews("Fri, 01 Jan 2027 14:16:00 GMT", now)).toBe(false);
    expect(isOldNews("Mon, 21 Dec 2026 10:00:00 GMT", now)).toBe(false);
  });
});

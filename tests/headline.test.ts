import { describe, expect, it } from "vitest";
import { latestHeadline } from "../src/lib/headline";
import type { LiveEvent } from "../src/lib/live";
import type { DroneClaim } from "../src/lib/drones";

const event = (over: Partial<LiveEvent> = {}): LiveEvent => ({
  id: "x",
  date: "2027-01-01",
  theater: "israel",
  defender: "Israel",
  threat: "ballistic",
  systems: [],
  usInvolved: false,
  sources: [
    {
      kind: "news",
      name: "x.com",
      url: "https://x.com/1",
      posted: "2027-01-01T23:30:00Z",
      official: false,
      launched: null,
      intercepted: 30,
      quote: "30 ballistic missiles intercepted",
    },
  ],
  ...over,
});
const claim = (over: Partial<DroneClaim> = {}): DroneClaim => ({
  id: "c",
  date: "2027-01-01",
  aircraft: "mq9",
  claimant: "IRGC",
  place: "Jask",
  count: 1,
  tally: null,
  video: false,
  usConfirmed: false,
  sources: [
    { kind: "news", name: "y.com", url: "https://y.com/1", posted: "2027-01-01T23:00:00Z", quote: "quote text" },
  ],
  ...over,
});

describe("latestHeadline", () => {
  it("picks the newest Iran-war item and says it in a sentence", () => {
    expect(latestHeadline([event()], [claim()], "2027-01-02T00:00:00Z")).toEqual({
      text: "Israel reports 30 ballistic missiles shot down",
      at: "2027-01-01T23:30:00Z",
    });
    expect(latestHeadline([], [claim()], "2027-01-02T00:00:00Z")?.text).toBe(
      "IRGC claims a U.S. MQ-9 shot down near Jask",
    );
  });
  it("writes one of a thing in the singular", () => {
    const one = event({ threat: "cruise", sources: [{ ...event().sources[0], intercepted: 1 }] });
    expect(latestHeadline([one], [], "2027-01-02T00:00:00Z")?.text).toBe("Israel reports 1 cruise missile shot down");
  });
  it("keeps to the round the banner is about", () => {
    const from = "2027-01-01T23:15:00Z";
    expect(latestHeadline([event()], [claim()], "2027-01-02T00:00:00Z", from)?.text).toMatch(/^Israel/);
    expect(latestHeadline([], [claim()], "2027-01-02T00:00:00Z", from)).toBeUndefined();
    const oldStory = event({ date: "2026-04-01" });
    expect(latestHeadline([oldStory], [], "2027-01-02T00:00:00Z", from)).toBeUndefined();
  });
  it("leaves out Ukraine and anything older than three days", () => {
    expect(
      latestHeadline([event({ theater: "ukraine", defender: "Ukraine" })], [], "2027-01-02T00:00:00Z"),
    ).toBeUndefined();
    expect(latestHeadline([event()], [claim()], "2027-01-06T00:00:00Z")).toBeUndefined();
    expect(latestHeadline([event()], [], null)).toBeUndefined();
  });
});

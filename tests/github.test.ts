import { describe, expect, it } from "vitest";
import { client, flag, FLAG_TITLE, openPr } from "../scripts/pipeline/github";

function fake(responses: Record<string, unknown>) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url.replace("https://api.github.com/repos/o/r/", "")}`;
    if (!(key in responses)) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(responses[key]), { status: 200 });
  }) as typeof fetch;
  return { api: client("o/r", "t", fetcher), calls };
}

describe("watch workflow GitHub calls", () => {
  it("finds an open pull request from a branch", async () => {
    const { api, calls } = fake({ "GET pulls?state=open&head=o%3Asources%2Fdaily": [{ number: 3 }] });
    expect(await openPr(api, "o", "sources/daily")).toBe(true);
    expect(calls[0].url).toContain("head=o%3Asources%2Fdaily");
  });

  it("comments on the open flag issue instead of opening another", async () => {
    const { api, calls } = fake({
      "GET issues?state=open&per_page=100": [
        { number: 4, title: FLAG_TITLE, pull_request: {} },
        { number: 7, title: FLAG_TITLE },
      ],
      "POST issues/7/comments": {},
    });
    expect(await flag(api, "- a source")).toBe(7);
    expect(calls.at(-1)).toMatchObject({ method: "POST", body: { body: "- a source" } });
  });

  it("opens the flag issue when none is open", async () => {
    const { api, calls } = fake({ "GET issues?state=open&per_page=100": [], "POST issues": { number: 9 } });
    expect(await flag(api, "- a source")).toBe(9);
    expect(calls.at(-1)?.body).toEqual({ title: FLAG_TITLE, body: "- a source" });
  });

  it("fails loudly on an API error", async () => {
    const { api } = fake({});
    await expect(openPr(api, "o", "sources/daily")).rejects.toThrow(/GitHub 404/);
  });
});

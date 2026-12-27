import type { APIRoute } from "astro";
import { getDataset, getDroneClaims, getLive } from "../lib/data";
import { xmlEscape } from "../lib/exports";
import { claimsFor } from "../lib/model";
import { href } from "../lib/site";

/** The latest of some YYYY-MM-DD dates. */
const latest = (dates: string[]) => dates.reduce<string | undefined>((a, b) => (a && a > b ? a : b), undefined);

export const GET: APIRoute = ({ site }) => {
  const ds = getDataset();
  // Dates of the newest thing each page shows, not of the build: search engines
  // stop trusting a lastmod that moves when the page doesn't. Pages whose text
  // carries no date of its own go without one.
  const event = latest(getLive().events.map((e) => e.date));
  const claim = latest(getDroneClaims().claims.map((c) => c.date));
  const source = latest(ds.reports.map((r) => r.source.published));
  const either = latest([event, claim].filter((d) => d !== undefined));
  const pages: [string, string?][] = [
    ["/", latest([source, event].filter((d) => d !== undefined))],
    ["/live/", event],
    ["/live/log/", event],
    ["/losses/", claim],
    ["/map/", either],
    ["/perspective/"],
    ["/methodology/"],
    ...ds.munitions.map((m): [string, string?] => [
      `/missiles/${m.id}/`,
      latest(claimsFor(ds.reports, m.id).map((c) => c.report.source.published)),
    ]),
  ];
  const urls = pages
    .map(([path, date]) => {
      const lastmod = date ? `<lastmod>${date}</lastmod>` : "";
      return `  <url><loc>${xmlEscape(new URL(href(path), site).href)}</loc>${lastmod}</url>`;
    })
    .join("\n");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { "Content-Type": "application/xml; charset=utf-8" } },
  );
};

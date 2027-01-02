// What search engines read: plain-sentence answers built from the same headline
// figures the pages show, and the schema.org data in each page's head.
import type { Headline } from "./model";
import type { Munition, Qualifier } from "./schema";
import { fmt, formatDate, formatPct, formatRange } from "./format";
import { SITE } from "./site";

const LEAD: Record<Qualifier, string> = {
  range: "an estimated ",
  exact: "an estimated ",
  about: "an estimated ",
  "at-most": "no more than an estimated ",
  "at-least": "at least an estimated ",
};
const SHARE: Partial<Record<Qualifier, string>> = { about: "about ", "at-most": "up to ", "at-least": "at least " };
/** Symbols like "≤" read badly mid-sentence; the words around the figure already say it. */
const bare = (s: string) => s.replace(/^[≤≥~]/, "");

/** "How many Patriot missiles does the U.S. have left?" */
export const stockQuestion = (m: Pick<Munition, "name">) => `How many ${m.name} missiles does the U.S. have left?`;

/** The answer in one sentence, with the count, the share of the prewar stock and the date. */
export function stockAnswer(
  m: Pick<Munition, "name">,
  h: Pick<Headline, "remaining" | "qualifier" | "pctLeft" | "prewar" | "asOf">,
): string {
  const count = `${LEAD[h.qualifier]}${bare(formatRange(h.remaining, h.qualifier))}`;
  const share = `${SHARE[h.qualifier] ?? ""}${bare(formatPct(h.pctLeft, h.qualifier))}`;
  return `The U.S. has ${count} ${m.name} missiles left as of ${formatDate(h.asOf)}, ${share} of the roughly ${fmt(h.prewar)} it had before the 2026 Iran war.`;
}

export interface Crumb {
  name: string;
  /** Site-relative path. */
  path: string;
}

/** Turns a site-relative path into a full address. */
type Absolute = (path: string) => string;

export const person = {
  "@type": "Person",
  "@id": `${SITE.author.url}#person`,
  name: SITE.author.name,
  url: SITE.author.url,
};

/** Home > … > this page, so a result shows where the page sits instead of a bare address. */
export const breadcrumbLd = (crumbs: Crumb[], abs: Absolute) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [{ name: SITE.name, path: "/" }, ...crumbs].map((c, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name: c.name,
    item: abs(c.path),
  })),
});

/** The downloadable claims file, described the way Google Dataset Search reads it. */
export const datasetLd = (dates: { from: string; to: string; modified: string }, abs: Absolute) => ({
  "@context": "https://schema.org",
  "@type": "Dataset",
  name: "U.S. missile and interceptor stockpile estimates, 2026 Iran war",
  description:
    "Every public estimate this site has found of how many Patriot, THAAD, SM-3, SM-6, Tomahawk, JASSM and PrSM missiles the U.S. had before the 2026 Iran war, how many it used and how many are left. One row per figure, with its source, date, confidence and verbatim quote.",
  url: abs("/methodology/"),
  creator: person,
  isAccessibleForFree: true,
  temporalCoverage: `${dates.from}/${dates.to}`,
  dateModified: dates.modified,
  spatialCoverage: "United States",
  keywords: ["missile stockpile", "Patriot", "THAAD", "SM-3", "SM-6", "Tomahawk", "JASSM", "PrSM", "2026 Iran war"],
  distribution: [
    { "@type": "DataDownload", encodingFormat: "text/csv", contentUrl: abs("/data/claims.csv") },
    { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: abs("/data/claims.json") },
  ],
});

/** JSON for a <script> element: a "<" in the data can't close the tag. */
export const ldJson = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");

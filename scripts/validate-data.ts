// npm run validate                       schema + cross-reference checks (offline)
// npm run validate -- --quotes           also fetch every "auto" source and confirm each
//                                        quote appears on the page verbatim
//
// Options for --quotes:
//   --only <id,id,...>         check just these reports ("perspective" or "drones" for those pages)
//   --changed <path,path,...>  pull-request mode: sources tied to these changed files
//                              must be reachable; others may be unreachable
//   --base <git ref>           with --changed: the base branch, so only the figures a PR
//                              adds or changes on the perspective and losses pages are strict
//   --allow-unreachable        escape hatch for known-flaky hosts or offline runs:
//                              unreachable sources warn instead of failing
//
// Missing quotes always fail. With no options every source must be reachable,
// and a run where no source at all can be fetched fails unless --allow-unreachable.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DataError } from "../src/lib/dataset.ts";
import { AircraftPhotosFile, DronesFile, PerspectiveFile, PhotosFile } from "../src/lib/schema.ts";
import { existsSync } from "node:fs";
import { fetchText } from "./fetch-text.ts";
import { loadDataset, ROOT } from "./load-node.ts";
import { checkQuotes, quoteTargets, strictFromChanged, summarize, type QuoteTarget } from "./quotes.ts";

function listArg(name: string): string[] | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v.split(/[\s,]+/).filter(Boolean) : [];
}

/** A data file as it was at a git ref, parsed; undefined if it didn't exist there or doesn't parse. */
function atRef<T>(ref: string, file: string, schema: { safeParse(v: unknown): { success: boolean; data?: T } }) {
  try {
    const text = execFileSync("git", ["show", `${ref}:data/${file}`], { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  let ds;
  try {
    ds = loadDataset();
  } catch (e) {
    if (e instanceof DataError) {
      console.error(e.message);
      process.exit(1);
    }
    throw e;
  }
  const p = PerspectiveFile.safeParse(JSON.parse(readFileSync(path.join(ROOT, "data", "perspective.json"), "utf8")));
  if (!p.success) {
    console.error(`perspective.json: ${p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    process.exit(1);
  }
  const drones = DronesFile.safeParse(JSON.parse(readFileSync(path.join(ROOT, "data", "drones.json"), "utf8")));
  if (!drones.success) {
    console.error(`drones.json: ${drones.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    process.exit(1);
  }
  let photoCount = 0;
  for (const [file, Schema, dir] of [
    ["photos.json", PhotosFile, ["photos"]],
    ["aircraft-photos.json", AircraftPhotosFile, ["photos", "aircraft"]],
  ] as const) {
    const photos = Schema.safeParse(JSON.parse(readFileSync(path.join(ROOT, "data", file), "utf8")));
    if (!photos.success) {
      console.error(`${file}: ${photos.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      process.exit(1);
    }
    const missing = Object.keys(photos.data).filter(
      (id) => !existsSync(path.join(ROOT, "src", "assets", ...dir, `${id}.jpg`)),
    );
    if (missing.length) {
      console.error(`${file}: no image file for ${missing.join(", ")} in src/assets/${dir.join("/")}/`);
      process.exit(1);
    }
    photoCount += Object.keys(photos.data).length;
  }
  const claims = ds.reports.reduce((n, r) => n + r.claims.length, 0);
  console.log(
    `ok: ${ds.munitions.length} munitions, ${ds.reports.length} reports, ${claims} claims, ${photoCount} photos`,
  );

  if (!process.argv.includes("--quotes")) return;

  const only = listArg("only");
  const changed = listArg("changed");
  const allowUnreachable = process.argv.includes("--allow-unreachable");

  let targets = quoteTargets(ds, p.data, drones.data);
  if (only) targets = targets.filter((t) => only.includes(t.id));
  const base = listArg("base")?.[0];
  const strictChanged = changed
    ? strictFromChanged(
        changed,
        ds,
        base
          ? {
              perspective: atRef(base, "perspective.json", PerspectiveFile),
              drones: atRef(base, "drones.json", DronesFile),
            }
          : {},
      )
    : undefined;
  const strict = (t: QuoteTarget) => !allowUnreachable && (strictChanged ? strictChanged(t) : true);

  const r = await checkQuotes(targets, fetchText, { strict, allowNoneReachable: allowUnreachable });
  for (const id of new Set(r.manual)) console.log(`skip  ${id} (manual quote check)`);
  for (const u of r.unreachable) {
    console[u.strict ? "error" : "warn"](
      `${u.strict ? "FAIL" : "warn"}  ${u.id}: could not fetch ${u.url} (${u.error})`,
    );
  }
  for (const m of r.missing) console.error(`FAIL  ${m.id}: quote not found: "${m.quote.slice(0, 90)}…"`);
  console.log(summarize(r));
  if (!r.ok) process.exit(1);
}

main();

// Read a public Telegram channel through its web preview (t.me/s/<handle>).
// No account, bot or API key: these are the same pages anyone can open in a
// browser. Each page holds the newest ~20 posts; ?before=<id> pages back.
import { htmlToText } from "../../src/lib/text.ts";

export interface Post {
  handle: string;
  id: number;
  url: string;
  /** ISO timestamp from the post's <time datetime>. */
  posted: string;
  text: string;
  /** A video is attached to the post. */
  video: boolean;
  /** It answers another post; `text` is still only its own words. */
  reply: boolean;
}

const UA = "Mozilla/5.0 (compatible; missile-tracker/0.1; +https://github.com/DarthPotato/missile-tracker) live-feed";

/** Every post on a t.me/s/<handle> page, oldest first, with text "" for posts that have none. */
function scanChannelPage(html: string, handle: string): Post[] {
  const posts: Post[] = [];
  const chunks = html.split(/(?=<div class="tgme_widget_message_wrap)/);
  for (const chunk of chunks) {
    const post = chunk.match(/data-post="([^"/]+)\/(\d+)"/);
    if (!post || post[1].toLowerCase() !== handle.toLowerCase()) continue;
    const time = chunk.match(/<time[^>]*datetime="([^"]+)"/);
    if (!time) continue;
    // A reply shows a snippet of the post it answers first, in the same kind of box. That text
    // belongs to the other post, so skip it and read this post's own.
    const reply = /tgme_widget_message_reply|js-message_reply_text/.test(chunk);
    const own = chunk.replace(/<a class="tgme_widget_message_reply[\s\S]*?<\/a>/, "");
    const body = own.match(
      /<div class="tgme_widget_message_text(?![^"]*js-message_reply_text)[^"]*"[^>]*>([\s\S]*?)<\/div>/,
    );
    const text = body ? htmlToText(body[1]) : "";
    const id = Number(post[2]);
    const video = /tgme_widget_message_(video|roundvideo)/.test(chunk);
    posts.push({ handle, id, url: `https://t.me/${handle}/${id}`, posted: time[1], text, video, reply });
  }
  return posts.sort((a, b) => a.id - b.id);
}

/** Parse a t.me/s/<handle> page into posts, oldest first. Posts without text (photos only) are skipped. */
export function parseChannelPage(html: string, handle: string): Post[] {
  return scanChannelPage(html, handle).filter((p) => p.text);
}

export interface FetchOptions {
  /** Stop after this many pages (about 20 posts each). */
  maxPages?: number;
  /** Backfill: keep paging back until posts are older than this ISO date (up to 4,000 pages, about 80,000 posts). */
  since?: string;
  /** Stop paging at this time (ms since the epoch) and return what was read, so a long backfill still finishes. */
  deadline?: number;
  /** Called every 100 pages with the oldest post read so far, to show progress in the run log. */
  onProgress?: (pages: number, oldest: string) => void;
  /** Called when the page limit stops a normal run before it gets back to `afterId`: posts in between were missed. */
  onGap?: (oldestRead: number) => void;
}

/**
 * How far a normal run pages back to reach the last post it read. Ukraine's Air Force
 * posts a live alert for nearly every drone, so a busy night is hundreds of posts, and
 * GitHub can start the scheduled runs many hours apart.
 */
export const CATCH_UP_PAGES = 100;

/**
 * Posts newer than `afterId` (and on or after `since`, when given), oldest
 * first. A normal run pages back until it reaches `afterId` (up to CATCH_UP_PAGES);
 * a channel's first run, with no bookmark, reads 3 pages so it doesn't crawl the
 * whole channel; a backfill pages back to `since`.
 */
export async function fetchChannel(handle: string, afterId: number, opts: FetchOptions = {}): Promise<Post[]> {
  const { since, deadline, onProgress, onGap } = opts;
  const maxPages = opts.maxPages ?? (since ? 4000 : afterId > 0 ? CATCH_UP_PAGES : 3);
  const seen = new Map<number, Post>();
  let before: number | undefined;
  for (let page = 0; page < maxPages; page++) {
    const url = `https://t.me/s/${handle}${before ? `?before=${before}` : ""}`;
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "text/html" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    // Page by every post, not just the ones with text: a run of photo-only posts
    // must not stop the catch-up short of the bookmark.
    const posts = scanChannelPage(await res.text(), handle);
    if (!posts.length) break;
    for (const p of posts) if (p.text && p.id > afterId && (!since || p.posted >= since)) seen.set(p.id, p);
    const oldest = posts[0];
    if (oldest.id <= afterId || (since && oldest.posted < since)) break;
    if (page === maxPages - 1 && !since && afterId > 0) onGap?.(oldest.id);
    before = oldest.id;
    if ((page + 1) % 100 === 0) onProgress?.(page + 1, oldest.posted);
    if (deadline !== undefined && Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return [...seen.values()].sort((a, b) => a.id - b.id);
}

/** Cheap filter before spending a model call: does the post talk about shooting things down? */
const INTERCEPT_WORDS =
  /(intercept|shot down|shoot down|downed|neutrali[sz]ed|destroyed|air defen[cs]e|drones?|uav|shahed|ballistic|cruise missile|збито|збили|подавлено|знешкоджено|БпЛА|ракет)/i;

export function looksLikeIntercept(text: string): boolean {
  return INTERCEPT_WORDS.test(text);
}

/** A post that states a number shot down: what an official morning tally looks like. */
export function looksLikeTally(text: string): boolean {
  return /(збито|подавлено|shot down|intercepted|downed)/i.test(text) && /\d/.test(text);
}

/**
 * Whether a post is worth a model call. An official channel like Ukraine's Air
 * Force posts dozens of live threat alerts a day ("drones heading for Sumy")
 * and one morning tally; only posts that give a number shot down can become an
 * event, so official channels send just those. Other channels often write
 * counts as words ("three drones"), so they keep the looser filter.
 */
export function worthSending(text: string, official: boolean): boolean {
  return looksLikeIntercept(text) && (!official || looksLikeTally(text));
}

// Invented data only: no member names, comment bodies or media from BAND.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

const mockCall = vi.fn();
const mockDownload = vi.fn();
vi.mock("../src/chrome", async (orig) => {
  const actual = await orig<typeof import("../src/chrome")>();
  return { ...actual, context: async () => ({ request: { get: mockDownload } }) };
});
vi.mock("../src/band", async (orig) => {
  const actual = await orig<typeof import("../src/band")>();
  return { ...actual, call: (...args: any[]) => mockCall(...args) };
});

// Edits and deletes read the post live from BAND. Here "BAND" is the test cache.
vi.mock("../src/executors", async (orig) => {
  const actual = await orig<typeof import("../src/executors")>();
  const store = await import("../src/store");
  return { ...actual, livePost: async (bandNo: number, postNo: number) => ({ content: store.getItem(`post:${bandNo}:${postNo}`)?.body ?? "" }) };
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "band-mcp-"));
process.env.BAND_MCP_DIR = dir;
process.env.BAND_MCP_TZ = "America/Los_Angeles";
// Never reach a real Chrome (the default DevTools port is 9333).
process.env.BAND_MCP_CDP_PORT = "9";
process.env.BAND_MCP_CHROME = "/nonexistent/chrome";
fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ plugins: ["f3"] }));

const store = await import("../src/store");
const sync = await import("../src/sync");
const wk = await import("../src/plugins/f3/workouts");
const writes = await import("../src/writes");
const tools = await import("../src/tools");

const BAND = 111;

beforeAll(() => {
  store.upsertBands([{ bandNo: BAND, name: "Test Region" }, { bandNo: 222, name: "Pine Hollow Test" }]);
});

describe("extractors", () => {
  it("finds posts, comments with replies, events and bands anywhere in a response", () => {
    const feed = { result_code: 1, result_data: { items: [{ post_no: 5, band: { band_no: BAND }, content: "Backblast <band:refer user_no=\"1\">Comet</band:refer>", author: { name: "Quokka", member_key: "k1" }, created_at: 1763900000000, comment_count: 2, photos: [{ url: "https://coresos-phinf.pstatic.net/a.jpg" }] }] } };
    const posts = sync.extractPosts(feed, BAND);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ id: `post:${BAND}:5`, author: "Quokka", authorKey: "k1" });
    expect((posts[0]!.raw as any).photos).toEqual(["https://coresos-phinf.pstatic.net/a.jpg"]);

    const comments = sync.extractComments({ result_data: { items: [{ comment_id: 9, body: "Total Pax: 3", author: { name: "Quokka" }, created_at: 1763900000000, latest_comment: [{ comment_id: 9, schedule_comment_id: "r1", body: "nice", author: { name: "Marmot" }, created_at: 1763900100000 }] }] } }, { kind: "post_comment", bandNo: BAND, parentId: `post:${BAND}:5`, url: "u" });
    expect(comments.map((c) => c.parentId)).toEqual([`post:${BAND}:5`, `post_comment:${BAND}:5:9`]);

    const events = sync.extractEvents({ result_data: { items: [{ schedule_id: "4/111/1", name: "Ridgeline", start_at: 1763900000000, comment_count: 4 }, { schedule_id: "5/3/464/1", name: "Holiday", start_at: 1763900000000 }] } }, BAND);
    expect(events.map((e) => e.title)).toEqual(["Ridgeline"]);

    const parent = { id: `event:${BAND}:4/111/1`, bandNo: BAND, url: "u" };
    const top = sync.commentRows([{ comment_id: 7, body: "Total Pax: 3", author: { name: "Quokka" }, created_at: 1763900000000, comment_count: 1 }], parent, "event_comment");
    const replies = sync.commentRows([{ comment_id: 1, body: "nice", author: { name: "Marmot" }, created_at: 1763900100000 }], parent, "event_comment", top[0]!.id);
    expect(top[0]!.id).toBe(`event_comment:${BAND}:4/111/1:7`);
    expect(replies[0]).toMatchObject({ id: `event_comment:${BAND}:4/111/1:7:1`, parentId: top[0]!.id });
    expect(sync.extractMembers({ result_data: { members: [{ user_no: 42, name: "Quokka" }] } })).toEqual([{ key: "42", name: "Quokka", role: undefined }]);

    expect(sync.extractBands({ result_data: { bands: [{ band_no: 222, name: "Pine Hollow Test", member_count: 40 }] } })).toEqual([expect.objectContaining({ bandNo: 222, memberCount: 40 })]);
  });
});

describe("media downloads", () => {
  it.each(["post", "event"])("downloads live-fetched %s photos and cached string URLs over HTTPS", async (kind) => {
    const urls = Array.from({ length: 16 }, (_, i) => `http://sos.campmobile.net/photo-${i}.jpg`);
    const id = kind === "post" ? `post:${333}:846` : `event:${333}:4/846/1`;
    mockCall.mockImplementation(async () => ({ result_data: kind === "post"
      ? { post: { post_no: 846, content: "Photo collection", photos: urls } }
      : { schedule_id: "4/846/1", name: "Photo collection", start_at: 1763900000000, photos: urls } }));
    const bytes = Buffer.from([0xff, 0xd8, 0xff]);
    mockDownload.mockReset();
    mockDownload.mockImplementation(async () => ({
      ok: () => true, headers: () => ({ "content-type": "image/jpeg", "content-length": String(bytes.length) }),
      body: async () => bytes, dispose: async () => {},
    }));
    const item: any = await tools.callTool("get_item", { id }, { canWrite: false });
    expect(item.raw.photos).toEqual(urls);
    const result: any = await tools.callTool("get_media", { id }, { canWrite: false });
    expect(result.files).toHaveLength(16);
    for (const [i, file] of result.files.entries()) {
      expect(fs.readFileSync(file)).toEqual(bytes);
      expect(mockDownload).toHaveBeenNthCalledWith(i + 1, urls[i]!.replace("http:", "https:"), { maxRedirects: 0, timeout: 60_000 });
    }
  });

  it("preserves photo strings alongside attachment photo objects", () => {
    const post = sync.extractPosts({ post_no: 847, content: "Photo collection", photos: ["http://sos.campmobile.net/a.jpg"], attachment: { photo: { p1: { photo_url: "https://coresos-phinf.pstatic.net/b.jpg" } } } }, 333)[0]!;
    expect((post.raw as any).photos).toEqual(["http://sos.campmobile.net/a.jpg", "https://coresos-phinf.pstatic.net/b.jpg"]);
  });
});

describe("workouts", () => {
  it("extracts Q and co-Qs from common backblast lines", () => {
    expect(wk.extractQs("Q: Comet\nCo-Q: Marmot & Pinata\nPAX: a, b")).toEqual({ q: ["Comet"], coQs: ["Marmot", "Pinata"] });
    expect(wk.extractQs("QIC - <band:refer user_no=\"2\">Fizz</band:refer>")).toEqual({ q: ["Fizz"], coQs: [] });
    expect(wk.extractQs("Great beatdown led by Kazoo today")).toEqual({ q: ["Kazoo"], coQs: [] });
  });

  it("reads a workout date from the text and resolves the year", () => {
    expect(wk.dateFromText("Date: 11/18\nQ: X", "2026-11-19T15:00:00Z")).toBe("2026-11-18");
    expect(wk.dateFromText("Backblast Dec 30", "2027-01-02T15:00:00Z")).toBe("2026-12-30");
  });

  it("keeps unknown counts unknown and merges duplicate reports", () => {
    const base = { kind: "post_comment", bandNo: BAND, author: "Quokka", url: null };
    const a = wk.parseReport({ ...base, itemId: "a", createdAt: "2026-11-18T14:30:00Z", body: "Backblast Ridgeline\nDate: 11/18\nQ: Comet\nTotal Pax: 4\nPAX: Comet, Marmot, Pinata, Teapot" })!;
    const b = wk.parseReport({ ...base, itemId: "b", createdAt: "2026-11-18T20:00:00Z", body: "Backblast\nQ: Comet\nGreat work today" })!;
    expect(a).toMatchObject({ q: ["Comet"], statedCount: 4, count: 4, countSource: "stated", confidence: "high", dateSource: "text" });
    expect(b.count).toBeNull();
    expect(b.countSource).toBe("unknown");
    const merged = wk.mergeWorkouts([b, a]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.sources).toHaveLength(2);
    expect(wk.stats(merged)).toMatchObject({ workouts: 1, withCount: 1, totalPax: 4 });
  });

  it("reads the AO and planned Q from event titles", () => {
    expect(wk.parseEventTitle("Ridgeline: Q: Moose Call")).toEqual({ ao: "Ridgeline", q: "Moose Call" });
    expect(wk.parseEventTitle("Otter Pond Q: Comet 🍦")).toEqual({ ao: "Otter Pond", q: "Comet" });
    expect(wk.parseEventTitle("Kettle Corn | Q: Marmot - NEW LOCATION / TIME")).toEqual({ ao: "Kettle Corn", q: "Marmot" });
    expect(wk.parseEventTitle("Big Huddle")).toEqual({ ao: "Big Huddle", q: null });
    const w = wk.parseReport({ itemId: "e1", kind: "event_comment", bandNo: BAND, author: "A", url: null, createdAt: "2026-11-21T14:30:00Z", eventStart: "2026-11-21T14:00:00Z", context: "Lookout: Q: Zipline", body: "Backblast\nTotal Pax: 4" })!;
    expect(w).toMatchObject({ ao: "Lookout", q: ["Zipline"], count: 4 });
  });

  it("ignores RSVPs and chatter", () => {
    expect(wk.parseReport({ itemId: "x", kind: "post_comment", bandNo: BAND, author: "A", url: null, createdAt: "2026-11-18T14:30:00Z", body: "HC" })).toBeNull();
  });
});

describe("cache and search", () => {
  it("searches across bands with prefix matching and coverage", async () => {
    store.upsertItems([
      { id: `post:${BAND}:1`, kind: "post", bandNo: BAND, author: "Quokka", body: "Weekly announcements: big huddle Saturday", createdAt: "2026-11-20T16:00:00Z" },
      { id: "post:222:7", kind: "post", bandNo: 222, author: "Yodel", body: "Backblast from the quarry\nQ: Gravel\nTotal pax 6", createdAt: "2026-11-19T14:00:00Z" },
    ]);
    store.setCoverage(222, "posts", "2026-11-01", "2026-11-24", true);
    const res: any = await tools.callTool("search", { query: "backbl" }, { canWrite: false });
    expect(res.results.map((r: any) => r.band)).toEqual(["Pine Hollow Test"]);
    expect(res.covered.join(" ")).toContain("Pine Hollow Test: posts");
    const ws: any = await tools.callTool("list_workouts", { bands: ["pine hollow test"], from: "2026-11-19" }, { canWrite: false });
    expect(ws.workouts[0]).toMatchObject({ q: ["Gravel"], count: 6 });
  });

  it("falls back to plain words when FTS syntax doesn't parse, and checks band names and dates", async () => {
    expect(() => store.search({ query: 'recap AND', bands: [BAND] })).not.toThrow();
    expect(() => store.search({ query: '"unclosed', bands: [BAND] })).not.toThrow();
    const h = await import("../src/helpers");
    expect(() => h.resolveBand("constructor")).toThrow(/Unknown band/);
    expect(() => h.resolveBand(-5)).toThrow(/positive/);
    expect(() => h.resolveBand("  ")).toThrow(/Name a band/);
    expect(h.resolveBand("test region")).toBe(BAND);
    expect(() => h.day("2026-02-30")).toThrow(/YYYY-MM-DD/);
    expect(() => h.day("next week")).toThrow(/YYYY-MM-DD/);
  });

  it("marks items BAND stopped returning as deleted", () => {
    expect(store.markMissingDeleted(BAND, "post", null, [])).toBe(1);
    expect(store.search({ query: "big huddle" })).toHaveLength(0);
  });
});

describe("live queries and on-demand fetch", () => {
  it("runs live search for a specific band and across all bands", async () => {
    mockCall.mockReset();
    mockCall.mockImplementation(async (endpoint: string, params: Record<string, any>) => {
      if (endpoint === "v2.0.0/search_posts") {
        expect(params.band_no).toBe(BAND);
        expect(params.query).toBe("lantern");
        expect(params.from).toBe(String(Date.parse("2025-12-01T08:00:00.000Z")));
        return {
          result_code: 1,
          result_data: {
            post_total: 1,
            comment_total: 1,
            paging: { next_params: null },
            items: [{
              post_no: 42,
              band: { band_no: BAND, name: "Test Region" },
              author: { name: "Quokka" },
              content: "Bring a <em>lantern</em> to the trail walk",
              created_at: Date.parse("2025-12-12T18:00:00Z"),
              photo_count: 3,
              video_count: 1,
              comment_count: 2,
              searched_comments: [{ comment_id: 9, body: "Extra <em>lantern</em> here", author: { name: "Marmot" }, created_at: Date.parse("2025-12-12T19:00:00Z") }],
            }],
          },
        };
      }
      if (endpoint === "v2.0.1/search_my_bands_for_posts") {
        return {
          result_code: 1,
          result_data: {
            total: 1,
            paging: { next_params: null },
            items: [{
              post_no: 77,
              band: { band_no: 222, name: "Pine Hollow Test" },
              author: { name: "Yodel" },
              content: "Lantern stroll photos",
              created_at: Date.parse("2025-12-15T18:00:00Z"),
              photo_count: 5,
            }],
          },
        };
      }
      if (endpoint === "v2.2.1/search_my_bands_for_comments") {
        return {
          result_code: 1,
          result_data: {
            total: 1,
            paging: { next_params: null },
            items: [{
              comment_id: 3,
              content_type: "post_comment",
              post_no: 77,
              band: { band_no: 222, name: "Pine Hollow Test" },
              author: { name: "Comet" },
              content: "Great lantern walk!",
              created_at: Date.parse("2025-12-15T19:00:00Z"),
            }],
          },
        };
      }
      throw new Error(`Unexpected call: ${endpoint}`);
    });

    const single: any = await tools.callTool("search", { query: "lantern", bands: [BAND], from: "2025-12-01", to: "2025-12-31", live: true }, { canWrite: false });
    expect(single.live).toBe(true);
    expect(single.results).toHaveLength(1);
    expect(single.results[0]).toMatchObject({ id: `post:${BAND}:42`, photos: 3, videos: 1, text: "Bring a lantern to the trail walk" });
    expect(single.results[0].matchedComments).toHaveLength(1);
    expect(single.results[0].matchedComments[0].text).toBe("Extra lantern here");

    const all: any = await tools.callTool("search", { query: "lantern", live: true }, { canWrite: false });
    expect(all.live).toBe(true);
    expect(all.results.map((r: any) => r.id)).toEqual(["post_comment:222:77:3", "post:222:77"]);
    expect(all.results[0].parentId).toBe("post:222:77");

    await expect(tools.callTool("search", { live: true }, { canWrite: false })).rejects.toThrow(/requires a query/);
  });

  it("lists events live without crawling comments, then fetches comments on demand in get_item", async () => {
    mockCall.mockReset();
    const calls: string[] = [];
    mockCall.mockImplementation(async (endpoint: string, params: Record<string, any>) => {
      calls.push(endpoint);
      if (endpoint === "v1.6.0/get_schedules") {
        return {
          result_code: 1,
          result_data: {
            paging: { next_params: null },
            items: [
              { schedule_id: `4/${BAND}/100/20251214`, name: "Winter Lantern Walk", description: "Family walk", start_at: Date.parse("2025-12-14T18:00:00Z"), end_at: Date.parse("2025-12-14T20:00:00Z"), location: { name: "Cedar Park" }, comment_count: 2 },
              { schedule_id: `4/${BAND}/101/20251220`, name: "Saturday Bootcamp", description: "Regular beatdown", start_at: Date.parse("2025-12-20T15:00:00Z"), comment_count: 5 },
            ],
          },
        };
      }
      if (endpoint === "v1.6.0/get_schedule") {
        expect(params.schedule_id).toBe(`4/${BAND}/100/20251214`);
        return {
          result_code: 1,
          result_data: {
            schedule_id: `4/${BAND}/100/20251214`,
            name: "Winter Lantern Walk",
            description: "Family walk",
            start_at: Date.parse("2025-12-14T18:00:00Z"),
            comment_count: 1,
            photos: [{ url: "https://coresos-phinf.pstatic.net/event.jpg" }],
          },
        };
      }
      if (endpoint === "v2.0.0/get_post") {
        return {
          result_code: 1,
          result_data: {
            post: {
              post_no: 500,
              band_no: BAND,
              author: { name: "Quokka" },
              content: "Full post body",
              created_at: Date.parse("2025-12-14T21:00:00Z"),
              comment_count: 0,
              attachment: { photo: { p1: { photo_url: "https://coresos-phinf.pstatic.net/p500.jpg" } } },
            },
          },
        };
      }
      if (endpoint === "v2.3.0/get_comments") {
        return {
          result_code: 1,
          result_data: {
            total: 1,
            paging: { previous_params: null },
            items: [{ comment_id: 11, body: "Photos from the walk!", author: { name: "Marmot" }, created_at: Date.parse("2025-12-14T21:30:00Z"), photos: [{ url: "https://coresos-phinf.pstatic.net/c11.jpg" }] }],
          },
        };
      }
      throw new Error(`Unexpected call: ${endpoint}`);
    });

    const listed: any = await tools.callTool("list_events", { band: BAND, from: "2025-12-01", to: "2025-12-31", query: "lantern" }, { canWrite: false });
    expect(listed.live).toBe(true);
    expect(listed.events).toHaveLength(1);
    expect(listed.events[0]).toMatchObject({ id: `event:${BAND}:4/${BAND}/100/20251214`, title: "Winter Lantern Walk", location: "Cedar Park", commentCount: 2 });
    // list_events did NOT crawl event comments
    expect(calls).toEqual(["v1.6.0/get_schedules"]);

    // Cached list_events works offline with live: false
    const cached: any = await tools.callTool("list_events", { band: BAND, from: "2025-12-01", to: "2025-12-31", live: false }, { canWrite: false });
    expect(cached.live).toBe(false);
    expect(cached.events).toHaveLength(2);
    expect(calls).toEqual(["v1.6.0/get_schedules"]);

    // get_item auto-fetches missing comments for the event
    const ev: any = await tools.callTool("get_item", { id: `event:${BAND}:4/${BAND}/100/20251214` }, { canWrite: false });
    expect(ev.comments).toHaveLength(1);
    expect(ev.comments[0].text).toBe("Photos from the walk!");
    expect(ev.raw.photos).toEqual(["https://coresos-phinf.pstatic.net/event.jpg"]);

    // get_item auto-fetches an uncached post
    const post: any = await tools.callTool("get_item", { id: `post:${BAND}:500` }, { canWrite: false });
    expect(post.text).toBe("Full post body");
    expect(post.raw.photos).toEqual(["https://coresos-phinf.pstatic.net/p500.jpg"]);

    // live: false refuses uncached items
    await expect(tools.callTool("get_item", { id: `post:${BAND}:999`, live: false }, { canWrite: false })).rejects.toThrow(/Not cached/);
  });
});

describe("writes", () => {
  const ctx = { canWrite: true };

  it("never sends without the user's approval", async () => {
    const prep: any = await tools.callTool("prepare_post", { band: BAND, text: "Hello" }, ctx);
    expect(prep.preview).toContain("BAND's usual new-post notification");
    const res: any = await tools.callTool("confirm_write", { write_id: prep.write_id }, ctx);
    expect(res.status).toBe("waiting_for_approval");
    expect(writes.get(prep.write_id)!.status).toBe("pending");
  });

  it("records a yes given in chat, and the client's answer wins when it can ask", async () => {
    const prep: any = await tools.callTool("prepare_post", { band: BAND, text: "Chat yes" }, ctx);
    await tools.callTool("confirm_write", { write_id: prep.write_id, user_approved: true }, ctx);
    expect(writes.get(prep.write_id)!.approved_via).toBe("chat");
    const prep2: any = await tools.callTool("prepare_post", { band: BAND, text: "Client no" }, ctx);
    const res: any = await tools.callTool("confirm_write", { write_id: prep2.write_id, user_approved: true }, { ...ctx, elicit: async () => "decline" });
    expect(res.status).toBe("rejected");
    // A client that cancels its approval box without showing it doesn't block a yes in chat.
    const prep3: any = await tools.callTool("prepare_post", { band: BAND, text: "Box unseen" }, ctx);
    await tools.callTool("confirm_write", { write_id: prep3.write_id, user_approved: true }, { ...ctx, elicit: async () => "cancel" });
    expect(writes.get(prep3.write_id)!.approved_via).toBe("chat");
  });

  it("approves a batch with one prompt and runs each write", async () => {
    let prompts = 0;
    const ids = [];
    for (const t of ["One", "Two", "Three"]) ids.push(((await tools.callTool("prepare_post", { band: BAND, text: t }, ctx)) as any).write_id);
    const waiting: any = await tools.callTool("confirm_write", { write_ids: ids }, ctx);
    expect(waiting.previews).toHaveLength(3);
    const res: any = await tools.callTool("confirm_write", { write_ids: ids }, { ...ctx, elicit: async (m: string) => { prompts++; expect(m).toContain("3 BAND writes"); return "accept"; } });
    expect(prompts).toBe(1);
    expect(res.results.map((r: any) => r.write_id)).toEqual(ids);
    expect(ids.every((id) => writes.get(id)!.approved_via === "elicitation")).toBe(true);
  });

  it("asks through elicitation and treats decline as rejected", async () => {
    const prep: any = await tools.callTool("prepare_post", { band: BAND, text: "Hi" }, ctx);
    const res: any = await tools.callTool("confirm_write", { write_id: prep.write_id }, { ...ctx, elicit: async () => "decline" });
    expect(res.status).toBe("rejected");
  });

  it("runs an approved write once and fails safely without a verified executor", async () => {
    const prep: any = await tools.callTool("prepare_post", { band: BAND, text: "Hi again" }, ctx);
    const res: any = await tools.callTool("confirm_write", { write_id: prep.write_id }, { ...ctx, elicit: async () => "accept" });
    expect(res.status).toBe("failed");
    expect(res.result.error).toContain("isn't enabled yet");
    await expect(writes.execute(prep.write_id)).rejects.toThrow(/failed/);
  });

  it("executes a registered write exactly once", async () => {
    let calls = 0;
    writes.registerExecutor("comment", async () => { calls++; return { ok: true }; });
    store.upsertItems([{ id: `post:${BAND}:2`, kind: "post", bandNo: BAND, body: "post", createdAt: "2026-11-21T00:00:00Z" }]);
    const prep: any = await tools.callTool("prepare_comment", { id: `post:${BAND}:2`, text: "Nice" }, ctx);
    writes.decide(prep.write_id, true, "chat");
    const [r1, r2] = await Promise.allSettled([tools.callTool("confirm_write", { write_id: prep.write_id }, ctx), tools.callTool("confirm_write", { write_id: prep.write_id }, ctx)]);
    expect(calls).toBe(1);
    expect([r1, r2].some((r) => r.status === "fulfilled" && (r.value as any).status === "done")).toBe(true);
  });

  it("refuses an edit when the post changed after the preview", async () => {
    writes.registerExecutor("edit_post", async () => ({ ok: true }));
    store.upsertItems([{ id: `post:${BAND}:3`, kind: "post", bandNo: BAND, body: "v1", createdAt: "2026-11-21T00:00:00Z" }]);
    const prep: any = await tools.callTool("prepare_edit_post", { id: `post:${BAND}:3`, text: "v2" }, ctx);
    store.upsertItems([{ id: `post:${BAND}:3`, kind: "post", bandNo: BAND, body: "someone else edited", createdAt: "2026-11-21T00:00:00Z" }]);
    writes.decide(prep.write_id, true, "chat");
    const res: any = await tools.callTool("confirm_write", { write_id: prep.write_id }, ctx);
    expect(res.status).toBe("failed");
    expect(res.result.error).toContain("target changed");
  });

  it("keeps destructive actions off by default and hides writes from read-only connections", async () => {
    await expect(tools.callTool("prepare_delete", { id: `post:${BAND}:2` }, ctx)).rejects.toThrow(/Destructive actions are off/);
    await expect(tools.callTool("prepare_post", { band: BAND, text: "x" }, { ...ctx, canWrite: false })).rejects.toThrow(/read-only/);
  });

  it("builds BAND mention markup and parses targets", async () => {
    const ex = await import("../src/executors");
    expect(ex.withMentions("Thanks @Quokka & crew", [{ name: "Quokka", key: "42" }])).toBe('Thanks <band:refer user_no="42">Quokka</band:refer> &amp; crew');
    expect(ex.withMentions("Hi", [{ name: "Marmot", key: "7" }])).toBe('Hi <band:refer user_no="7">Marmot</band:refer>');
    // A name that starts another name doesn't match inside it.
    expect(ex.withMentions("Thanks @Alex and @Al", [{ name: "Al", key: "1" }, { name: "Alex", key: "2" }]))
      .toBe('Thanks <band:refer user_no="2">Alex</band:refer> and <band:refer user_no="1">Al</band:refer>');
    await expect(tools.callTool("search", { query: 123 }, { canWrite: true })).rejects.toThrow(/query must be string/);
    await expect(tools.callTool("prepare_notice", { id: `post:${BAND}:5`, action: "pin" }, { canWrite: true })).rejects.toThrow(/one of add, remove/);
    await expect(tools.callTool("get_item", {}, { canWrite: true })).rejects.toThrow(/id is required/);
    await expect(tools.callTool("search", { from: "next week" }, { canWrite: true })).rejects.toThrow(/doesn't look right/);
    const media = await import("../src/media");
    for (const p of ["\\\\host\\share\\a.jpg", "\\/host\\share\\a.jpg", "/\\host/share/a.jpg"]) await expect(media.attachments([p])).rejects.toThrow(/network path/);
    expect(ex.parseTarget(`event_comment:${BAND}:4/111/9/20261121:5:2`)).toEqual({ kind: "event_comment", bandNo: BAND, scheduleId: "4/111/9/20261121", commentId: 5 });
    expect(ex.parseTarget(`post:${BAND}:12`)).toEqual({ kind: "post", bandNo: BAND, postNo: 12 });
  });

  it("binds attachments to their bytes and builds BAND's media fields", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bmcp-media-"));
    const jpg = path.join(dir, "a.jpg"), mp4 = path.join(dir, "b.mp4");
    fs.writeFileSync(jpg, "jpg"); fs.writeFileSync(mp4, "mp4");
    await expect(tools.callTool("prepare_post", { band: BAND, text: "x", photos: [path.join(dir, "nope.jpg")] }, ctx)).rejects.toThrow(/No such file/);
    await expect(tools.callTool("prepare_post", { band: BAND, text: "x", photos: [mp4] }, ctx)).rejects.toThrow(/doesn't look like a photo/);
    const r = (await tools.callTool("prepare_post", { band: BAND, text: "Recap", photos: [jpg], videos: [mp4] }, ctx)) as any;
    expect(r.preview).toMatch(/Photos: .*a\.jpg \(1 KB\)/);
    expect(r.preview).toMatch(/Videos: .*b\.mp4 \(1 KB\)/);
    await expect(tools.callTool("prepare_comment", { id: `post:${BAND}:2`, text: "x", photos: [jpg], videos: [mp4] }, ctx)).rejects.toThrow(/several photos or one video/);
    await expect(tools.callTool("prepare_edit_post", { id: `post:${BAND}:2`, text: "x", photos: [jpg] }, ctx)).rejects.toThrow(/Edits can't add/);

    const media = await import("../src/media");
    const [a] = await media.attachments([jpg]);
    fs.writeFileSync(jpg, "changed");
    await expect(media.upload("https://www.band.us/band/1", [a!])).rejects.toThrow(/changed since it was approved/);

    const up = [
      { kind: "photo" as const, id: "/p.jpg", url: "http://x/p.jpg", width: 4, height: 3, title: "p.jpg" },
      { kind: "video" as const, id: "/v.mp4", url: "http://x/v.jpg", width: 16, height: 9, title: "v.mp4" },
    ];
    const f = media.postFields("Hi", up);
    expect(f.content).toBe('Hi\n<band:attachment type="photo" id="c1" /><band:attachment type="video" id="c2" />');
    expect(JSON.parse(f.photo!)).toEqual({ c1: { url: "http://x/p.jpg", width: 4, height: 3 } });
    expect(JSON.parse(f.video!).c2).toMatchObject({ id: "/v.mp4", title: "v.mp4", is_gif: false });
    expect(media.postFields("Hi", [])).toEqual({ content: "Hi" });
    expect(JSON.parse(media.commentFields([up[0]!]).photos)).toEqual([{ url: "http://x/p.jpg", width: 4, height: 3 }]);
    expect(media.commentFields([up[1]!]).photos).toBe("");
  });

  it("refuses chat messages until they're mapped", async () => {
    await expect(tools.callTool("prepare_message", { band: BAND, to: "Quokka", text: "x" }, ctx)).rejects.toThrow(/chat messages/);
  });

  it("turns plugin tools on and off from settings.json", async () => {
    const settingsPath = path.join(dir, "settings.json");
    const names = () => tools.allTools().map((t) => t.name);
    expect(names()).toContain("who_qd");
    fs.writeFileSync(settingsPath, JSON.stringify({ plugins: [] }));
    expect(names()).not.toContain("who_qd");
    await expect(tools.callTool("who_qd", { from: "2026-11-01", to: "2026-11-30" }, ctx)).rejects.toThrow(/Unknown tool/);
    fs.writeFileSync(settingsPath, JSON.stringify({ plugins: ["nope"] }));
    expect(() => names()).toThrow(/Unknown plugin "nope"/);
    const config = await import("../src/config");
    expect(config.loadSettings().syncIntervalMinutes).toBe(0);
    for (const [v, want] of [[2, 5], [45, 45], [-1, 0], ["30", 0]] as const) {
      fs.writeFileSync(settingsPath, JSON.stringify({ plugins: ["f3"], syncIntervalMinutes: v }));
      expect(config.loadSettings().syncIntervalMinutes).toBe(want);
    }
    fs.writeFileSync(settingsPath, JSON.stringify({ plugins: ["f3"] }));
  });

  it("finds local midnight in the configured time zone, across DST", async () => {
    const h = await import("../src/helpers");
    expect(h.day("2026-11-18")).toBe("2026-11-18T08:00:00.000Z");
    expect(h.day("2026-07-01")).toBe("2026-07-01T07:00:00.000Z");
    expect(h.day("2026-03-08")).toBe("2026-03-08T08:00:00.000Z");
    expect(h.dayEnd("2026-03-08")).toBe("2026-03-09T07:00:00.000Z"); // next local midnight, not into the next day
    expect(h.localDate("2026-11-18T07:59:00Z")).toBe("2026-11-17");
  });

});

describe("secrets", () => {
  it("replaces a secrets file without real tokens, so no request gets in without one", async () => {
    const config = await import("../src/config");
    fs.writeFileSync(path.join(dir, "secrets.json"), "{}");
    const s = config.loadSecrets();
    expect(s.readToken).toMatch(/^[\w-]{32,}$/);
    expect(s.writeToken).toMatch(/^[\w-]{32,}$/);
    expect(s.readToken).not.toBe(s.writeToken);
  });
});

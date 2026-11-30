import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ call: vi.fn(), executors: new Map<string, Function>(), notices: vi.fn() }));
vi.mock("../src/band", () => ({ call: mocks.call, BandError: class extends Error { constructor(_kind: string, message: string) { super(message); } }, bandUrl: { band: () => "https://www.band.us/band/123", post: () => "https://www.band.us/band/123/post/4" } }));
vi.mock("../src/writes", () => ({ registerExecutor: (name: string, fn: Function) => mocks.executors.set(name, fn) }));
vi.mock("../src/sync", () => ({ extractPosts: () => [], liveNotices: mocks.notices }));
vi.mock("../src/store", () => ({ upsertItems: vi.fn() }));
vi.mock("../src/media", () => ({ upload: async () => [], postFields: (content: string) => ({ content, photo: "{}" }) }));
import { firstUrl, snippetFields } from "../src/snippet";
import { postVersion, registerExecutors } from "../src/executors";
const url = "https://youtu.be/example123";
const metadata = { url, title: "Example video", image: "https://example.com/thumb.jpg", image_width: 1280, image_height: 720, type: "video.other" };
let post: Record<string, any>;
beforeEach(() => {
  vi.restoreAllMocks();
  mocks.call.mockReset();
  mocks.notices.mockResolvedValue([]);
  post = { content: "old", attachment: { photo: {}, video: {}, snippet: {} } };
  mocks.call.mockImplementation(async (endpoint: string) => endpoint === "v2/snippet/get" ? { result_code: 1, result_data: metadata } : endpoint === "v2.0.0/get_post" ? { result_data: { post } } : { result_code: 1 });
  registerExecutors();
});
describe("URL extraction", () => {
  it.each([
    ["No link or ftp://example.com", undefined],
    [`Watch (${url}). Then https://example.com`, url],
    ["<https://example.com?a=1&b=2>", "https://example.com?a=1&b=2"],
    ["https://example.com/a_(b)", "https://example.com/a_(b)"],
    ["HTTPS://example.com/path!", "HTTPS://example.com/path"],
    ["https:// https://example.com", "https://example.com"],
  ])("extracts from %s", (text, expected) => expect(firstUrl(text!)).toBe(expected));
});
describe("post snippet payloads", () => {
  it.each(["post", "edit_post"])("attaches metadata and a matching content tag for %s", async (action) => {
    await mocks.executors.get(action)!({ target_version: postVersion("old") }, { bandNo: 123, target: "post:123:4", text: `Watch ${url}` });
    expect(mocks.call).toHaveBeenCalledWith("v2/snippet/get", { url });
    const endpoint = action === "post" ? "v2.0.2/create_post" : "v2.0.2/update_post";
    const payload = mocks.call.mock.calls.find(([name]) => name === endpoint)![1];
    expect(payload.content).toBe(`Watch ${url}\n<band:attachment type="snippet" id="s1" />`);
    expect(JSON.parse(payload.snippet)).toEqual({ s1: metadata });
  });
  it.each(["post", "edit_post"])("still writes text after lookup failure for %s", async (action) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.call.mockImplementation(async (endpoint: string) => {
      if (endpoint === "v2/snippet/get") throw new Error("network");
      return endpoint === "v2.0.0/get_post" ? { result_data: { post } } : { result_code: 1 };
    });
    await mocks.executors.get(action)!({}, { bandNo: 123, target: "post:123:4", text: url });
    const payload = mocks.call.mock.calls.find(([name]) => /create_post|update_post/.test(name))![1];
    expect(payload.content).toBe(url);
    expect(payload.snippet).toBeUndefined();
    expect(console.warn).toHaveBeenCalled();
  });
  it("allows editing a post with an existing snippet and emits only one card", async () => {
    post.attachment.snippet = { "0": metadata };
    await mocks.executors.get("edit_post")!({}, { bandNo: 123, target: "post:123:4", text: url });
    const payload = mocks.call.mock.calls.find(([name]) => name === "v2.0.2/update_post")![1];
    expect(Object.keys(JSON.parse(payload.snippet))).toEqual(["s1"]);
  });
  it("preserves a matching card on failure and clears it when its URL is removed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.call.mockRejectedValue(new Error("offline"));
    expect(JSON.parse((await snippetFields(url, url, { "0": metadata })).snippet!)).toEqual({ s1: metadata });
    expect(await snippetFields("no link", "no link", { "0": metadata })).toEqual({ content: "no link", snippet: null });
  });
  it("fails open on malformed metadata and skips lookup without a URL", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.call.mockResolvedValue({ result_data: {} });
    expect(await snippetFields(url, url)).toEqual({ content: url });
    mocks.call.mockClear();
    expect(await snippetFields("plain", "plain")).toEqual({ content: "plain" });
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("still rejects other attachments and stale edits before lookup or writing", async () => {
    post.attachment.photo = { "0": { url: "https://example.com/photo.jpg" } };
    await expect(mocks.executors.get("edit_post")!({}, { bandNo: 123, target: "post:123:4", text: url })).rejects.toThrow(/attachments/);
    post.attachment.photo = {};
    await expect(mocks.executors.get("edit_post")!({ target_version: "stale" }, { bandNo: 123, target: "post:123:4", text: url })).rejects.toThrow(/changed/);
    expect(mocks.call.mock.calls.every(([name]) => name === "v2.0.0/get_post")).toBe(true);
  });
});

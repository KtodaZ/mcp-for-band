import { call } from "./band";

/** First HTTP(S) URL in plain text, without surrounding prose punctuation. */
export function firstUrl(text: string): string | undefined {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let url = match[0].replace(/[.,!?;:]+$/, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
      while (url.endsWith(close!) && url.split(close!).length > url.split(open!).length) url = url.slice(0, -1);
    }
    try { if (new URL(url).hostname) return url; } catch { /* try the next URL */ }
  }
}

/** BAND stores snippet metadata separately from its content attachment tag. */
export async function snippetFields(text: string, content: string, existing?: Record<string, any>) {
  const url = firstUrl(text);
  let metadata: Record<string, unknown> | undefined;
  if (url) {
    try {
      const json = await call("v2/snippet/get", { url });
      const data = json.result_data;
      if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.url !== "string") throw new Error("Missing snippet metadata");
      metadata = data;
    } catch {
      // Do not log the URL, post text or third-party metadata.
      console.warn("BAND link preview lookup failed; continuing with the approved text");
      metadata = Object.values(existing ?? {}).find((s) => s?.url === url);
    }
  }
  return metadata
    ? { content: `${content}\n<band:attachment type="snippet" id="s1" />`, snippet: JSON.stringify({ s1: metadata }) }
    : { content, ...(existing && Object.keys(existing).length ? { snippet: null } : {}) };
}

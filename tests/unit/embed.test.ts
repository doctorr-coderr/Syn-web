import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// EM-01: public/embed.js run against a tiny fake browser.
const source = readFileSync("public/embed.js", "utf8");

function run(attrs: { src?: string; campaign?: string | null }) {
  const inserted: { src: string; title: string; style: { cssText: string; height: string }; contentWindow: object }[] = [];
  const listeners: ((e: unknown) => void)[] = [];
  const frame = { src: "", title: "", style: { cssText: "", height: "520px" }, contentWindow: {}, setAttribute() {} };
  const script = {
    src: attrs.src ?? "https://syn.example.org/embed.js",
    getAttribute: (k: string) => (k === "data-campaign" ? (attrs.campaign === undefined ? "clean-water" : attrs.campaign) : null),
    parentNode: { insertBefore: (el: (typeof inserted)[number]) => inserted.push(el) },
    nextSibling: null,
  };
  const document = { currentScript: script, createElement: () => frame };
  const window = { addEventListener: (_: string, fn: (e: unknown) => void) => listeners.push(fn) };
  new Function("document", "window", "URL", source)(document, window, URL);
  return { frame, inserted, send: (e: unknown) => listeners.forEach((l) => l(e)) };
}
const msg = (frame: { contentWindow: object }, over: Record<string, unknown> = {}) => ({
  origin: "https://syn.example.org", source: frame.contentWindow, data: { type: "syn:resize", slug: "clean-water", height: 700 }, ...over,
});

describe("EM-01 embed.js", () => {
  it("puts an iframe for the campaign on the page, pointing at Syn's own origin", () => {
    const { frame, inserted } = run({});
    expect(inserted).toHaveLength(1);
    expect(frame.src).toBe("https://syn.example.org/embed/clean-water");
  });
  it("does nothing without a valid campaign slug", () => {
    for (const campaign of [null, "", "Bad Slug", "../admin", "a/b", "x\"><script>"]) expect(run({ campaign }).inserted).toHaveLength(0);
  });
  it("resizes on a real message from Syn's frame", () => {
    const r = run({});
    r.send(msg(r.frame));
    expect(r.frame.style.height).toBe("700px");
  });
  it("ignores messages from another origin, another window, another campaign or with a wrong shape", () => {
    const r = run({});
    r.send(msg(r.frame, { origin: "https://evil.example" }));
    r.send(msg(r.frame, { source: {} }));
    r.send(msg(r.frame, { data: { type: "syn:resize", slug: "other", height: 900 } }));
    r.send(msg(r.frame, { data: { type: "other", slug: "clean-water", height: 900 } }));
    r.send(msg(r.frame, { data: null }));
    r.send(msg(r.frame, { data: { type: "syn:resize", slug: "clean-water", height: "tall" } }));
    expect(r.frame.style.height).toBe("520px");
  });
  it("keeps the height between 200 and 3000 pixels", () => {
    const r = run({});
    r.send(msg(r.frame, { data: { type: "syn:resize", slug: "clean-water", height: 1e9 } }));
    expect(r.frame.style.height).toBe("3000px");
    r.send(msg(r.frame, { data: { type: "syn:resize", slug: "clean-water", height: 5 } }));
    expect(r.frame.style.height).toBe("200px");
  });
});

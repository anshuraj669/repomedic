import { describe, expect, it } from "vitest";
import { detectStart } from "@/lib/workspace";

const PREVIEW = "npx vite preview --host 127.0.0.1 --port $PORT --strictPort";

describe("detectStart (serving the app for the accessibility audit)", () => {
  it("serves Vite apps with vite preview on the auditor's port", () => {
    expect(detectStart({ scripts: { build: "vite build", preview: "vite preview" }, devDependencies: { vite: "^5" } })).toBe(PREVIEW);
  });

  it("does not use a Vite dev server start script", () => {
    expect(detectStart({ scripts: { start: "vite --open" }, devDependencies: { vite: "^5" } })).toBe(PREVIEW);
  });

  it("keeps a real start script (e.g. next start reads $PORT)", () => {
    expect(detectStart({ scripts: { start: "next start" }, dependencies: { next: "15" } })).toBe("npm start");
    expect(detectStart({ scripts: { start: "node server.js" }, devDependencies: { vite: "^5" } })).toBe("npm start");
  });

  it("returns null when there is nothing to serve", () => {
    expect(detectStart({ scripts: { build: "tsc" } })).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import { pdfLayer } from "./pdf-layer.js";

const getTextContent = vi.hoisted(() => vi.fn());

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: () => ({
    promise: Promise.resolve({
      getPage: () => ({
        getViewport: () => ({ width: 300, height: 400, scale: 1 }),
        getTextContent,
      }),
    }),
    destroy: async () => {},
  }),
  Util: { transform: (_viewport: unknown, transform: number[]) => transform },
}));

async function layer(text: string, runs: string[]) {
  getTextContent.mockResolvedValueOnce({
    items: runs.map((str, index) => ({
      str,
      width: 20,
      transform: [10, 0, 0, 10, 30 * index, 10],
      fontName: "font",
    })),
    styles: {},
  });
  const prefix = "First\n\n";
  const content = {
    text: prefix + text + "\n\nLast",
    starts: [0, prefix.length, prefix.length + text.length + 2],
    pages: [],
  };
  const spans = await pdfLayer(new Uint8Array(), 2, content);
  return spans.map(({ start, end, left }) => [start, end, content.text.slice(start, end), left]);
}

describe("PDF page selection", () => {
  it("does not map a synthetic space at a line break to the next line's space", async () => {
    expect(await layer("Hello\nWorld again.", ["Hello", " ", "World", " again."])).toEqual([
      [7, 12, "Hello", 0],
      [13, 18, "World", 0.2],
      [18, 25, " again.", 0.3],
    ]);
  });

  it("keeps repeated words at their own positions across whitespace differences", async () => {
    expect(await layer("Go\n\nGo Go", ["Go", "Go", " ", "Go"])).toEqual([
      [7, 9, "Go", 0],
      [11, 13, "Go", 0.1],
      [13, 14, " ", 0.2],
      [14, 16, "Go", 0.3],
    ]);
  });

  it.each([
    ["office ﬁle file", ["office", "file"], [[0, 6, "office", 0]]],
    ["Go extra Go", ["Go", "Go"], [[0, 2, "Go", 0]]],
    [
      "Go Go",
      ["Go", "missing", "Go"],
      [
        [0, 2, "Go", 0],
        [3, 5, "Go", 0.2],
      ],
    ],
    [
      "Go Go Go",
      ["Go", "Go"],
      [
        [0, 2, "Go", 0],
        [3, 5, "Go", 0.1],
      ],
    ],
    ["Go", ["Go", "Go"], [[0, 2, "Go", 0]]],
  ] as const)(
    "drops only the runs it cannot place, never guesses, for %s",
    async (text, runs, expected) => {
      const spans = (await layer(text, [...runs])).map(([start, end, slice, left]) => [
        (start as number) - 7,
        (end as number) - 7,
        slice,
        left,
      ]);
      expect(spans).toEqual(expected);
    },
  );

  it("matches a line-end hyphen that PDFium reports as U+FFFE and keeps the rest of the page", async () => {
    const text = "Der Miet\ufffe\r\nvertrag endet.";
    const spans = await layer(text, ["Der Miet-", "vertrag endet."]);
    expect(spans).toEqual([
      [7, 16, "Der Miet\ufffe", 0],
      [18, 32, "vertrag endet.", 0.1],
    ]);
  });
  it("drops an ambiguous resync run after skipped text instead of guessing", async () => {
    // pdf.js reads the ligature differently, so the first run matches nothing. The next
    // run ("file") occurs twice in the resync window: one occurrence is inside the skipped
    // text, so binding either would guess.
    expect(await layer("\ufb01le and file and file", ["file and file", "file"])).toEqual([]);
  });

  it("binds a unique resync run after skipped text to its own place", async () => {
    // The first run fails on the ligature; "alpha" occurs exactly once in the resync
    // window (at source offset 8, absolute 15) and stays on its own PDF item (left 0.1).
    expect(await layer("\ufb01le and alpha beta", ["file", "alpha"])).toEqual([
      [15, 20, "alpha", 0.1],
    ]);
  });
});

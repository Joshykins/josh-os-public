// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fitSoon, fitWaiting, watchWidth } from "./fit";

/**
 * jsdom lays nothing out, so each field here is told how tall its words
 * are and how wide it is. Every time a field is measured it notes how tall
 * every field was set to be at that moment: that is what shows whether the
 * fields were measured together or one by one.
 */
interface Fake {
  field: HTMLTextAreaElement;
  words: number;
  width: number;
}

let fakes: Fake[] = [];
let seenAtMeasure: string[][] = [];

function field(words: number, width = 300, attach = true): Fake {
  const box = document.createElement("div");
  const element = document.createElement("textarea");
  box.append(element);
  if (attach) document.body.append(box);
  const fake: Fake = { field: element, words, width };
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => {
      seenAtMeasure.push(fakes.map((other) => other.field.style.height));
      return fake.words;
    },
  });
  Object.defineProperty(element, "clientWidth", { get: () => fake.width });
  Object.defineProperty(element, "offsetHeight", { get: () => 20 });
  fakes.push(fake);
  return fake;
}

/** A stand-in for the browser's ResizeObserver: the test says when a box changed. */
let report: (boxes: Element[]) => void = () => {};
let observed: Set<Element>;

beforeEach(() => {
  fakes = [];
  seenAtMeasure = [];
  observed = new Set();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: (entries: { target: Element }[]) => void) {
        report = (boxes) => callback(boxes.map((target) => ({ target })));
      }
      observe(target: Element): void {
        observed.add(target);
      }
      unobserve(target: Element): void {
        observed.delete(target);
      }
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  fitWaiting();
  document.body.replaceChildren();
});

describe("fitSoon", () => {
  it("sizes each field to its words", async () => {
    const a = field(40);
    const b = field(63);
    fitSoon(a.field);
    fitSoon(b.field);
    await Promise.resolve();
    expect(a.field.style.height).toBe("40px");
    expect(b.field.style.height).toBe("63px");
  });

  it("measures all the waiting fields together: every one is shrunk before any is read", async () => {
    const all = [field(40), field(63), field(21)];
    for (const fake of all) fitSoon(fake.field);
    await Promise.resolve();
    expect(seenAtMeasure).toHaveLength(3);
    for (const heights of seenAtMeasure) expect(heights).toEqual(["0px", "0px", "0px"]);
  });

  it("holds each field's place while it is shrunk, and lets go after", async () => {
    const a = field(40);
    a.field.style.height = "34px";
    const margins: string[] = [];
    Object.defineProperty(a.field, "scrollHeight", {
      get: () => {
        margins.push(a.field.style.marginBottom);
        return 40;
      },
    });
    fitSoon(a.field);
    await Promise.resolve();
    // It was 34px tall, so 34px of margin stood in for it while it was measured.
    expect(margins).toEqual(["34px"]);
    expect(a.field.style.marginBottom).toBe("");
    expect(a.field.style.height).toBe("40px");
  });

  it("measures a field once however often it is asked for before the screen draws", async () => {
    const a = field(40);
    fitSoon(a.field);
    fitSoon(a.field);
    fitSoon(a.field);
    await Promise.resolve();
    expect(seenAtMeasure).toHaveLength(1);
  });

  it("leaves a field that is not on the page alone", async () => {
    const off = field(40, 300, false);
    fitSoon(off.field);
    await Promise.resolve();
    expect(off.field.style.height).toBe("");
    expect(seenAtMeasure).toHaveLength(0);
  });
});

describe("watchWidth", () => {
  it("sizes a field again when its box changes width, and not when it has not", async () => {
    const a = field(40);
    const stop = watchWidth(a.field);
    fitSoon(a.field);
    await Promise.resolve();
    expect(seenAtMeasure).toHaveLength(1);

    // A box reports as soon as it is watched; the field is already sized for this width.
    report([a.field.parentElement!]);
    expect(seenAtMeasure).toHaveLength(1);

    // Narrower: the words wrap onto more lines.
    a.width = 200;
    a.words = 60;
    report([a.field.parentElement!]);
    expect(a.field.style.height).toBe("60px");
    stop();
  });

  it("sizes a field that was not on the page yet once its box shows up", async () => {
    const late = field(40, 300, false);
    const stop = watchWidth(late.field);
    fitSoon(late.field);
    await Promise.resolve();
    expect(late.field.style.height).toBe("");

    document.body.append(late.field.parentElement!);
    report([late.field.parentElement!]);
    expect(late.field.style.height).toBe("40px");
    stop();
  });

  it("stops watching a box once its last field is gone", () => {
    const a = field(40);
    const box = a.field.parentElement!;
    const second = document.createElement("textarea");
    box.append(second);
    const stopA = watchWidth(a.field);
    const stopSecond = watchWidth(second);
    expect(observed.has(box)).toBe(true);
    stopA();
    expect(observed.has(box)).toBe(true);
    stopSecond();
    expect(observed.has(box)).toBe(false);
  });
});

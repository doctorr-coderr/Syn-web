import { describe, expect, it } from "vitest";
import { formatCents, parseDollarsToCents } from "../../src/lib/money";

describe("formatCents", () => {
  it.each([
    [0, "$0.00"],
    [1, "$0.01"],
    [50, "$0.50"],
    [99, "$0.99"],
    [100, "$1.00"],
    [10000, "$100.00"],
    [100001, "$1,000.01"],
    [1234567890, "$12,345,678.90"],
    [-29, "-$0.29"],
  ])("%i -> %s", (cents, text) => {
    expect(formatCents(cents)).toBe(text);
  });

  it("rejects non-integers", () => {
    expect(() => formatCents(1.5)).toThrow(RangeError);
  });
});

describe("parseDollarsToCents", () => {
  it.each([
    ["100", 10000],
    ["100.5", 10050],
    ["100.50", 10050],
    ["0.1", 10],
    ["0.07", 7],
    ["19.99", 1999], // the classic float trap: 19.99 * 100 = 1998.9999999999998
    ["1.15", 115],
    ["$1,000.01", 100001],
    [" 12. ", 1200],
    [".5", 50],
    ["0", 0],
  ])("%s -> %i", (text, cents) => {
    expect(parseDollarsToCents(text)).toBe(cents);
  });

  it.each(["", "   ", "abc", "-5", "1.234", "1,00", "1e3", ".", "$", "1 000", "12,34,567"])(
    "rejects %j",
    (text) => {
      expect(parseDollarsToCents(text)).toBeNull();
    },
  );

  it("rejects amounts too large to hold exactly", () => {
    expect(parseDollarsToCents("999999999999999999")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { describePickRefusal } from "./scanCopy";

/*
 * Every machine reason a pick scan can be refused with gets the words written for it (scanCopy.ts), so an operator
 * is told what to scan instead. Pinned per reason: the mutation run showed no test read this table.
 */
const UNREADABLE = "That label could not be read. Scan it again, or scan the plain item barcode.";
const NOT_ITEM = "That is not an item or case barcode. Scan it again.";

const EXPECTED: [Parameters<typeof describePickRefusal>[0], string][] = [
  ["sscc", "That is a carton (SSCC) label, not an item or case barcode. Scan the barcode on the item or on the case."],
  ["content-label", "That is a pallet or mixed-carton label. Scan the barcode on the item or on the case."],
  ["no-gtin", "That label has no product code. Scan the barcode on the item or on the case."],
  ["bad-check-digit", "That barcode was misread (its check digit does not match). Scan it again."],
  ["variable-measure", "Weight-priced items cannot be scanned here. Ask your lead."],
  ["too-long", "That scan is too long to be a barcode. Scan again."],
  ["bad-lot", UNREADABLE],
  ["bad-expiry", UNREADABLE],
  ["bad-element-value", UNREADABLE],
  ["truncated-element", UNREADABLE],
  ["malformed-element-string", UNREADABLE],
  ["duplicate-ai", UNREADABLE],
  ["unsupported-ai", UNREADABLE],
  ["gtin-and-content-gtin", UNREADABLE],
  ["content-gtin-requires-sscc", UNREADABLE],
  ["content-gtin-requires-count", UNREADABLE],
  ["empty", NOT_ITEM],
  ["unknown-symbology", NOT_ITEM],
  ["not-digits", NOT_ITEM],
  ["bad-length", NOT_ITEM],
  ["symbology-mismatch", NOT_ITEM],
];

describe("describePickRefusal", () => {
  it.each(EXPECTED)("%s gets its own words", (reason, words) => {
    expect(describePickRefusal(reason)).toBe(words);
  });
});

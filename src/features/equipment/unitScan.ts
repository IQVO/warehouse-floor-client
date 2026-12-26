import { parseScan } from "../../lib/gs1";
import { normalizeScan } from "../../lib/scan";

export type UnitCode = { ok: true; code: string } | { ok: false; message: string };

/** `UnitCode` of equipment-management's OpenAPI: 1 to 32 characters of A-Z a-z 0-9 . _ -, starting with a letter or digit. */
export const UNIT_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/**
 * Reads one scan of an equipment label (the unit's code). It goes through `parseScan` first, like every scan in this
 * app: a GS1 product or carton label is refused, so a carton scanned by mistake never becomes a "unit"; anything
 * `parseScan` calls INVALID simply is not GS1, which is what an internal unit code is, and is used verbatim (trimmed,
 * control characters stripped by `normalizeScan`). A unit code that is only digits and happens to be a valid GTIN or
 * SSCC cannot be scanned.
 */
export function readUnitCode(raw: string): UnitCode {
  const text = normalizeScan(raw);
  if (text === "") return { ok: false, message: "That scan was empty or too long. Scan the equipment label again." };
  const parsed = parseScan(text);
  switch (parsed.kind) {
    case "SSCC":
    case "GTIN":
    case "GS1_ELEMENTS":
      return { ok: false, message: "That is a product or carton barcode, not an equipment label. Scan the label on the unit." };
    case "INVALID":
      if (parsed.reason === "unknown-symbology" || parsed.reason === "too-long" || parsed.reason === "empty") {
        return { ok: false, message: "That barcode could not be read as an equipment label. Scan it again." };
      }
      break;
  }
  if (!UNIT_CODE.test(text)) return { ok: false, message: "That does not look like an equipment label. Scan it again, or choose a unit from the list." };
  return { ok: true, code: text };
}

/**
 * The site code of a station, from the first segment of its location code (WH1-STOR-AMB-A07-01-01-A is at WH1); null
 * when the station has no location code, or a code of one segment, which names no site.
 */
export function siteFromLocation(locationCode: string | undefined | null): string | null {
  const parts = (locationCode ?? "").trim().split("-");
  const first = parts[0]?.trim() ?? "";
  return parts.length < 2 || first === "" ? null : first;
}

import type { PickShortage, ShortageReason } from "../../api/fulfillmentExecution";
import { parseScan, toPickGtin } from "../../lib/gs1";

export const SHORTAGE_LABELS: Record<ShortageReason, string> = {
  NOT_FOUND: "Nothing there",
  INSUFFICIENT: "Not enough in the bin",
  DAMAGED: "Damaged",
};

/** A scan that reads as a product barcode is not a SKU code: sending it as one would report the wrong item. */
export function isProductBarcode(value: string): boolean {
  return toPickGtin(parseScan(value)).ok;
}

/** A whole number of eaches, 0 included, within the spec's int32. */
export function countOf(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n <= 2_147_483_647 ? n : undefined;
}

export function buildShortage(reason: ShortageReason | null, quantityText: string, binId: string, sku: string): PickShortage | null {
  const pickedQuantity = countOf(quantityText);
  if (reason === null || pickedQuantity === undefined) return null;
  return { reason, pickedQuantity, ...(binId === "" ? {} : { binId }), ...(sku === "" ? {} : { sku }) };
}

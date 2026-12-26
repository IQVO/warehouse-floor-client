import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useEquipment } from "./equipmentState";

describe("useEquipment", () => {
  it("is refused outside the provider, saying which provider is missing", () => {
    const quiet = (e: ErrorEvent) => e.preventDefault();
    window.addEventListener("error", quiet);
    try {
      expect(() => renderHook(() => useEquipment())).toThrow("useEquipment outside <EquipmentProvider>");
    } finally {
      window.removeEventListener("error", quiet);
    }
  });
});

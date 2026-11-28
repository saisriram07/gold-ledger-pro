import { describe, expect, it } from "vitest";
import { canAccessAdminPanel } from "@/lib/permissions";

describe("admin route access", () => {
  it("allows admins", () => {
    expect(canAccessAdminPanel(true)).toBe(true);
  });

  it("denies regular users", () => {
    expect(canAccessAdminPanel(false)).toBe(false);
  });
});
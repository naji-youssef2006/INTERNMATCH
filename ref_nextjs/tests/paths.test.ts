import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/paths";

describe("safeNextPath (anti redirection ouverte)", () => {
  it("accepte un chemin interne", () => expect(safeNextPath("/student/profile/1")).toBe("/student/profile/1"));
  it("refuse une URL externe", () => expect(safeNextPath("https://evil.example")).toBe("/"));
  it("refuse //host", () => expect(safeNextPath("//evil.example")).toBe("/"));
  it("refuse /\\host", () => expect(safeNextPath("/\\evil.example")).toBe("/"));
  it("valeur par défaut", () => expect(safeNextPath(null, "/consent")).toBe("/consent"));
});

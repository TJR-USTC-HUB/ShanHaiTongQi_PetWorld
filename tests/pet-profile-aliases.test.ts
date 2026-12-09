import { describe, expect, it } from "vitest";
import { profileAliases } from "@/server/pet-profile";

describe("profile fields across mobile, AI and administration", () => {
  it("synchronizes an explicit AI change without losing other fields", () => {
    expect({ weight: 4, temperament: "慢热", ...profileAliases({ personality: "亲人" }) })
      .toEqual({ weight: 4, temperament: "亲人", personality: "亲人" });
  });
  it("retains structured taboo and reminder lists from administration", () => {
    expect(profileAliases({ dietaryTaboo: ["牛奶"], careReminders: [] }))
      .toEqual({ dietaryTaboo: ["牛奶"], taboos: ["牛奶"], careReminders: [], careNotes: [] });
  });
  it("allows an explicit clear, prefers the current contract, and leaves unrelated keys alone", () => {
    expect(profileAliases({ temperament: "", personality: "旧内容", weight: 0, diet: "每日两次" }))
      .toEqual({ temperament: "", personality: "", weight: 0, diet: "每日两次" });
    expect(profileAliases({ diet: "定量" })).toEqual({ diet: "定量" });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { getKnowledgeCatalogView, listKnowledgeCatalog } from "@/server/knowledge/catalog";
import { syncSeedCards } from "@/server/knowledge/store";

const envKeys = ["KNOWLEDGE_CATALOG_BACKEND", "KNOWLEDGE_CATALOG_URL", "KNOWLEDGE_CATALOG_LABEL"] as const;

describe("knowledge catalog backend", () => {
  afterEach(() => {
    for (const key of envKeys) delete process.env[key];
  });

  it("defaults to postgres and lists only rows already in the database", async () => {
    expect(getKnowledgeCatalogView()).toMatchObject({ backend: "postgres", readOnly: false });
    await syncSeedCards();
    const { cards, catalog } = await listKnowledgeCatalog({ q: "巧克力" });
    expect(catalog.backend).toBe("postgres");
    expect(cards.map((row) => row.card.id)).toContain("A-chocolate");
  });

  it("external backend returns empty catalog without seed import", async () => {
    process.env.KNOWLEDGE_CATALOG_BACKEND = "external";
    const { cards, catalog } = await listKnowledgeCatalog();
    expect(catalog).toMatchObject({ backend: "external", readOnly: true });
    expect(cards).toEqual([]);
    expect(catalog.notice).toMatch(/KNOWLEDGE_CATALOG_URL/);
  });
});
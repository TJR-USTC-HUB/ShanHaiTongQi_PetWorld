import type { KnowledgeCatalogBackend, KnowledgeCatalogView } from "@/lib/contracts/knowledge-catalog";
import { prisma } from "@/server/db";
import { queryKnowledgeCardsFromDb, type KnowledgeCardListRow } from "@/server/knowledge/store";

type Db = typeof prisma;
export type { KnowledgeCardListRow };

function resolveCatalogBackend(): KnowledgeCatalogBackend {
  const raw = process.env.KNOWLEDGE_CATALOG_BACKEND?.trim().toLowerCase();
  return raw === "external" ? "external" : "postgres";
}

export function getKnowledgeCatalogView(): KnowledgeCatalogView {
  const backend = resolveCatalogBackend();
  if (backend === "external") {
    const label = process.env.KNOWLEDGE_CATALOG_LABEL?.trim() || "外部知识库";
    const url = process.env.KNOWLEDGE_CATALOG_URL?.trim();
    return {
      backend,
      label,
      readOnly: true,
      notice: url ? "外部目录已配置，拉取适配器待接入。" : "未配置 KNOWLEDGE_CATALOG_URL，卡片列表为空。",
    };
  }
  return { backend: "postgres", label: "PostgreSQL（本库 KnowledgeCard）", readOnly: false };
}

export async function listKnowledgeCatalog(
  input: { library?: string; status?: string; q?: string } = {},
  db: Db = prisma,
): Promise<{ cards: KnowledgeCardListRow[]; catalog: KnowledgeCatalogView }> {
  const catalog = getKnowledgeCatalogView();
  if (catalog.backend === "external") {
    // Placeholder: wire KNOWLEDGE_CATALOG_URL to vendor SDK / HTTP here.
    return { cards: [], catalog };
  }
  return { cards: await queryKnowledgeCardsFromDb(input, db), catalog };
}
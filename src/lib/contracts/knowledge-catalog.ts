/** 后台知识卡片目录的数据源（与 RAG 运行时种子/覆盖层解耦，便于接外部库）。 */
export const knowledgeCatalogBackends = ["postgres", "external"] as const;
export type KnowledgeCatalogBackend = (typeof knowledgeCatalogBackends)[number];

export type KnowledgeCatalogView = {
  backend: KnowledgeCatalogBackend;
  /** 展示用名称，例如 PostgreSQL、某外部向量库 */
  label: string;
  /** 外部只读目录时不在本库改写 */
  readOnly: boolean;
  /** 未配置或占位时的提示 */
  notice?: string;
};
/* eslint-disable no-var */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

declare global { var prisma: PrismaClient | undefined; }

const testUrl = process.env.VITEST === "true" ? process.env.DATABASE_URL_TEST : undefined;
export const prisma = globalThis.prisma ?? new PrismaClient(testUrl ? { datasources: { db: { url: testUrl } } } : undefined);
if (process.env.NODE_ENV !== "production") globalThis.prisma = prisma;

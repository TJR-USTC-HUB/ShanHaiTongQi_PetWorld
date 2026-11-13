import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
export async function GET() { try { await prisma.$queryRaw`SELECT 1`; return NextResponse.json({ data: { status: "ok", database: "ok" } }); } catch { return NextResponse.json({ error: { code: "INTERNAL_ERROR", message: "database unavailable" } }, { status: 500 }); } }

import { createReadStream } from "node:fs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin, AdminRole } from "@/server/admin/auth";
import {
  auditManagedFileRead,
  isManagedFileResource,
  resolveManagedFileForRead,
  type ManagedFileVariant,
} from "@/server/admin/managed-files";
import { handleError } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";

export const dynamic = "force-dynamic";

type RouteParams = { resource: string; id: string };
type RouteContext = { params: Promise<RouteParams> };

// Validate the user-controlled query before touching storage. Bad variants or
// download flags are rejected as 400 rather than silently coerced.
const querySchema = z.object({
  variant: z.enum(["preview", "original"]).optional(),
  download: z.enum(["0", "1"]).optional(),
});

function contentDisposition(filename: string, inline: boolean): string {
  const fallback = filename.replace(/[^ -~]/g, "_");
  const encoded = encodeURIComponent(filename);
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function baseHeaders(input: { mimeType: string; filename: string; inline: boolean; size: number }): Headers {
  const headers = new Headers();
  headers.set("content-type", input.mimeType);
  headers.set("content-length", String(input.size));
  headers.set("content-disposition", contentDisposition(input.filename, input.inline));
  headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "default-src 'none'; sandbox");
  headers.set("accept-ranges", "bytes");
  return headers;
}

function isMediaStreamType(mimeType: string): boolean {
  return mimeType.startsWith("video/") || mimeType.startsWith("audio/");
}

interface ByteRange {
  start: number;
  end: number;
}

function parseRange(header: string | null, size: number): ByteRange | null | "unsatisfiable" {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null; // Multiple ranges or malformed: ignore Range, serve full.
  const startRaw = match[1];
  const endRaw = match[2];
  if (startRaw === "" && endRaw === "") return null;
  if (size === 0) return "unsatisfiable";
  if (startRaw === "") {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return "unsatisfiable";
    if (suffix >= size) return { start: 0, end: size - 1 };
    return { start: size - suffix, end: size - 1 };
  }
  const start = Number(startRaw);
  if (!Number.isFinite(start) || start < 0) return "unsatisfiable";
  if (start >= size) return "unsatisfiable";
  if (endRaw === "") return { start, end: size - 1 };
  const end = Number(endRaw);
  if (!Number.isFinite(end) || end < start) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

function parseQuery(request: Request): { variant: ManagedFileVariant; download: boolean } {
  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    variant: url.searchParams.get("variant") ?? undefined,
    download: url.searchParams.get("download") ?? undefined,
  });
  if (!parsed.success) throw new V5ApiError("INVALID_INPUT", "请求参数不正确", 400);
  const variant: ManagedFileVariant = parsed.data.variant === "original" ? "original" : "preview";
  return { variant, download: parsed.data.download === "1" };
}

function toWebStream(nodeStream: NodeJS.ReadableStream): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on("data", (chunk: Buffer | string) => {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        controller.enqueue(new Uint8Array(buf));
      });
      nodeStream.on("end", () => controller.close());
      nodeStream.on("error", (err) => controller.error(err));
    },
    cancel() {
      (nodeStream as unknown as { destroy?: () => void }).destroy?.();
    },
  });
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  try {
    const admin = await requireAdmin([AdminRole.SUPER]);
    const { resource, id } = await context.params;
    if (!isManagedFileResource(resource)) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
    const { variant, download } = parseQuery(request);

    const resolved = await resolveManagedFileForRead(admin, { resource, id, variant });
    // Downloads and non-whitelisted mimes are always attachments, never inline.
    const inline = !download && resolved.inline;

    // Range is honored for streaming media only; images/PDF ignore Range.
    const rangeResult = isMediaStreamType(resolved.mimeType) ? parseRange(request.headers.get("range"), resolved.size) : null;

    if (rangeResult === "unsatisfiable") {
      const headers = baseHeaders({ mimeType: resolved.mimeType, filename: resolved.filename, inline, size: 0 });
      headers.set("content-range", `bytes */${resolved.size}`);
      return new NextResponse(null, { status: 416, headers });
    }

    if (rangeResult) {
      const { start, end } = rangeResult;
      const length = end - start + 1;
      // Byte-range responses preserve attachment disposition for downloads.
      const headers = baseHeaders({ mimeType: resolved.mimeType, filename: resolved.filename, inline, size: length });
      headers.set("content-range", `bytes ${start}-${end}/${resolved.size}`);
      await auditManagedFileRead({
        adminId: resolved.adminId,
        resource: resolved.resource,
        id: resolved.id,
        variant: resolved.variant,
        bytes: length,
        mimeType: resolved.mimeType,
      });
      const nodeStream = createReadStream(resolved.filePath, { start, end });
      return new NextResponse(toWebStream(nodeStream), { status: 206, headers });
    }

    await auditManagedFileRead({
      adminId: resolved.adminId,
      resource: resolved.resource,
      id: resolved.id,
      variant: resolved.variant,
      bytes: resolved.size,
      mimeType: resolved.mimeType,
    });
    const headers = baseHeaders({ mimeType: resolved.mimeType, filename: resolved.filename, inline, size: resolved.size });
    const nodeStream = createReadStream(resolved.filePath);
    return new NextResponse(toWebStream(nodeStream), { status: 200, headers });
  } catch (error) {
    return handleError(error);
  }
}

/**
 * HEAD returns identical authorization + metadata (content-length, disposition)
 * without opening the file stream, so probes never leak an unconsumed handle.
 * Handled by GET's shared resolution then stripping the body.
 */
export async function HEAD(request: Request, context: RouteContext): Promise<Response> {
  try {
    const admin = await requireAdmin([AdminRole.SUPER]);
    const { resource, id } = await context.params;
    if (!isManagedFileResource(resource)) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
    const { variant, download } = parseQuery(request);
    const resolved = await resolveManagedFileForRead(admin, { resource, id, variant });
    const inline = !download && resolved.inline;
    const headers = baseHeaders({ mimeType: resolved.mimeType, filename: resolved.filename, inline, size: resolved.size });
    return new NextResponse(null, { status: 200, headers });
  } catch (error) {
    return handleError(error);
  }
}

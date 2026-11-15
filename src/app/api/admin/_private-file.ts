import { NextResponse } from "next/server";

export function privateFileResponse(input: { file: Buffer; mimeType: string }) {
  return new NextResponse(new Uint8Array(input.file), { headers: {
    "content-type": input.mimeType,
    "content-disposition": "inline",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  } });
}

// Shared by the fake servers: JSON answers and signed tokens.
import { createHmac } from "node:crypto";
import type http from "node:http";

export type Json = Record<string, unknown>;

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export function signToken(key: string, payload: Json): string {
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}`;
  return `${body}.${createSignature(key, body)}`;
}

/** The claims of a token that was signed with one of the keys, otherwise null. */
export function readToken(token: string, keys: string[]): Json | null {
  const [head, body, signature] = token.split(".");
  if (!keys.some((key) => createSignature(key, `${head}.${body}`) === signature)) return null;
  return JSON.parse(Buffer.from(body, "base64url").toString()) as Json;
}

function encode(value: Json): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createSignature(key: string, body: string): string {
  return createHmac("sha256", key).update(body).digest("base64url");
}

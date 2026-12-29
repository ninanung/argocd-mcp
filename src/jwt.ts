import { formatDuration } from "@/format.js";
import type { JwtClaims } from "@/interfaces/jwt.js";
export type { JwtClaims } from "@/interfaces/jwt.js";

/** Reads the claims without checking the signature; Argo CD checks it on every request. */
export function decodeJwt(token: string): JwtClaims | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof claims === "object" && claims !== null ? (claims as JwtClaims) : null;
  } catch {
    return null;
  }
}

function getExpiry(token: string): Date | null {
  const exp = decodeJwt(token)?.exp;
  return typeof exp === "number" ? new Date(exp * 1000) : null;
}

/** Infinity when the token carries no expiry. */
export function secondsLeft(token: string): number {
  const expiry = getExpiry(token);
  return expiry ? (expiry.getTime() - Date.now()) / 1000 : Infinity;
}

export function getUserLabel(token: string): string {
  const claims = decodeJwt(token);
  return claims?.email ?? claims?.preferred_username ?? claims?.name ?? claims?.sub ?? "unknown user";
}

export function describeExpiry(token: string): string {
  const expiry = getExpiry(token);
  if (!expiry) return "no expiry date";
  const left = secondsLeft(token);
  const at = expiry.toISOString();
  return left > 0 ? `valid for ${formatDuration(left)} (until ${at})` : `expired at ${at}`;
}

import { ApiError, ConnectionError, RequestTimeoutError, ToolError } from "@/errors.js";
import type { HttpRequest } from "@/interfaces/http.js";
import { PACKAGE_VERSION } from "@/package-info.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const USER_AGENT = `argocd-mcp/${PACKAGE_VERSION}`;
const TLS_FAILURE = /CERT|SELF_SIGNED|UNABLE_TO_|ERR_TLS|ERR_SSL/;
const CERTIFICATE_REFUSED = /CERT|SELF_SIGNED|UNABLE_TO_/;
const BROKEN_CONNECTION = /UND_ERR_SOCKET|ECONNRESET|EPIPE/;

export async function send(url: string, request: HttpRequest = {}): Promise<Response> {
  const timeout = AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: request.method ?? "GET",
      headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...request.headers },
      body: request.body,
      // The token may only go to the configured address, so redirects are reported instead of followed.
      redirect: "manual",
      signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
    });
  } catch (err) {
    throw describeFailure(url, err);
  }
}

export async function fetchJson(url: string, request: HttpRequest = {}): Promise<unknown> {
  return readJson(await ensureOk(await send(url, request), url), url);
}

export async function ensureOk(response: Response, url: string): Promise<Response> {
  if (response.ok) return response;
  throw await toApiError(response, url);
}

export async function readJson(response: Response, url: string): Promise<unknown> {
  const text = await readText(response, url);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ToolError(
      `${new URL(url).origin} did not answer with JSON (${contentType(response)}). A proxy, a sign-in page or a maintenance page may be in front of Argo CD, or "url" in the instances file includes a page path such as /applications.`
    );
  }
}

export async function toApiError(response: Response, url: string): Promise<ApiError> {
  if (response.status >= 300 && response.status < 400) {
    const target = response.headers.get("location") ?? "another address";
    return new ApiError(
      response.status,
      `${new URL(url).origin} redirected to ${target}. Redirects are not followed; put the final Argo CD address in "url".`
    );
  }
  const text = await readText(response, url);
  return new ApiError(response.status, `HTTP ${response.status}: ${serverMessage(text, response)}`);
}

export function describeFailure(url: string, err: unknown): Error {
  const { origin } = new URL(url);
  const name = err instanceof Error ? err.name : "";
  if (name === "AbortError") return err as Error;
  if (name === "TimeoutError") {
    return new RequestTimeoutError(`${origin} did not answer in time. Check the VPN and the server.`);
  }
  const reason = failureReason(err);
  if (TLS_FAILURE.test(reason)) {
    return new ConnectionError(
      `The TLS certificate of ${origin} was not accepted (${reason}). For a private CA, start argocd-mcp with NODE_EXTRA_CA_CERTS=<path to the CA file>.`,
      isBeforeSending(err)
    );
  }
  if (BROKEN_CONNECTION.test(reason)) {
    return new ConnectionError(`The connection to ${origin} broke before the answer was complete (${reason}). Check the VPN and the server.`);
  }
  return new ConnectionError(
    `Cannot connect to ${origin}${reason ? ` (${reason})` : ""}. Check "url" and that this machine is on a network or VPN that reaches it.`,
    isBeforeSending(err)
  );
}

async function readText(response: Response, url: string): Promise<string> {
  try {
    return await response.text();
  } catch (err) {
    throw describeFailure(url, err);
  }
}

function serverMessage(text: string, response: Response): string {
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown; error_description?: unknown };
    const nested = typeof body.error === "object" && body.error !== null ? (body.error as { message?: unknown }).message : body.error;
    const found = [body.message, body.error_description, nested].find((value) => typeof value === "string" && value !== "");
    if (found) return found as string;
  } catch {
    // Not JSON: describe the raw reply below.
  }
  if (contentType(response).includes("html")) {
    return "the reply was an HTML page. A proxy, a sign-in page or a maintenance page may be in front of Argo CD.";
  }
  return text.trim().slice(0, 300) || response.statusText || "no details";
}

function contentType(response: Response): string {
  return response.headers.get("content-type") ?? "no content type";
}

/** False when in doubt: a connection that is reused can break after the request went out. */
function isBeforeSending(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  // Node tries every address of a host and reports the failed attempts together.
  if (cause instanceof AggregateError) return true;
  const { code = "", syscall = "" } = (cause ?? {}) as NodeJS.ErrnoException;
  return ["connect", "getaddrinfo"].includes(syscall) || code === "UND_ERR_CONNECT_TIMEOUT" || CERTIFICATE_REFUSED.test(code);
}

/** An error code such as ECONNREFUSED, or a text such as "bad port" when there is none. */
function failureReason(err: unknown): string {
  const cause = err instanceof Error ? err.cause : undefined;
  if (!(cause instanceof Error)) return "";
  const { code } = cause as NodeJS.ErrnoException;
  return code ?? cause.message;
}

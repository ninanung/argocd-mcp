import type { ArgocdClient } from "@/argocd-client.js";
import type { AppSource } from "@/argocd-model.js";
import { errorMessage } from "@/errors.js";
import { shortRevision } from "@/format.js";
import type { DeployedVersion } from "@/interfaces/commit-lookup.js";
export type { DeployedVersion } from "@/interfaces/commit-lookup.js";
import { logger } from "@/logger.js";

const COMMIT = /^[0-9a-f]{7,40}$/;

/** One text per source, such as `bbbbbbb Release 1.5.0 (Sam Dev, 2026-12-27T01:00:00Z)`. Equal ones are given once. */
export async function describeRevisions(
  client: ArgocdClient,
  app: string,
  { revisions, sources, historyId }: DeployedVersion,
  signal: AbortSignal
): Promise<string[]> {
  const texts = await Promise.all(
    revisions.map((revision, index) => describeRevision(client, app, revision, sources[index], { index, historyId }, signal))
  );
  return [...new Set(texts)];
}

/** Only the revision when Argo CD has no more to tell. */
async function describeRevision(
  client: ArgocdClient,
  app: string,
  revision: string,
  source: AppSource | undefined,
  position: { index: number; historyId?: number },
  signal: AbortSignal
): Promise<string> {
  if (source?.chart) return `chart ${source.chart} ${revision}`;
  if (!COMMIT.test(revision)) return revision;
  try {
    const commit = await client.getCommit(app, revision, position, signal);
    const author = commit.author.replace(/\s*<[^>]*>/, "");
    return `${shortRevision(revision)} ${commit.message.split("\n")[0]} (${author}, ${commit.date})`;
  } catch (err) {
    if (signal.aborted) throw err;
    logger.debug(`no commit details for ${revision}: ${errorMessage(err)}`);
    return shortRevision(revision);
  }
}

import type { FastifyReply } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';

type Provider = 'chatgpt' | 'claude' | 'codex';
type Job = { model: string; agentId: string; requestLimit: number };
type Count = number | null | undefined;
export function receipt(reply: FastifyReply, at: string, status: string, input: Count, output: Count) {
  // A single attempt, never the project ledger or an account identifier.
  reply.header(
    'X-Trace-Usage',
    JSON.stringify({ at, status, input: input ?? null, output: output ?? null }),
  );
}

export function quota(db: DatabaseSync, project: string, provider: Provider) {
  const pattern = provider + '/*';
  const recent = 'SELECT COUNT(*) FROM studio_usage WHERE project=? AND agent=? AND model GLOB ? AND at>?';
  const count = db.prepare('SELECT (' + recent + ') AS used');
  // One SQLite write statement serializes the test and reservation across processes.
  // Never hold a transaction open during inference. A crashed worker leaves an
  // unknown attempt that counts for 24h, since the provider may have billed it.
  const allocate = db.prepare(
    'INSERT INTO studio_usage(project,agent,model,at,status) ' +
      "SELECT ?,?,?,?,'pending' WHERE (" +
      recent +
      ') < ?',
  );
  const settle = db.prepare(
    "UPDATE studio_usage SET status=?,input=?,output=? WHERE id=? AND status='pending'",
  );
  const since = () => new Date(Date.now() - 86400000).toISOString();
  return {
    exhausted(job: Job) {
      return Number(count.get(project, job.agentId, pattern, since())?.used) >= job.requestLimit;
    },
    reserve(job: Job, reply: FastifyReply) {
      const at = new Date().toISOString();
      const row = allocate.run(
        project,
        job.agentId,
        provider + '/' + job.model,
        at,
        project,
        job.agentId,
        pattern,
        since(),
        job.requestLimit,
      );
      if (!row.changes) return;
      return (status: string, input?: Count, output?: Count) => {
        settle.run(status, input ?? null, output ?? null, row.lastInsertRowid);
        receipt(reply, at, status, input, output);
      };
    },
  };
}

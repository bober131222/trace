import { isDeepStrictEqual } from 'node:util';
import { ask, buildRequest, models } from '../ui/studio/src/assistant.js';

// One job per process. The server supplies only a port and the request preview.
// The worker never receives a project path, agent ID or database. It sees
// previous turns only when explicitly included in the approved preview.
const port = Number(process.argv[2]);

function validate(request) {
  const payload = JSON.parse(request.messages[1].content);
  if (payload.nodes.length > 60 || payload.edges.length > 100) return false;
  const expected = buildRequest({ ...payload, model: request.model });
  // Reject a forged preview instead of silently stripping tools, extra messages,
  // unexpected fields or an edge to an unselected node.
  return isDeepStrictEqual(expected, request);
}

async function run(request) {
  if (request !== null) {
    try {
      if (!validate(request)) return { status: 'invalid_request' };
    } catch {
      return { status: 'invalid_request' };
    }
  }
  // Recheck before every prompt. Never send context to a name that is no
  // longer advertised as local, even if the browser still has it selected.
  const available = await models(undefined, port);
  if (request === null) return { status: 'ok', data: available };
  if (!available.includes(request.model)) return { status: 'unknown_model' };
  let usage;
  try {
    const data = await ask(request, undefined, {
      port,
      onUsage: (counts) => {
        usage = counts;
      },
    });
    return { status: 'ok', data, ...usage };
  } catch {
    return usage ? { status: 'invalid_response', ...usage } : { status: 'error' };
  }
}

let response;
try {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (raw.length > 1_048_576) throw Error();
  }
  response = await run(JSON.parse(raw));
} catch {
  response = { status: 'error' };
}
// Do not forward exception text, traces or an Ollama error body.
process.stdout.write(JSON.stringify(response));

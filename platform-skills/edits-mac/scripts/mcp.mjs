import http from 'node:http';
import { randomUUID } from 'node:crypto';

// Only these reviewed codes cross the process boundary. Transport exceptions
// can include a header, a server response or a local media path.
export class Fault extends Error {}
export function check(ok, code) { if (!ok) throw new Fault(code); }
export const record = v => !!v && typeof v === 'object' && !Array.isArray(v);

// A server may send progress events, then keep its SSE stream open after the
// answer. Consume only the response to our own id, including split UTF-8 and
// multi-line data. Never treat another notification as a tool receipt.
async function responseFor(response, id) {
  const sse = /^text\/event-stream\b/i.test(response.headers['content-type'] ?? '');
  response.setEncoding('utf8');
  let buffer = '', size = 0;
  for await (const chunk of response) {
    size += Buffer.byteLength(chunk);
    // A preview may contain an inline image. Bound memory before JSON parsing.
    check(size <= 32 * 1024 * 1024, 'response_too_large');
    buffer += chunk;
    if (!sse) continue;
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop();
    for (const event of events) {
      const data = event.split(/\r?\n/).filter(x => x.startsWith('data:'))
        .map(x => x.slice(5).trimStart()).join('\n');
      if (!data) continue;
      const message = JSON.parse(data);
      if (message.id === id) return message;
    }
  }
  check(!sse, 'incomplete_reply');
  return JSON.parse(buffer);
}

// The address is constructed here, never from tool input. Direct HTTP to
// numeric loopback with no redirects, proxy, automatic retries or shared agent.
export async function connect({ port, token }, timeout = 25000) {
  check(Number.isInteger(port) && port > 0 && port <= 65535 && typeof token === 'string' && token, 'invalid_connection');
  let session, protocol;
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : randomUUID();
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const headers = {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'Content-Length': Buffer.byteLength(body), Authorization: 'Bearer ' + token,
    };
    if (session) headers['Mcp-Session-Id'] = session;
    if (protocol) headers['MCP-Protocol-Version'] = protocol;
    const response = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST',
        agent: false, headers, signal: AbortSignal.timeout(timeout) }, resolve);
      req.once('error', reject);
      req.end(body);
    });
    try {
      check(![401, 403].includes(response.statusCode), 'access_denied');
      check(response.statusCode >= 200 && response.statusCode < 300, 'http_failure');
      if (notify) return;
      const message = await responseFor(response, id);
      check(message?.id === id && message.jsonrpc === '2.0', 'invalid_reply');
      check(!message.error && record(message.result), 'rpc_failure');
      if (method === 'initialize') session = response.headers['mcp-session-id'];
      return message.result;
    } finally { response.destroy(); }
  }

  try {
    const hello = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'Fippo Edits', version: '1.0.3' } });
    protocol = hello.protocolVersion;
    check(['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(protocol), 'unsupported_protocol');
    await rpc('notifications/initialized', {}, true);
    const tools = new Map(), seen = new Set();
    let cursor;
    do {
      check(!seen.has(cursor), 'catalog_cycle');
      seen.add(cursor);
      const page = await rpc('tools/list', cursor ? { cursor } : {});
      check(Array.isArray(page.tools), 'invalid_catalog');
      for (const tool of page.tools) {
        check(typeof tool?.name === 'string' && record(tool.inputSchema) && !tools.has(tool.name), 'invalid_catalog');
        tools.set(tool.name, tool);
      }
      cursor = page.nextCursor;
    } while (cursor);
    check(tools.size, 'empty_catalog');
    return {
      tools,
      async invoke(name, args) {
        check(tools.has(name), 'tool_unavailable');
        check(record(args), 'invalid_arguments');
        // One call per action. A broken connection after dispatch does not
        // establish whether the edit happened. Return uncertainty, not retry.
        try {
          const result = await rpc('tools/call', { name, arguments: args });
          check(Array.isArray(result.content) || record(result.structuredContent), 'invalid_reply');
          return result;
        } catch (error) {
          if (error instanceof Fault && error.message === 'access_denied') throw error;
          throw new Fault('outcome_unknown');
        }
      },
    };
  } catch (error) {
    if (error instanceof Fault) throw error;
    // Only a refused TCP connection suggests that the server is off.
    // Invalid JSON, timeouts and session loss must never change a setting.
    throw new Fault(error.code === 'ECONNREFUSED' ? 'server_unavailable' : 'handshake_failed');
  }
}

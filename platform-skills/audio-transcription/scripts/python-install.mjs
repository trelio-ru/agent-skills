import {execFile} from 'node:child_process';
import {lookup} from 'node:dns/promises';
import {createServer} from 'node:http';
import {connect as tcpConnect} from 'node:net';
import {connect as tlsConnect} from 'node:tls';

const pypiHosts = new Set(['pypi.org', 'files.pythonhosted.org']);
// These signed dependencies keep their original routes. No inherited proxy
// variables or settings are carried between the normal and recovery attempts.
export const directInstallerHosts = [
  'releases.astral.sh', 'github.com', '.githubusercontent.com',
  'download.pytorch.org', 'download-r2.pytorch.org',
].join(',');
const installationTimeout = 15 * 60 * 1000;
const probeTimeout = 4000;

export function runUv(executable, args, env, timeout) {
  return new Promise(resolve => {
    const child = execFile(executable, args, {env, timeout, shell: false, windowsHide: true,
      killSignal: 'SIGKILL', maxBuffer: 1024 * 1024}, (error, _stdout, stderr) => {
      if (!error) resolve({status: 0});
      else if (Number.isInteger(error.code) && !error.killed && !error.signal) {
        resolve({status: error.code, stderr});
      } else resolve({status: null, error});
    });
    child.stdin?.end();
  });
}

function failedPyPiHost(result) {
  if (!Number.isInteger(result.status) || result.status <= 0 || result.error) return null;
  const stderr = result.stderr ?? '';
  // uv's bounded error is consumed internally. A normal terminal exit, a
  // PyPI request URL and a transport failure are all required. Integrity,
  // TLS verification, authorization and unknown child outcomes stay closed.
  if (!/(?:connection reset|connection refused|network is unreachable|operation timed out|connect timeout|unexpected eof)/iu.test(stderr)
    || /(?:hash mismatch|certificate|\b(?:401|403) (?:client error|unauthorized|forbidden))/iu.test(stderr)) return null;
  for (const line of stderr.split(/\r?\n/u)) {
    const request = /(?:Failed to fetch: |error sending request for url \()https:\/\/(pypi\.org|files\.pythonhosted\.org)\//iu.exec(line);
    if (request) return request[1].toLowerCase();
  }
  return null;
}

async function reachableAddress(hostname, deadline) {
  const budget = Math.min(probeTimeout, deadline - performance.now());
  if (budget <= 0) return null;
  const sockets = new Set();
  let timer;
  try {
    const expires = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(Error('PyPI probe timed out')), budget);
    });
    const answers = await Promise.race([lookup(hostname, {all: true}), expires]);
    // Some CDN addresses accept TCP and reset TLS. A TCP connection alone
    // would repeat the original failure. Probe the original SNI and require
    // ordinary CA verification before choosing an alternative IP.
    return await Promise.race([Promise.any(answers.slice(0, 8).map(({address}) =>
      new Promise((resolve, reject) => {
        const socket = tlsConnect({host: address, port: 443, servername: hostname, rejectUnauthorized: true});
        sockets.add(socket);
        socket.once('error', reject);
        socket.once('secureConnect', () => resolve(address));
      }))), expires]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
  }
}

async function openPyPiTunnel(firstHost, deadline) {
  const initial = await reachableAddress(firstHost, deadline);
  if (!initial) return null;
  const addresses = new Map([[firstHost, Promise.resolve(initial)]]);
  const sockets = new Set();
  const track = socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };
  const server = createServer({headersTimeout: 5000, maxHeaderSize: 4096},
    (_request, response) => response.writeHead(405).end());
  // This temporary loopback listener only routes HTTPS to the two original
  // public PyPI authorities. uv still negotiates and verifies TLS end to end.
  const close = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  server.maxConnections = 64;
  server.on('connection', track);
  server.on('connect', async (request, client, head) => {
    client.on('error', () => client.destroy());
    const hostname = request.url?.split(':')[0];
    if (!pypiHosts.has(hostname) || request.url !== `${hostname}:443` || head.length) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    if (!addresses.has(hostname)) addresses.set(hostname, reachableAddress(hostname, deadline));
    const address = await addresses.get(hostname);
    const remaining = deadline - performance.now();
    if (client.destroyed) return;
    if (!address || remaining <= 0) {
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    const upstream = tcpConnect({host: address, port: 443});
    track(upstream);
    upstream.setTimeout(Math.floor(remaining), () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    upstream.on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      client.pipe(upstream).pipe(client);
    });
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    return {url: `http://127.0.0.1:${server.address().port}`, close};
  } catch {
    close();
    return null;
  }
}

export async function installPythonRuntime(executable, args, env, {launch = runUv, openTunnel = openPyPiTunnel} = {}) {
  const deadline = performance.now() + installationTimeout;
  const first = await launch(executable, args, env, installationTimeout);
  const hostname = failedPyPiHost(first);
  if (!hostname) return first;
  const tunnel = await openTunnel(hostname, deadline);
  if (!tunnel) return first;
  try {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) return first;
    // This is the same frozen sync in the same private state and deadline.
    // The loopback URL is generated here and never taken from user settings.
    return await launch(executable, args, {...env, HTTPS_PROXY: tunnel.url, NO_PROXY: directInstallerHosts}, remaining);
  } finally {
    tunnel.close();
  }
}

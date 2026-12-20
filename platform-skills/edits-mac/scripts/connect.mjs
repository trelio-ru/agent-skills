import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { connect, check, Fault } from './mcp.mjs';

// Keep one binding per Fippo company and member, even on a shared Mac.
// The verified host helper reads and writes Keychain via private pipes.
export function storage(host, env) {
  check(env.TRELIO_SKILL_COMPANY_ID && env.TRELIO_SKILL_MEMBER_ID, 'host_identity_required');
  const key = ['to.fippo.edits-mac', env.TRELIO_SKILL_COMPANY_ID + '/' + env.TRELIO_SKILL_MEMBER_ID];
  return {
    async read() {
      const value = await host.getMacosPrivateKeychainValue(...key);
      return value ? JSON.parse(value) : null;
    },
    save: value => host.setMacosPrivateKeychainValue(...key, JSON.stringify(value)),
    remove: () => host.deleteMacosPrivateKeychainValue(...key),
  };
}

// The form has two independent ways to pair. Always use the field names
// of the submitted page, never guess whether a string is a command or a key.
// A pasted command is data only. No shell, clipboard access or logging.
function manualConnection(key, address) {
  const token = key.trim();
  check(/^[A-Za-z0-9._~+/=-]+$/.test(token), 'invalid_key');
  const match = address.trim().match(/^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/mcp\/?$/i);
  check(match && Number(match[1]) > 0 && Number(match[1]) <= 65535, 'invalid_address');
  return { port:Number(match[1]), token };
}

export function parseCommand(text) {
  // Password controls remove newlines. Locate the second command first,
  // including when its first word is adjacent to an unquoted token.
  const split = text.search(/codex\s+mcp\s+add\b/i);
  check(split > 0, 'invalid_command');
  const assignment = text.slice(0, split)
    .match(/(?:^|\s)METAPILOT_TOKEN\s*=\s*["']?([A-Za-z0-9._~+/=-]+)["']?(?=\s|;|&|$)/);
  const address = text.slice(split)
    .match(/--url(?:\s+|=)["']?(http:\/\/(?:127\.0\.0\.1|localhost):\d+\/mcp\/?)(?=$|[\s'"])/i);
  check(assignment && address, 'invalid_command');
  return manualConnection(assignment[1], address[1]);
}

// Keep the two screens separate even on validation errors. A mode switch
// never authenticates, reuses entered values or requests Keychain access.
export function connectionPage(host, nonce, manual, error) {
  const secret = {type:'password', required:true, autocomplete:'new-password', maxLength:4096};
  return host.renderLocalFormPage({
    title: 'Подключить Edits',
    description: manual
      ? 'Данные подключения находятся в Edits → Settings → Automation.'
      : 'В Edits откройте Settings → Automation. Включите Enable Automation Server. В разделе Connect an AI Client → Codex скопируйте обе строки.',
    ...(error ? {notice:{tone:'error',text:error}} : {}),
    sections: [
      {fields:manual ? [
        {...secret, name:'key', label:'Ключ'},
        {name:'address', label:'Адрес сервера', type:'url', required:true, maxLength:128},
      ] : [
        {...secret, name:'command', label:'Команда из Edits'},
      ]},
      {paragraphs:['Сохранять данные в браузере не нужно – подключение будет сохранено отдельно на этом устройстве. Если браузер предложит сохранить данные, выберите «Нет, спасибо».']},
    ],
    form:{action:manual ? '/manual' : '/connect', nonce, actions:[
      {label:'Подключить', name:'decision', value:'save'},
      {label:manual ? 'Вставить команду' : 'Ввести вручную', name:'decision',
        value:manual ? 'command' : 'manual', variant:'secondary', formNoValidate:true},
      {label:'Отмена', name:'decision', value:'cancel', variant:'secondary', formNoValidate:true},
    ]},
  });
}

export async function configure(host, vault, {
  verify = connect, lifetime = 300000,
} = {}) {
  // Only configure hands a window to the user. The OS allocates the port
  // while binding, so neither a guessed port nor a setup link goes via chat.
  // The initial navigation and the form POST have independent random IDs.
  const route = '/setup/' + randomBytes(24).toString('hex');
  const nonce = randomBytes(24).toString('hex');
  // Check compatibility with the host's declarative renderer before
  // opening the browser. Neither screen contains entered values.
  const initialPage = connectionPage(host, nonce, false);
  const manualPage = connectionPage(host, nonce, true);
  const {promise, resolve, reject} = Promise.withResolvers();
  let origin, loaded = false, busy = false, finished = false;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    function html(code, body) {
      res.writeHead(code, {'Content-Type':'text/html; charset=utf-8'}).end(body);
    }
    const h = req.headers;
    const manual = req.url === '/manual';
    if (busy || finished || req.socket.remoteAddress !== '127.0.0.1' ||
        h.host !== new URL(origin).host || (req.method === 'POST' ? !manual && req.url !== '/connect' : req.url !== route) ||
        h['sec-fetch-mode'] !== 'navigate' || h['sec-fetch-dest'] !== 'document') return res.writeHead(404).end();
    // The system browser navigates directly. Reject third-party navigation
    // before it can consume the single-use path or obtain a form nonce.
    if (req.method === 'GET') {
      if (loaded || !['none','same-origin'].includes(h['sec-fetch-site']))
        return res.writeHead(403).end();
      loaded = true;
      return html(200, initialPage);
    }
    // A native navigation under no-referrer can have opaque Origin. Require
    // same-origin browser metadata, exact route, nonce and Host in either case.
    if (!loaded || req.method !== 'POST' || h['sec-fetch-site'] !== 'same-origin' ||
        ![origin, 'null'].includes(h.origin) ||
        h['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded')
      return res.writeHead(403).end();
    busy = true;
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        body += part;
        if (body.length > 16384) return res.writeHead(413).end();
      }
      const form = new URLSearchParams(body);
      const decision = form.get('decision');
      if (form.get('nonce') !== nonce || !['save','cancel','command','manual'].includes(decision))
        return res.writeHead(403).end();
      if (decision === 'manual') return html(200, manualPage);
      if (decision === 'command') return html(200, initialPage);
      if (decision === 'cancel') {
        finished = true;
        html(200, host.renderLocalFormMessage('Подключение отменено', 'Настройки не изменились. Вкладку можно закрыть.'));
        return resolve({ configured: false, cancelled: true });
      }
      let value, client;
      try {
        value = manual
          ? manualConnection(form.get('key') ?? '', form.get('address') ?? '')
          : parseCommand(form.get('command') ?? '');
        client = await verify(value);
      } catch (err) {
        let message = 'Проверьте, что Edits открыт и сервер автоматизации включён.';
        if (err.message === 'access_denied') message = manual
          ? 'Edits отклонил ключ. Скопируйте его заново.'
          : 'Edits отклонил подключение. Скопируйте свежую команду Codex.';
        if (err.message === 'invalid_key') message = 'Вставьте ключ из Edits.';
        if (err.message === 'invalid_address') message = 'Скопируйте адрес сервера целиком, включая порт и /mcp.';
        if (!manual && ['invalid_command','invalid_key','invalid_address'].includes(err.message))
          message = 'Скопируйте обе строки из раздела Codex в Edits.';
        return html(422, connectionPage(host, nonce, manual, message));
      }
      // Expiry during network verification must not replace the previous key.
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      await vault.save(value);
      html(200, host.renderLocalFormMessage('Edits подключён', 'Вкладку можно закрыть.', 'success'));
      resolve({configured:true, toolCount:client.tools.size});
    } catch {
      html(500, host.renderLocalFormMessage('Не удалось сохранить подключение', 'Проверьте доступ к Связке ключей. Вкладку можно закрыть.', 'error'));
      reject(new Fault('setup_failed'));
    } finally { busy = false; }
  });
  server.on('clientError', (_e, socket) => socket.destroy());
  await new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', ready);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  const timer = setTimeout(() => { finished = true; reject(new Fault('setup_expired')); }, lifetime);
  try {
    // One foreground handoff via the trusted host, including on macOS.
    // An OS acknowledgement does not mean the user submitted the form.
    // A late opener error cannot invalidate an already loaded page. Keep
    // the timeout and submit observers live even during the OS handoff.
    const open = async () => {
      try { await host.openBrowser(origin + route); }
      catch (err) {
        if (err.code !== 'BROWSER_OPEN_FAILED') throw err;
        if (!loaded) throw new Fault('setup_browser_unavailable');
      }
    };
    const [result] = await Promise.all([promise, open()]);
    return result;
  } finally {
    finished = true;
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

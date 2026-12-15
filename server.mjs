import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, root } from './config.mjs';
import { blankKnowledge, openStore } from './store.mjs';
import { createWhatsApp, HttpError, matchesSecret, validSignature } from './whatsapp.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);
const cookieName = 'portal_whats_session';
const pageSize = 2 * 1024 * 1024;

function json(res, value, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function rawBody(req, limit = 64_000) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new HttpError(413, 'La solicitud es demasiado grande.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(body) {
  try { return JSON.parse(body.toString('utf8')); }
  catch { throw new HttpError(400, 'Contenido JSON inválido.'); }
}

function knowledgeInput(input) {
  if (!Number.isSafeInteger(input?.version) || input.version < 1 || !input.content || !Array.isArray(input.content.faqs) || input.content.faqs.length > 20) {
    throw new HttpError(400, 'Revisa la guía y el límite de 20 preguntas.');
  }
  function field(value, limit, required = false) {
    if (typeof value !== 'string' || value.length > limit || value.includes('\0') || (required && !value.trim())) {
      throw new HttpError(400, 'Revisa los campos y sus límites de longitud.');
    }
    return value.trim();
  }
  const content = blankKnowledge();
  for (const key of ['services', 'terms', 'quoting', 'tone', 'humanSupport']) content[key] = field(input.content[key], 3000);
  content.faqs = input.content.faqs.map(item => ({ question: field(item?.question, 180, true), answer: field(item?.answer, 500, true) }));
  return { version: input.version, content };
}

function seedDemo(store) {
  store.seedDemo('a', { ...blankKnowledge(), services: 'Ramos de temporada, arreglos para eventos y entregas locales.',
    terms: 'Confirma disponibilidad y costo de entrega antes de aceptar el pedido.',
    quoting: 'Pregunta la fecha, la colonia de entrega y el presupuesto aproximado.',
    faqs: [{ question: '¿Hacen entregas?', answer: 'Sí, hacemos entregas locales. Compártenos tu colonia para confirmar la cobertura.' }] }, [
    { contact: '12025550150', name: 'Mariana Ortega', pending: true, minutes: 4, texts: ['Hola, busco un ramo para el cumpleaños de mi mamá.', '¡Hola, Mariana! Sí podemos ayudarte. ¿Para qué día lo necesitas?', 'Para mañana. ¿Puedo hablar con una persona para confirmar la entrega?'] },
    { contact: '12025550151', name: 'Diego Luna', texts: ['¿Tienen flores blancas disponibles esta semana?'], minutes: 23 },
    { contact: '12025550152', name: 'Renata Salas', texts: ['Gracias, el arreglo llegó perfecto.'], minutes: 75 },
  ]);
  store.seedDemo('b', { ...blankKnowledge(), services: 'Servicio preventivo, revisión de frenos y diagnóstico mecánico.',
    terms: 'Las reparaciones se cotizan después del diagnóstico.',
    quoting: 'Pregunta marca, modelo, año y qué problema presenta el vehículo.',
    faqs: [{ question: '¿Puedo agendar una revisión?', answer: 'Sí. Dinos qué vehículo tienes y qué horario te funciona.' }] }, [
    { contact: '12025550150', name: 'Mariana Ortega', minutes: 6, texts: ['Hola, ¿tienen cita para revisar los frenos de mi coche?'] },
    { contact: '12025550153', name: 'Javier Ríos', pending: true, minutes: 36, texts: ['Necesito hablar con una persona para confirmar el diagnóstico.'] },
    { contact: '12025550154', name: 'Andrea Ruiz', texts: ['¿Qué incluye el servicio preventivo?'], minutes: 91 },
  ]);
}

export function createPortal(config, { fetcher } = {}) {
  if (config.dbPath !== ':memory:') mkdirSync(dirname(config.dbPath), { recursive: true });
  const store = openStore(config);
  if (config.demo) seedDemo(store);
  const whatsapp = createWhatsApp(store, config, fetcher);
  const businesses = new Map(config.businesses.map(business => [business.id, business]));
  const attempts = new Map();
  const cache = new Map([...assets].map(([url, [file, type]]) => [url, { type, body: readFileSync(join(root, 'public', file)) }]));

  function rateLimit(req) {
    const now = Date.now();
    for (const [key, value] of attempts) if (value.expires <= now) attempts.delete(key);
    const key = req.socket.remoteAddress;
    const attempt = attempts.get(key) ?? { count: 0, expires: now + 5 * 60_000 };
    if (++attempt.count > 30 || (!attempts.has(key) && attempts.size >= 5000)) {
      throw new HttpError(429, 'Demasiados intentos. Vuelve a intentarlo en unos minutos.');
    }
    attempts.set(key, attempt);
  }

  function setCookie(res, token, maxAge) {
    res.setHeader('set-cookie', `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${config.demo ? '' : '; Secure'}`);
  }

  const server = createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const url = new URL(req.url, config.origin);
      const { pathname } = url;
      const method = req.method;
      const asset = cache.get(pathname);
      if (method === 'GET' && asset) {
        res.writeHead(200, { 'content-type': asset.type });
        return res.end(asset.body);
      }
      if (method === 'GET' && pathname === '/api/mode') return json(res, { demo: config.demo });
      if (!config.demo && pathname === '/api/whatsapp/webhook') {
        if (method === 'GET') {
          if (url.searchParams.get('hub.mode') !== 'subscribe' || !matchesSecret(url.searchParams.get('hub.verify_token'), config.verifyToken) ||
              !url.searchParams.has('hub.challenge')) throw new HttpError(403, 'Verificación inválida.');
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end(url.searchParams.get('hub.challenge'));
        }
        if (method === 'POST') {
          const body = await rawBody(req, pageSize);
          if (!validSignature(body, req.headers['x-hub-signature-256'], config.appSecret)) throw new HttpError(403, 'Firma inválida.');
          whatsapp.ingest(parseJson(body));
          return json(res, { ok: true });
        }
        throw new HttpError(405, 'Método no permitido.');
      }

      if (!pathname.startsWith('/api/')) throw new HttpError(404, 'Ruta no encontrada.');
      if (['POST', 'PUT'].includes(method) && (req.headers.origin !== config.origin ||
          !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))) {
        throw new HttpError(403, 'Solicitud no permitida.');
      }
      const token = req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${cookieName}=([0-9a-f]{64})(?:;|$)`))?.[1] ?? '';
      if (method === 'POST' && pathname === '/api/login') {
        rateLimit(req);
        const input = parseJson(await rawBody(req, 4000));
        const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
        const password = typeof input?.password === 'string' ? input.password : '';
        const businessId = email.length <= 254 && password.length <= 256 && store.authenticate(email, password);
        if (!businessId) throw new HttpError(401, 'Correo o contraseña incorrectos.');
        setCookie(res, store.startSession(businessId, token), 8 * 60 * 60);
        return json(res, { ok: true });
      }
      if (method === 'POST' && pathname === '/api/logout') {
        store.endSession(token);
        setCookie(res, '', 0);
        return json(res, { ok: true });
      }

      const business = businesses.get(store.session(token));
      if (!business) throw new HttpError(401, 'Inicia sesión para continuar.');
      if (method === 'GET' && pathname === '/api/session') {
        const { name, email, displayPhone } = business;
        return json(res, { name, email, displayPhone, demo: config.demo });
      }
      if (method === 'GET' && pathname === '/api/conversations') {
        return json(res, whatsapp.inbox(business.id, url.searchParams.get('before'), url.searchParams.get('pending') === '1'));
      }
      const conversation = pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})(\/messages|\/simulate)?$/);
      if (conversation) {
        const [, id, action] = conversation;
        if (method === 'GET' && !action) return json(res, whatsapp.thread(business.id, id, url.searchParams.get('before')));
        if (method === 'POST' && action === '/messages') return json(res, await whatsapp.send(business, id, parseJson(await rawBody(req))));
        if (method === 'POST' && action === '/simulate' && config.demo) {
          whatsapp.simulate(business.id, id, parseJson(await rawBody(req))?.body);
          return json(res, { ok: true });
        }
      }
      if (pathname === '/api/knowledge') {
        if (method === 'GET') return json(res, store.readKnowledge(business.id));
        if (method === 'PUT') {
          const { version, content } = knowledgeInput(parseJson(await rawBody(req, 120_000)));
          if (!store.saveKnowledge(business.id, version, content)) throw new HttpError(409, 'La guía cambió en otra sesión. Recarga antes de guardar.');
          return json(res, { version: version + 1, content });
        }
      }
      throw new HttpError(404, 'Ruta no encontrada.');
    } catch (error) {
      if (error instanceof HttpError) return json(res, { error: error.message }, error.status);
      console.error('Error del portal:', error.code ?? error.name);
      return json(res, { error: 'El portal no pudo completar la solicitud.' }, 500);
    }
  });
  server.once('close', () => store.db.close());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig({ demo: process.argv.includes('--demo') });
  const server = createPortal(config);
  server.listen(config.port, '127.0.0.1', () => console.log(`Portal: http://127.0.0.1:${config.port}`));
}

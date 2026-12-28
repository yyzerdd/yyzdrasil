import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './db.ts';
import { watch } from './jobs.ts';
import { scan, scanState } from './library.ts';
import { routes } from './routes.ts';
import { settings } from './settings.ts';
import { errText, log, now, UserError, VERSION } from './util.ts';

const app = Fastify({ trustProxy: process.env.TRUST_PROXY === 'true', bodyLimit: 256 * 1024 });
await app.register(cookie);

app.addHook('onRequest', async (req) => {
  // Browsers label requests that come from other sites. Those may look, never change anything.
  if (!['GET', 'HEAD'].includes(req.method) && req.headers['sec-fetch-site'] === 'cross-site') throw new UserError('Blocked a request from another site.', 403);
});
app.addHook('onSend', async (req, reply) => {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'same-origin');
  reply.header('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
});
app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
  if (err instanceof UserError) return reply.code(err.status).send({ error: err.message });
  if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
  log('Error on', req.method, req.url.split('?')[0], err.stack ?? errText(err));
  return reply.code(500).send({ error: 'Something broke on the server. The log has the details.' });
});

await app.register(routes);

const web = path.join(import.meta.dirname, '..', 'dist');
if (existsSync(path.join(web, 'index.html'))) {
  await app.register(fastifyStatic, { root: web, cacheControl: false, setHeaders: (res, p) => {
    res.header('cache-control', p.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
  } });
  app.setNotFoundHandler((req, reply) =>
    req.method === 'GET' && !req.url.startsWith('/api/') ? reply.sendFile('index.html') : reply.code(404).send({ error: 'Not found.' }));
} else {
  log('The web page is not built yet. Run: npm run build');
}

const port = Number(process.env.PORT || 5056);
await app.listen({ port, host: process.env.HOST || '0.0.0.0' });
log(`yyzdrasil ${VERSION} is running at http://localhost:${port} (data in ${DATA_DIR})`);

void watch();
void scan();
setInterval(() => {
  const h = settings().library.scanHours;
  if (h && now() - scanState.finishedAt > h * 3600e3) void scan();
}, 10 * 60e3).unref();

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { void app.close().finally(() => process.exit(0)); });

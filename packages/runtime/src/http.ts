import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type Express, type Response } from 'express';
import { metrics, type Sensors } from './metrics';
import { bindHost, ports, type Service } from '@library/contracts';

export function log(service: string, event: string, fields: Record<string, string | number> = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), service, event, ...fields }));
}

export function errorCode(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') return error.code;
  return 'UNKNOWN';
}

export function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } });
}

export function httpApp(service: Service, ready: () => Promise<unknown>, sensors?: Sensors) {
  const app = express();
  app.disable('x-powered-by');
  const { observe, registry } = metrics(service, sensors);
  app.get('/metrics', async (_req, res) => {
    res.set('Content-Type', registry.contentType).send(await registry.metrics());
  });
  app.use((req, res, next) => {
    const incoming = req.get('x-request-id');
    const requestId = incoming && /^[a-zA-Z0-9_-]{1,64}$/.test(incoming) ? incoming : randomUUID();
    const start = performance.now();
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('Cache-Control', 'no-store');
    res.on('finish', () => {
      // Only the registered Express template is a metric label. Never use the URL or IDs.
      const route = req.route?.path ?? 'unmatched';
      const duration = performance.now() - start;
      observe(req.method, route, res.statusCode, duration / 1000);
      log(service, 'http.request', {
        requestId,
        method: req.method,
        route,
        status: res.statusCode,
        durationMs: Math.round(duration),
      });
    });
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.get('/health/live', (_req, res) => res.json({ status: 'alive' }));
  app.get('/health/ready', async (_req, res) => {
    try {
      await ready();
      res.json({ status: 'ready' });
    } catch {
      fail(res, 503, 'NOT_READY', 'Dependency unavailable');
    }
  });
  return app;
}

export function finish(app: Express, service: Service) {
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof URIError) return fail(res, 400, 'INVALID_PATH', 'Malformed URL encoding');
    if (error.status === 413) return fail(res, 413, 'BODY_TOO_LARGE', 'Request too large');
    if (error.status === 415) return fail(res, 415, 'INVALID_ENCODING', 'Unsupported encoding');
    if (error.status === 400) return fail(res, 400, 'INVALID_BODY', 'Invalid JSON body');
    const code = errorCode(error);
    log(service, 'http.error', { requestId: String(res.getHeader('X-Request-Id')), code });
    if (/^(08|57P0[123]|53300|57014|42P01|ECONN|ETIMEDOUT|EPIPE)/.test(code)
        || (error instanceof Error && /timeout|connection terminated/i.test(error.message))) {
      return fail(res, 503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    }
    fail(res, 500, 'INTERNAL_ERROR', 'Unexpected server error');
  };
  app.use((_req, res) => fail(res, 404, 'NOT_FOUND', 'Route not found'));
  app.use(handleError);
  return app;
}

export function serve(service: Service, app: Express, close: () => Promise<void>) {
  const port = ports[service];
  const server = app.listen(port, bindHost(), (error?: Error) => {
    if (error) {
      log(service, 'server.failed', { code: errorCode(error) });
      process.exitCode = 1;
      void close();
      return;
    }
    log(service, 'server.listening', { port });
  });
  let closing = false;
  function shutdown() {
    if (closing) return;
    closing = true;
    log(service, 'server.stopping');
    const deadline = setTimeout(() => server.closeAllConnections(), 5000);
    deadline.unref();
    server.close(async () => {
      clearTimeout(deadline);
      await close();
      log(service, 'server.stopped');
    });
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

import type { NextFunction, Request, Response } from 'express';
import { log, newRef } from './log.js';

declare global {
  namespace Express {
    interface Request {
      /** reference for this request: in the logs, in the X-Request-Id header and in error messages */
      ref: string;
    }
  }
}

const SLOW_MS = 3000;
export const pathOf = (req: Request) => req.originalUrl.split('?')[0];

/** Gives every request a reference and writes one log line when it ends */
export function requestLog(req: Request, res: Response, next: NextFunction) {
  const start = process.hrtime.bigint();
  req.ref = newRef();
  res.set('X-Request-Id', req.ref);
  let done = false;
  const end = (aborted: boolean) => {
    if (done) return;
    done = true;
    const ms = Math.round(Number(process.hrtime.bigint() - start) / 1e6);
    const path = pathOf(req);
    if (path === '/api/health' && res.statusCode < 400) return;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 || ms > SLOW_MS || aborted ? 'warn' : 'info';
    log(level, 'request', { ref: req.ref, method: req.method, path, query: Object.keys(req.query ?? {}).join(',') || undefined, status: res.statusCode, ms,
      slow: ms > SLOW_MS || undefined, aborted: aborted || undefined, user: req.user?.id, role: req.user?.role, reason: res.locals.reason });
  };
  res.on('finish', () => end(false));
  res.on('close', () => end(!res.writableFinished));
  next();
}

export function secureHeaders(_req: Request, res: Response, next: NextFunction) {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
  next();
}

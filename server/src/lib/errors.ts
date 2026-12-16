import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './http.js';
import { log, redact } from './log.js';
import { recordProblem } from './problems.js';
import { pathOf } from './requests.js';

/** Plain messages for the unique rules people actually hit */
const DUPLICATE: Record<string, string> = {
  items_name_unique: 'An item with this name already exists',
  items_code_key: 'An item with this code already exists',
  goods_types_code_key: 'A goods type with this code already exists',
  goods_types_name_key: 'A goods type with this name already exists',
  units_code_key: 'A unit with this code already exists',
  item_categories_name_key: 'A category with this name already exists',
  payment_terms_name_key: 'A payment term with this name already exists',
  clients_code_key: 'A customer with this code already exists',
  sites_code_key: 'A site with this code already exists',
  vendors_code_key: 'A vendor with this code already exists',
  employees_code_key: 'An employee with this code already exists',
};

const DB_DOWN = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', '57P01', '57P02', '57P03', '53300', '08000', '08001', '08003', '08006'];
const dbDown = (err: any) => DB_DOWN.includes(err?.code) || /timeout exceeded when trying to connect|Connection terminated|Query read timeout/i.test(err?.message ?? '');

/** What the person sees. `keep` marks the ones that point to a bug or an outage rather than a mistake in what was entered. */
function explain(err: any): { status: number; message: string; details?: unknown; keep?: boolean } {
  if (err instanceof HttpError) return { status: err.status, message: err.message, details: err.details, keep: err.status >= 500 };
  if (err?.type === 'entity.parse.failed') return { status: 400, message: 'Malformed JSON body' };
  if (err?.type === 'entity.too.large') return { status: 413, message: 'The file is too large' };
  if (err?.type === 'request.aborted') return { status: 400, message: 'The request was cut off' };
  if (err instanceof URIError) return { status: 400, message: 'Invalid address' };
  if (err?.code === '23505') return { status: 409, message: DUPLICATE[err.constraint] ?? 'Duplicate value: ' + (err.detail ?? '') };
  if (err?.code === '23503') return { status: 409, message: 'Linked record missing or record is in use: ' + (err.detail ?? '') };
  if (['40P01', '40001'].includes(err?.code)) return { status: 409, message: 'Someone else was changing this at the same moment. Please try again.', keep: true };
  // the server should have checked these first, so they are worth a look
  if (['23514', '22P02', '23502', '22007', '22008', '22003'].includes(err?.code)) return { status: 400, message: 'Invalid data: ' + (err.message ?? ''), keep: true };
  if (dbDown(err)) return { status: 503, message: 'The service is not responding right now. Please try again in a minute.', keep: true };
  return { status: 500, message: 'Something went wrong on our side.', keep: true };
}

export async function errorHandler(err: any, req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(err);
  const { status, message, details, keep } = explain(err);
  const ref = req.ref;
  res.locals.reason = message;
  if (keep) {
    log('error', 'failure', { ref, method: req.method, path: pathOf(req), status, user: req.user?.id, code: err?.code, message: err?.message, stack: err?.stack });
    // saved before answering: a serverless host may pause the process as soon as the answer is sent
    await recordProblem({ source: 'SERVER', message: err?.message || message, stack: err?.stack, method: req.method, path: pathOf(req), status, code: err?.code,
      user_id: req.user?.id, user_agent: req.get('user-agent'), ref,
      details: { query: redact(req.query), body: redact(req.body), db: err?.table ? { table: err.table, column: err.column, constraint: err.constraint } : undefined } });
  }
  res.status(status).json({ error: status >= 500 ? `${message} Reference: ${ref}` : message, details, ref });
}

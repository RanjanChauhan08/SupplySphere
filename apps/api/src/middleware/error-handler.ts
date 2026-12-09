import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

interface PgError {
  code?: string;
  constraint?: string;
  message?: string;
}

/** The database is unreachable or restarting: a temporary condition the client should retry (INC-4). */
const DB_UNAVAILABLE = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08001',
  '08003',
  '08006',
]);
const isDbUnavailable = (err: PgError) =>
  (err.code !== undefined && DB_UNAVAILABLE.has(err.code)) ||
  /Connection terminated|timeout exceeded when trying to connect/i.test(err.message ?? '');

/** Maps database constraint violations to safe, useful API errors. */
function fromPostgres(err: PgError): AppError | null {
  if (isDbUnavailable(err))
    return new AppError(
      503,
      'SERVICE_UNAVAILABLE',
      'The service is temporarily unavailable. Please try again in a moment; nothing was changed.',
    );
  // Database backstops for the marketplace's core invariants (normally caught earlier with a clearer message).
  if (err.code === '23514' && err.constraint === 'stock_not_oversold')
    return new AppError(409, 'OUT_OF_STOCK', 'Sorry, there is not enough stock for one of the items.');
  if (err.code === '23514' && err.constraint === 'stock_levels_on_hand_check')
    return new AppError(409, 'BELOW_RESERVED', 'Stock cannot go below zero.');
  if (err.code === '23514' && err.constraint === 'discount_cap')
    return new AppError(422, 'DISCOUNT_EXHAUSTED', 'This discount code has been fully used.');
  if (err.code === '23514' && err.constraint === 'payments_refund_cap')
    return new AppError(409, 'REFUND_EXCEEDS_PAYMENT', 'Refunds cannot exceed the amount paid.');
  if (err.code === '23505' && err.constraint === 'refunds_one_per_return')
    return new AppError(409, 'REFUND_EXISTS', 'This return already has a refund.');
  if (err.code === '23505' && err.constraint === 'payments_one_success_per_order')
    return new AppError(409, 'ALREADY_PAID', 'This order has already been paid.');
  if (err.code === '23505' && err.constraint === 'reviews_order_item_id_key')
    return new AppError(409, 'ALREADY_REVIEWED', 'You have already reviewed this purchase.');
  if (err.code === '23505' && /sellers_(slug|display_name|gstin)_key/.test(err.constraint ?? ''))
    return new AppError(409, 'SELLER_DETAILS_TAKEN', 'Another seller already uses this name, address or GSTIN.', {
      constraint: err.constraint,
    });
  if (err.code === '23505' && err.constraint === 'skus_seller_id_sku_code_key')
    return new AppError(409, 'SKU_CODE_TAKEN', 'You already have a variant with this SKU code.');
  if (err.code === '23503' && /category_id_fkey/.test(err.constraint ?? ''))
    return new AppError(422, 'UNKNOWN_CATEGORY', 'Choose an existing category.');
  switch (err.code) {
    case '23505':
      return new AppError(409, 'ALREADY_EXISTS', 'A record with these details already exists.', { constraint: err.constraint });
    case '23503':
      return new AppError(422, 'INVALID_REFERENCE', 'A referenced record does not exist.');
    case '23514':
      return new AppError(422, 'CONSTRAINT_VIOLATION', 'The request breaks a business rule.', { constraint: err.constraint });
    case '22P02':
      return new AppError(400, 'VALIDATION_ERROR', 'A value has the wrong format.');
    case '40001':
    case '40P01':
      return new AppError(409, 'CONCURRENT_UPDATE', 'Another request changed this record at the same time. Please retry.');
    default:
      return null;
  }
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: { code: 'ROUTE_NOT_FOUND', message: 'This endpoint does not exist.', requestId: req.requestId } });
};

/** Every error leaves in one shape. Stack traces and internals are logged, never returned. */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let appErr: AppError | null = err instanceof AppError ? err : fromPostgres(err as PgError);

  if (!appErr && (err as { type?: string }).type === 'entity.parse.failed') {
    appErr = new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (!appErr && (err as { type?: string }).type === 'entity.too.large') {
    appErr = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }

  if (!appErr) {
    logger.error({ requestId: req.requestId, err: { message: (err as Error).message, stack: (err as Error).stack } }, 'unhandled error');
    res
      .status(500)
      .json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.', requestId: req.requestId } });
    return;
  }

  if (appErr.status >= 500) logger.error({ requestId: req.requestId, code: appErr.code }, appErr.message);
  if (appErr.status === 503) res.setHeader('Retry-After', '5');
  const { fields, ...rest } = appErr.details ?? {};
  res.status(appErr.status).json({
    error: {
      code: appErr.code,
      message: appErr.message,
      requestId: req.requestId,
      ...(fields ? { fields } : {}),
      ...(Object.keys(rest).length ? { details: rest } : {}),
    },
  });
};

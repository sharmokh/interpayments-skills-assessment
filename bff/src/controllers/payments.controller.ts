import crypto from 'crypto';
import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from '../types';
import { config } from '../config';
import { fetchFromPaymentsApi, proxyGet, proxyPost } from '../services/paymentsApiProxy';
import { ResponseCache } from '../services/responseCache';

const paymentListCache = new ResponseCache<unknown>(config.paymentListCacheTtlMs);

function tenantPrefix(apiKey: string): string {
  return `${crypto.createHash('sha256').update(apiKey).digest('hex')}:`;
}

function listCacheKey(apiKey: string, query: URLSearchParams): string {
  const normalized = new URLSearchParams(query);
  normalized.sort();
  return `${tenantPrefix(apiKey)}${normalized.toString()}`;
}

export async function fetchPayments(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const query = new URLSearchParams(req.query as Record<string, string>);
  const cacheKey = req.apiKey ? listCacheKey(req.apiKey, query) : undefined;
  if (cacheKey) {
    const cached = paymentListCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }
  }

  try {
    const queryString = query.toString();
    const { status, body } = await fetchFromPaymentsApi(req, `/payments${queryString ? `?${queryString}` : ''}`);
    if (status === 200 && cacheKey) {
      paymentListCache.set(cacheKey, body);
    }
    res.status(status).json(body);
  } catch (err) {
    next(err);
  }
}

export async function fetchPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  await proxyGet(req, res, `/payments/${encodeURIComponent(String(req.params.id))}`);
}

export async function createPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  await proxyPost(req, res, '/payments');
  if (req.apiKey) {
    paymentListCache.deleteByPrefix(tenantPrefix(req.apiKey));
  }
}

export async function refundPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  await proxyPost(req, res, `/payments/${encodeURIComponent(String(req.params.id))}/refund`);
  if (req.apiKey) {
    paymentListCache.deleteByPrefix(tenantPrefix(req.apiKey));
  }
}

import { config } from '../config';
import { SurchargeServiceQuote, UpstreamError } from '../types';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestQuoteOnce(merchantId: string, amount: number, bin: string): Promise<SurchargeServiceQuote> {
  let response: Response;
  try {
    response = await fetch(new URL('/v1/quotes', config.surchargeServiceUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchantId, amount, bin }),
      signal: AbortSignal.timeout(config.surchargeTimeoutMs),
    });
  } catch (err) {
    console.error(`Surcharge service request failed: merchantId=${merchantId} error=${err}`);
    throw new UpstreamError(503, 'Surcharge service unavailable');
  }

  let body: any;
  try {
    body = await response.json();
  } catch {
    throw new UpstreamError(503, 'Surcharge service unavailable');
  }

  if (!response.ok) {
    const status = response.status >= 500 ? 503 : response.status;
    throw new UpstreamError(status, body?.error ?? 'Surcharge quote failed');
  }
  return body;
}

export async function fetchQuote(merchantId: string, amount: number, bin: string): Promise<SurchargeServiceQuote> {
  try {
    return await requestQuoteOnce(merchantId, amount, bin);
  } catch (err) {
    if (err instanceof UpstreamError && err.status >= 500) {
      await delay(config.surchargeRetryDelayMs);
      return requestQuoteOnce(merchantId, amount, bin);
    }
    throw err;
  }
}

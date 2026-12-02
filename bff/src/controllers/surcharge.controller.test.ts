import request from 'supertest';
import { Express } from 'express';

const API_KEY = 'sk_test_harbor_8d1e6b03c7';

const HARBOR = { id: 'mer_002', name: 'Harbor Dental Group', currency: 'USD', surchargeRate: 2.5 };

const QUOTE = {
  merchantId: 'mer_002',
  currency: 'USD',
  network: 'VISA',
  cardType: 'CREDIT',
  surchargeable: true,
  rate: 2.5,
  amount: 100,
  surcharge: 2.5,
  total: 102.5,
};

let app: Express;
let fetchMock: jest.Mock;

function fetchResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(async () => {
  // fresh modules so the merchant cache starts empty
  jest.resetModules();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});

  fetchMock = jest.fn(async (url: URL) =>
    url.pathname === '/api/merchants/me' ? fetchResponse(200, HARBOR) : fetchResponse(200, QUOTE),
  );
  global.fetch = fetchMock as unknown as typeof fetch;

  app = (await import('../app')).default;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('POST /api/surcharge/quote', () => {
  it('asks the surcharge service to quote for the merchant behind the API key', async () => {
    await request(app).post('/api/surcharge/quote').set('X-Api-Key', API_KEY).send({ amount: 100, bin: '41111111' });

    const [url, opts] = fetchMock.mock.calls[1];
    expect(String(url)).toBe('http://localhost:9000/v1/quotes');
    expect(JSON.parse((opts as RequestInit).body as string)).toEqual({ merchantId: 'mer_002', amount: 100, bin: '41111111' });
  });

  it('returns the quote without merchantId and currency', async () => {
    const res = await request(app)
      .post('/api/surcharge/quote')
      .set('X-Api-Key', API_KEY)
      .send({ amount: 100, bin: '41111111' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      network: 'VISA',
      cardType: 'CREDIT',
      surchargeable: true,
      rate: 2.5,
      amount: 100,
      surcharge: 2.5,
      total: 102.5,
    });
  });

  it('looks the merchant up once per API key', async () => {
    await request(app).post('/api/surcharge/quote').set('X-Api-Key', API_KEY).send({ amount: 100, bin: '41111111' });
    await request(app).post('/api/surcharge/quote').set('X-Api-Key', API_KEY).send({ amount: 50, bin: '41111111' });

    const merchantLookups = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/merchants/me'));
    expect(merchantLookups).toHaveLength(1);
  });

  it.each([
    [{ amount: 0, bin: '41111111' }],
    [{ amount: -5, bin: '41111111' }],
    [{ amount: '100', bin: '41111111' }],
    [{ amount: 100, bin: '4111' }],
    [{ amount: 100, bin: '4111abcd' }],
    [{}],
  ])('returns 400 for %j without calling upstream', async (body) => {
    const res = await request(app).post('/api/surcharge/quote').set('X-Api-Key', API_KEY).send(body);

    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries once on a transient surcharge service failure and succeeds', async () => {
    let quoteAttempts = 0;
    fetchMock.mockImplementation(async (url: URL) => {
      if (url.pathname === '/api/merchants/me') return fetchResponse(200, HARBOR);
      quoteAttempts += 1;
      if (quoteAttempts === 1) throw new TypeError('fetch failed');
      return fetchResponse(200, QUOTE);
    });

    const res = await request(app)
      .post('/api/surcharge/quote')
      .set('X-Api-Key', API_KEY)
      .send({ amount: 100, bin: '41111111' });

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(102.5);
    expect(quoteAttempts).toBe(2);
  });

  it('returns 503 without crashing when the surcharge service stays unreachable', async () => {
    fetchMock.mockImplementation(async (url: URL) => {
      if (url.pathname === '/api/merchants/me') return fetchResponse(200, HARBOR);
      throw new TypeError('fetch failed');
    });

    const res = await request(app)
      .post('/api/surcharge/quote')
      .set('X-Api-Key', API_KEY)
      .send({ amount: 100, bin: '41111111' });

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'Surcharge service unavailable' });
  });

  it('returns 503 when the surcharge service returns non-JSON error output', async () => {
    fetchMock.mockImplementation(async (url: URL) => {
      if (url.pathname === '/api/merchants/me') return fetchResponse(200, HARBOR);
      return new Response('<html>502 Bad Gateway</html>', { status: 502 });
    });

    const res = await request(app)
      .post('/api/surcharge/quote')
      .set('X-Api-Key', API_KEY)
      .send({ amount: 100, bin: '41111111' });

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'Surcharge service unavailable' });
  });

  it('returns 502 when the payments API is unreachable during merchant lookup', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));

    const res = await request(app)
      .post('/api/surcharge/quote')
      .set('X-Api-Key', API_KEY)
      .send({ amount: 100, bin: '41111111' });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Payments API unavailable' });
  });
});

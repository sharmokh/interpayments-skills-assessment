import request from 'supertest';
import { Express } from 'express';

const API_KEY = 'sk_test_harbor_8d1e6b03c7';
const OTHER_API_KEY = 'sk_test_blueridge_4f9c2a71e0';
const EMPTY_PAGE = { items: [], page: 1, pageSize: 25, totalCount: 0 };

let app: Express;
let fetchMock: jest.Mock;

function fetchResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(async () => {
  // fresh modules so the list cache starts empty
  jest.resetModules();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});

  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;

  app = (await import('../app')).default;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GET /api/payments', () => {
  it('returns 401 when the API key is missing', async () => {
    const res = await request(app).get('/api/payments');

    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the API key and query string to the payments API', async () => {
    fetchMock.mockResolvedValueOnce(fetchResponse(200, EMPTY_PAGE));

    const res = await request(app).get('/api/payments?page=2&pageSize=10').set('X-Api-Key', API_KEY);

    expect(res.status).toBe(200);
    const [url, opts] = fetchMock.mock.calls[0];
    const headers = (opts as RequestInit).headers as Record<string, string>;
    expect(String(url)).toBe('http://localhost:5080/api/payments?page=2&pageSize=10');
    expect(headers['X-Api-Key']).toBe(API_KEY);
  });

  it('serves a repeat request from the cache', async () => {
    fetchMock.mockResolvedValueOnce(fetchResponse(200, EMPTY_PAGE));

    await request(app).get('/api/payments?page=1').set('X-Api-Key', API_KEY);
    const res = await request(app).get('/api/payments?page=1').set('X-Api-Key', API_KEY);

    expect(res.body).toEqual(EMPTY_PAGE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('isolates cached payment lists by API key', async () => {
    const harborPage = { items: [{ id: 'pay_harbor' }], page: 1, pageSize: 25, totalCount: 1 };
    const blueRidgePage = { items: [{ id: 'pay_blueridge' }], page: 1, pageSize: 25, totalCount: 1 };
    fetchMock
      .mockResolvedValueOnce(fetchResponse(200, harborPage))
      .mockResolvedValueOnce(fetchResponse(200, blueRidgePage));

    const first = await request(app).get('/api/payments?page=1').set('X-Api-Key', API_KEY);
    const second = await request(app).get('/api/payments?page=1').set('X-Api-Key', OTHER_API_KEY);

    expect(first.body).toEqual(harborPage);
    expect(second.body).toEqual(blueRidgePage);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not serve cached payments to an invalid API key', async () => {
    const harborPage = { items: [{ id: 'pay_harbor' }], page: 1, pageSize: 25, totalCount: 1 };
    fetchMock
      .mockResolvedValueOnce(fetchResponse(200, harborPage))
      .mockResolvedValueOnce(fetchResponse(401, { error: 'Invalid API key' }));

    await request(app).get('/api/payments?page=1').set('X-Api-Key', API_KEY);
    const unauthorized = await request(app).get('/api/payments?page=1').set('X-Api-Key', 'sk_invalid');

    expect(unauthorized.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('POST /api/payments', () => {
  it('clears only the calling merchant cache', async () => {
    const harborPage = { items: [{ id: 'pay_harbor' }], page: 1, pageSize: 25, totalCount: 1 };
    const blueRidgePage = { items: [{ id: 'pay_blueridge' }], page: 1, pageSize: 25, totalCount: 1 };
    fetchMock
      .mockResolvedValueOnce(fetchResponse(200, harborPage))
      .mockResolvedValueOnce(fetchResponse(200, blueRidgePage))
      .mockResolvedValueOnce(fetchResponse(201, { id: 'pay_1', status: 'APPROVED' }))
      .mockResolvedValueOnce(fetchResponse(200, harborPage));

    await request(app).get('/api/payments').set('X-Api-Key', API_KEY);
    await request(app).get('/api/payments').set('X-Api-Key', OTHER_API_KEY);
    await request(app).post('/api/payments').set('X-Api-Key', API_KEY).send({ amount: 10 });
    await request(app).get('/api/payments').set('X-Api-Key', API_KEY);
    await request(app).get('/api/payments').set('X-Api-Key', OTHER_API_KEY);

    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe('POST /api/payments/:id/refund', () => {
  it('invalidates the calling merchant cached list', async () => {
    fetchMock
      .mockResolvedValueOnce(fetchResponse(200, EMPTY_PAGE))
      .mockResolvedValueOnce(fetchResponse(200, { id: 'pay_1', status: 'REFUNDED' }))
      .mockResolvedValueOnce(fetchResponse(200, EMPTY_PAGE));

    await request(app).get('/api/payments').set('X-Api-Key', API_KEY);
    await request(app).post('/api/payments/pay_1/refund').set('X-Api-Key', API_KEY);
    await request(app).get('/api/payments').set('X-Api-Key', API_KEY);

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('GET /api/payments/:id', () => {
  it('passes a 404 from the payments API through', async () => {
    fetchMock.mockResolvedValueOnce(fetchResponse(404, { title: 'Not Found', status: 404 }));

    const res = await request(app).get('/api/payments/pay_missing').set('X-Api-Key', API_KEY);

    expect(res.status).toBe(404);
  });

  it('returns 502 when the payments API is unreachable', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));

    const res = await request(app).get('/api/payments/pay_1').set('X-Api-Key', API_KEY);

    expect(res.status).toBe(502);
  });
});

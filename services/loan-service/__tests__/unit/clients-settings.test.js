/**
 * HTTP client error mapping and environment parsing.
 */
const { createClients, UpstreamError } = require('../../src/clients');
const { intFromEnv } = require('../../src/config/settings');

const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body
});

function clientsWith(fetchImpl) {
  return createClients({
    memberUrl: 'http://member-service:3001',
    catalogUrl: 'http://catalog-service:3002',
    timeoutMs: 1000,
    fetchImpl
  });
}

describe('createClients', () => {
  test('getBook returns the data field', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(200, { success: true, data: { id: 8 } }));
    await expect(clientsWith(fetchImpl).getBook(8)).resolves.toEqual({ id: 8 });
    expect(fetchImpl.mock.calls[0][0]).toBe('http://catalog-service:3002/api/books/8');
  });

  test('takeCopy is a POST to the internal route', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(200, { bookId: 8 }));
    await clientsWith(fetchImpl).takeCopy(8);
    expect(fetchImpl.mock.calls[0][0]).toBe('http://catalog-service:3002/internal/books/8/take-copy');
    expect(fetchImpl.mock.calls[0][1].method).toBe('POST');
  });

  test('a 409 (no copies) is passed on as 409', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(409, { error: 'No copies available' }));
    await expect(clientsWith(fetchImpl).takeCopy(8)).rejects.toMatchObject({ status: 409, message: 'No copies available' });
  });

  test('a 404 member is passed on as 404', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(404, { error: 'Member not found' }));
    await expect(clientsWith(fetchImpl).getMember(999)).rejects.toMatchObject({ status: 404 });
  });

  test('an upstream 500 becomes 502 Bad Gateway', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(500, {}));
    const err = await clientsWith(fetchImpl).getMember(1).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.status).toBe(502);
    expect(err.message).toBe('member-service returned 500');
  });

  test('a network failure becomes 503 unreachable', async () => {
    const fetchImpl = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(clientsWith(fetchImpl).returnCopy(8)).rejects.toMatchObject({
      status: 503,
      message: 'catalog-service unreachable'
    });
  });

  test('a response that is not JSON still produces an error message', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({ ok: false, status: 404, json: async () => { throw new Error('no json'); } });
    await expect(clientsWith(fetchImpl).getBook(8)).rejects.toMatchObject({ status: 404, message: 'catalog-service returned 404' });
  });
});

describe('intFromEnv', () => {
  afterEach(() => { delete process.env.TEST_LIMIT; });

  test('uses the fallback when unset', () => {
    expect(intFromEnv('TEST_LIMIT', 14)).toBe(14);
  });

  test('reads a valid number', () => {
    process.env.TEST_LIMIT = '21';
    expect(intFromEnv('TEST_LIMIT', 14)).toBe(21);
  });

  test('refuses nonsense instead of silently using it', () => {
    process.env.TEST_LIMIT = 'two weeks';
    expect(() => intFromEnv('TEST_LIMIT', 14)).toThrow('TEST_LIMIT must be a positive whole number');
  });
});

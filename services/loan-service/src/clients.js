// HTTP calls from the loan service to the other two services.
// Each call has a timeout, so a slow service fails fast instead of
// hanging the member's request (Lab 5.1, Part 8).

class UpstreamError extends Error {
  constructor(status, message, service) {
    super(message);
    this.status = status;
    this.service = service;
  }
}

function createClients({ memberUrl, catalogUrl, timeoutMs, fetchImpl = fetch }) {
  async function call(service, url, options = {}) {
    let res;
    try {
      res = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new UpstreamError(503, `${service} unreachable`, service);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      // 404 and 409 are real answers ("no such book", "no copies") and are passed on.
      // Anything else from upstream becomes 502 Bad Gateway.
      const status = [400, 404, 409].includes(res.status) ? res.status : 502;
      throw new UpstreamError(status, body.error || `${service} returned ${res.status}`, service);
    }
    return body;
  }

  return {
    getMember: (memberId) => call('member-service', `${memberUrl}/api/members/${memberId}`),
    getBook: async (bookId) => (await call('catalog-service', `${catalogUrl}/api/books/${bookId}`)).data,
    takeCopy: (bookId) => call('catalog-service', `${catalogUrl}/internal/books/${bookId}/take-copy`, { method: 'POST' }),
    returnCopy: (bookId) => call('catalog-service', `${catalogUrl}/internal/books/${bookId}/return-copy`, { method: 'POST' })
  };
}

module.exports = { createClients, UpstreamError };

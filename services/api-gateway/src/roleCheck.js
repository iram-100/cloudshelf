// Tokens last up to JWT_EXPIRES_IN (24 h), but an admin can demote a
// librarian at any time. So for any token that claims a staff role, the
// gateway asks the member service for the member's CURRENT role before
// trusting it (cached for ROLE_CACHE_MS to keep it cheap).
//   - Demotions take effect within ROLE_CACHE_MS, not 24 hours.
//   - Promotions still need a new login (the old token says "member").
//   - If the member service cannot answer, staff requests fail closed (503).
// Ordinary member tokens skip the lookup: there is nothing to take away.

const DEFAULT_CACHE_MS = 30 * 1000;
const DEFAULT_TIMEOUT_MS = 2000;

function createRoleCheck({
  memberServiceUrl,
  cacheMs = DEFAULT_CACHE_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  clock = () => Date.now()
}) {
  const cache = new Map();   // memberId -> { role, at }

  async function currentRole(memberId) {
    const hit = cache.get(memberId);
    if (hit && clock() - hit.at < cacheMs) return hit.role;

    const res = await fetchImpl(`${memberServiceUrl}/api/members/${memberId}`, {
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.status === 404) {
      cache.delete(memberId);
      return null;                        // account deleted: no role at all
    }
    if (!res.ok) throw new Error(`member-service returned ${res.status}`);
    const { role } = await res.json();
    cache.set(memberId, { role, at: clock() });
    return role;
  }

  // Use right after authenticateToken
  async function refreshRole(req, res, next) {
    if (req.member.role === 'member') return next();
    let role;
    try {
      role = await currentRole(req.member.memberId);
    } catch (err) {
      return res.status(503).json({ error: 'Could not confirm your staff role. Please try again shortly.' });
    }
    if (!role) return res.status(401).json({ error: 'This account no longer exists. Please log in again.' });
    req.member = { ...req.member, role };
    req.headers['x-member-role'] = role;
    next();
  }

  return { refreshRole, currentRole, clearCache: () => cache.clear() };
}

module.exports = { createRoleCheck };

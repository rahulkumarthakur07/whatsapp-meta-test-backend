import { verifyJwt } from './jwt.js'
import { getPrisma } from '../db/prisma.js'

/**
 * Attach req.labUser from Bearer token. Does not fail if missing (optional).
 */
export async function optionalAuth(req, _res, next) {
  try {
    const header = String(req.get('Authorization') || '')
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (!token) return next()
    const verified = verifyJwt(token)
    if (!verified.ok) return next()
    const prisma = getPrisma()
    const user = await prisma.labUser.findUnique({
      where: { id: String(verified.payload.sub || '') },
      include: { business: true, staffProfile: true },
    })
    if (user?.isActive) req.labUser = publicUser(user)
  } catch {
    // ignore
  }
  return next()
}

/**
 * Require a logged-in lab user.
 */
export async function requireAuth(req, res, next) {
  await optionalAuth(req, res, () => {})
  if (!req.labUser) {
    return res.status(401).json({ ok: false, error: 'Login required' })
  }
  return next()
}

/**
 * @param {...string} roles
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.labUser) {
      return res.status(401).json({ ok: false, error: 'Login required' })
    }
    if (!roles.includes(req.labUser.role)) {
      return res.status(403).json({ ok: false, error: 'Forbidden for this role' })
    }
    return next()
  }
}

/**
 * Business-scoped routes: SUPERADMIN can pass any businessId;
 * BUSINESS_OWNER/STAFF must match their own businessId.
 */
export function assertBusinessAccess(req, businessId) {
  if (!req.labUser) return { ok: false, status: 401, error: 'Login required' }
  if (req.labUser.role === 'SUPERADMIN') return { ok: true }
  if (!businessId) return { ok: false, status: 400, error: 'businessId required' }
  if (req.labUser.businessId !== businessId) {
    return { ok: false, status: 403, error: 'Not your business' }
  }
  return { ok: true }
}

export function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    businessId: user.businessId,
    business: user.business
      ? { id: user.business.id, name: user.business.name, slug: user.business.slug }
      : null,
    staffId: user.staffProfile?.id || null,
    isActive: user.isActive,
    createdAt: user.createdAt,
  }
}

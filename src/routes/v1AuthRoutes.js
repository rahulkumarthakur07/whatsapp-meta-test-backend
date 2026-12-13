import { Router } from 'express'
import { requireAuth, requireRole, publicUser } from '../auth/middleware.js'
import { getPrisma } from '../db/prisma.js'

/**
 * @param {object} deps
 * @param {ReturnType<import('../auth/authService.js').createAuthService>} deps.auth
 */
export function createV1AuthRouter(deps) {
  const { auth } = deps
  const router = Router()
  const prisma = getPrisma()

  router.post('/auth/login', async (req, res) => {
    const result = await auth.login(req.body?.email, req.body?.password)
    if (!result.ok) return res.status(result.status || 401).json(result)
    res.json(result)
  })

  /** Testing: one-click login as SUPERADMIN or BUSINESS_OWNER (LAB_ALLOW_DEV_LOGIN). */
  router.get('/auth/dev-login-status', (_req, res) => {
    res.json({ ok: true, enabled: auth.isDevLoginEnabled() })
  })

  router.post('/auth/dev-login', async (req, res) => {
    const result = await auth.devQuickLogin(req.body?.role || req.query?.role)
    if (!result.ok) return res.status(result.status || 403).json(result)
    res.json(result)
  })

  /** First-time only: create SUPERADMIN when none exist. */
  router.post('/auth/bootstrap-superadmin', async (req, res) => {
    const result = await auth.bootstrapSuperadmin(req.body || {})
    if (!result.ok) return res.status(result.status || 400).json(result)
    res.status(201).json(result)
  })

  /** Public business self-signup. */
  router.post('/auth/register-business', async (req, res) => {
    const result = await auth.registerBusiness(req.body || {})
    if (!result.ok) return res.status(result.status || 400).json(result)
    res.status(201).json(result)
  })

  router.get('/auth/me', requireAuth, async (req, res) => {
    res.json({ ok: true, user: req.labUser })
  })

  router.get('/auth/users', requireAuth, async (req, res) => {
    const users = await auth.listUsers(req.labUser)
    res.json({ ok: true, users })
  })

  /** Superadmin: create another business + owner. */
  router.post(
    '/auth/admin/businesses',
    requireAuth,
    requireRole('SUPERADMIN'),
    async (req, res) => {
      const result = await auth.adminCreateBusiness(req.body || {})
      if (!result.ok) return res.status(result.status || 400).json(result)
      res.status(201).json(result)
    },
  )

  /** Business owner: invite staff under their business. */
  router.post('/auth/staff', requireAuth, requireRole('BUSINESS_OWNER', 'SUPERADMIN'), async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase()
    const password = String(req.body?.password || '')
    const name = String(req.body?.name || '').trim() || email
    const businessId =
      req.labUser.role === 'SUPERADMIN'
        ? String(req.body?.businessId || '').trim()
        : req.labUser.businessId
    if (!businessId) return res.status(400).json({ ok: false, error: 'businessId required' })
    if (!email || password.length < 8) {
      return res.status(400).json({ ok: false, error: 'Email and password (min 8) required' })
    }
    if (await prisma.labUser.findUnique({ where: { email } })) {
      return res.status(409).json({ ok: false, error: 'Email already registered' })
    }
    const { hashPassword } = await import('../auth/password.js')
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.labUser.create({
        data: {
          email,
          passwordHash: hashPassword(password),
          name,
          role: 'STAFF',
          businessId,
        },
      })
      await tx.labStaff.create({
        data: {
          businessId,
          userId: user.id,
          name,
          email,
          role: String(req.body?.staffRole || 'STAFF').toUpperCase() === 'BRANCH_MANAGER'
            ? 'BRANCH_MANAGER'
            : 'STAFF',
          branchId: req.body?.branchId || null,
        },
      })
      return tx.labUser.findUnique({
        where: { id: user.id },
        include: { business: true, staffProfile: true },
      })
    })
    res.status(201).json({ ok: true, user: publicUser(created) })
  })

  return router
}

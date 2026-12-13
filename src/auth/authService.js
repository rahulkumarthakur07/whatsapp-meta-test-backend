import { hashPassword, verifyPassword } from './password.js'
import { signJwt } from './jwt.js'
import { publicUser } from './middleware.js'

/**
 * @param {import('@prisma/client').PrismaClient} prisma
 */
export function createAuthService(prisma) {
  function slugify(name) {
    return (
      String(name || 'business')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48) || `biz-${Date.now()}`
    )
  }

  function issueToken(user) {
    const token = signJwt({
      sub: user.id,
      role: user.role,
      businessId: user.businessId,
      email: user.email,
    })
    return { token, user: publicUser(user) }
  }

  async function login(email, password) {
    const normalized = String(email || '').trim().toLowerCase()
    const user = await prisma.labUser.findUnique({
      where: { email: normalized },
      include: { business: true, staffProfile: true },
    })
    if (!user || !user.isActive) {
      return { ok: false, error: 'Invalid email or password', status: 401 }
    }
    if (!verifyPassword(password, user.passwordHash)) {
      return { ok: false, error: 'Invalid email or password', status: 401 }
    }
    return { ok: true, ...issueToken(user) }
  }

  /**
   * Public: register a new business + BUSINESS_OWNER account.
   */
  async function registerBusiness(opts) {
    const email = String(opts.email || '').trim().toLowerCase()
    const password = String(opts.password || '')
    const name = String(opts.name || '').trim()
    const businessName = String(opts.businessName || '').trim()
    if (!email || !password || password.length < 8) {
      return { ok: false, error: 'Email and password (min 8 chars) required', status: 400 }
    }
    if (!businessName) {
      return { ok: false, error: 'businessName required', status: 400 }
    }
    const existing = await prisma.labUser.findUnique({ where: { email } })
    if (existing) return { ok: false, error: 'Email already registered', status: 409 }

    let slug = slugify(opts.slug || businessName)
    if (await prisma.labBusiness.findUnique({ where: { slug } })) {
      slug = `${slug}-${Date.now().toString(36)}`
    }

    const created = await prisma.$transaction(async (tx) => {
      const business = await tx.labBusiness.create({
        data: {
          name: businessName,
          slug,
          branches: {
            create: {
              name: String(opts.mainBranchName || 'Main').trim() || 'Main',
              city: opts.city || null,
              isMain: true,
            },
          },
        },
        include: { branches: true },
      })
      const user = await tx.labUser.create({
        data: {
          email,
          passwordHash: hashPassword(password),
          name: name || businessName,
          role: 'BUSINESS_OWNER',
          businessId: business.id,
        },
      })
      const staff = await tx.labStaff.create({
        data: {
          businessId: business.id,
          userId: user.id,
          name: user.name,
          email: user.email,
          role: 'OWNER',
        },
      })
      return { business, user, staff }
    })

    const user = await prisma.labUser.findUnique({
      where: { id: created.user.id },
      include: { business: true, staffProfile: true },
    })
    return {
      ok: true,
      ...issueToken(user),
      business: created.business,
      note: 'Business owner account created',
    }
  }

  /**
   * Create first SUPERADMIN from env, or when none exists.
   */
  async function ensureSuperadminFromEnv() {
    const email = String(process.env.LAB_SUPERADMIN_EMAIL || '').trim().toLowerCase()
    const password = String(process.env.LAB_SUPERADMIN_PASSWORD || '')
    if (!email || !password) return { created: false, reason: 'env not set' }

    const existing = await prisma.labUser.findFirst({ where: { role: 'SUPERADMIN' } })
    if (existing) {
      if (existing.email !== email) return { created: false, reason: 'superadmin already exists' }
      return { created: false, reason: 'already exists', userId: existing.id }
    }

    const user = await prisma.labUser.create({
      data: {
        email,
        passwordHash: hashPassword(password),
        name: String(process.env.LAB_SUPERADMIN_NAME || 'Super Admin').trim() || 'Super Admin',
        role: 'SUPERADMIN',
        businessId: null,
      },
    })
    console.log(`[auth] seeded SUPERADMIN ${email}`)
    return { created: true, userId: user.id }
  }

  /**
   * Bootstrap endpoint: create SUPERADMIN only when zero exist.
   */
  async function bootstrapSuperadmin(opts) {
    const count = await prisma.labUser.count({ where: { role: 'SUPERADMIN' } })
    if (count > 0) {
      return { ok: false, error: 'Superadmin already exists', status: 409 }
    }
    const email = String(opts.email || '').trim().toLowerCase()
    const password = String(opts.password || '')
    if (!email || password.length < 8) {
      return { ok: false, error: 'Email and password (min 8) required', status: 400 }
    }
    const user = await prisma.labUser.create({
      data: {
        email,
        passwordHash: hashPassword(password),
        name: String(opts.name || 'Super Admin').trim() || 'Super Admin',
        role: 'SUPERADMIN',
      },
      include: { business: true, staffProfile: true },
    })
    return { ok: true, ...issueToken(user), note: 'First superadmin created' }
  }

  /**
   * Superadmin creates a business + owner login.
   */
  async function adminCreateBusiness(opts) {
    return registerBusiness(opts)
  }

  async function listUsers(actor) {
    if (actor.role === 'SUPERADMIN') {
      const users = await prisma.labUser.findMany({
        include: { business: true, staffProfile: true },
        orderBy: { createdAt: 'desc' },
      })
      return users.map(publicUser)
    }
    const users = await prisma.labUser.findMany({
      where: { businessId: actor.businessId },
      include: { business: true, staffProfile: true },
      orderBy: { createdAt: 'desc' },
    })
    return users.map(publicUser)
  }

  function isDevLoginEnabled() {
    const flag = String(process.env.LAB_ALLOW_DEV_LOGIN || '1').trim().toLowerCase()
    return flag !== '0' && flag !== 'false' && flag !== 'off'
  }

  /**
   * Testing shortcut: issue a JWT for SUPERADMIN or BUSINESS_OWNER without a password.
   * Disabled when LAB_ALLOW_DEV_LOGIN=0.
   */
  async function devQuickLogin(roleRaw) {
    if (!isDevLoginEnabled()) {
      return { ok: false, error: 'Dev quick login is disabled', status: 403 }
    }
    const role = String(roleRaw || '').trim().toUpperCase()
    if (role === 'SUPERADMIN' || role === 'ADMIN') {
      await ensureSuperadminFromEnv()
      const user = await prisma.labUser.findFirst({
        where: { role: 'SUPERADMIN', isActive: true },
        include: { business: true, staffProfile: true },
        orderBy: { createdAt: 'asc' },
      })
      if (!user) {
        return {
          ok: false,
          error: 'No Superadmin yet. Set LAB_SUPERADMIN_EMAIL/PASSWORD or bootstrap once.',
          status: 404,
        }
      }
      return { ok: true, ...issueToken(user), note: 'Dev login as SUPERADMIN' }
    }

    if (role === 'BUSINESS' || role === 'BUSINESS_OWNER' || role === 'OWNER') {
      let user = await prisma.labUser.findFirst({
        where: { role: 'BUSINESS_OWNER', isActive: true },
        include: { business: true, staffProfile: true },
        orderBy: { createdAt: 'asc' },
      })
      if (!user) {
        const created = await registerBusiness({
          email: 'demo-owner@lab.local',
          password: 'DemoOwner123!',
          name: 'Demo Owner',
          businessName: 'Demo Cafe',
          mainBranchName: 'Main',
          city: 'Kathmandu',
        })
        if (!created.ok) return created
        return { ...created, note: 'Dev login as new demo business owner' }
      }
      return { ok: true, ...issueToken(user), note: 'Dev login as BUSINESS_OWNER' }
    }

    return { ok: false, error: 'role must be admin or business', status: 400 }
  }

  return {
    login,
    registerBusiness,
    ensureSuperadminFromEnv,
    bootstrapSuperadmin,
    adminCreateBusiness,
    listUsers,
    issueToken,
    isDevLoginEnabled,
    devQuickLogin,
  }
}

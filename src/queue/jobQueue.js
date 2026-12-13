/**
 * Job queue: BullMQ + Redis when REDIS_URL is set; otherwise inline setImmediate.
 * Mirrors Slotani notification engine/queue.ts lazy-load pattern.
 */

/** @typedef {'webhook' | 'inbound' | 'outbound' | 'status' | 'media' | 'automation'} JobType */

/** @type {Map<JobType, Array<(payload: object) => Promise<void>>>} */
const handlers = new Map()

/** @type {import('bullmq').Queue | null} */
let bullQueue = null
/** @type {import('bullmq').Worker | null} */
let bullWorker = null
/** @type {import('ioredis').default | null} */
let redis = null
let mode = 'inline'

/**
 * @param {JobType} type
 * @param {(payload: object) => Promise<void>} handler
 */
export function registerJobHandler(type, handler) {
  const list = handlers.get(type) || []
  list.push(handler)
  handlers.set(type, list)
}

async function runHandlers(type, payload) {
  const list = handlers.get(type) || []
  for (const fn of list) {
    await fn(payload)
  }
}

/**
 * @param {JobType} type
 * @param {object} payload
 * @param {{ jobId?: string, attempts?: number }} [opts]
 */
export async function enqueueJob(type, payload, opts = {}) {
  const jobId = opts.jobId || `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  if (mode === 'bullmq' && bullQueue) {
    await bullQueue.add(
      type,
      { type, payload },
      {
        jobId,
        attempts: opts.attempts ?? 5,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 200,
        removeOnFail: 500,
      },
    )
    return { ok: true, mode, jobId }
  }
  setImmediate(() => {
    runHandlers(type, payload).catch((err) => {
      console.error(`[queue] inline job failed type=${type}`, err instanceof Error ? err.message : err)
    })
  })
  return { ok: true, mode: 'inline', jobId }
}

export async function initJobQueue() {
  const url = String(process.env.REDIS_URL || '').trim()
  if (!url) {
    mode = 'inline'
    console.log('[queue] REDIS_URL unset — using inline setImmediate workers')
    return { mode }
  }
  try {
    const { default: IORedis } = await import('ioredis')
    const { Queue, Worker } = await import('bullmq')
    redis = new IORedis(url, { maxRetriesPerRequest: null })
    bullQueue = new Queue('wa-lab-jobs', { connection: redis })
    bullWorker = new Worker(
      'wa-lab-jobs',
      async (job) => {
        const type = /** @type {JobType} */ (job.name || job.data?.type)
        await runHandlers(type, job.data?.payload || {})
      },
      { connection: redis, concurrency: 5 },
    )
    bullWorker.on('failed', (job, err) => {
      console.error(`[queue] job failed id=${job?.id} name=${job?.name}`, err?.message || err)
    })
    mode = 'bullmq'
    console.log('[queue] BullMQ workers started (REDIS_URL)')
    return { mode }
  } catch (err) {
    mode = 'inline'
    console.warn(
      '[queue] BullMQ init failed — falling back to inline',
      err instanceof Error ? err.message : err,
    )
    return { mode, error: err instanceof Error ? err.message : String(err) }
  }
}

export function getQueueMode() {
  return mode
}

export async function shutdownJobQueue() {
  try {
    await bullWorker?.close()
    await bullQueue?.close()
    await redis?.quit()
  } catch {
    // ignore
  }
  bullWorker = null
  bullQueue = null
  redis = null
}

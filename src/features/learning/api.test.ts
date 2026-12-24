import { afterEach, describe, expect, it, vi } from 'vitest'

// The session store touches `window` on import; these tests run in node and never call the network.
vi.mock('@/lib/api/session', () => ({
  clearSession: vi.fn(),
  readStoredTokens: vi.fn(() => null),
  setTokens: vi.fn(),
  toStoredTokens: vi.fn(),
  useSession: Object.assign(vi.fn(), { getState: vi.fn(() => ({})), setState: vi.fn(), subscribe: vi.fn() }),
}))

import { ApiError } from '@/lib/api/client'
import type { EnrollmentRequest } from '@/lib/api/types'
import { EnrollmentStillProcessingError, learningApi, waitForEnrollment } from './api'

const base: EnrollmentRequest = {
  id: 'req-1',
  course_id: 'course-1',
  student_id: 'student-1',
  status: 'pending',
  workflow_id: 'enrollment-request-req-1',
  steps: [],
  enrollment_id: null,
  failed_step: null,
  error_code: null,
  error: null,
  started_at: null,
  finished_at: null,
  created_at: '2026-01-01T00:00:00Z',
}

function serve(...responses: Partial<EnrollmentRequest>[]) {
  const spy = vi.spyOn(learningApi, 'enrollmentRequest')
  for (const r of responses) spy.mockResolvedValueOnce({ ...base, ...r })
  return spy
}

afterEach(() => vi.restoreAllMocks())

describe('waitForEnrollment', () => {
  it('polls until the workflow succeeds', async () => {
    const spy = serve({ status: 'running' }, { status: 'succeeded', enrollment_id: 'enr-1' })
    const done = await waitForEnrollment(base, { intervalMs: 1 })
    expect(done.enrollment_id).toBe('enr-1')
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('turns a rejected request into an ApiError with the business code', async () => {
    serve({ status: 'failed', error_code: 'COURSE_FULL', error: 'Course is full', failed_step: 'record_enrollment' })
    const error = await waitForEnrollment(base, { intervalMs: 1 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe('COURSE_FULL')
    // A 4xx, so useIdempotentMutation rotates the key and the next click is a new attempt.
    expect((error as ApiError).status).toBeLessThan(500)
  })

  it('reports a technical failure as ENROLLMENT_FAILED', async () => {
    serve({ status: 'failed', error_code: null, error: 'boom' })
    await expect(waitForEnrollment(base, { intervalMs: 1 })).rejects.toMatchObject({ code: 'ENROLLMENT_FAILED' })
  })

  it('gives up with a still-processing error, not a failure', async () => {
    vi.spyOn(learningApi, 'enrollmentRequest').mockResolvedValue({ ...base, status: 'running' })
    await expect(waitForEnrollment(base, { intervalMs: 1, timeoutMs: 5 })).rejects.toBeInstanceOf(EnrollmentStillProcessingError)
  })

  it('does not poll a request that is already settled', async () => {
    const spy = vi.spyOn(learningApi, 'enrollmentRequest')
    const done = await waitForEnrollment({ ...base, status: 'succeeded', enrollment_id: 'enr-1' })
    expect(done.enrollment_id).toBe('enr-1')
    expect(spy).not.toHaveBeenCalled()
  })
})

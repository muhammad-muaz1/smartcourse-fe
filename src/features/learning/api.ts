import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { api, ApiError, newIdempotencyKey, request } from '@/lib/api/client'
import type { CursorPage, Enrollment, EnrollmentRequest, EnrollmentStatus, Progress } from '@/lib/api/types'
import { sleep } from '@/lib/utils'

export const learningKeys = {
  all: ['learning'] as const,
  mineAll: () => [...learningKeys.all, 'mine'] as const,
  mine: (status?: EnrollmentStatus) => [...learningKeys.mineAll(), status ?? 'any'] as const,
  enrollment: (id: string) => [...learningKeys.all, 'enrollment', id] as const,
  progress: (id: string) => [...learningKeys.all, 'progress', id] as const,
  roster: (courseId: string) => [...learningKeys.all, 'roster', courseId] as const,
  history: (userId: string) => [...learningKeys.all, 'history', userId] as const,
}

export const learningApi = {
  /**
   * ★ idempotent: a retried click must not become a second enrollment attempt.
   * Returns 202 with an enrollment *request*; the enrollment workflow then records the
   * enrollment, initialises progress and announces it — see `waitForEnrollment`.
   */
  enroll: (courseId: string, options: { idempotencyKey?: string; token?: string; signal?: AbortSignal } = {}) =>
    request<EnrollmentRequest>(`/courses/${courseId}/enrollments`, {
      method: 'POST',
      idempotencyKey: options.idempotencyKey ?? newIdempotencyKey(),
      token: options.token,
      signal: options.signal,
    }),
  mine: (status?: EnrollmentStatus, cursor?: string | null, signal?: AbortSignal) =>
    api.get<CursorPage<Enrollment>>('/enrollments/me', { query: { status, cursor, limit: 50 }, signal }),
  enrollment: (id: string, signal?: AbortSignal) => api.get<Enrollment>(`/enrollments/${id}`, { signal }),
  enrollmentRequest: (id: string, options: { token?: string; signal?: AbortSignal } = {}) =>
    api.get<EnrollmentRequest>(`/enrollment-requests/${id}`, options),
  withdraw: (id: string) => api.delete(`/enrollments/${id}`),
  /** Every enrollment the user ever had, withdrawals included. */
  history: (userId: string, cursor?: string | null, signal?: AbortSignal) =>
    api.get<CursorPage<Enrollment>>(`/users/${userId}/enrollment-history`, { query: { cursor, limit: 50 }, signal }),
  progress: (id: string, signal?: AbortSignal) =>
    api.get<Progress>(`/enrollments/${id}/progress`, { signal }),
  completeLesson: (enrollmentId: string, lessonId: string) =>
    api.post<Progress>(`/enrollments/${enrollmentId}/lessons/${lessonId}/complete`, undefined, {
      idempotencyKey: `complete:${enrollmentId}:${lessonId}`,
    }),
  roster: (
    courseId: string,
    options: { cursor?: string | null; limit?: number; token?: string; signal?: AbortSignal } = {},
  ) =>
    request<CursorPage<Enrollment>>(`/courses/${courseId}/enrollments`, {
      query: { cursor: options.cursor, limit: options.limit ?? 50 },
      token: options.token,
      signal: options.signal,
    }),
}

export const isSettled = (req: EnrollmentRequest) => req.status === 'succeeded' || req.status === 'failed'

/** Thrown when the workflow has not finished in time; the request is still running server-side. */
export class EnrollmentStillProcessingError extends Error {
  readonly requestId: string

  constructor(requestId: string) {
    super('Your enrollment is still being processed — check My learning in a moment.')
    this.name = 'EnrollmentStillProcessingError'
    this.requestId = requestId
  }
}

/**
 * Poll an enrollment request until the workflow settles. Resolves with the succeeded
 * request (`enrollment_id` set); a failed request rejects with an `ApiError` carrying the
 * workflow's `error_code` (COURSE_FULL, ALREADY_ENROLLED, …, or ENROLLMENT_FAILED for a
 * technical failure), so callers handle it exactly like a synchronous enrollment error.
 * It is a 4xx, so `useIdempotentMutation` rotates the key and the next click is a new attempt.
 */
export async function waitForEnrollment(
  pending: EnrollmentRequest,
  options: { token?: string; signal?: AbortSignal; intervalMs?: number; timeoutMs?: number; onUpdate?: (req: EnrollmentRequest) => void } = {},
): Promise<EnrollmentRequest> {
  const { token, signal, intervalMs = 250, timeoutMs = 30_000, onUpdate } = options
  const deadline = performance.now() + timeoutMs
  let current = pending
  while (!isSettled(current)) {
    if (performance.now() > deadline) throw new EnrollmentStillProcessingError(current.id)
    await sleep(intervalMs, signal)
    current = await learningApi.enrollmentRequest(current.id, { token, signal })
    onUpdate?.(current)
  }
  if (current.status === 'failed') {
    throw new ApiError(
      409,
      { code: current.error_code ?? 'ENROLLMENT_FAILED', message: current.error ?? 'Enrollment could not be completed.' },
      'Enrollment could not be completed.',
    )
  }
  return current
}

export const myEnrollmentsQuery = (status?: EnrollmentStatus) =>
  infiniteQueryOptions({
    queryKey: learningKeys.mine(status),
    queryFn: ({ pageParam, signal }) => learningApi.mine(status, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : null),
  })

export const enrollmentQuery = (id: string) =>
  queryOptions({
    queryKey: learningKeys.enrollment(id),
    queryFn: ({ signal }) => learningApi.enrollment(id, signal),
  })

export const progressQuery = (id: string) =>
  queryOptions({
    queryKey: learningKeys.progress(id),
    queryFn: ({ signal }) => learningApi.progress(id, signal),
  })

export const rosterQuery = (courseId: string) =>
  infiniteQueryOptions({
    queryKey: learningKeys.roster(courseId),
    queryFn: async ({ pageParam, signal }) =>
      (await learningApi.roster(courseId, { cursor: pageParam, signal })).data,
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : null),
  })

export const enrollmentHistoryQuery = (userId: string) =>
  infiniteQueryOptions({
    queryKey: learningKeys.history(userId),
    queryFn: ({ pageParam, signal }) => learningApi.history(userId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : null),
  })

/**
 * Ids of every course the student has completed — what prerequisites are checked
 * against. Walks all pages so the answer matches the server's check; the server still
 * enforces it at enrollment (PREREQUISITES_NOT_MET).
 */
export const completedCourseIdsQuery = () =>
  queryOptions({
    queryKey: [...learningKeys.mineAll(), 'completed-course-ids'] as const,
    queryFn: async ({ signal }) => {
      const ids: string[] = []
      let cursor: string | null = null
      do {
        const page: CursorPage<Enrollment> = await learningApi.mine('completed', cursor, signal)
        ids.push(...page.items.map((e) => e.course_id))
        cursor = page.has_more ? page.next_cursor : null
      } while (cursor)
      return ids
    },
  })

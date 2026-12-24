import { useQueryClient } from '@tanstack/react-query'
import { useIdempotentMutation } from '@/lib/use-idempotent-mutation'
import { learningApi, learningKeys, waitForEnrollment } from './api'

/**
 * Enroll and wait for the enrollment workflow: the POST answers 202 with a request, which
 * is polled until it succeeds (resolves with the request; `enrollment_id` is set) or fails
 * (rejects with an ApiError carrying the business code, e.g. COURSE_FULL).
 */
export function useEnroll(courseId: string) {
  const queryClient = useQueryClient()
  return useIdempotentMutation(
    async (_: void, idempotencyKey) => {
      const { data: accepted } = await learningApi.enroll(courseId, { idempotencyKey })
      return waitForEnrollment(accepted)
    },
    {
      onSettled: () => queryClient.invalidateQueries({ queryKey: learningKeys.all }),
      // Business-rule errors (COURSE_FULL, ALREADY_ENROLLED) get friendly copy at the call site.
      meta: { silent: true },
    },
  )
}

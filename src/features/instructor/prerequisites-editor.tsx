import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, GraduationCap, Plus, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { Card, CardHeader, EmptyState } from '@/components/ui/primitives'
import { CourseStatusBadge, LevelBadge } from '@/components/ui/status'
import { coursesApi, courseKeys } from '@/features/courses/api'
import type { Course, CourseDetail, CursorPage, PrerequisiteSummary } from '@/lib/api/types'

/** Matches the course service's PrerequisitesReplace limit. */
const MAX_PREREQUISITES = 20

/** Published catalogue courses — what an instructor can sensibly require. */
const publishedCoursesQuery = () =>
  queryOptions({
    queryKey: [...courseKeys.lists(), 'published-all'] as const,
    queryFn: async ({ signal }) => {
      const all: Course[] = []
      let cursor: string | null = null
      do {
        const page: CursorPage<Course> = await coursesApi.list({ status: 'published' }, cursor, 100, signal)
        all.push(...page.items)
        cursor = page.has_more ? page.next_cursor : null
      } while (cursor)
      return all
    },
  })

/**
 * Edits the set of courses a student must complete before enrolling. Saved as a whole
 * (PUT); the course service rejects self-references, archived courses and cycles, and
 * learning enforces the set at enrollment.
 */
export function PrerequisitesEditor({ course, disabled }: { course: CourseDetail; disabled: boolean }) {
  const queryClient = useQueryClient()
  const catalogue = useQuery(publishedCoursesQuery())
  const [selected, setSelected] = useState<PrerequisiteSummary[]>(course.prerequisites)
  const [pick, setPick] = useState('')

  const save = useMutation({
    mutationFn: (ids: string[]) => coursesApi.replacePrerequisites(course.id, ids),
    onSuccess: (saved) => {
      setSelected(saved)
      void queryClient.invalidateQueries({ queryKey: courseKeys.all })
    },
    meta: { successMessage: 'Prerequisites saved' },
  })

  const selectedIds = useMemo(() => new Set(selected.map((p) => p.id)), [selected])
  const options = useMemo(
    () => (catalogue.data ?? []).filter((c) => c.id !== course.id && !selectedIds.has(c.id)),
    [catalogue.data, course.id, selectedIds],
  )
  const dirty =
    selected.length !== course.prerequisites.length || course.prerequisites.some((p) => !selectedIds.has(p.id))
  const full = selected.length >= MAX_PREREQUISITES

  const add = () => {
    const chosen = options.find((c) => c.id === pick)
    if (!chosen) return
    setSelected((s) => [...s, { id: chosen.id, title: chosen.title, level: chosen.level, status: chosen.status }])
    setPick('')
  }

  return (
    <Card className="max-w-2xl">
      <CardHeader
        title="Prerequisites"
        description="Students must complete every course listed here before they can enroll."
      />
      <div className="space-y-4 p-5">
        {selected.length === 0 ? (
          <EmptyState icon={<GraduationCap className="size-5" />} title="No prerequisites" description="Anyone can enroll." />
        ) : (
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {selected.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="flex-1 font-medium text-zinc-800">{p.title}</span>
                <LevelBadge level={p.level} />
                {p.status !== 'published' && <CourseStatusBadge status={p.status} />}
                <Link to={`/courses/${p.id}`} target="_blank" aria-label={`Open ${p.title}`} className="text-zinc-400 hover:text-zinc-700">
                  <ExternalLink className="size-4" />
                </Link>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setSelected((s) => s.filter((x) => x.id !== p.id))}
                  aria-label={`Remove ${p.title}`}
                  className="text-zinc-400 hover:text-rose-600 disabled:opacity-40"
                >
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex gap-2">
          <Select
            aria-label="Course to require"
            className="flex-1"
            value={pick}
            onChange={(e) => setPick(e.target.value)}
            disabled={disabled || full || catalogue.isPending}
          >
            <option value="">
              {catalogue.isPending ? 'Loading catalogue…' : full ? `Limit of ${MAX_PREREQUISITES} reached` : 'Choose a published course…'}
            </option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </Select>
          <Button variant="secondary" icon={<Plus className="size-4" />} disabled={!pick || disabled} onClick={add}>
            Add
          </Button>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-100 pt-4">
          {dirty && (
            <Button variant="ghost" disabled={save.isPending} onClick={() => setSelected(course.prerequisites)}>
              Discard
            </Button>
          )}
          <Button loading={save.isPending} disabled={disabled || !dirty} onClick={() => save.mutate(selected.map((p) => p.id))}>
            Save prerequisites
          </Button>
        </div>
      </div>
    </Card>
  )
}

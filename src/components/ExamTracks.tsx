import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch } from '@/lib/api';
import { z } from 'zod';
import { parseOrThrow } from '@/lib/schemas';
const programState = z.object({ availablePrograms: z.array(z.enum(['IELTS','MULTILEVEL'])), activeProgram: z.enum(['IELTS','MULTILEVEL']).nullable() });
export function usePrograms() { return useQuery({ queryKey: ['exam-programs'], queryFn: async () => parseOrThrow('exam programs', programState, await get<unknown>('/exam-programs/mine')) }); }
export function ExamTracks() {
  const state = usePrograms(); const qc = useQueryClient();
  const save = useMutation({ mutationFn: (program: 'IELTS' | 'MULTILEVEL') => patch('/exam-programs/mine', { program }), onSuccess: () => qc.invalidateQueries({ queryKey: ['exam-programs'] }) });
  return <div className="card my-4 p-4"><h2 className="font-bold text-fg">My Exam Track</h2>
    {state.isPending ? <p role="status" className="mt-2 text-sm text-fg-muted">Loading tracks…</p> : state.data ? <div className="mt-3 grid gap-3 sm:grid-cols-2">{(['IELTS','MULTILEVEL'] as const).map((program) => {
      const enabled = state.data.availablePrograms.includes(program);
      const active = state.data.activeProgram === program;
      return <button key={program} type="button" className={`rounded-2xl border-2 p-3.5 text-left transition disabled:opacity-50 ${active ? 'border-fg bg-brand-subtle shadow-[3px_3px_0_var(--fg)]' : 'border-border bg-surface hover:border-fg'}`} aria-pressed={active} disabled={!enabled || save.isPending} onClick={() => save.mutate(program)}>
        <strong className="text-fg">{program}</strong><p className="mt-0.5 text-xs text-fg-muted">{program === 'MULTILEVEL' ? 'Uzbekistan CEFR B1/B2/C1' : 'Academic / General IELTS'}</p>
        <p className={`mt-1 text-xs font-semibold ${!enabled ? 'text-warning' : active ? 'text-brand-subtle-fg' : 'text-fg-subtle'}`}>{enabled ? active ? 'Active track' : 'Enrolled' : 'Locked — not enrolled'}</p>
      </button>;
    })}</div> : <p role="alert" className="mt-2 text-sm text-danger">Could not load tracks.</p>}
    {save.isError && <p role="alert" className="mt-2 text-sm text-danger">Could not switch tracks.</p>}
  </div>;
}

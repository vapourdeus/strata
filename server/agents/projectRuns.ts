/** In-flight AI runs grouped by project, so deleting a project can stop every run that still writes into it. */
const runs = new Map<string, Set<AbortController>>();

/** Register a run's controller under its project. Call the returned function when the run ends. */
export function trackProjectRun(projectId: string, controller: AbortController): () => void {
  const set = runs.get(projectId) ?? new Set<AbortController>();
  set.add(controller);
  runs.set(projectId, set);
  return () => {
    set.delete(controller);
    if (!set.size && runs.get(projectId) === set) runs.delete(projectId);
  };
}

/** Abort every run still going for a project and return how many were stopped. */
export function abortProjectRuns(projectId: string): number {
  const set = runs.get(projectId);
  if (!set) return 0;
  runs.delete(projectId);
  let stopped = 0;
  for (const ctrl of set) {
    if (!ctrl.signal.aborted) {
      ctrl.abort();
      stopped += 1;
    }
  }
  return stopped;
}

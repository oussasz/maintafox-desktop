/**
 * Saves of one study run one after another across the workspaces (RBD diagram, fault tree): each
 * save rewrites the study's links to its models, so two that overlapped could drop a link the
 * other had just made.
 */
const chains = new Map<number, Promise<void>>();

export function enqueueSave(studyId: number, job: () => Promise<void>): Promise<void> {
  const next = (chains.get(studyId) ?? Promise.resolve()).then(job, job);
  chains.set(studyId, next);
  return next;
}

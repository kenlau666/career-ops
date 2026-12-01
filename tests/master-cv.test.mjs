import assert from 'node:assert/strict';
import { pass, fail } from './helpers.mjs';
import { masterSlots, prepareDraft } from '../scripts/master-cv.mjs';

const master = String.raw`\documentclass{article}
\begin{document}
\section*{Profile}
Builds workflow tools.
\section*{Professional Experience}
\role{Engineer}{Company}{Jan 2021 -- Feb 2022}
\begin{itemize}
\item Built a \textbf{queue}.
\end{itemize}
\section*{Technical Skills}
\textbf{Languages}\quad Go, Rust\\[2pt]
\end{document}`;

try {
  const slots = masterSlots(master);
  assert.equal(slots.length, 3);
  assert.equal(slots[2].text, 'Go, Rust');
  const skill = { id: slots[2].id, original: slots[2].text };
  const edit = { ...skill, invented: 'Flink & SQL' };
  const review = prepareDraft(master, [edit]);
  assert.equal(review.facts, master);
  assert.deepEqual(review.invented, [{ id: skill.id, claim: 'Flink & SQL' }]);
  assert.equal(review.draft, master.replace('Go, Rust', String.raw`Go, Rust \mbox{\textbf{[INVENTED]}} Flink \& SQL`));
  assert.throws(() => prepareDraft(master, [{ ...edit, invented: 'five years in Flink' }]), /durations/);
  assert.throws(() => prepareDraft(master, [{ ...edit, text: '3+ yrs in ETL', source: 'R1' }]), /durations/);
  const supported = 'Benchmarked a full year of synthetic data.';
  const supportedDraft = prepareDraft(master, [{ ...skill, text: supported, source: 'Project record' }], '- ' + supported);
  assert.ok(supportedDraft.draft.includes(supported));
  assert.throws(() => prepareDraft(master, [{ ...edit, original: 'outdated' }]), /stale/);
  assert.throws(() => prepareDraft(master, [{ ...edit, id: 'date' }]), /Unknown/);
  assert.throws(() => prepareDraft(master, [{ ...skill, text: 'SQL' }]), /Cite/);
  assert.throws(() => prepareDraft(master, [edit, edit]), /Duplicate/);
  pass('Master CV preserves layout and employment dates and isolates visibly flagged suggestions');
} catch (err) {
  fail(err.stack);
}

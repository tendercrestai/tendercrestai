# Sample library (seed-the-library, Slice 3)

One-click "Try with sample data" on the Knowledge Base page loads a
curated fictional evidence set so a trial user can run a full draft
end-to-end before uploading anything real. The fictional company is
**Fictional Aldergrove Advisory**; every person, place, contract, rate
and certificate in the set is invented. Every document title and every
sample answer contains "SAMPLE", and every body carries a
`[SAMPLE - fictional demo data]` banner line.

## What loads (one click, synchronous)

Five TXT sources, one per evidence-pack kind, each Ready with real
embeddings so semantic search and the evidence matcher find them:

- capability statement, past performance, team bios, rate card,
  compliance/certifications
- five approved sample answers (one per kind), in the reusable-answers
  library, each citing its source's chunks

The load goes through `knowledge.js` (`sampleLoad`): texts are uploaded
to private storage, embedded, and inserted by the `kb_sample_load` RPC
in one transaction. A second click returns the already-loaded set
instead of duplicating it. Loading needs an owner/editor role.

## The approval bypass (documented, only for sample content)

Sample answers are created **approved** by `kb_sample_load`. That is
the only approval bypass in the product. It exists so a trial user is
never gated on approving fictional demo data, and it is safe because:

- the answers cite real (sample) source chunks;
- the approval is recorded by the loader;
- `is_sample` travels with the answer, its citations, every evidence
  mapping built from it, and every section drafted from it.

Sample evidence goes through the SAME drafting gate as real approved
evidence: it can draft; it cannot be submitted.

## The sample marker

`kb_documents.is_sample` / `kb_answers.is_sample` (boolean, default
false) — see `supabase/migrations/20261210010000_kb_sample_library.sql`.
The marker is a column, not a filename convention, so a real source can
never be mistaken for sample content and a sample row can never lose
its label by being renamed. The migration also passes `isSample`
through `pw_candidates`, `pw_source_candidates`, `kb_search`,
`kb_search_filtered` and `kb_browse`, so the matcher, the KB page and
the library all see it.

**Migration: apply `20261210010000_kb_sample_library.sql` in the
Supabase SQL Editor BEFORE merging the code that uses it.** Until it
is applied, the Knowledge Base list/library calls fail with a
missing-column error. The migration is not applied automatically and
was not applied to production by this slice.

## Labeling (a user must never mistake sample for real)

- KB source list and answer list: "Sample" badge + "Fictional demo
  data" note. Same for search excerpts and approved-answer matches.
- Reusable-answers pickers in the workspace: "Sample — fictional demo
  data".
- Evidence tab: every sample mapping carries the note "SAMPLE —
  fictional demo data. It can be drafted but never submitted as a real
  proposal." Evidence labels append `[SAMPLE]`.
- Draft tab: sample-drafted sections carry the same note.
- Exports (draft packages only — final packages are refused): DOCX
  and PDF banner the package and suffix sample sections with
  "(SAMPLE — fictional demo data)"; the compliance matrix marks sample
  evidence and references `[SAMPLE]`; the readiness report has a
  prominent SAMPLE CONTENT section.

## The submission block (hard, at every gate)

`sampleBlockers(state)` (in `lib/sample-library.js`, mirrored for
display in `assets/sample-library.mjs`) blocks when any **accepted**
sample mapping exists or any section was stamped `sampleDerived` at
`acceptDraft` time. Suggested/rejected mappings do not block (they
cannot draft). Enforced server-side at:

- final sign-off (`finalApprove` in `proposals.js`) — 409 naming the
  sample content, checked before the readiness checklist;
- final submission package (`export` with `draft: false`, plus a
  defense-in-depth check in `packageFiles`);
- the send wizard (`proposal-send.js` send, and the client wizard
  disables Send with no acknowledgement override);
- emailed-draft submission (`submit-proposal.js` refuses qualifications
  containing the sample marker or the fictional company name — defense
  in depth only, since free text can be reworded; the workspace gates
  are authoritative).

Attaching a sample source to a project is refused outright
(`attachment` in `proposals.js`).

Bare share-link creation is gated too: `proposal-share.js` `create`
refuses with the same hard block (409) when the project's current
revision is sample-derived, so a direct share link cannot expose a
sample draft to a recipient. (This closed the gap flagged by Slice 3
at integration; test: `tests/sample-library.test.js`, "bare share-link
creation refuses sample-derived drafts".)

## Removal ("Remove sample library")

One click, owner/editor only. `kb_sample_remove` deletes, for the org:

- all sample answers and their citations;
- all sample chunks, jobs and documents (storage objects deleted
  best-effort by the handler after the RPC returns their paths);
- nothing real: the deletes are scoped to `is_sample = true`.

**What removal does to in-flight drafts** (the part that must never
go silent):

- Every evidence mapping built from sample content (`sample: true`)
  is set to `decision: 'rejected'`, `stale: true`, with the reason
  "Sample library removed: this mapping used sample (fictional demo)
  evidence. Re-match with real company evidence."
- Every section stamped `sampleDerived` goes back to status
  "changes requested" with a review reason telling the author to
  regenerate from real company evidence. The section keeps its
  `sampleDerived` flag and its text, so the draft stays visibly
  sample-derived — it is never silently re-labeled as real.
- Final sign-off (`finalApproval`) is cleared on every affected
  project.
- The project revision is bumped and the sweep is recorded in
  `pw_revisions` / `pw_events`, so an editor with the project open
  gets a revision conflict and reloads to the swept state instead of
  overwriting the sweep with stale state.
- A later commit would otherwise fail: `pw_commit` re-validates every
  live (non-stale, non-rejected) mapping against `kb_answers`, and the
  deleted sample answers would fail that check. The sweep rejects the
  mappings first, so commits keep working.
- After removal, the draft cannot be regenerated from sample evidence
  (the answers are gone and the matcher no longer returns them), and
  it cannot be submitted (the `sampleDerived` sections still block
  every gate) until the sections are regenerated from real evidence —
  regenerating and accepting a fresh draft recomputes `sampleDerived`
  from the live mappings and clears it.
- Archived projects are not swept; they are already out of the live
  pipeline.

Removing the library and re-loading it later creates a fresh set (new
ids); old mappings are not restored.

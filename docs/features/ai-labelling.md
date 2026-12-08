# AI Labelling

Claude (Haiku 4.5) suggests, per question, the split into printed parts with each part's topics and
marks, and per paper, its metadata (school, year, subject, level, stream, exam type, paper number).
Admins review and correct every suggestion before it is saved.

**Code:** `app/ai/`, `app/services/ai_labelling.py`, `app/routes/ingest.py`, `app/services/question_parts.py`,
`app/services/ingest_jobs.py`, `app/worker/edges.py`, `app/pdf/image_processing.py`,
`frontend/src/features/import/TopicReview.jsx`, `frontend/src/features/import/TopicStep.jsx`,
`app/services/topic_draft.py`, `app/services/ingest_review.py` (review-image crops),
`frontend/src/components/PartsEditor.jsx`,
`frontend/src/features/import/topicUtils.js`, `frontend/src/features/import/TopicCombobox.jsx`,
`frontend/src/hooks/useTopicList.js`, `frontend/src/features/papers/`
**Related:** [DATA_MODEL.md](../DATA_MODEL.md), [auto-import.md](./auto-import.md),
[manual-import.md](./manual-import.md), [manage-papers.md](./manage-papers.md),
[ingestion-pipeline.md](./ingestion-pipeline.md) (booklet segmentation, the other Claude call)

## Parts, topics and marks

A question is one set of page images; its **parts** — (a), (b), (a)(i) … — exist only as labelling.
Each part has a label, its own marks and its own topics/subtopics. A question's marks total is
**derived** as the sum of its parts' marks, and is empty when no part carries marks.

```mermaid
flowchart LR
  A[Manual import: paper confirmed] --> B[Browser queues one AI call per question]
  B --> C[Claude: parts + topics + marks]
  C --> D[Admin edits in Parts editor]
  D --> E[Save whole paper]
  E --> F[(Parts replaced wholesale)]
  G[Auto import: topic step, paper pending] -->|questions with no draft entry| K[Claude, from review-image crops]
  K -->|kept as ai unless the entry is the admin's| I[(Topic draft)]
  G --> H[Admin edits in Parts editor]
  H -->|autosave per question| I
  I --> J[Confirm: paper + parts in one commit]
```

### When it runs

- **Manual import:** after the paper is confirmed, the review step labels every question of the
  paper.
- **Auto import:** topic review is the paper's **topic step**, the last step before it is confirmed
  ([auto-import.md](./auto-import.md#topic-step)); the paper is still pending and has no bank
  questions yet. Each question starts from the paper's **topic draft** on the server:
  - Only questions with **no draft entry** are labelled when the step opens; a refresh or a return
    never pays for a question twice.
  - The call labels the question's **question boxes, cropped from the job's review page images**
    (about 144 dpi), against the paper's **saved** subject + stream; it is refused while either is
    unset, once the paper is decided, or when the job is not `review_ready`.
  - The server **writes the suggestion to the draft (as `ai`) before answering**, so one that lands
    after the admin refreshed or left is kept. It never overwrites an entry the admin wrote, and
    keeps nothing when the question's boxes or the paper's subject or stream changed while Claude
    worked; the suggestion is still returned.
  - **Re-run AI** / **Retry** replaces that question's draft with the new suggestion (the page saves
    it as the admin's when the server kept the admin's entry). An admin edit made while a question
    is labelling wins over the suggestion.
- An answer-only paper is never confirmed as a paper, so it never reaches this step (its answers
  attach to a question paper — see [qa-pairing.md](./qa-pairing.md)).
- **Manage Papers:** "Re-run AI" on a single question; and when an admin changes a paper's subject or
  stream (after a confirm warning that this clears all topic labels), every question is re-labelled.
  A question whose re-label fails keeps its existing parts on screen.
- Admin-only, **one question per call**. The browser fans out the calls, starting at most one every
  1.3 s. Outside auto import nothing is saved by the call itself — it only returns a suggestion.

### What the model sees and returns

- Only the question's **question-type pages** (marks are printed on the question paper, not the
  answer key) — in auto import, its question boxes cut from the review pages — downscaled to a
  768 px long side for the call; stored images are untouched. In auto import a box whose review
  page image is missing refuses the call rather than label part of the question.
- The list of valid topics/subtopics for the paper's **subject + stream**, as short numbered codes
  (`1.1`, `2`). Every topic offers its bare code, then one code per subtopic; the prompt says to
  prefer a subtopic and pick a bare topic only when it is tested broadly or no subtopic fits.
  Codes not in the list are discarded, so the model can never invent a topic.
- Rules the prompt enforces:
  - Split exactly as printed, in order; never invent a part.
  - `(a)(i)` and `(a)(ii)` are **separate parts** — (a)(i), (a)(ii), (b) is three parts.
  - A question with no lettered parts is **one part with an empty label**.
  - **Report marks per part; never sum.** A single total printed for the whole question that can't
    be attributed goes on the first part (others empty), so the question's total stays correct and
    it remains selectable for marks-target generation.
- Output is forced into a fixed structure: per part a label, marks (or none) and topic codes.
- Selections are de-duplicated **within** a part only; two parts may test the same subtopic.
- An empty answer becomes one blank part — every question has at least one part.
- The topic list is prompt-cached: all questions of one paper share one subject + stream, so the
  cached list is reused across the paper.

### Failures (retryable per question)

| Situation | Admin sees |
|---|---|
| Response cut off by the output limit (some parts would be missing) | "AI response was cut off — retry". A truncated split is **never** returned as a result. |
| Anthropic rate limit | "rate limited — retry in a moment" |
| Anthropic unavailable / API error | "temporarily unavailable — retry" |

## Review and save

- Manual import's review step shows each question's images beside a **Parts editor** pre-filled with
  the AI suggestion, with per-question status (Labeling… / Suggested / error) and a **Re-run AI** /
  **Retry** button. **Confirm & Save Topics** is disabled while any question is still labelling.
- Auto import's topic step shows each question's question boxes, cropped from the review page
  images, beside the same Parts editor, with the same per-question status and **Re-run AI** /
  **Retry**. Every edit is saved to the topic draft (per question, 800 ms after the last change)
  with a Saving… / Saved / Not saved indicator; **Confirm paper** is disabled while any question is
  labelling, saves what is still waiting, then imports the paper with these parts in the same
  commit. **Confirm without finishing topics** (asks first) does the same without waiting for
  labelling: questions without a draft entry get one blank part
  ([auto-import.md](./auto-import.md#topic-step)).
- The Parts editor (shared by the import review step and the Manage Papers question editor), per part:
  label, marks, topic/subtopic chips with a picker. Admins can **add and delete parts**; deleting the
  last part leaves one blank part. There is no question-level marks field — a live **Total** shows
  the sum (or "—" when no part has marks).
- The **topic picker**:
  - Offers every topic on its own (a **bare topic label**), then its subtopics. A part holding both a
    topic and one of its subtopics is saved as the subtopic only; the bare chip is gone on reload.
  - **Refetches the topic list each time it opens**, so topics added in another tab show up; the
    current list stays usable while it loads.
  - **Creates topics inline:** typed text offers **+ Create "…"**, opening a small form — a topic
    (name, number defaulting to the next free one) or a subtopic (name, parent topic). The new entry
    is added to that part. A duplicate name (case-insensitive) or a used number is refused with the
    server's message. The AI is not re-run; **Re-run AI** on a question sends the new list.
  - A chip whose topic/subtopic was deleted elsewhere turns **red** ("Deleted topic — remove or
    replace"), and saving (or, in auto import, confirming) is blocked until it is removed.
- Leaving the step:
  - Manual import: **Cancel import** deletes the just-confirmed paper and its pages; topics created
    from the picker meanwhile are kept.
  - Auto import: nothing is lost. The paper stays pending with its topic draft; opening it again
    (refresh, review queue, shared link) returns to the topic step as it was left. **← Back to
    boxes** keeps every entry except those its box or subject/stream edits undo
    ([auto-import.md](./auto-import.md#topic-step)).

### Save rules

- Saving replaces the paper's questions' parts **wholesale**, in on-screen order. The same write
  path backs the import save, auto import's confirm (from the topic draft) and the Manage Papers
  question editor, so their rules are identical.
- Every question must belong to the paper; every topic must belong to the paper's subject + stream;
  every subtopic must sit under its topic.
- All questions are validated **before any is written** — one bad question rejects the save and
  leaves the whole paper's existing labelling intact.
- A question sent with no parts gets one blank part.
- Part labels are capped at **32 characters**; longer is rejected, never truncated.

## Paper metadata extraction

Suggests a paper's school, year, subject, level, stream, exam type and paper number, to pre-fill the
metadata form.

- **Auto import:** after the booklet is segmented, runs **once per paper** in the booklet (each
  question/answer pairing, including answer-only papers). Sends that paper's **cover page(s)** as a
  PDF — or the section's first page when it has no cover — plus the uploaded filename as a hint.
  The review page pre-fills each paper from its own result; older jobs carry a single filename-only
  guess for the whole booklet, used as the fallback.
- **Manual import:** filename only, no cover.
- The model must pick names from the existing reference lists (schools, subjects, levels, streams,
  exam types). Each name is then matched to a reference record by **exact, case-insensitive name**;
  an unmatched field is left blank for the admin.
- **Subjects** are offered with their **code** when they have one ("E Math (code: 4052)"), since a
  cover or filename often names the subject by code; the model still answers with the name, and the
  code is used nowhere else ([reference-data.md](./reference-data.md)).
- **Levels** are offered and matched qualified by school level ("Secondary 4", "Primary 4"), since
  bare level names repeat across school levels; a bare name is accepted only when it names one level.
- **School exception:** a school not in the list is returned **as printed** (e.g. "Raffles Instn").
  It is matched against **school aliases** too: a printed name an admin has already confirmed a paper
  under ("BPGHS" → the school picked then) resolves to that school
  ([qa-pairing.md](./qa-pairing.md#paper-details-and-the-seven-field-key)).
- The **raw names read** (school, subject, level, stream, exam type) are kept beside the matches, so
  the review page can show a school that matched nothing
  ([auto-import.md](./auto-import.md)).
- Any field may be empty when neither cover nor filename says.
- **Never fails the job:** a failed call with a cover is retried on the filename alone; a failure
  there stores empty metadata for that paper.

## Cost

Haiku 4.5: $1 / $5 per million input / output tokens; cache writes 1.25× input, cache reads 0.1×.

| Call | Input | Volume / year | Cost / year |
|---|---|---|---|
| Part split + topic/marks labelling | question image(s) + cached topic list | ~9,600 questions | ~$10 (≈ $0.001 / question) |
| Paper metadata | cover page(s) + filename | ~640 papers | < $1 per 100 papers |

- Every call logs model, token counts, cost and Anthropic request id.
- For ingest jobs the segmentation and per-paper metadata calls are also summed into the job's cost
  ([auto-import.md](./auto-import.md)); question-labelling calls (auto import's topic step
  included) are logged only, never job events.
- API key and model configuration: [DEPLOYMENT.md](../DEPLOYMENT.md).

"""The topic step's actions on a pending auto-import question paper: save a question's entry in
the paper's topic draft, and AI-label a question into it (#100, #101).

Both lock the job (:func:`lock_open_question_paper`), so two writes to one paper's draft run one
after another. The draft itself (its shape, and everything that invalidates it) is
``app/services/topic_draft.py``. See docs/features/auto-import.md and docs/features/ai-labelling.md.
"""

from typing import Callable

from sqlalchemy.orm import Session

from app.logger import Timer, log_event
from app.models.orm import IngestJob, IngestPaper
from app.pdf.image_processing import downscale_for_ai
from app.services.ai_labelling import suggest_parts
from app.services.answer_coverage import current_papers
from app.services.ingest_confirm import outcomes
from app.services.ingest_papers import get_row, sync_job_papers
from app.services.ingest_review import review_crops
from app.services.review_errors import ReviewActionError
from app.services.topic_draft import ai_refusal, fingerprint, parts_from_suggestion, write_entry
from app.storage.object_store import ObjectStore


def lock_open_question_paper(db: Session, job: IngestJob, key: str) -> tuple[IngestPaper, dict]:
    """Lock ``job`` and check that ``key`` is a pending question paper of it that the topic step
    may still write to; returns its row and its proposal paper. Raises ``ReviewActionError``: 409
    unless the job is ``review_ready`` and the paper undecided, 404 for an unknown paper, 422 for an
    answer-only paper (it has no topics)."""
    if job.status != "review_ready":
        raise ReviewActionError(409, f"A {job.status} job's topics cannot be edited")
    db.refresh(job, with_for_update=True)
    paper = current_papers(job).get(key)
    row = paper and (get_row(db, job, key) or (sync_job_papers(db, job) and get_row(db, job, key)))
    if paper is None or row is None:
        raise ReviewActionError(404, f"This job has no paper {key!r}")
    done = outcomes(job).get(key)
    if done or row.status != "pending":
        raise ReviewActionError(409, f"Paper {key!r} was already {done or row.status}")
    if paper.get("role") == "answer_only":
        raise ReviewActionError(422, f"Paper {key!r} holds answers only and has no topics")
    return row, paper


def _paper_question(paper: dict, key: str, number: int) -> dict:
    question = next((q for q in paper.get("questions", []) if q["number"] == number), None)
    if question is None:
        raise ReviewActionError(404, f"Paper {key!r} has no question {number}")
    return question


def save_question_draft(db: Session, job: IngestJob, key: str, number: int, parts: list[dict]) -> dict:
    """Replace question ``number``'s entry in paper ``key``'s topic draft with ``parts``, marked
    ``admin`` (last write wins). Does not commit. Returns the entry."""
    row, paper = lock_open_question_paper(db, job, key)
    question = _paper_question(paper, key, number)
    return write_entry(row, number, parts, "admin", fingerprint(question))


def label_draft_question(
    db: Session, job: IngestJob, key: str, number: int, store: ObjectStore, label_question: Callable
) -> dict:
    """AI-label question ``number`` of pending paper ``key``: its question boxes, cropped from the
    review page images, against the paper's saved subject + stream (422 when either is unset). The
    suggestion is written to the topic draft (``ai``) before answering, so one that lands after the
    admin left is kept. Commits: the job's lock is released while Claude works.

    Returns the entry plus ``saved`` and ``reason``: why it was not written, ``admin`` (the entry is
    the admin's: their edit wins) or ``stale`` (the question's boxes or the paper's subject or
    stream changed meanwhile, so it was labelled from something no longer there); None when saved.
    Raises ``ReviewActionError`` or ``LabellingError`` (whose ``log_name`` names the question); the
    caller rolls back."""
    log_name = f"{key} Q{number} of job {job.id}"
    with Timer() as t_total:
        row, paper = lock_open_question_paper(db, job, key)
        question = _paper_question(paper, key, number)
        if row.subject_id is None or row.stream_id is None:
            raise ReviewActionError(422, "Set the paper's subject and stream before labelling its topics")
        scope = (row.subject_id, row.stream_id)
        db.commit()  # release the job's lock while Claude works
        with Timer() as t_img:
            images = [downscale_for_ai(c) for c in review_crops(job, paper, question["question_rects"], store)]
        result = suggest_parts(
            db, label_question, images, subject_id=scope[0], stream_id=scope[1], log_name=log_name,
        )
        parts, labelled_from = parts_from_suggestion(result.parts), fingerprint(question)
        row, paper = lock_open_question_paper(db, job, key)
        current = next((q for q in paper.get("questions", []) if q["number"] == number), None)
        reason = "stale" if current is None else ai_refusal(row, current, labelled_from, scope)
        if reason is None:
            entry = write_entry(row, number, parts, "ai", labelled_from)
        else:
            entry = {"parts": parts, "source": "ai", "fingerprint": labelled_from}
        db.commit()
    log_event(
        f"AI labelled {log_name} ({len(images)} box(es)) in {t_total.elapsed:.1f}s: "
        f"images {t_img.elapsed:.2f}s, Claude {result.label_seconds:.1f}s"
        f"{'' if reason is None else f', draft left as it was ({reason})'}"
    )
    return {**entry, "saved": reason is None, "reason": reason}

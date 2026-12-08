"""The topic draft of a pending auto-import question paper (#100).

While the admin works on a paper's topic step, each question's parts, topics and marks are saved on
the paper's ``ingest_paper`` row (``topic_draft``), keyed by question number (as text, it is JSON):

    {"3": {"parts": [{"label": "(a)", "marks": 2,
                      "topic_assignments": [{"topic_id": 1, "subtopics": [{"subtopic_id": 4}]}]}],
           "source": "admin",            # or "ai": who wrote the entry last
           "fingerprint": "9c1f..."}}    # of the question's question rectangles when written

``parts`` has the shape every parts payload has (``PartIn``). Saving an entry checks nothing about
topics: the draft is the admin's work in progress (a chip may even be red). Confirming the paper
checks every entry with the rules the topic save uses and writes them in the paper's commit
(:func:`draft_parts_for_confirm`). See docs/features/auto-import.md and docs/features/ai-labelling.md.
"""

import hashlib
import json
from types import SimpleNamespace
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.orm import IngestJob, IngestPaper
from app.services.answer_coverage import current_papers
from app.services.ingest_confirm import ReviewActionError, outcomes
from app.services.ingest_papers import get_row, sync_job_papers
from app.services.question_parts import scoped_topic_ids, validate_parts

# The width of ``question_part.label``: a longer label is refused, never cut.
PART_LABEL_MAX = 32


def fingerprint(question: dict) -> str:
    """What a question's question rectangles look like, as a short hash: an entry whose question
    no longer has this fingerprint was labelled from other boxes (#102)."""
    rects = [
        [rect["page"], *(round(float(rect[k]), 1) for k in ("x0", "y0", "x1", "y1"))]
        for rect in question.get("question_rects", [])
    ]
    return hashlib.sha256(json.dumps(rects).encode()).hexdigest()[:16]


def _open_question_paper(db: Session, job: IngestJob, key: str) -> tuple[IngestPaper, dict]:
    """The pending question paper ``key`` of a ``review_ready`` job (its row and its proposal), or a
    ``ReviewActionError``. Locks the job, so two saves of one paper's draft run one after another."""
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
    row, paper = _open_question_paper(db, job, key)
    question = _paper_question(paper, key, number)
    entry = {"parts": parts, "source": "admin", "fingerprint": fingerprint(question)}
    row.topic_draft = {**(row.topic_draft or {}), str(number): entry}  # a new dict: JSON is not tracked in place
    return entry


def question_to_label(db: Session, job: IngestJob, key: str, number: int) -> tuple[dict, dict, int, int]:
    """What AI labelling of question ``number`` of pending paper ``key`` needs: ``(paper,
    question, subject_id, stream_id)``, the subject and stream being the paper's saved ones (422
    when either is unset). Locks the job: the caller ends the transaction before calling Claude."""
    row, paper = _open_question_paper(db, job, key)
    question = _paper_question(paper, key, number)
    if row.subject_id is None or row.stream_id is None:
        raise ReviewActionError(422, "Set the paper's subject and stream before labelling its topics")
    return paper, question, row.subject_id, row.stream_id


def parts_from_suggestion(parts: list[dict]) -> list[dict]:
    """The labeller's parts (``selections``: one ``{topic_id, subtopic_id}`` each, ``subtopic_id``
    null for a bare topic) in the shape the topic draft holds them (``topic_assignments``). A topic
    picked both bare and through a subtopic keeps the subtopic only, as the Parts editor saves it."""
    out = []
    for p in parts:
        by_topic: dict[int, list[dict]] = {}
        for sel in p.get("selections") or []:
            subtopics = by_topic.setdefault(sel["topic_id"], [])
            if sel.get("subtopic_id") is not None:
                subtopics.append({"subtopic_id": sel["subtopic_id"]})
        out.append({
            "label": p.get("label") or "",
            "marks": p.get("marks"),
            "topic_assignments": [{"topic_id": t, "subtopics": subs} for t, subs in by_topic.items()],
        })
    return out


def keep_ai_suggestion(
    db: Session, job: IngestJob, key: str, number: int, parts: list[dict],
    labelled_fingerprint: str, labelled_scope: tuple[int, int],
) -> tuple[dict, bool]:
    """Write ``parts`` (the AI's suggestion for question ``number``, labelled from boxes with
    ``labelled_fingerprint`` against ``labelled_scope``, a ``(subject_id, stream_id)``) as that
    question's topic draft entry, marked ``ai``, unless the entry is the admin's (their edit wins)
    or the question's boxes or the paper's subject or stream changed while Claude worked. Does not
    commit. Returns ``(entry, whether it was written)``."""
    row, paper = _open_question_paper(db, job, key)
    question = _paper_question(paper, key, number)
    entry = {"parts": parts, "source": "ai", "fingerprint": labelled_fingerprint}
    current = (row.topic_draft or {}).get(str(number))
    stale = fingerprint(question) != labelled_fingerprint or (row.subject_id, row.stream_id) != labelled_scope
    if (current and current.get("source") == "admin") or stale:
        return entry, False
    row.topic_draft = {**(row.topic_draft or {}), str(number): entry}  # a new dict: JSON is not tracked in place
    return entry, True


def _rows_with_drafts(db: Session, job: IngestJob):
    return db.scalars(
        select(IngestPaper).where(IngestPaper.job_id == job.id, IngestPaper.topic_draft.isnot(None))
    ).all()


def reconcile_topic_drafts(db: Session, job: IngestJob) -> None:
    """After the admin's box edits were saved: keep each entry whose question is still in its paper
    with the question rectangles it was labelled from, and drop the rest (a question merged,
    deleted or renumbered away, or whose boxes changed, is labelled again). Answer rectangles are
    not in the fingerprint, so editing them keeps every entry. Does not commit."""
    papers = current_papers(job)
    for row in _rows_with_drafts(db, job):
        questions = {str(q["number"]): q for q in (papers.get(row.paper_key) or {}).get("questions", [])}
        kept = {
            number: entry for number, entry in row.topic_draft.items()
            if number in questions and entry.get("fingerprint") == fingerprint(questions[number])
        }
        if kept != row.topic_draft:
            row.topic_draft = kept or None


def clear_topic_drafts(db: Session, job: IngestJob) -> None:
    """Drop every paper's topic draft (a Retry regenerated the proposal they were labelled from).
    Does not commit."""
    for row in _rows_with_drafts(db, job):
        row.topic_draft = None


def topic_drafts(db: Session, job: IngestJob) -> dict[str, dict]:
    """Each pending paper's topic draft, by paper key (papers without one are left out)."""
    rows = db.scalars(
        select(IngestPaper).where(
            IngestPaper.job_id == job.id, IngestPaper.status == "pending", IngestPaper.topic_draft.isnot(None)
        )
    )
    return {r.paper_key: r.topic_draft for r in rows if r.topic_draft}


def _as_parts(parts: list[dict]) -> list[SimpleNamespace]:
    """Stored parts as the ``PartIn``-shaped objects ``question_parts`` reads."""
    return [
        SimpleNamespace(
            label=p.get("label") or "",
            marks=p.get("marks"),
            topic_assignments=[
                SimpleNamespace(
                    topic_id=a["topic_id"],
                    subtopics=[SimpleNamespace(subtopic_id=s["subtopic_id"]) for s in a.get("subtopics", [])],
                )
                for a in p.get("topic_assignments", [])
            ],
        )
        for p in parts
    ]


def draft_parts_for_confirm(
    db: Session, row: IngestPaper | None, numbers: set[int], subject_id: int, stream_id: int
):
    """The parts each question of paper ``row`` (its question ``numbers``; an entry for any other
    number is left out) is confirmed with, from its topic draft, checked
    the way the topic save checks them (every topic in ``subject_id`` + ``stream_id``, every
    subtopic under its topic, part labels at most ``PART_LABEL_MAX`` long), all before anything is
    written. Returns ``({question number: parts}, valid topic ids)``; a question with no entry is
    left out (it keeps its one blank part). A bad entry raises ``ReviewActionError`` (422)."""
    draft = (row.topic_draft if row is not None else None) or {}
    valid = scoped_topic_ids(db, subject_id, stream_id)
    out: dict[int, list] = {}
    for number, entry in draft.items():
        if int(number) not in numbers:
            continue
        parts = _as_parts(entry.get("parts") or [])
        for p in parts:
            if len(p.label) > PART_LABEL_MAX:
                raise ReviewActionError(
                    422, f"Question {number}: part label {p.label!r} is longer than {PART_LABEL_MAX} characters"
                )
        try:
            validate_parts(db, parts, valid)
        except HTTPException as e:
            raise ReviewActionError(e.status_code, f"Question {number}: {e.detail}")
        out[int(number)] = parts
    return out, valid

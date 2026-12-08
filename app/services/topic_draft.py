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
(:func:`draft_parts_for_confirm`).

Every way a draft goes out of date is a function here: a new subject or stream
(:func:`clear_draft_on_new_scope`), a skip or role switch (:func:`clear_draft`), saved box edits
(:func:`reconcile_topic_drafts`) and a Retry that regenerated the proposal
(:func:`clear_topic_drafts`). The topic step's own actions, which lock the job, are in
``app/services/topic_step.py``. See docs/features/auto-import.md and docs/features/ai-labelling.md.
"""

import hashlib
import json
from types import SimpleNamespace
from typing import Literal

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.orm import PART_LABEL_MAX, IngestJob, IngestPaper
from app.services.answer_coverage import current_papers
from app.services.question_parts import scoped_topic_ids, validate_parts
from app.services.review_errors import ReviewActionError


def fingerprint(question: dict) -> str:
    """What a question's question rectangles look like, as a short hash: an entry whose question
    no longer has this fingerprint was labelled from other boxes (#102)."""
    rects = [
        [rect["page"], *(round(float(rect[k]), 1) for k in ("x0", "y0", "x1", "y1"))]
        for rect in question.get("question_rects", [])
    ]
    return hashlib.sha256(json.dumps(rects).encode()).hexdigest()[:16]


def write_entry(row: IngestPaper, number: int, parts: list[dict], source: str, labelled_from: str) -> dict:
    """Make ``parts`` question ``number``'s entry in ``row``'s topic draft, written by ``source``
    (``admin`` or ``ai``) from boxes with fingerprint ``labelled_from``. Does not commit. Returns
    the entry."""
    entry = {"parts": parts, "source": source, "fingerprint": labelled_from}
    row.topic_draft = {**(row.topic_draft or {}), str(number): entry}  # a new dict: JSON is not tracked in place
    return entry


def ai_refusal(
    row: IngestPaper, question: dict, labelled_from: str, labelled_scope: tuple[int, int]
) -> Literal["admin", "stale"] | None:
    """Why an AI suggestion for ``question`` (labelled from boxes with fingerprint
    ``labelled_from`` against ``labelled_scope``, a ``(subject_id, stream_id)``) must not be
    written to ``row``'s draft: ``admin`` when the entry is the admin's (their edit wins), ``stale``
    when the question's boxes or the paper's subject or stream changed while Claude worked; else
    None."""
    current = (row.topic_draft or {}).get(str(question["number"]))
    if current and current.get("source") == "admin":
        return "admin"
    if fingerprint(question) != labelled_from or (row.subject_id, row.stream_id) != labelled_scope:
        return "stale"
    return None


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


# --- invalidation -------------------------------------------------------------------------------


def clear_draft(row: IngestPaper | None) -> None:
    """Drop ``row``'s whole topic draft: the paper was skipped (its draft has nowhere to go) or
    switched role (its boxes changed sides; an answer-only paper has no topics). Does not commit."""
    if row is not None:
        row.topic_draft = None


def clear_draft_on_new_scope(row: IngestPaper, subject_id: int | None, stream_id: int | None) -> None:
    """``row`` is about to take ``subject_id`` + ``stream_id``: if either differs from what it has,
    drop its topic draft, whose topics belong to the old ones (#102). Call it before writing them,
    whoever does (the review sidebar, or the worker re-reading the cover after a Retry). Does not
    commit."""
    if (row.subject_id, row.stream_id) != (subject_id, stream_id):
        row.topic_draft = None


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
        clear_draft(row)


# --- reading ------------------------------------------------------------------------------------


def topic_drafts(db: Session, job: IngestJob) -> dict[str, dict]:
    """Each pending question paper's topic draft, by paper key (papers without one are left out)."""
    rows = db.scalars(
        select(IngestPaper).where(
            IngestPaper.job_id == job.id, IngestPaper.status == "pending", IngestPaper.role == "question",
            IngestPaper.topic_draft.isnot(None),
        )
    )
    return {r.paper_key: r.topic_draft for r in rows if r.topic_draft}


def topics_in_progress(row: IngestPaper) -> bool:
    """Whether ``row`` is a pending question paper with topics entered on its topic step."""
    return row.status == "pending" and row.role == "question" and bool(row.topic_draft)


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
    number is left out) is confirmed with, from its topic draft, checked the way the topic save
    checks them (every topic in ``subject_id`` + ``stream_id``, every subtopic under its topic,
    part labels at most ``PART_LABEL_MAX`` long), all before anything is written. Returns
    ``({question number: parts}, valid topic ids)``; a question with no entry is left out (it keeps
    its one blank part). A bad entry raises ``ReviewActionError`` (422)."""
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

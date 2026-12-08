"""The AI labelling core: question images + a subject and stream in, suggested parts out.

It needs no bank ``Question``, so it serves both ``/ai-topics`` (a question already in the bank,
for Manual import and Manage Papers) and auto-import topic review (a proposal question that has no
``Question`` row yet). The caller fetches and downscales the images; this loads the subject +
stream's topic list, calls the question labeller and maps its failures to one ``LabellingError``
per HTTP status, so every caller reports them the same way.
"""

from dataclasses import dataclass
from typing import Callable

import anthropic
from sqlalchemy.orm import Session, selectinload

from app.ai.topic_labeler import TruncatedResponseError
from app.logger import Timer
from app.models.orm import Stream, Subject, Topic


class LabellingError(Exception):
    """The labeller failed. ``status``/``message`` are what the API answers; ``log_name`` (the
    question, as the caller named it) and ``reason`` make the caller's log line ("AI labelling of
    question <log_name> <reason>: <cause>")."""

    def __init__(self, status: int, message: str, reason: str, log_name):
        super().__init__(message)
        self.status = status
        self.message = message
        self.reason = reason
        self.log_name = log_name


@dataclass
class SuggestedParts:
    """The labeller's parts (``{label, marks, selections: [{topic_id, subtopic_id}]}``) and how long
    loading the topic list and the Claude call took, for the caller's timing log line."""

    parts: list[dict]
    topics_seconds: float
    label_seconds: float


@dataclass
class _Scope:
    subject: Subject
    stream: Stream


@dataclass
class _QuestionToLabel:
    """What the labeller reads off a question (``id`` for its log line, ``paper.subject.name`` and
    ``paper.stream.name`` for its prompt), without a bank ``Question``."""

    id: object
    paper: _Scope


def topic_options(db: Session, subject_id: int, stream_id: int) -> list[dict]:
    """The subject + stream's topics in topic-number order, each with its subtopics: the list the
    labeller may choose from."""
    topics = (
        db.query(Topic)
        .options(selectinload(Topic.subtopics))
        .filter(Topic.subject_id == subject_id, Topic.stream_id == stream_id)
        .order_by(Topic.topic_number)
        .all()
    )
    return [
        {
            "id": t.id,
            "name": t.name,
            "topic_number": t.topic_number,
            "subtopics": [{"id": s.id, "name": s.name} for s in t.subtopics],
        }
        for t in topics
    ]


def suggest_parts(
    db: Session,
    label_question: Callable,
    images: list[bytes],
    *,
    subject_id: int,
    stream_id: int,
    log_name,
) -> SuggestedParts:
    """Label one question from its (downscaled) question images against ``subject_id`` +
    ``stream_id``'s topics. ``log_name`` names the question in log lines (a bank question id, or
    e.g. "q1 Q3 of job …" for a proposal question). Raises ``LabellingError`` when the labeller fails."""
    with Timer() as t_topics:
        topics = topic_options(db, subject_id, stream_id)
        subject = db.get(Subject, subject_id)
        stream = db.get(Stream, stream_id)
    if subject is None or stream is None:
        raise LabellingError(422, "Unknown subject or stream", "had no subject or stream", log_name)
    question = _QuestionToLabel(id=log_name, paper=_Scope(subject=subject, stream=stream))
    try:
        with Timer() as t_label:
            result = label_question(question, topics, images)
    except TruncatedResponseError as e:
        raise LabellingError(
            502, "The AI response was cut off — please retry this question.", "was cut off", log_name
        ) from e
    except anthropic.RateLimitError as e:
        raise LabellingError(
            429, "AI topic labeling is rate limited — please retry in a moment.", "was rate limited", log_name
        ) from e
    except anthropic.APIError as e:
        raise LabellingError(
            503, "AI topic labeling is temporarily unavailable — please retry.", "failed", log_name
        ) from e
    return SuggestedParts(parts=result["parts"], topics_seconds=t_topics.elapsed, label_seconds=t_label.elapsed)

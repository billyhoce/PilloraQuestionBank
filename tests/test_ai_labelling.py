"""The shared AI labelling core (``app.services.ai_labelling``): labels question images with no
bank question behind them, for a subject + stream. ``/ai-topics`` goes through it too (its own
tests are in ``tests/test_ingest.py``)."""

import anthropic
import httpx
import pytest

from app.ai.topic_labeler import TruncatedResponseError
from app.models.orm import Subject, Topic
from app.services.ai_labelling import LabellingError, suggest_parts


def test_labels_images_without_a_bank_question(db_session, reference_data, stub_labeller):
    rd = reference_data
    parts = [
        {"label": "(a)", "marks": 2, "selections": [{"topic_id": rd["topic"].id, "subtopic_id": rd["subtopic"].id}]},
        {"label": "(b)", "marks": 1, "selections": []},
    ]
    stub_labeller.result = {"parts": parts}

    result = suggest_parts(
        db_session, stub_labeller, [b"img-1", b"img-2"],
        subject_id=rd["subject"].id, stream_id=rd["stream"].id, log_name="job 1 paper q1 Q3",
    )

    assert result.parts == parts
    question, _topics, images = stub_labeller.calls[0]
    assert images == [b"img-1", b"img-2"]
    assert question.paper.subject.name == "Math"
    assert question.paper.stream.name == "G3"


def test_sends_only_that_subject_and_streams_topics(db_session, reference_data, stub_labeller):
    rd = reference_data
    physics = Subject(name="Physics")
    db_session.add(physics)
    db_session.flush()
    bare = Topic(subject_id=rd["subject"].id, stream_id=rd["stream"].id, name="Bare", topic_number=2)
    other_subject = Topic(subject_id=physics.id, stream_id=rd["stream"].id, name="Forces", topic_number=1)
    other_stream = Topic(subject_id=rd["subject"].id, stream_id=rd["other_stream"].id, name="Fractions", topic_number=1)
    db_session.add_all([bare, other_subject, other_stream])
    db_session.flush()
    stub_labeller.result = {"parts": [{"label": "", "marks": None, "selections": []}]}

    suggest_parts(db_session, stub_labeller, [b"img"], subject_id=rd["subject"].id, stream_id=rd["stream"].id, log_name="x")

    _question, topics, _images = stub_labeller.calls[0]
    assert [t["id"] for t in topics] == [rd["topic"].id, bare.id]
    algebra = topics[0]
    assert algebra["name"] == "Algebra"
    assert algebra["subtopics"] == [{"id": rd["subtopic"].id, "name": rd["subtopic"].name}]
    assert topics[1]["subtopics"] == []


def _rate_limit_error():
    request = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    return anthropic.RateLimitError("rate limited", response=httpx.Response(429, request=request), body=None)


def _connection_error():
    return anthropic.APIConnectionError(request=httpx.Request("POST", "https://api.anthropic.com/v1/messages"))


@pytest.mark.parametrize("error, status, words", [
    (TruncatedResponseError("hit max_tokens"), 502, "cut off"),
    (_rate_limit_error(), 429, "rate limited"),
    (_connection_error(), 503, "temporarily unavailable"),
])
def test_labeller_failures_map_to_one_status_each(db_session, reference_data, stub_labeller, error, status, words):
    rd = reference_data
    stub_labeller.error = error

    with pytest.raises(LabellingError) as caught:
        suggest_parts(db_session, stub_labeller, [b"img"], subject_id=rd["subject"].id, stream_id=rd["stream"].id, log_name="x")

    assert caught.value.status == status
    assert words in caught.value.message


def test_unknown_subject_or_stream_is_refused_without_calling_the_labeller(db_session, reference_data, stub_labeller):
    rd = reference_data

    with pytest.raises(LabellingError) as caught:
        suggest_parts(db_session, stub_labeller, [b"img"], subject_id=rd["subject"].id, stream_id=99999, log_name="x")

    assert caught.value.status == 422
    assert stub_labeller.calls == []

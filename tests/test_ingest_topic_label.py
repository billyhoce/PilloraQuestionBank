"""AI labelling of a proposal question (#101): ``POST .../papers/{key}/topic-draft/{number}/ai``
crops the question's boxes from the review page images, labels them, and keeps the suggestion in
the paper's topic draft before answering."""

import io

import pytest
from PIL import Image

from app.ai.topic_labeler import TruncatedResponseError
from app.deps import get_question_labeller
from app.main import app
from app.services.ingest_jobs import job_prefix
from app.services.ingest_review import REVIEW_ZOOM
from tests.test_ai_labelling import _connection_error, _rate_limit_error
from tests.test_ingest_confirm import H, W, paper, proposal
from tests.test_ingest_review import make_job


def webp(width, height) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buf, format="WEBP")
    return buf.getvalue()


@pytest.fixture
def env(db_session, admin_user, fake_object_store, reference_data):
    """``setup()`` makes a review_ready job whose paper q1 has two questions (Q1: boxes on pages 1
    and 2; Q2: one box on page 2), with every review page image in the store; ``save_scope``
    saves the paper's subject and stream (or leaves one unset) as the admin would from the sidebar."""
    rd = reference_data

    def setup(prop=None, **kw):
        job = make_job(db_session, admin_user, proposal=prop or proposal(), pages=3, **kw)
        for n in (1, 2, 3):
            fake_object_store.objects[f"{job_prefix(job.source_key)}pages/p{n:02d}.webp"] = webp(
                round(W * REVIEW_ZOOM), round(H * REVIEW_ZOOM)
            )
        return job

    def save_scope(client, job, subject=True, stream=True, key="q1"):
        body = {"subject_id": rd["subject"].id if subject else None, "stream_id": rd["stream"].id if stream else None}
        assert client.put(f"/api/import/jobs/{job.id}/papers/{key}/metadata", json=body).status_code == 200

    return setup, save_scope


def label_url(job, number, key="q1"):
    return f"/api/import/jobs/{job.id}/papers/{key}/topic-draft/{number}/ai"


def drafts(client, job):
    return client.get(f"/api/import/jobs/{job.id}/review").json()["topic_drafts"]


def suggestion(rd):
    """What the labeller answers: (a) tests a subtopic, (b) a bare topic, (c) nothing."""
    return {"parts": [
        {"label": "(a)", "marks": 2, "selections": [{"topic_id": rd["topic"].id, "subtopic_id": rd["subtopic"].id}]},
        {"label": "(b)", "marks": 1, "selections": [{"topic_id": rd["topic"].id, "subtopic_id": None}]},
        {"label": "(c)", "marks": None, "selections": []},
    ]}


def stored_parts(rd):
    """``suggestion`` as the topic draft holds parts (the save-topics shape)."""
    return [
        {"label": "(a)", "marks": 2, "topic_assignments": [{"topic_id": rd["topic"].id, "subtopics": [{"subtopic_id": rd["subtopic"].id}]}]},
        {"label": "(b)", "marks": 1, "topic_assignments": [{"topic_id": rd["topic"].id, "subtopics": []}]},
        {"label": "(c)", "marks": None, "topic_assignments": []},
    ]


def test_the_suggestion_is_kept_in_the_topic_draft_as_ai_and_returned(admin_client, env, reference_data, stub_labeller):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    stub_labeller.result = suggestion(reference_data)

    resp = admin_client.post(label_url(job, 1))

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["parts"] == stored_parts(reference_data)
    assert body["source"] == "ai"
    assert body["saved"] is True
    entry = drafts(admin_client, job)["q1"]["1"]
    assert entry["source"] == "ai"
    assert entry["parts"] == stored_parts(reference_data)
    assert entry["fingerprint"]


def test_labels_the_question_boxes_cropped_from_the_review_images(admin_client, env, stub_labeller):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)

    assert admin_client.post(label_url(job, 1)).status_code == 200

    question, _topics, images = stub_labeller.calls[0]
    # Q1's two boxes (450 x 250 pt each), cropped at 144 dpi (900 x 500 px), then downscaled to the
    # AI's 768 px long side.
    assert [Image.open(io.BytesIO(b)).size for b in images] == [(768, 426), (768, 426)]
    assert question.paper.subject.name == "Math"


def test_an_admin_entry_is_never_overwritten_but_the_suggestion_is_still_returned(
    admin_client, env, reference_data, stub_labeller
):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    mine = [{"label": "", "marks": 7, "topic_assignments": []}]
    assert admin_client.put(f"/api/import/jobs/{job.id}/papers/q1/topic-draft/1", json={"parts": mine}).status_code == 200
    stub_labeller.result = suggestion(reference_data)

    resp = admin_client.post(label_url(job, 1))

    assert resp.status_code == 200, resp.text
    assert resp.json()["saved"] is False
    assert resp.json()["reason"] == "admin"
    assert resp.json()["parts"] == stored_parts(reference_data)
    entry = drafts(admin_client, job)["q1"]["1"]
    assert (entry["source"], entry["parts"]) == ("admin", mine)


def stale_while_labelling(stub, change):
    """Make the labeller run ``change()`` while it works, as a save from another tab would."""
    def label(question, topics, images):
        change()
        return stub(question, topics, images)

    app.dependency_overrides[get_question_labeller] = lambda: label  # the stub fixture removes it


def test_a_suggestion_for_boxes_that_changed_meanwhile_is_not_kept_and_says_stale(
    admin_client, db_session, env, reference_data, stub_labeller
):
    from app.models.orm import IngestPaper

    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    stub_labeller.result = suggestion(reference_data)

    def move_a_box():
        edited = {**job.proposal, "papers": [{**job.proposal["papers"][0], "questions": [
            {**qn, "question_rects": [{**qn["question_rects"][0], "y0": qn["question_rects"][0]["y0"] + 40}]}
            if qn["number"] == 1 else qn
            for qn in job.proposal["papers"][0]["questions"]
        ]}]}
        job.proposal_edited = edited
        db_session.commit()

    stale_while_labelling(stub_labeller, move_a_box)
    resp = admin_client.post(label_url(job, 1))

    assert resp.status_code == 200, resp.text
    assert (resp.json()["saved"], resp.json()["reason"]) == (False, "stale")
    assert drafts(admin_client, job) == {}
    assert db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one().topic_draft is None


def test_a_suggestion_for_a_stream_changed_meanwhile_says_stale(admin_client, db_session, env, reference_data, stub_labeller):
    from app.models.orm import IngestPaper

    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    stub_labeller.result = suggestion(reference_data)

    def change_stream():
        row = db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one()
        row.stream_id = reference_data["other_stream"].id
        db_session.commit()

    stale_while_labelling(stub_labeller, change_stream)
    resp = admin_client.post(label_url(job, 1))

    assert (resp.json()["saved"], resp.json()["reason"]) == (False, "stale")
    assert drafts(admin_client, job) == {}


def test_a_kept_suggestion_has_no_reason(admin_client, env, reference_data, stub_labeller):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    body = admin_client.post(label_url(job, 1)).json()
    assert body["saved"] is True and body["reason"] is None


def test_labelling_again_replaces_an_ai_entry_and_leaves_the_other_questions(
    admin_client, env, reference_data, stub_labeller
):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    stub_labeller.result = {"parts": [{"label": "", "marks": 4, "selections": []}]}
    admin_client.post(label_url(job, 1))
    admin_client.post(label_url(job, 2))
    stub_labeller.result = suggestion(reference_data)

    assert admin_client.post(label_url(job, 1)).json()["saved"] is True

    q1, q2 = drafts(admin_client, job)["q1"]["1"], drafts(admin_client, job)["q1"]["2"]
    assert q1["parts"] == stored_parts(reference_data)
    assert q2["parts"] == [{"label": "", "marks": 4, "topic_assignments": []}]


def test_refused_on_a_job_not_ready_for_review(admin_client, env, stub_labeller):
    setup, _ = env
    job = setup(status="running")
    assert admin_client.post(label_url(job, 1)).status_code == 409
    assert stub_labeller.calls == []


def test_refused_on_a_decided_paper(admin_client, env, stub_labeller):
    setup, save_scope = env
    job = setup(prop=proposal(paper("q1", "a1"), paper("q2", "a2")))
    save_scope(admin_client, job)
    assert admin_client.post(f"/api/import/jobs/{job.id}/skip", json={"paper_label": "q1"}).status_code == 200

    resp = admin_client.post(label_url(job, 1))

    assert resp.status_code == 409
    assert "skipped" in resp.json()["detail"]
    assert stub_labeller.calls == []


@pytest.mark.parametrize("subject, stream", [(False, True), (True, False)])
def test_refused_while_the_paper_has_no_subject_or_stream(admin_client, env, stub_labeller, subject, stream):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job, subject=subject, stream=stream)

    resp = admin_client.post(label_url(job, 1))

    assert resp.status_code == 422
    assert "subject and stream" in resp.json()["detail"]
    assert stub_labeller.calls == []
    assert drafts(admin_client, job) == {}


def test_refused_for_a_question_or_paper_the_job_does_not_have(admin_client, env, stub_labeller):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    assert admin_client.post(label_url(job, 9)).status_code == 404
    assert admin_client.post(label_url(job, 1, key="q7")).status_code == 404
    assert stub_labeller.calls == []


@pytest.mark.parametrize("error, status, message", [
    (TruncatedResponseError("hit max_tokens"), 502, "The AI response was cut off — please retry this question."),
    (_rate_limit_error(), 429, "AI topic labeling is rate limited — please retry in a moment."),
    (_connection_error(), 503, "AI topic labeling is temporarily unavailable — please retry."),
])
def test_labeller_failures_map_as_ai_topics_does_and_leave_the_draft_alone(
    admin_client, env, stub_labeller, error, status, message
):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    stub_labeller.error = error

    resp = admin_client.post(label_url(job, 1))

    assert resp.status_code == status
    assert resp.json()["detail"] == message
    assert drafts(admin_client, job) == {}


def test_refused_when_a_review_image_of_the_question_is_missing(admin_client, env, fake_object_store, stub_labeller):
    setup, save_scope = env
    job = setup()
    save_scope(admin_client, job)
    del fake_object_store.objects[f"{job_prefix(job.source_key)}pages/p02.webp"]

    resp = admin_client.post(label_url(job, 1))

    assert resp.status_code == 409
    assert "page 2" in resp.json()["detail"]
    assert stub_labeller.calls == []


def test_admin_only(public_client, env):
    setup, _ = env
    job = setup()
    assert public_client.post(label_url(job, 1)).status_code == 403

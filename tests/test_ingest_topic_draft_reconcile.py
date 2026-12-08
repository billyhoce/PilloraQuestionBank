"""The topic draft follows the rest of the review (#102): saved box edits drop the entries of
questions whose question rectangles changed or that are gone, a subject or stream change clears the
draft, and Skip and a proposal-changing Retry clear it."""

import pytest

from app.models.orm import IngestPaper, Subject
from tests.test_ingest_confirm import paper, proposal, q, r
from tests.test_ingest_topic_draft import draft_url, env, part, review_drafts  # noqa: F401 (env: fixture)


def drafted(client, job, *numbers):
    """Save a one-part entry for each question in ``numbers`` of paper q1."""
    for n in numbers:
        assert client.put(draft_url(job, n), json={"parts": [part("(a)", n)]}).status_code == 200


def save_questions(client, job, questions):
    body = {"papers": [{"questions": questions, "orphan_answers": []}]}
    resp = client.put(f"/api/import/jobs/{job.id}/proposal", json=body)
    assert resp.status_code == 200, resp.text


Q1 = q(1, [r(1), r(2)], [r(3, 10, 10, 200, 60)])
Q2 = q(2, [r(2, 50, 400, 300, 600)])


def test_moving_one_questions_box_drops_only_that_questions_entry(admin_client, env):
    setup, _ = env
    job = setup()
    drafted(admin_client, job, 1, 2)
    save_questions(admin_client, job, [Q1, q(2, [r(2, 50, 420, 300, 600)])])
    assert set(review_drafts(admin_client, job)["q1"]) == {"1"}


def test_removing_a_question_drops_its_entry(admin_client, env):
    setup, _ = env
    job = setup()
    drafted(admin_client, job, 1, 2)
    save_questions(admin_client, job, [Q1])
    assert set(review_drafts(admin_client, job)["q1"]) == {"1"}


def test_renumbering_a_question_drops_its_entry(admin_client, env):
    """Its entry was for question 2; the same boxes are now question 3, which is labelled afresh."""
    setup, _ = env
    job = setup()
    drafted(admin_client, job, 1, 2)
    save_questions(admin_client, job, [Q1, {**Q2, "number": 3}])
    assert set(review_drafts(admin_client, job)["q1"]) == {"1"}


def test_answer_box_edits_keep_every_entry(admin_client, env):
    setup, _ = env
    job = setup()
    drafted(admin_client, job, 1, 2)
    before = review_drafts(admin_client, job)
    save_questions(admin_client, job, [{**Q1, "answer_rects": []}, {**Q2, "answer_rects": [r(3, 10, 100, 200, 160)]}])
    assert review_drafts(admin_client, job) == before


def save_metadata(client, job, fields):
    resp = client.put(f"/api/import/jobs/{job.id}/papers/q1/metadata", json=fields)
    assert resp.status_code == 200, resp.text


def details(meta, **changes):
    return {**{k: v for k, v in meta.items() if k != "is_premium"}, **changes}


@pytest.mark.parametrize("field", ["subject_id", "stream_id"])
def test_a_subject_or_stream_change_clears_the_whole_draft(admin_client, db_session, env, reference_data, field):
    setup, meta = env
    job = setup()
    save_metadata(admin_client, job, details(meta))
    drafted(admin_client, job, 1, 2)
    if field == "stream_id":
        # with a level of the stream's own school level: a conflicting pair is not saved at all
        change = {"stream_id": reference_data["other_stream"].id, "level_id": reference_data["other_level"].id}
    else:
        science = Subject(name="Science")
        db_session.add(science)
        db_session.commit()
        change = {"subject_id": science.id}
    save_metadata(admin_client, job, details(meta, **change))
    assert review_drafts(admin_client, job) == {}


def test_other_detail_changes_keep_the_draft(admin_client, env, reference_data):
    setup, meta = env
    job = setup()
    save_metadata(admin_client, job, details(meta))
    drafted(admin_client, job, 1, 2)
    before = review_drafts(admin_client, job)
    save_metadata(admin_client, job, details(
        meta, school_id=None, new_school_name="Hwa Chong", year=2023, level_id=None, exam_type_id=None,
        paper_number="2",
    ))
    assert review_drafts(admin_client, job) == before


def test_skip_clears_the_papers_draft_and_leaves_the_others(admin_client, db_session, env):
    setup, _ = env
    job = setup(prop=proposal(paper("q1", "a1"), paper("q2", "a2")))
    drafted(admin_client, job, 1)
    assert admin_client.put(draft_url(job, 1, key="q2"), json={"parts": [part()]}).status_code == 200
    assert admin_client.post(f"/api/import/jobs/{job.id}/skip", json={"paper_label": "q1"}).status_code == 200
    db_session.expire_all()
    rows = {r.paper_key: r for r in db_session.query(IngestPaper).filter_by(job_id=job.id)}
    assert rows["q1"].topic_draft is None  # a skipped paper's draft is not kept anywhere
    assert set(review_drafts(admin_client, job)) == {"q2"}


def test_retry_is_allowed_while_papers_have_drafts(admin_client, env):
    """Drafted papers are still undecided; a Retry that regenerates the proposal clears the drafts
    (tests/test_worker.py), one that does not keeps them."""
    setup, _ = env
    job = setup()
    drafted(admin_client, job, 1)
    resp = admin_client.post(f"/api/import/jobs/{job.id}/retry")
    assert resp.status_code == 200, resp.text
    assert set(review_drafts(admin_client, job)["q1"]) == {"1"}


def test_a_save_that_leaves_no_entry_leaves_no_draft(admin_client, env):
    setup, _ = env
    job = setup()
    drafted(admin_client, job, 2)
    save_questions(admin_client, job, [Q1])
    assert review_drafts(admin_client, job) == {}


def test_making_the_paper_answers_only_clears_its_draft(admin_client, db_session, env):
    setup, _ = env
    job = setup()
    drafted(admin_client, job, 1, 2)
    resp = admin_client.post(f"/api/import/jobs/{job.id}/papers/q1/role", json={"role": "answer_only"})
    assert resp.status_code == 200, resp.text
    db_session.expire_all()
    assert db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one().topic_draft is None
    assert review_drafts(admin_client, job) == {}


@pytest.mark.parametrize("cover_stream, kept", [("stream", True), ("other_stream", False)])
def test_a_cover_read_again_with_another_subject_or_stream_clears_the_draft(
    db_session, env, reference_data, cover_stream, kept
):
    """After a Retry the worker re-reads each cover (``sync_job_papers``); a pending paper whose
    details were not edited takes the new reading, and a new subject or stream drops its topics."""
    from app.services.ingest_papers import sync_job_papers

    setup, meta = env
    rd = reference_data
    cover = {k: v for k, v in meta.items() if k != "is_premium"}
    job = setup()
    job.report = {"paper_metadata": {"q1": cover}}
    sync_job_papers(db_session, job)
    row = db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one()
    draft = {"1": {"parts": [part()], "source": "ai", "fingerprint": "f"}}
    row.topic_draft = draft
    db_session.commit()

    job.report = {"paper_metadata": {"q1": {**cover, "stream_id": rd[cover_stream].id}}}
    sync_job_papers(db_session, job)
    db_session.commit()

    db_session.expire_all()
    row = db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one()
    assert row.topic_draft == (draft if kept else None)

"""The job list (review queue and All jobs) shows which pending papers have topics in progress: a
topic draft saved from the topic step, so one click goes back to it (#104)."""

from tests.test_ingest_confirm import paper, proposal
from tests.test_ingest_topic_draft import draft_url, env, part  # noqa: F401 (env is a fixture)


def listed_papers(client, job):
    jobs = client.get("/api/import/jobs", params={"job_id": str(job.id)}).json()["data"]
    return {p["key"]: p for p in jobs[0]["papers"]}


def test_a_pending_paper_with_a_topic_draft_is_in_progress_and_still_undecided(admin_client, env):
    setup, _ = env
    job = setup(prop=proposal(paper("q1", "a1"), paper("q2", "a2")))
    assert admin_client.put(draft_url(job, 1), json={"parts": [part()]}).status_code == 200
    papers = listed_papers(admin_client, job)
    assert papers["q1"]["topics_in_progress"] is True
    assert papers["q1"]["status"] == "pending"
    assert papers["q2"]["topics_in_progress"] is False


def test_a_decided_paper_is_never_in_progress(admin_client, env):
    setup, _ = env
    job = setup(prop=proposal(paper("q1", "a1"), paper("q2", "a2")))
    assert admin_client.put(draft_url(job, 1), json={"parts": [part()]}).status_code == 200
    assert admin_client.post(f"/api/import/jobs/{job.id}/skip", json={"paper_label": "q1"}).status_code == 200
    papers = listed_papers(admin_client, job)
    assert papers["q1"]["status"] == "skipped"
    assert papers["q1"]["topics_in_progress"] is False


def test_an_answer_only_paper_is_never_in_progress(admin_client, db_session, env):
    """Only a question paper has a topic step; a draft left on an answer-only paper is not shown."""
    from app.models.orm import IngestPaper

    setup, _ = env
    job = setup()
    assert admin_client.put(draft_url(job, 1), json={"parts": [part()]}).status_code == 200
    assert admin_client.post(f"/api/import/jobs/{job.id}/papers/q1/role", json={"role": "answer_only"}).status_code == 200
    row = db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one()
    row.topic_draft = {"1": {"parts": [part()], "source": "admin", "fingerprint": "f"}}  # however it got there
    db_session.commit()
    assert listed_papers(admin_client, job)["q1"]["topics_in_progress"] is False

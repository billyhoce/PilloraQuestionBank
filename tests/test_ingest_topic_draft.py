"""The topic draft: a pending auto-import paper's parts, topics and marks, saved per question while
the admin works on its topic step, and written with the paper when it is confirmed (#100)."""

import pytest

from app.models.orm import IngestPaper, Paper, Topic
from tests.test_ingest_confirm import paper, proposal, source_pdf
from tests.test_ingest_review import make_job


@pytest.fixture
def env(db_session, admin_user, fake_object_store, mock_s3, reference_data):
    def setup(prop=None, **kw):
        job = make_job(db_session, admin_user, proposal=prop or proposal(), pages=3, **kw)
        fake_object_store.objects[job.source_key] = source_pdf()
        return job

    rd = reference_data
    meta = {
        "subject_id": rd["subject"].id, "stream_id": rd["stream"].id, "level_id": rd["level"].id,
        "school_id": rd["school"].id, "exam_type_id": rd["exam_type"].id,
        "year": 2024, "paper_number": "1", "is_premium": False,
    }
    return setup, meta


def draft_url(job, number, key="q1"):
    return f"/api/import/jobs/{job.id}/papers/{key}/topic-draft/{number}"


def part(label="(a)", marks=2, topic_id=None, subtopic_ids=()):
    assignments = [] if topic_id is None else [
        {"topic_id": topic_id, "subtopics": [{"subtopic_id": s} for s in subtopic_ids]}
    ]
    return {"label": label, "marks": marks, "topic_assignments": assignments}


def review_drafts(client, job):
    return client.get(f"/api/import/jobs/{job.id}/review").json()["topic_drafts"]


# --- saving a question's draft -------------------------------------------------------------

def test_saved_draft_is_marked_admin_and_shown_in_the_review(admin_client, env, reference_data):
    setup, _ = env
    job = setup()
    topic = reference_data["topic"]
    parts = [part("(a)", 2, topic.id, [reference_data["subtopic"].id]), part("(b)", 3)]
    resp = admin_client.put(draft_url(job, 1), json={"parts": parts})
    assert resp.status_code == 200, resp.text
    entry = review_drafts(admin_client, job)["q1"]["1"]
    assert entry["source"] == "admin"
    assert entry["parts"] == parts
    assert entry["fingerprint"]


def test_a_second_save_replaces_the_entry_and_leaves_the_others(admin_client, env):
    setup, _ = env
    job = setup()
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)", 1)]})
    admin_client.put(draft_url(job, 2), json={"parts": [part("", 4)]})
    assert admin_client.put(draft_url(job, 1), json={"parts": [part("(b)", 5)]}).status_code == 200
    drafts = review_drafts(admin_client, job)["q1"]
    assert drafts["1"]["parts"] == [part("(b)", 5)]
    assert drafts["2"]["parts"] == [part("", 4)]


def test_saving_drafts_never_decides_the_paper_or_settles_the_job(admin_client, db_session, env, fake_object_store):
    setup, _ = env
    job = setup()
    admin_client.put(draft_url(job, 1), json={"parts": [part()]})
    admin_client.put(draft_url(job, 2), json={"parts": [part()]})
    db_session.refresh(job)
    assert job.status == "review_ready"
    assert not (job.report or {}).get("review_outcome")
    assert db_session.query(Paper).count() == 0
    assert fake_object_store.deleted_prefixes == []
    body = admin_client.get(f"/api/import/jobs/{job.id}/review").json()
    assert body["proposal"]["papers"][0]["outcome"] is None


def test_draft_refused_for_a_job_not_ready_for_review(admin_client, env):
    setup, _ = env
    job = setup(status="running")
    resp = admin_client.put(draft_url(job, 1), json={"parts": [part()]})
    assert resp.status_code == 409


def test_draft_refused_for_a_decided_paper(admin_client, env):
    setup, _ = env
    job = setup(prop=proposal(paper("q1", "a1"), paper("q2", "a2")))
    assert admin_client.post(f"/api/import/jobs/{job.id}/skip", json={"paper_label": "q1"}).status_code == 200
    resp = admin_client.put(draft_url(job, 1), json={"parts": [part()]})
    assert resp.status_code == 409
    assert "skipped" in resp.json()["detail"]


def test_draft_refused_for_a_question_not_in_the_paper(admin_client, env):
    setup, _ = env
    job = setup()
    assert admin_client.put(draft_url(job, 9), json={"parts": [part()]}).status_code == 404
    assert admin_client.put(draft_url(job, 1, key="q7"), json={"parts": [part()]}).status_code == 404


def test_draft_refuses_a_part_label_over_32_characters(admin_client, env):
    setup, _ = env
    job = setup()
    assert admin_client.put(draft_url(job, 1), json={"parts": [part("x" * 33)]}).status_code == 422
    assert review_drafts(admin_client, job) == {}


def test_the_review_carries_the_details_the_admin_saved_so_a_reload_keeps_them(admin_client, env, reference_data):
    """The topic step confirms with the sidebar's details: after a refresh they come from here."""
    setup, meta = env
    job = setup()
    assert admin_client.get(f"/api/import/jobs/{job.id}/review").json()["saved_metadata"] == {}
    edit = {k: v for k, v in meta.items() if k != "is_premium"}
    assert admin_client.put(f"/api/import/jobs/{job.id}/papers/q1/metadata", json=edit).status_code == 200
    saved = admin_client.get(f"/api/import/jobs/{job.id}/review").json()["saved_metadata"]
    assert saved == {"q1": {**edit, "new_school_name": None, "is_premium": None}}


def test_the_premium_choice_is_saved_with_the_details_so_a_reload_keeps_it(admin_client, env):
    """Unticking premium in the sidebar survives a refresh of the topic step (never re-ticked)."""
    setup, meta = env
    job = setup()
    resp = admin_client.put(f"/api/import/jobs/{job.id}/papers/q1/metadata", json={**meta, "is_premium": False})
    assert resp.status_code == 200, resp.text
    saved = admin_client.get(f"/api/import/jobs/{job.id}/review").json()["saved_metadata"]
    assert saved["q1"]["is_premium"] is False


def test_a_premium_choice_is_kept_even_when_no_other_detail_was_edited(admin_client, db_session, env):
    """Premium is never read from a cover, so choosing it leaves the details' source as it was."""
    from app.services.ingest_papers import sync_job_papers

    setup, meta = env
    job = setup()
    cover = {k: v for k, v in meta.items() if k != "is_premium"}
    job.report = {"paper_metadata": {"q1": cover}}
    sync_job_papers(db_session, job)
    db_session.commit()
    resp = admin_client.put(f"/api/import/jobs/{job.id}/papers/q1/metadata", json={**cover, "is_premium": False})
    assert resp.status_code == 200, resp.text
    assert resp.json()["metadata_source"] == "cover"
    saved = admin_client.get(f"/api/import/jobs/{job.id}/review").json()["saved_metadata"]
    assert saved["q1"] == {**cover, "new_school_name": None, "is_premium": False}


def test_details_pairing_a_stream_with_a_level_of_another_school_level_are_refused(admin_client, env, reference_data):
    """Next: topics saves the details first, so the conflict Confirm would refuse shows up before
    any topic work."""
    setup, meta = env
    job = setup()
    conflicting = {**meta, "level_id": reference_data["other_level"].id}
    resp = admin_client.put(f"/api/import/jobs/{job.id}/papers/q1/metadata", json=conflicting)
    assert resp.status_code == 422
    assert "different school levels" in resp.json()["detail"]
    assert admin_client.get(f"/api/import/jobs/{job.id}/review").json()["saved_metadata"] == {}


def test_draft_is_admin_only(public_client, env):
    setup, _ = env
    job = setup()
    assert public_client.put(draft_url(job, 1), json={"parts": [part()]}).status_code == 403


# --- confirming with the draft ---------------------------------------------------------------

def parts_of(db, paper_id):
    """Each question's parts as ``{number: [(label, marks, topic ids, subtopic ids)]}``."""
    db.expire_all()
    out = {}
    for question in db.get(Paper, paper_id).questions:
        out[question.question_number] = [
            (p.label, p.marks, sorted(t.topic_id for t in p.topics), sorted(s.subtopic_id for s in p.part_subtopics))
            for p in sorted(question.parts, key=lambda p: p.part_order)
        ]
    return out


def confirm(client, job, meta, key="q1"):
    return client.post(f"/api/import/jobs/{job.id}/confirm", json={**meta, "paper_label": key})


def test_confirm_writes_the_draft_parts_and_blank_parts_for_the_rest(admin_client, db_session, env, reference_data):
    setup, meta = env
    job = setup()
    topic, sub = reference_data["topic"], reference_data["subtopic"]
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)", 2, topic.id, [sub.id]), part("(b)", 3, topic.id)]})
    resp = confirm(admin_client, job, meta)
    assert resp.status_code == 201, resp.text
    assert parts_of(db_session, resp.json()["paper_id"]) == {
        1: [("(a)", 2, [topic.id], [sub.id]), ("(b)", 3, [topic.id], [])],
        2: [("", None, [], [])],
    }


def test_confirm_without_any_draft_gives_every_question_one_blank_part(admin_client, db_session, env):
    setup, meta = env
    job = setup()
    resp = confirm(admin_client, job, meta)
    assert resp.status_code == 201, resp.text
    assert parts_of(db_session, resp.json()["paper_id"]) == {1: [("", None, [], [])], 2: [("", None, [], [])]}


def refused_without_a_paper(client, db, job, meta, store, mock_s3, detail):
    resp = confirm(client, job, meta)
    assert resp.status_code == 422, resp.text
    assert detail in resp.json()["detail"]
    assert db.query(Paper).count() == 0
    db.refresh(job)
    assert job.status == "review_ready" and not (job.report or {}).get("review_outcome")
    assert not mock_s3.list_objects_v2(Bucket="test-bucket").get("Contents")  # no image was cut
    assert store.deleted_prefixes == []


def test_a_topic_outside_the_papers_subject_and_stream_refuses_the_whole_confirm(
    admin_client, db_session, env, reference_data, fake_object_store, mock_s3
):
    setup, meta = env
    job = setup()
    rd = reference_data
    elsewhere = Topic(subject_id=rd["subject"].id, stream_id=rd["other_stream"].id, name="Sets", topic_number=1)
    db_session.add(elsewhere)
    db_session.commit()
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)", 1, rd["topic"].id)]})  # fine
    admin_client.put(draft_url(job, 2), json={"parts": [part("(a)", 1, elsewhere.id)]})
    refused_without_a_paper(
        admin_client, db_session, job, meta, fake_object_store, mock_s3, f"Invalid topic_id {elsewhere.id}"
    )


def test_a_subtopic_under_another_topic_refuses_the_whole_confirm(
    admin_client, db_session, env, reference_data, fake_object_store, mock_s3
):
    setup, meta = env
    job = setup()
    rd = reference_data
    other = Topic(subject_id=rd["subject"].id, stream_id=rd["stream"].id, name="Geometry", topic_number=2)
    db_session.add(other)
    db_session.commit()
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)", 1, other.id, [rd["subtopic"].id])]})
    refused_without_a_paper(
        admin_client, db_session, job, meta, fake_object_store, mock_s3,
        f"subtopic_id {rd['subtopic'].id} does not belong to topic_id {other.id}",
    )


def test_a_part_label_over_32_characters_refuses_the_whole_confirm(
    admin_client, db_session, env, fake_object_store, mock_s3
):
    setup, meta = env
    job = setup()
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)")]})
    row = db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one()
    # Not through the save route (it refuses one): an entry written another way, e.g. by the AI.
    row.topic_draft = {**row.topic_draft, "2": {**row.topic_draft["1"], "parts": [part("y" * 33)]}}
    db_session.commit()
    refused_without_a_paper(admin_client, db_session, job, meta, fake_object_store, mock_s3, "longer than 32")


def test_an_entry_for_a_question_the_paper_no_longer_has_is_left_out(admin_client, db_session, env):
    setup, meta = env
    job = setup()
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)", 2)]})
    row = db_session.query(IngestPaper).filter_by(job_id=job.id, paper_key="q1").one()
    # e.g. question 7 was merged away after it was labelled; its topic has since been deleted
    row.topic_draft = {**row.topic_draft, "7": {**row.topic_draft["1"], "parts": [part("", 1, 999)]}}
    db_session.commit()
    resp = confirm(admin_client, job, meta)
    assert resp.status_code == 201, resp.text
    assert parts_of(db_session, resp.json()["paper_id"])[1] == [("(a)", 2, [], [])]


def test_a_second_confirm_is_refused_and_creates_no_second_paper(admin_client, db_session, env, reference_data):
    setup, meta = env
    job = setup(prop=proposal(paper("q1", "a1"), paper("q2", "a2")))  # the job stays open
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)", 1, reference_data["topic"].id)]})
    assert confirm(admin_client, job, meta).status_code == 201
    again = confirm(admin_client, job, meta)
    assert again.status_code == 409 and "already confirmed" in again.json()["detail"]
    assert db_session.query(Paper).count() == 1
    # A decided paper's draft is no longer offered or accepted.
    assert review_drafts(admin_client, job) == {}
    assert admin_client.put(draft_url(job, 1), json={"parts": [part()]}).status_code == 409


def test_a_linked_pair_confirmed_with_a_draft_attaches_the_answers_and_settles_both(
    admin_client, db_session, admin_user, fake_object_store, mock_s3, env, reference_data
):
    from app.models.orm import IngestJob
    from app.services.ingest_matching import match_job
    from tests.test_ingest_link_confirm import answers_paper, mk, question_paper

    _, meta = env
    key_meta = {k: v for k, v in meta.items() if k != "is_premium"}
    qj = mk(db_session, admin_user, fake_object_store, question_paper(), "q1", key_meta, "q.pdf")
    aj = mk(db_session, admin_user, fake_object_store, answers_paper(), "a1", key_meta, "answers.pdf")
    match_job(db_session, aj)
    db_session.commit()
    topic = reference_data["topic"]
    assert admin_client.put(draft_url(qj, 2), json={"parts": [part("", 6, topic.id)]}).status_code == 200
    resp = confirm(admin_client, qj, meta)
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["answers_from"]["attached"] == [1, 2] and body["unmatched"] == [9]
    assert body["job_status"] == "confirmed" and body["answers_job_settled"] is True
    assert parts_of(db_session, body["paper_id"])[2] == [("", 6, [topic.id], [])]
    for job in (qj, aj):
        assert db_session.get(IngestJob, job.id).status == "confirmed"


def test_a_paper_is_not_in_browse_until_it_is_confirmed(admin_client, db_session, env, reference_data):
    setup, meta = env
    job = setup()
    admin_client.put(draft_url(job, 1), json={"parts": [part("(a)", 1, reference_data["topic"].id)]})
    assert admin_client.get("/api/questions").json()["total"] == 0
    assert confirm(admin_client, job, meta).status_code == 201
    assert admin_client.get("/api/questions").json()["total"] == 2

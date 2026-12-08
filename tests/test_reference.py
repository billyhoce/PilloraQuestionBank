"""Tests for reference data CRUD endpoints."""
import pytest


# ---------------------------------------------------------------------------
# Subjects — full CRUD coverage
# ---------------------------------------------------------------------------


def test_list_subjects_empty(client):
    resp = client.get("/api/subjects")
    assert resp.status_code == 200
    assert resp.json()["data"] == []


def test_list_subjects_returns_seeded_data(client, reference_data):
    resp = client.get("/api/subjects")
    assert resp.status_code == 200
    names = [s["name"] for s in resp.json()["data"]]
    assert "Math" in names


def test_create_subject_admin_only(admin_client):
    resp = admin_client.post("/api/subjects", json={"name": "Physics"})
    assert resp.status_code == 201
    body = resp.json()
    assert body["name"] == "Physics"
    assert "id" in body


def test_create_subject_public_returns_403(public_client):
    resp = public_client.post("/api/subjects", json={"name": "Physics"})
    assert resp.status_code == 403


def test_create_subject_duplicate_returns_409(admin_client):
    admin_client.post("/api/subjects", json={"name": "Chemistry"})
    resp = admin_client.post("/api/subjects", json={"name": "Chemistry"})
    assert resp.status_code == 409


def test_get_subject_by_id(admin_client):
    create_resp = admin_client.post("/api/subjects", json={"name": "Biology"})
    subject_id = create_resp.json()["id"]
    resp = admin_client.get(f"/api/subjects/{subject_id}")
    assert resp.status_code == 200
    assert resp.json()["name"] == "Biology"


def test_get_subject_not_found(client):
    resp = client.get("/api/subjects/99999")
    assert resp.status_code == 404


def test_update_subject(admin_client):
    create_resp = admin_client.post("/api/subjects", json={"name": "Old Name"})
    subject_id = create_resp.json()["id"]
    resp = admin_client.put(f"/api/subjects/{subject_id}", json={"name": "New Name"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "New Name"


def test_a_subject_keeps_an_optional_code(admin_client):
    coded = admin_client.post("/api/subjects", json={"name": "E Math", "code": " 4052 "})
    assert coded.status_code == 201
    assert coded.json()["code"] == "4052"  # trimmed
    plain = admin_client.post("/api/subjects", json={"name": "Art"})
    assert plain.json()["code"] is None
    listed = {s["name"]: s["code"] for s in admin_client.get("/api/subjects").json()["data"]}
    assert listed == {"E Math": "4052", "Art": None}


def test_updating_a_subject_changes_or_clears_its_code(admin_client):
    subject_id = admin_client.post("/api/subjects", json={"name": "A Math", "code": "4049"}).json()["id"]
    resp = admin_client.put(f"/api/subjects/{subject_id}", json={"name": "A Math", "code": "AM"})
    assert resp.json()["code"] == "AM"
    resp = admin_client.put(f"/api/subjects/{subject_id}", json={"name": "A Math", "code": "  "})
    assert resp.json()["code"] is None  # blank is no code
    assert admin_client.get(f"/api/subjects/{subject_id}").json()["code"] is None


def test_delete_subject(admin_client):
    create_resp = admin_client.post("/api/subjects", json={"name": "To Delete"})
    subject_id = create_resp.json()["id"]
    del_resp = admin_client.delete(f"/api/subjects/{subject_id}")
    assert del_resp.status_code == 204
    get_resp = admin_client.get(f"/api/subjects/{subject_id}")
    assert get_resp.status_code == 404


def test_delete_subject_with_dependent_topic_returns_409(admin_client, reference_data):
    subject_id = reference_data["subject"].id
    stream_id = reference_data["stream"].id
    # Create a topic that references this subject
    admin_client.post("/api/topics", json={
        "subject_id": subject_id,
        "stream_id": stream_id,
        "name": "Calculus",
        "topic_number": 99,
    })
    resp = admin_client.delete(f"/api/subjects/{subject_id}")
    assert resp.status_code == 409


# ---------------------------------------------------------------------------
# Topics — extra scoping tests
# ---------------------------------------------------------------------------


def test_list_topics_filtered_by_subject_and_stream(admin_client, reference_data):
    rd = reference_data
    # Add a second stream and subject. The school level needs a name reference_data
    # doesn't already use — it seeds both Secondary and Primary.
    sl_resp = admin_client.post("/api/school-levels", json={"name": "Junior College"})
    sl_id = sl_resp.json()["id"]
    stream2_resp = admin_client.post("/api/streams", json={"name": "Foundation", "school_level_id": sl_id})
    stream2_id = stream2_resp.json()["id"]
    subj2_resp = admin_client.post("/api/subjects", json={"name": "Science"})
    subj2_id = subj2_resp.json()["id"]

    # Topic under Math/G3
    admin_client.post("/api/topics", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "name": "Statistics",
        "topic_number": 2,
    })
    # Topic under Science/Foundation
    admin_client.post("/api/topics", json={
        "subject_id": subj2_id,
        "stream_id": stream2_id,
        "name": "Forces",
        "topic_number": 1,
    })

    resp = admin_client.get(f"/api/topics?subject_id={rd['subject'].id}&stream_id={rd['stream'].id}")
    assert resp.status_code == 200
    names = [t["name"] for t in resp.json()["data"]]
    assert "Algebra" in names  # from reference_data
    assert "Statistics" in names
    assert "Forces" not in names


def test_create_topic_duplicate_name_same_subject_stream_returns_409(admin_client, reference_data):
    rd = reference_data
    admin_client.post("/api/topics", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "name": "Trigonometry",
        "topic_number": 3,
    })
    resp = admin_client.post("/api/topics", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "name": "Trigonometry",
        "topic_number": 4,
    })
    assert resp.status_code == 409


def _topic(rd, name, number):
    return {"subject_id": rd["subject"].id, "stream_id": rd["stream"].id, "name": name, "topic_number": number}


def test_create_topic_rejects_name_differing_only_in_case(admin_client, reference_data):
    resp = admin_client.post("/api/topics", json=_topic(reference_data, "  algebra ", 50))
    assert resp.status_code == 409
    assert resp.json()["detail"] == 'A topic named "algebra" already exists'


def test_create_topic_rejects_a_used_number(admin_client, reference_data):
    used = reference_data["topic"].topic_number
    resp = admin_client.post("/api/topics", json=_topic(reference_data, "Probability", used))
    assert resp.status_code == 409
    assert resp.json()["detail"] == f"Topic number {used} is already used"


@pytest.mark.parametrize("name,number,detail", [
    ("   ", 50, "Topic name cannot be empty"),
    ("Probability", 0, "Topic number must be at least 1"),
])
def test_create_topic_rejects_blank_name_or_low_number(admin_client, reference_data, name, number, detail):
    resp = admin_client.post("/api/topics", json=_topic(reference_data, name, number))
    assert resp.status_code == 400
    assert resp.json()["detail"] == detail


def test_create_topic_stores_trimmed_name(admin_client, reference_data):
    resp = admin_client.post("/api/topics", json=_topic(reference_data, "  Probability ", 50))
    assert resp.status_code == 201
    assert resp.json()["name"] == "Probability"


def test_create_topic_same_name_different_stream_succeeds(admin_client, reference_data):
    rd = reference_data
    sl_resp = admin_client.post("/api/school-levels", json={"name": "University"})
    sl_id = sl_resp.json()["id"]
    stream2_resp = admin_client.post("/api/streams", json={"name": "G4", "school_level_id": sl_id})
    stream2_id = stream2_resp.json()["id"]

    admin_client.post("/api/topics", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "name": "Vectors",
        "topic_number": 5,
    })
    resp = admin_client.post("/api/topics", json={
        "subject_id": rd["subject"].id,
        "stream_id": stream2_id,
        "name": "Vectors",
        "topic_number": 1,
    })
    assert resp.status_code == 201


# ---------------------------------------------------------------------------
# Subtopics
# ---------------------------------------------------------------------------


def test_list_subtopics_filtered_by_topic(admin_client, reference_data):
    rd = reference_data
    topic_id = rd["topic"].id

    # Add a second topic with its own subtopic
    t2_resp = admin_client.post("/api/topics", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "name": "Geometry",
        "topic_number": 10,
    })
    t2_id = t2_resp.json()["id"]
    admin_client.post("/api/subtopics", json={"topic_id": t2_id, "name": "Circles"})

    resp = admin_client.get(f"/api/subtopics?topic_id={topic_id}")
    assert resp.status_code == 200
    names = [s["name"] for s in resp.json()["data"]]
    assert "Linear Equations" in names  # from reference_data
    assert "Circles" not in names


def test_create_subtopic_duplicate_same_topic_returns_409(admin_client, reference_data):
    topic_id = reference_data["topic"].id
    admin_client.post("/api/subtopics", json={"topic_id": topic_id, "name": "Quadratic Equations"})
    resp = admin_client.post("/api/subtopics", json={"topic_id": topic_id, "name": "Quadratic Equations"})
    assert resp.status_code == 409


def test_create_subtopic_rejects_name_differing_only_in_case(admin_client, reference_data):
    rd = reference_data
    resp = admin_client.post("/api/subtopics", json={"topic_id": rd["topic"].id, "name": " linear equations"})
    assert resp.status_code == 409
    assert resp.json()["detail"] == f'A subtopic named "linear equations" already exists under "{rd["topic"].name}"'


def test_create_subtopic_rejects_blank_name(admin_client, reference_data):
    resp = admin_client.post("/api/subtopics", json={"topic_id": reference_data["topic"].id, "name": "  "})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Subtopic name cannot be empty"


def test_create_subtopic_under_missing_topic_returns_404(admin_client, reference_data):
    resp = admin_client.post("/api/subtopics", json={"topic_id": 999999, "name": "Circles"})
    assert resp.status_code == 404


def test_create_subtopic_stores_trimmed_name(admin_client, reference_data):
    resp = admin_client.post("/api/subtopics", json={"topic_id": reference_data["topic"].id, "name": " Indices "})
    assert resp.status_code == 201
    assert resp.json()["name"] == "Indices"


# ---------------------------------------------------------------------------
# Topics — bulk sync (full replace)
# ---------------------------------------------------------------------------


def test_topics_sync_create_update_preserves_ids(admin_client, reference_data):
    rd = reference_data
    payload = {
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "topics": [
            {
                "id": rd["topic"].id,
                "topic_number": 1,
                "name": "Algebra II",  # rename in place
                "subtopics": [{"id": rd["subtopic"].id, "name": "Linear Equations"}],
            },
            {
                "id": None,
                "topic_number": 2,
                "name": "Geometry",  # new topic
                "subtopics": [{"id": None, "name": "Circles"}, {"id": None, "name": "Polygons"}],
            },
        ],
    }
    resp = admin_client.put("/api/topics/sync", json=payload)
    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    assert [t["name"] for t in data] == ["Algebra II", "Geometry"]
    algebra = next(t for t in data if t["name"] == "Algebra II")
    assert algebra["id"] == rd["topic"].id  # id preserved → question refs intact
    geometry = next(t for t in data if t["name"] == "Geometry")
    assert sorted(s["name"] for s in geometry["subtopics"]) == ["Circles", "Polygons"]


def test_topics_sync_delete_all(admin_client, reference_data):
    rd = reference_data
    resp = admin_client.put("/api/topics/sync", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "topics": [],
    })
    assert resp.status_code == 200
    assert resp.json()["data"] == []


def test_topics_sync_delete_strips_question_labels(admin_client, reference_data, sample_paper, db_session):
    from app.models.orm import Question, QuestionSubtopic, QuestionTopic

    rd = reference_data
    question = db_session.query(Question).filter_by(paper_id=sample_paper.id).first()
    part = question.parts[0]
    db_session.add(QuestionTopic(part_id=part.id, topic_id=rd["topic"].id))
    db_session.flush()  # parent row must exist before the composite-FK subtopic link
    db_session.add(QuestionSubtopic(
        part_id=part.id, subtopic_id=rd["subtopic"].id, topic_id=rd["topic"].id
    ))
    db_session.flush()
    assert db_session.query(QuestionTopic).filter_by(topic_id=rd["topic"].id).count() == 1

    # Removing the topic from the sync payload deletes it and strips the labels.
    resp = admin_client.put("/api/topics/sync", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "topics": [],
    })
    assert resp.status_code == 200

    db_session.expire_all()
    assert db_session.query(QuestionTopic).filter_by(topic_id=rd["topic"].id).count() == 0
    assert db_session.query(QuestionSubtopic).filter_by(subtopic_id=rd["subtopic"].id).count() == 0
    # The question itself is kept.
    assert db_session.query(Question).filter_by(id=question.id).first() is not None


def test_topics_sync_swap_topic_numbers(admin_client, reference_data):
    rd = reference_data
    first = admin_client.put("/api/topics/sync", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "topics": [
            {"id": rd["topic"].id, "topic_number": 1, "name": "Algebra", "subtopics": []},
            {"id": None, "topic_number": 2, "name": "Geometry", "subtopics": []},
        ],
    })
    assert first.status_code == 200
    ids = {t["name"]: t["id"] for t in first.json()["data"]}

    # Swap their numbers — must not trip the unique (subject, stream, number) constraint.
    swap = admin_client.put("/api/topics/sync", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "topics": [
            {"id": ids["Algebra"], "topic_number": 2, "name": "Algebra", "subtopics": []},
            {"id": ids["Geometry"], "topic_number": 1, "name": "Geometry", "subtopics": []},
        ],
    })
    assert swap.status_code == 200, swap.text
    numbers = {t["name"]: t["topic_number"] for t in swap.json()["data"]}
    assert numbers == {"Geometry": 1, "Algebra": 2}


def test_topics_sync_duplicate_number_returns_400(admin_client, reference_data):
    rd = reference_data
    resp = admin_client.put("/api/topics/sync", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "topics": [
            {"id": None, "topic_number": 1, "name": "A", "subtopics": []},
            {"id": None, "topic_number": 1, "name": "B", "subtopics": []},
        ],
    })
    assert resp.status_code == 400


def test_topics_sync_requires_admin(public_client, reference_data):
    rd = reference_data
    resp = public_client.put("/api/topics/sync", json={
        "subject_id": rd["subject"].id,
        "stream_id": rd["stream"].id,
        "topics": [],
    })
    assert resp.status_code == 403


# ---------------------------------------------------------------------------
# Parametrized smoke tests — all list endpoints return 200
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("resource", [
    "school-levels",
    "subjects",
    "streams",
    "levels",
    "schools",
    "exam-types",
])
def test_list_resource_returns_200(resource, client):
    resp = client.get(f"/api/{resource}")
    assert resp.status_code == 200
    assert "data" in resp.json()

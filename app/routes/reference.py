from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.db import get_db
from app.models.orm import (
    ExamType,
    Level,
    Paper,
    QuestionTopic,
    School,
    SchoolLevel,
    Stream,
    Subject,
    Subtopic,
    Tag,
    Topic,
    User,
)
from app.routes.auth import require_admin
from app.schemas.reference import (
    ExamTypeResponse,
    LevelRequest,
    LevelResponse,
    NameRequest,
    SchoolLevelResponse,
    SchoolResponse,
    StreamRequest,
    StreamResponse,
    SubjectRequest,
    SubjectResponse,
    SubtopicRequest,
    SubtopicResponse,
    TagResponse,
    TopicRequest,
    TopicResponse,
    TopicSyncRequest,
    TopicWithSubtopicsResponse,
)

router = APIRouter(prefix="/api", tags=["reference"])


def _not_found(label: str):
    raise HTTPException(status_code=404, detail=f"{label} not found")


def _delete_with_fk_guard(db: Session, obj, label: str):
    try:
        sp = db.begin_nested()
        db.delete(obj)
        db.flush()
        sp.commit()
    except IntegrityError:
        sp.rollback()
        raise HTTPException(status_code=409, detail=f"Cannot delete {label} with dependent data")


# ---------------------------------------------------------------------------
# School levels
# ---------------------------------------------------------------------------


@router.get("/school-levels")
def list_school_levels(db: Session = Depends(get_db)):
    return {"data": db.query(SchoolLevel).all()}


@router.get("/school-levels/{school_level_id}", response_model=SchoolLevelResponse)
def get_school_level(school_level_id: int, db: Session = Depends(get_db)):
    obj = db.get(SchoolLevel, school_level_id)
    if obj is None:
        _not_found("School level")
    return obj


@router.post("/school-levels", response_model=SchoolLevelResponse, status_code=201)
def create_school_level(payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = SchoolLevel(name=payload.name)
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="School level already exists")
    return obj


@router.put("/school-levels/{school_level_id}", response_model=SchoolLevelResponse)
def update_school_level(school_level_id: int, payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(SchoolLevel, school_level_id)
    if obj is None:
        _not_found("School level")
    obj.name = payload.name
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="School level already exists")
    return obj


@router.delete("/school-levels/{school_level_id}", status_code=204)
def delete_school_level(school_level_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(SchoolLevel, school_level_id)
    if obj is None:
        _not_found("School level")
    _delete_with_fk_guard(db, obj, "school level")


# ---------------------------------------------------------------------------
# Subjects
# ---------------------------------------------------------------------------


@router.get("/subjects")
def list_subjects(db: Session = Depends(get_db)):
    return {"data": db.query(Subject).all()}


@router.get("/subjects/{subject_id}", response_model=SubjectResponse)
def get_subject(subject_id: int, db: Session = Depends(get_db)):
    obj = db.get(Subject, subject_id)
    if obj is None:
        _not_found("Subject")
    return obj


def _code(code: Optional[str]) -> Optional[str]:
    """A subject code as stored: trimmed, blank as NULL."""
    return (code or "").strip() or None


@router.post("/subjects", response_model=SubjectResponse, status_code=201)
def create_subject(payload: SubjectRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = Subject(name=payload.name, code=_code(payload.code))
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Subject already exists")
    return obj


@router.put("/subjects/{subject_id}", response_model=SubjectResponse)
def update_subject(subject_id: int, payload: SubjectRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Subject, subject_id)
    if obj is None:
        _not_found("Subject")
    obj.name = payload.name
    obj.code = _code(payload.code)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Subject already exists")
    return obj


@router.delete("/subjects/{subject_id}", status_code=204)
def delete_subject(subject_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Subject, subject_id)
    if obj is None:
        _not_found("Subject")
    _delete_with_fk_guard(db, obj, "subject")


# ---------------------------------------------------------------------------
# Streams
# ---------------------------------------------------------------------------


@router.get("/streams")
def list_streams(db: Session = Depends(get_db)):
    return {"data": db.query(Stream).all()}


@router.get("/streams/{stream_id}", response_model=StreamResponse)
def get_stream(stream_id: int, db: Session = Depends(get_db)):
    obj = db.get(Stream, stream_id)
    if obj is None:
        _not_found("Stream")
    return obj


@router.post("/streams", response_model=StreamResponse, status_code=201)
def create_stream(payload: StreamRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = Stream(name=payload.name, school_level_id=payload.school_level_id)
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Stream already exists")
    return obj


@router.put("/streams/{stream_id}", response_model=StreamResponse)
def update_stream(stream_id: int, payload: StreamRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Stream, stream_id)
    if obj is None:
        _not_found("Stream")
    obj.name = payload.name
    obj.school_level_id = payload.school_level_id
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Stream already exists")
    return obj


@router.delete("/streams/{stream_id}", status_code=204)
def delete_stream(stream_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Stream, stream_id)
    if obj is None:
        _not_found("Stream")
    _delete_with_fk_guard(db, obj, "stream")


# ---------------------------------------------------------------------------
# Levels
# ---------------------------------------------------------------------------


@router.get("/levels")
def list_levels(db: Session = Depends(get_db)):
    return {"data": db.query(Level).order_by(Level.sort_order).all()}


@router.get("/levels/{level_id}", response_model=LevelResponse)
def get_level(level_id: int, db: Session = Depends(get_db)):
    obj = db.get(Level, level_id)
    if obj is None:
        _not_found("Level")
    return obj


@router.post("/levels", response_model=LevelResponse, status_code=201)
def create_level(payload: LevelRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = Level(name=payload.name, sort_order=payload.sort_order, school_level_id=payload.school_level_id)
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Level already exists")
    return obj


@router.put("/levels/{level_id}", response_model=LevelResponse)
def update_level(level_id: int, payload: LevelRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Level, level_id)
    if obj is None:
        _not_found("Level")
    obj.name = payload.name
    obj.sort_order = payload.sort_order
    obj.school_level_id = payload.school_level_id
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Level already exists")
    return obj


@router.delete("/levels/{level_id}", status_code=204)
def delete_level(level_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Level, level_id)
    if obj is None:
        _not_found("Level")
    _delete_with_fk_guard(db, obj, "level")


# ---------------------------------------------------------------------------
# Schools
# ---------------------------------------------------------------------------


@router.get("/schools")
def list_schools(db: Session = Depends(get_db)):
    return {"data": db.query(School).all()}


@router.get("/schools/{school_id}", response_model=SchoolResponse)
def get_school(school_id: int, db: Session = Depends(get_db)):
    obj = db.get(School, school_id)
    if obj is None:
        _not_found("School")
    return obj


@router.post("/schools", response_model=SchoolResponse, status_code=201)
def create_school(payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = School(name=payload.name)
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="School already exists")
    return obj


@router.put("/schools/{school_id}", response_model=SchoolResponse)
def update_school(school_id: int, payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(School, school_id)
    if obj is None:
        _not_found("School")
    obj.name = payload.name
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="School already exists")
    return obj


@router.delete("/schools/{school_id}", status_code=204)
def delete_school(school_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(School, school_id)
    if obj is None:
        _not_found("School")
    _delete_with_fk_guard(db, obj, "school")


# ---------------------------------------------------------------------------
# Exam types
# ---------------------------------------------------------------------------


@router.get("/exam-types")
def list_exam_types(db: Session = Depends(get_db)):
    return {"data": db.query(ExamType).all()}


@router.get("/exam-types/{exam_type_id}", response_model=ExamTypeResponse)
def get_exam_type(exam_type_id: int, db: Session = Depends(get_db)):
    obj = db.get(ExamType, exam_type_id)
    if obj is None:
        _not_found("Exam type")
    return obj


@router.post("/exam-types", response_model=ExamTypeResponse, status_code=201)
def create_exam_type(payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = ExamType(name=payload.name)
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Exam type already exists")
    return obj


@router.put("/exam-types/{exam_type_id}", response_model=ExamTypeResponse)
def update_exam_type(exam_type_id: int, payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(ExamType, exam_type_id)
    if obj is None:
        _not_found("Exam type")
    obj.name = payload.name
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Exam type already exists")
    return obj


@router.delete("/exam-types/{exam_type_id}", status_code=204)
def delete_exam_type(exam_type_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(ExamType, exam_type_id)
    if obj is None:
        _not_found("Exam type")
    _delete_with_fk_guard(db, obj, "exam type")


# ---------------------------------------------------------------------------
# Tags
#
# Tags are global, flat labels. Unlike other reference data, deleting a tag is
# NOT blocked when it is in use: the FK cascade strips the tag from every
# question that carried it (tags are lightweight labels), so delete uses a plain
# db.delete rather than _delete_with_fk_guard.
# ---------------------------------------------------------------------------


@router.get("/tags")
def list_tags(db: Session = Depends(get_db)):
    return {"data": db.query(Tag).order_by(Tag.name).all()}


@router.get("/tags/{tag_id}", response_model=TagResponse)
def get_tag(tag_id: int, db: Session = Depends(get_db)):
    obj = db.get(Tag, tag_id)
    if obj is None:
        _not_found("Tag")
    return obj


@router.post("/tags", response_model=TagResponse, status_code=201)
def create_tag(payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = Tag(name=payload.name)
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Tag already exists")
    return obj


@router.put("/tags/{tag_id}", response_model=TagResponse)
def update_tag(tag_id: int, payload: NameRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Tag, tag_id)
    if obj is None:
        _not_found("Tag")
    obj.name = payload.name
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Tag already exists")
    return obj


@router.delete("/tags/{tag_id}", status_code=204)
def delete_tag(tag_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Tag, tag_id)
    if obj is None:
        _not_found("Tag")
    db.delete(obj)
    db.flush()


# ---------------------------------------------------------------------------
# Topics
# ---------------------------------------------------------------------------


@router.get("/topics")
def list_topics(subject_id: Optional[int] = None, stream_id: Optional[int] = None, db: Session = Depends(get_db)):
    q = db.query(Topic).options(joinedload(Topic.subtopics))
    if subject_id is not None:
        q = q.filter(Topic.subject_id == subject_id)
    if stream_id is not None:
        q = q.filter(Topic.stream_id == stream_id)
    topics = q.order_by(Topic.topic_number).all()
    return {"data": [TopicWithSubtopicsResponse.model_validate(t) for t in topics]}


@router.put("/topics/sync")
def sync_topics(payload: TopicSyncRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Full-sync the topics + subtopics of one (subject, stream).

    The submitted list is the source of truth: rows with an id are updated in place,
    rows without an id are created, and existing rows absent from the payload are
    deleted. Deleting a topic/subtopic that questions still reference strips that
    label from those questions (the questions themselves are kept).
    """
    subject_id = payload.subject_id
    stream_id = payload.stream_id

    # --- Validate payload ---
    seen_numbers: set[int] = set()
    seen_names: set[str] = set()
    for t in payload.topics:
        name = t.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="Topic name cannot be empty")
        if t.topic_number < 1:
            raise HTTPException(status_code=400, detail="Topic number must be at least 1")
        if t.topic_number in seen_numbers:
            raise HTTPException(status_code=400, detail=f"Duplicate topic number {t.topic_number}")
        seen_numbers.add(t.topic_number)
        name_key = name.lower()
        if name_key in seen_names:
            raise HTTPException(status_code=400, detail=f'Duplicate topic name "{name}"')
        seen_names.add(name_key)
        seen_subs: set[str] = set()
        for s in t.subtopics:
            sname = s.name.strip()
            if not sname:
                raise HTTPException(status_code=400, detail="Subtopic name cannot be empty")
            sname_key = sname.lower()
            if sname_key in seen_subs:
                raise HTTPException(status_code=400, detail=f'Duplicate subtopic name "{sname}" in topic "{name}"')
            seen_subs.add(sname_key)

    # --- Load existing state ---
    existing = (
        db.query(Topic)
        .options(joinedload(Topic.subtopics))
        .filter(Topic.subject_id == subject_id, Topic.stream_id == stream_id)
        .all()
    )
    existing_by_id = {t.id: t for t in existing}
    payload_topic_ids = {t.id for t in payload.topics if t.id is not None}

    # --- Delete topics absent from the payload (strip their question labels first) ---
    for topic in existing:
        if topic.id not in payload_topic_ids:
            db.query(QuestionTopic).filter(QuestionTopic.topic_id == topic.id).delete(synchronize_session=False)
            db.delete(topic)
    db.flush()

    # --- Park updated topics' numbers in a temp range so renumbers/swaps don't trip
    #     the (subject, stream, topic_number) unique constraint mid-update. ---
    updated = [t for t in payload.topics if t.id is not None and t.id in existing_by_id]
    for t in updated:
        existing_by_id[t.id].topic_number = -(t.topic_number + 100000)
    db.flush()

    try:
        for t in payload.topics:
            tname = t.name.strip()
            if t.id is not None and t.id in existing_by_id:
                obj = existing_by_id[t.id]
                obj.name = tname
                obj.topic_number = t.topic_number
            else:
                obj = Topic(subject_id=subject_id, stream_id=stream_id, name=tname, topic_number=t.topic_number)
                db.add(obj)
                db.flush()

            existing_subs = {s.id: s for s in obj.subtopics}
            payload_sub_ids = {s.id for s in t.subtopics if s.id is not None}
            for sub in list(obj.subtopics):
                if sub.id not in payload_sub_ids:
                    obj.subtopics.remove(sub)  # delete-orphan cascade removes the row
            for s in t.subtopics:
                sname = s.name.strip()
                if s.id is not None and s.id in existing_subs:
                    existing_subs[s.id].name = sname
                else:
                    obj.subtopics.append(Subtopic(name=sname))
            db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Topic or subtopic name conflicts with another entry")

    topics = (
        db.query(Topic)
        .options(joinedload(Topic.subtopics))
        .filter(Topic.subject_id == subject_id, Topic.stream_id == stream_id)
        .order_by(Topic.topic_number)
        .all()
    )
    return {"data": [TopicWithSubtopicsResponse.model_validate(t) for t in topics]}


@router.get("/topics/{topic_id}", response_model=TopicResponse)
def get_topic(topic_id: int, db: Session = Depends(get_db)):
    obj = db.get(Topic, topic_id)
    if obj is None:
        _not_found("Topic")
    return obj


@router.post("/topics", response_model=TopicResponse, status_code=201)
def create_topic(payload: TopicRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Create one topic (the topic picker's inline create). Names compare
    case-insensitively, as in the Topics editor, and each clash is named."""
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Topic name cannot be empty")
    if payload.topic_number < 1:
        raise HTTPException(status_code=400, detail="Topic number must be at least 1")
    siblings = db.query(Topic).filter(
        Topic.subject_id == payload.subject_id, Topic.stream_id == payload.stream_id
    ).all()
    if any(t.name.lower() == name.lower() for t in siblings):
        raise HTTPException(status_code=409, detail=f'A topic named "{name}" already exists')
    if any(t.topic_number == payload.topic_number for t in siblings):
        raise HTTPException(status_code=409, detail=f"Topic number {payload.topic_number} is already used")
    obj = Topic(
        subject_id=payload.subject_id,
        stream_id=payload.stream_id,
        name=name,
        topic_number=payload.topic_number,
    )
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Topic already exists for this subject and stream")
    return obj


@router.put("/topics/{topic_id}", response_model=TopicResponse)
def update_topic(topic_id: int, payload: TopicRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Topic, topic_id)
    if obj is None:
        _not_found("Topic")
    obj.subject_id = payload.subject_id
    obj.stream_id = payload.stream_id
    obj.name = payload.name
    obj.topic_number = payload.topic_number
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Topic already exists for this subject and stream")
    return obj


@router.delete("/topics/{topic_id}", status_code=204)
def delete_topic(topic_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Topic, topic_id)
    if obj is None:
        _not_found("Topic")
    _delete_with_fk_guard(db, obj, "topic")


# ---------------------------------------------------------------------------
# Subtopics
# ---------------------------------------------------------------------------


@router.get("/subtopics")
def list_subtopics(topic_id: Optional[int] = None, db: Session = Depends(get_db)):
    q = db.query(Subtopic)
    if topic_id is not None:
        q = q.filter(Subtopic.topic_id == topic_id)
    return {"data": q.all()}


@router.get("/subtopics/{subtopic_id}", response_model=SubtopicResponse)
def get_subtopic(subtopic_id: int, db: Session = Depends(get_db)):
    obj = db.get(Subtopic, subtopic_id)
    if obj is None:
        _not_found("Subtopic")
    return obj


@router.post("/subtopics", response_model=SubtopicResponse, status_code=201)
def create_subtopic(payload: SubtopicRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Subtopic name cannot be empty")
    topic = db.get(Topic, payload.topic_id)
    if topic is None:
        _not_found("Topic")
    if any(s.name.lower() == name.lower() for s in topic.subtopics):
        raise HTTPException(
            status_code=409, detail=f'A subtopic named "{name}" already exists under "{topic.name}"'
        )
    obj = Subtopic(topic_id=payload.topic_id, name=name)
    db.add(obj)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Subtopic already exists for this topic")
    return obj


@router.put("/subtopics/{subtopic_id}", response_model=SubtopicResponse)
def update_subtopic(subtopic_id: int, payload: SubtopicRequest, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Subtopic, subtopic_id)
    if obj is None:
        _not_found("Subtopic")
    obj.topic_id = payload.topic_id
    obj.name = payload.name
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Subtopic already exists for this topic")
    return obj


@router.delete("/subtopics/{subtopic_id}", status_code=204)
def delete_subtopic(subtopic_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    obj = db.get(Subtopic, subtopic_id)
    if obj is None:
        _not_found("Subtopic")
    _delete_with_fk_guard(db, obj, "subtopic")


# ---------------------------------------------------------------------------
# Paper years (distinct years across papers, optionally filtered)
# ---------------------------------------------------------------------------


@router.get("/papers/years")
def list_paper_years(
    subject_id: Optional[int] = None,
    stream_id: Optional[int] = None,
    level_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    q = db.query(Paper.year).distinct()
    if subject_id is not None:
        q = q.filter(Paper.subject_id == subject_id)
    if stream_id is not None:
        q = q.filter(Paper.stream_id == stream_id)
    if level_id is not None:
        q = q.filter(Paper.level_id == level_id)
    years = [row[0] for row in q.order_by(Paper.year.desc()).all()]
    return {"data": years}

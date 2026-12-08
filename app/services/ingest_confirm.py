"""Confirming (or skipping) one proposed paper of an auto-import job.

The admin's reviewed rectangles (``proposal_edited`` if there is one, else ``proposal``) are
cropped out of the job's ``source.pdf`` into page images and handed to the Manual flow's own
``confirm_import``, unchanged; each question's parts come from the paper's topic draft (#100). A scanned page the pipeline straightened (its proposal page has
``straightened_deg``) is rotated by that angle before it is cropped, since its rectangles were
drawn on the straightened page. See docs/features/auto-import.md ("Deciding each paper") and docs/features/qa-pairing.md.
"""

import uuid
from collections.abc import Callable
from typing import Any

import fitz  # PyMuPDF
from PIL import Image

from app.logger import log, log_job_event
from app.models.orm import IngestJob, Paper, QuestionPage
from app.services.answer_coverage import ALL, bank_coverage
from app.pdf.image_processing import get_dimensions, standardize, to_webp_bytes
from app.services.ingest import confirm_import
from app.services.ingest_events import add_event
from app.services.ingest_jobs import job_prefix
from app.services.ingest_papers import create_new_school, get_row, learn_school_alias, set_metadata, set_status
from app.services.paper_admin import apply_page_changes, commit_with_page_moves
from app.services.question_parts import set_question_parts
from app.storage.object_store import ObjectStore
from app.storage.s3_client import delete_object, put_image

CROP_DPI = 300


class ReviewActionError(Exception):
    """A confirm/skip the job's state or the paper does not allow; ``status`` is the HTTP code."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def paper_key(paper: dict, index: int) -> str:
    """What identifies a proposal paper in the API: its question label (``q1``), else its answer
    label (``a1``) for an answer-only paper (``label: null``), else its 1-based position. Question
    and answer labels come from different sections, so a key never clashes."""
    return paper.get("label") or paper.get("answer_label") or f"paper{index + 1}"


def effective_proposal(job: IngestJob) -> dict:
    proposal = job.proposal_edited if job.proposal_edited is not None else job.proposal
    if proposal is None:
        raise ReviewActionError(409, "This job has no proposal to confirm yet")
    return proposal


def outcomes(job: IngestJob) -> dict[str, str]:
    return dict((job.report or {}).get("review_outcome") or {})


def _find_paper(job: IngestJob, key: str) -> dict:
    for i, paper in enumerate(effective_proposal(job).get("papers", [])):
        if paper_key(paper, i) == key:
            return paper
    raise ReviewActionError(404, f"This job has no paper {key!r}")


def _check_open(job: IngestJob, key: str) -> None:
    if job.status != "review_ready":
        raise ReviewActionError(409, f"A {job.status} job cannot be confirmed")
    done = outcomes(job).get(key)
    if done:
        raise ReviewActionError(409, f"Paper {key!r} was already {done}")


def straightened_page(page: "fitz.Page", angle_deg: float) -> Image.Image:
    """The whole page at ``CROP_DPI``, rotated counter-clockwise (as seen) by ``angle_deg`` about
    its centre and kept at its size, the corners filled white: the frame the ingestion pipeline
    straightened a scan into (``question_extractor.scanpage``), so a rectangle measured there
    lands on the same content here."""
    pix = page.get_pixmap(dpi=CROP_DPI)
    try:
        img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
    finally:
        del pix
    return img.rotate(angle_deg, resample=Image.BICUBIC, fillcolor=(255, 255, 255))


def render_crop(
    page: "fitz.Page", rect: dict, straightened: Image.Image | None = None
) -> tuple[bytes, int, int]:
    """One rectangle (PDF points) as a standardised WebP: ``(bytes, width_px, height_px)``,
    cut from ``straightened`` (the page from :func:`straightened_page`) when given, else from the
    page itself. The pixmap and the PIL images are released before returning."""
    if straightened is not None:
        scale = CROP_DPI / 72
        img = straightened.crop(
            tuple(round(rect[k] * scale) for k in ("x0", "y0", "x1", "y1"))
        )
    else:
        pix = page.get_pixmap(dpi=CROP_DPI, clip=fitz.Rect(rect["x0"], rect["y0"], rect["x1"], rect["y1"]))
        try:
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        finally:
            del pix
    std = standardize(img)
    webp = to_webp_bytes(std)
    w, h = get_dimensions(std)
    del img, std
    return webp, w, h


def build_confirm_payload(
    pdf_bytes: bytes,
    paper: dict,
    metadata: dict,
    put: Callable[[str, bytes], None] = put_image,
    upload_id: str | None = None,
) -> tuple[dict, list[str]]:
    """Render every rectangle of ``paper`` one at a time, upload it to
    ``tmp/{upload_id}/page_{n}.webp`` with ``put`` and return ``(payload, temp_keys)``, the
    payload being what ``confirm_import`` takes.

    Each proposal question becomes one payload question (``question_number`` = its number); its
    ``question_rects`` become ``question`` pages and its ``answer_rects`` ``answer`` pages, in
    list order, ``page_order`` counting from 1 per type like the Manual flow. Provenance rides
    along: each question carries its ``section`` (the paper's question label) and
    ``proposal_question_index``, each page its ``source_page`` and ``source_rect`` (in the
    straightened frame for a straightened page). Orphan answers are not imported. On a failure the
    images already uploaded are deleted again."""
    upload_id = upload_id or str(uuid.uuid4())
    keys: list[str] = []
    questions = []
    angles = {p["page"]: p.get("straightened_deg") for p in paper.get("pages", [])}
    held: tuple[int, Image.Image] | None = None  # the last straightened page: rects come page by page
    try:
        with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
            n = 0
            for q_index, q in enumerate(paper["questions"]):
                pages = []
                for page_type, rects in (("question", q["question_rects"]), ("answer", q["answer_rects"])):
                    for order, rect in enumerate(rects, start=1):
                        if not 1 <= rect["page"] <= doc.page_count:
                            raise ReviewActionError(422, f"Question {q['number']} uses page {rect['page']}, which the PDF lacks")
                        straightened = None
                        if angles.get(rect["page"]):
                            if held is None or held[0] != rect["page"]:
                                held = None  # let the previous page go before rendering the next
                                held = (rect["page"], straightened_page(doc[rect["page"] - 1], angles[rect["page"]]))
                            straightened = held[1]
                        webp, w, h = render_crop(doc[rect["page"] - 1], rect, straightened)
                        key = f"tmp/{upload_id}/page_{n}.webp"
                        put(key, webp)
                        keys.append(key)
                        del webp
                        n += 1
                        pages.append({
                            "temp_key": key, "page_type": page_type, "page_order": order,
                            "width_px": w, "height_px": h,
                            "source_page": rect["page"],
                            "source_rect": {k: rect[k] for k in ("x0", "y0", "x1", "y1")},
                        })
                questions.append({
                    "question_number": q["number"], "pages": pages,
                    "section": paper.get("label") or paper.get("answer_label"),
                    "proposal_question_index": q_index,
                })
    except Exception:
        _delete_quietly(keys)
        raise
    return {**metadata, "questions": questions}, keys


def _delete_quietly(keys: list[str]) -> None:
    for key in keys:
        try:
            delete_object(key)
        except Exception:
            pass


def _record(job: IngestJob, key: str, outcome: str, paper_id: int | None) -> bool:
    """Store one paper's outcome on the job; returns True when that settles the whole job."""
    done = {**outcomes(job), key: outcome}
    job.report = {**(job.report or {}), "review_outcome": done}
    if paper_id is not None and paper_id not in (job.confirmed_paper_ids or []):
        job.confirmed_paper_ids = [*(job.confirmed_paper_ids or []), paper_id]
    papers = effective_proposal(job).get("papers", [])
    settled = bool(papers) and all(paper_key(p, i) in done for i, p in enumerate(papers))
    if settled:
        job.status = "confirmed"
    return settled


def _drop_job_objects(source_key: str, store: ObjectStore) -> None:
    prefix = job_prefix(source_key)
    try:
        store.delete_prefix(prefix)
    except Exception:
        log.error("could not delete the job's S3 files under %s", prefix)


def _linked_answers(db: Any, job: IngestJob, key: str):
    """The pending answer-only ``ingest_paper`` linked to question paper ``key`` and its job (``job``
    itself for a pair from the same booklet, #90), or ``(None, None)``. A read only:
    ``confirm_job_paper`` re-checks it once the job(s) are locked."""
    row = get_row(db, job, key)
    if row is None or row.role != "question" or row.matched_ingest_paper_id is None:
        return None, None
    partner = row.matched_ingest_paper
    if partner is None:
        return None, None
    return partner, job if partner.job_id == job.id else db.get(IngestJob, partner.job_id)


def _answers_usable(db: Any, job: IngestJob, key: str, partner, partner_job) -> bool:
    row = get_row(db, job, key)
    db.refresh(partner)
    return (
        partner_job.status == "review_ready" and partner.status == "pending" and partner.role == "answer_only"
        and partner.matched_ingest_paper_id == getattr(row, "id", None)
        and partner.paper_key not in outcomes(partner_job)
    )


def _linked_answer_payload(partner_job, partner, payload: dict, pdf_bytes: bytes):
    """Crop the linked answer paper's answer rects (from ``pdf_bytes``, ITS job's source.pdf) and add
    them to the question ``payload`` as answer pages, after the question's own answer pages, placed by
    the answer paper's stored ``answer_map``, else by number (#92). Returns
    ``(attached_numbers, unmatched_numbers, temp_keys)``."""
    paper_data = _find_paper(partner_job, partner.paper_key)
    by_number = {}
    for pq in payload["questions"]:
        n = _question_number(pq["question_number"])
        if n is not None:
            by_number.setdefault(n, pq)
    rects_by_number, unmatched = place_answers(paper_data.get("questions", []), set(by_number), partner.answer_map)
    if not rects_by_number:
        return [], unmatched, []
    numbers = sorted(rects_by_number)
    cropped = {**paper_data, "questions": [
        {"number": n, "question_rects": [], "answer_rects": rects_by_number[n]} for n in numbers
    ]}
    extra, temp_keys = build_confirm_payload(pdf_bytes, cropped, {})
    for number, eq in zip(numbers, extra["questions"]):
        target = by_number[number]
        base = sum(1 for p in target["pages"] if p["page_type"] == "answer")
        for p in eq["pages"]:
            target["pages"].append({**p, "page_order": base + p["page_order"]})
    return numbers, unmatched, temp_keys


def confirm_job_paper(
    job: IngestJob, key: str, metadata: dict, admin: Any, db: Any, store: ObjectStore,
    answers_info: dict | None = None,
) -> tuple[Paper, bool]:
    """Create the paper for proposal paper ``key``. Returns ``(paper, job_settled)``.

    If the paper is linked to a pending answer-only paper (#84), its answers come in too: cropped from
    that paper's job's ``source.pdf``, appended after this paper's own answer pages, and the answer
    paper is recorded ``attached`` in the same transaction. The answer paper may be in this same job
    (#90): then one job is locked, one ``source.pdf`` read, and the job settles once both are recorded. ``answers_info``,
    if given, is filled with ``answers_from`` (``{job_id, filename, paper_key, attached}`` or None),
    ``unmatched`` (answer numbers with no question) and ``answers_job_settled``.

    ``metadata`` may name a school not in the list yet (``new_school_name``, no ``school_id``): it is
    found or created here and given to the other pending papers carrying that name (#87)."""
    partner, partner_job = _linked_answers(db, job, key)
    # Lock both jobs (one, for a same-booklet pair), lowest id first, so two confirms of a linked
    # pair cannot deadlock.
    jobs = {j.id: j for j in (job, partner_job) if j is not None}
    for j in sorted(jobs.values(), key=lambda j: str(j.id)):
        db.refresh(j, with_for_update=True)  # also serialises two clicks on the same paper
    _check_open(job, key)
    paper_data = _find_paper(job, key)
    if paper_data.get("role") == "answer_only":
        raise ReviewActionError(
            422, f"Paper {key!r} holds answers only and cannot be confirmed as a paper; attach it to its question paper (or skip it)"
        )
    if not paper_data.get("questions"):
        raise ReviewActionError(422, f"Paper {key!r} has no questions to import; skip it instead")
    if partner is not None and not _answers_usable(db, job, key, partner, partner_job):
        log.warning(
            "job %s: the answers linked to paper %s (job %s) are unavailable; confirming without them",
            job.id, key, partner_job.id,
        )
        partner = partner_job = None
    # The topic draft becomes the questions' parts (#100); a bad entry refuses the whole confirm
    # here, before any image is cut.
    from app.services.topic_draft import draft_parts_for_confirm

    draft_parts, valid_topics = draft_parts_for_confirm(
        db, get_row(db, job, key), {q["number"] for q in paper_data["questions"]},
        metadata.get("subject_id"), metadata.get("stream_id"),
    )
    try:  # a school typed as new is created now, in the confirm's transaction (#87)
        metadata = create_new_school(db, metadata)
    except ValueError as e:
        raise ReviewActionError(422, str(e))
    pdf_bytes = store.get(job.source_key)
    payload, temp_keys = build_confirm_payload(pdf_bytes, paper_data, metadata)
    attached: list[int] = []
    unmatched: list[Any] = []
    if partner is not None:
        try:
            answer_pdf = pdf_bytes if partner_job.id == job.id else store.get(partner_job.source_key)
            attached, unmatched, extra_keys = _linked_answer_payload(partner_job, partner, payload, answer_pdf)
        except Exception:
            _delete_quietly(temp_keys)
            raise
        temp_keys += extra_keys
        if not attached:
            partner = partner_job = None  # nothing to bring in: the answer paper stays pending
    job_id = job.id
    source_key = job.source_key
    settled = False
    answers_settled = False
    partner_key = partner.paper_key if partner is not None else None
    partner_filename = partner_job.filename if partner_job is not None else None
    partner_job_id = partner_job.id if partner_job is not None else None
    partner_source = partner_job.source_key if partner_job is not None else None
    same_job = partner_job_id == job_id

    def link_and_record(paper: Paper) -> None:
        # Runs inside confirm_import's transaction, so the paper, its source job and the
        # job's outcome (and the answer job's) commit together or not at all.
        nonlocal settled, answers_settled
        paper.source_job_id = job_id
        for question in paper.questions:
            parts = draft_parts.get(question.question_number)
            if parts is not None:  # else it keeps the one blank part confirm_import gave it
                question.parts.clear()  # that blank part, through the session so it forgets it
                db.flush()
                set_question_parts(db, question.id, parts, valid_topics)
                db.expire(question, ["parts"])
        settled = _record(job, key, "confirmed", paper.id)
        set_metadata(db, job, key, metadata)  # what the admin confirmed (admin-sourced if it differs)
        learn_school_alias(db, job, key, paper.school_id)
        set_status(db, job, key, "confirmed", paper.id)
        if partner is not None:
            answers_settled = _record(partner_job, partner_key, "attached", paper.id)
            if same_job:  # the job is settled only once its answer paper is recorded too
                settled = answers_settled
            set_status(db, partner_job, partner_key, "attached", paper.id)
        add_event(
            db, job_id, "paper_confirmed", actor_user_id=getattr(admin, "id", None),
            paper_id=paper.id, paper_label=key, job_settled=settled,
            answers_from_job=str(partner_job_id) if partner_job_id else None,
        )
        if partner is not None:
            add_event(
                db, partner_job_id, "paper_attached", actor_user_id=getattr(admin, "id", None),
                paper_id=paper.id, paper_label=partner_key, attached=attached,
                unmatched=[str(n) for n in unmatched], job_settled=answers_settled,
                via_job=str(job_id),
            )

    try:
        paper = confirm_import(payload, admin, db, before_commit=link_and_record)  # commits once
    except Exception:
        _delete_quietly(temp_keys)
        raise
    log_job_event(
        job_id, f"paper {key} confirmed as paper {paper.id}" + ("; job settled" if settled else ""),
        answers_from_job=str(partner_job_id) if partner_job_id else None,
    )
    if settled:
        _drop_job_objects(source_key, store)
    if partner_job_id is not None:
        log_job_event(
            partner_job_id, f"answers {partner_key} attached to paper {paper.id}" + ("; job settled" if answers_settled else ""),
            attached=attached, unmatched=[str(n) for n in unmatched] or None, via_job=str(job_id),
        )
        if answers_settled and not same_job:
            _drop_job_objects(partner_source, store)
    if answers_info is not None:
        answers_info["unmatched"] = unmatched
        answers_info["answers_from"] = (
            {"job_id": str(partner_job_id), "filename": partner_filename, "paper_key": partner_key, "attached": attached}
            if partner_job_id is not None else None
        )
        answers_info["answers_job_settled"] = answers_settled
    return paper, settled


def _release_link(db: Any, job: IngestJob, key: str) -> None:
    """A skipped or attached paper gives up its link; the partner (if still pending) is looked at
    afresh."""
    from app.services.ingest_matching import match_row
    from app.services.ingest_papers import _clear_link

    row = get_row(db, job, key)
    if row is None or row.matched_ingest_paper_id is None:
        return
    partner = row.matched_ingest_paper
    _clear_link(row)
    if partner is not None and partner.status == "pending":
        match_row(db, partner)


def skip_job_paper(job: IngestJob, key: str, db: Any, store: ObjectStore, admin: Any = None) -> bool:
    """Mark proposal paper ``key`` skipped. Returns whether that settles the job."""
    db.refresh(job, with_for_update=True)
    _check_open(job, key)
    _find_paper(job, key)
    job_id = job.id
    source_key = job.source_key
    settled = _record(job, key, "skipped", None)
    set_status(db, job, key, "skipped")
    row = get_row(db, job, key)
    if row is not None:
        row.topic_draft = None  # never imported: its topic draft has nowhere to go (#102)
    _release_link(db, job, key)
    add_event(db, job_id, "paper_skipped", actor_user_id=getattr(admin, "id", None), paper_label=key, job_settled=settled)
    db.commit()
    log_job_event(job_id, f"paper {key} skipped" + ("; job settled" if settled else ""))
    if settled:
        _drop_job_objects(source_key, store)
    return settled


# --- attaching an answer-only paper's answers to an existing paper -----------------------------

ATTACH_MODES = ("append", "replace")


def _question_number(value: Any) -> int | None:
    """A proposal question number as the integer ``question.question_number`` holds: ``1``,
    ``"1"`` and ``" 01 "`` all mean 1. A label that is not a plain number (``"1a"``) is None, so it
    can never match and is reported back as unmatched."""
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def answer_label(value: Any) -> str:
    """An answer's key in an ``answer_map``: its number as written, trimmed (``"3a"``, ``"1"``)."""
    return str(value).strip()


def place_answers(questions: list[dict], targets: set[int], mapping: dict | None) -> tuple[dict[int, list[dict]], list]:
    """Where proposal answers ``questions`` go among the question numbers ``targets``: each answer
    with answer boxes goes onto ``mapping[label]`` when the mapping names it (``None``: left off),
    else onto the question with its own number (#92). Several answers on one question have their
    rectangles merged. Returns ``({question number: answer rects}, [answer numbers placed nowhere])``."""
    rects_by_number: dict[int, list[dict]] = {}
    unmatched: list[Any] = []
    for q in questions:
        if not q.get("answer_rects"):
            continue
        label = answer_label(q["number"])
        if mapping is not None and label in mapping:
            number = None if mapping[label] is None else _question_number(mapping[label])
        else:
            number = _question_number(q["number"])
        if number is None or number not in targets:
            unmatched.append(q["number"])
        else:
            rects_by_number.setdefault(number, []).extend(q["answer_rects"])
    return rects_by_number, unmatched


def attach_answers(
    job: IngestJob, key: str, paper_id: int, mode: str | None, admin: Any, db: Any, store: ObjectStore,
    mapping: dict | None = None,
) -> dict:
    """Attach the answer rectangles of answer-only proposal paper ``key`` to the existing paper
    ``paper_id``, placing each answer by ``mapping`` (the answer mapping table's
    ``{answer label: question label | null}``, #92), else onto the question with its number.

    ``mode`` is ``append`` (new answer pages after the existing ones) or ``replace`` (they replace
    the question's existing answer pages); ``None`` applies the default per question: replace when
    it has no answer pages yet, else append. Answers that land on no question of the paper (or that
    the mapping leaves off) are not attached but returned in ``unmatched``. The crops are copied to their canonical keys before the
    commit and the temp keys deleted after it (as in confirm); the page rows, the job's outcome, the
    ``ingest_paper`` row and the event commit together, and a failure rolls everything back.

    A paper that already has answers on every question (coverage ``all``) is refused (409): answers
    are all or none, so it needs no more.

    Returns ``{"attached": [numbers], "unmatched": [numbers], "modes": {number: mode},
    "job_settled": bool}``."""
    if mode is not None and mode not in ATTACH_MODES:
        raise ReviewActionError(422, f"mode must be one of {', '.join(ATTACH_MODES)}")
    db.refresh(job, with_for_update=True)  # serialise two clicks on the same paper
    _check_open(job, key)
    paper_data = _find_paper(job, key)
    if paper_data.get("role") != "answer_only":
        raise ReviewActionError(422, f"Paper {key!r} is not an answer-only paper; confirm it instead")
    target = db.get(Paper, paper_id)
    if target is None:
        raise ReviewActionError(404, f"Paper {paper_id} does not exist")
    if bank_coverage(db, [paper_id])[paper_id] == ALL:  # answers are all or none (#89)
        raise ReviewActionError(409, f"Paper {paper_id} already has answers on every question")
    by_number = {q.question_number: q for q in target.questions}
    rects_by_number, unmatched = place_answers(paper_data.get("questions", []), set(by_number), mapping)
    if not rects_by_number:
        shown = ", ".join(str(n) for n in unmatched) or "none"
        raise ReviewActionError(
            422, f"None of this paper's answers match a question of paper {paper_id} (unmatched: {shown})"
        )

    numbers = sorted(rects_by_number)
    cropped = {**paper_data, "questions": [
        {"number": n, "question_rects": [], "answer_rects": rects_by_number[n]} for n in numbers
    ]}
    payload, temp_keys = build_confirm_payload(store.get(job.source_key), cropped, {})
    job_id, source_key = job.id, job.source_key
    modes: dict[int, str] = {}
    removed_keys: list[str] = []
    new_pairs: list[tuple[str, str]] = []
    settled = False
    try:
        for number, pq in zip(numbers, payload["questions"]):
            question = by_number[number]
            existing = sorted(question.pages, key=lambda p: (p.page_type, p.page_order))
            used = mode or ("append" if any(p.page_type == "answer" for p in existing) else "replace")
            modes[number] = used
            desired = [
                {"id": p.id, "page_type": p.page_type, "page_order": p.page_order}
                for p in existing if used == "append" or p.page_type != "answer"
            ]
            new_pages = pq["pages"]
            desired += [
                {k: p[k] for k in ("temp_key", "page_type", "page_order", "width_px", "height_px")}
                for p in new_pages
            ]
            removed, pairs = apply_page_changes(paper_id, question, desired, db)
            removed_keys.extend(removed)
            new_pairs.extend(pairs)
            for (_, canonical), p in zip(pairs, new_pages):  # provenance of the new answer pages
                row = db.query(QuestionPage).filter(QuestionPage.image_key == canonical).one()
                row.source_page, row.source_rect = p["source_page"], p["source_rect"]
        settled = _record(job, key, "attached", paper_id)
        set_status(db, job, key, "attached", paper_id)
        _release_link(db, job, key)  # else its question paper would still confirm expecting these answers
        add_event(
            db, job_id, "paper_attached", actor_user_id=getattr(admin, "id", None), paper_id=paper_id,
            paper_label=key, attached=numbers, unmatched=[str(n) for n in unmatched], job_settled=settled,
        )
        commit_with_page_moves(db, new_pairs, removed_keys)  # copies, commits, then settles S3
    except Exception:
        db.rollback()
        _delete_quietly(temp_keys)
        raise
    log_job_event(
        job_id, f"answers {key} attached to paper {paper_id}" + ("; job settled" if settled else ""),
        attached=numbers, unmatched=[str(n) for n in unmatched] or None,
    )
    if settled:
        _drop_job_objects(source_key, store)
    return {
        "attached": numbers, "unmatched": unmatched,
        "modes": {str(n): m for n, m in modes.items()}, "job_settled": settled,
    }

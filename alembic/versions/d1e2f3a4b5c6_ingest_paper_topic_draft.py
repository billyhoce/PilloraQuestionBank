"""ingest_paper.topic_draft

The topic draft (#100): while a pending auto-import paper is on its topic step, each question's
parts, topics and marks are saved here (by question number, with where they came from and a
fingerprint of the question's rectangles), and written to the questions when the paper is confirmed.
NULL means no draft.

Revision ID: d1e2f3a4b5c6
Revises: c3d4e5f6a7b8
Create Date: 2026-12-09 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = 'd1e2f3a4b5c6'
down_revision: Union[str, None] = 'c3d4e5f6a7b8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('ingest_paper', sa.Column('topic_draft', postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column('ingest_paper', 'topic_draft')

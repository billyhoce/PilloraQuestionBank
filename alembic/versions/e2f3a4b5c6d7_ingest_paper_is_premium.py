"""ingest_paper.is_premium

The premium choice the admin made in a pending auto-import paper's review sidebar, saved with its
other details so a reload of the topic step keeps it. NULL means not chosen yet (the sidebar
starts premium).

Revision ID: e2f3a4b5c6d7
Revises: d1e2f3a4b5c6
Create Date: 2026-12-09 18:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = 'e2f3a4b5c6d7'
down_revision: Union[str, None] = 'd1e2f3a4b5c6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('ingest_paper', sa.Column('is_premium', sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column('ingest_paper', 'is_premium')

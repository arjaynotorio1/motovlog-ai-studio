"""media storage modes: linked originals + missing tracking

Revision ID: 9c4e2f1a7b10
Revises: 17b607b04012
Create Date: 2026-12-23 03:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '9c4e2f1a7b10'
down_revision: Union[str, None] = '17b607b04012'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('media_assets') as batch:
        batch.add_column(sa.Column('storage_mode', sa.Text(), nullable=False, server_default='copy'))
        batch.add_column(sa.Column('missing_since', sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('media_assets') as batch:
        batch.drop_column('missing_since')
        batch.drop_column('storage_mode')

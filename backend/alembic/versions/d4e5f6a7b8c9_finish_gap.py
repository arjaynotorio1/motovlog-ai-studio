"""finish gaps: linked music assets, job outputs, render option fields

Revision ID: d4e5f6a7b8c9
Revises: b2c3d4e5f6a7
Create Date: 2026-12-23 05:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'd4e5f6a7b8c9'
down_revision: Union[str, None] = 'b2c3d4e5f6a7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'music_assets',
        sa.Column('id', sa.Text(), nullable=False),
        sa.Column('project_id', sa.Text(), nullable=False),
        sa.Column('name', sa.Text(), nullable=False),
        sa.Column('source_path', sa.Text(), nullable=False),
        sa.Column('fingerprint', sa.Text(), nullable=True),
        sa.Column('size_bytes', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('duration_s', sa.Float(), nullable=False, server_default='0'),
        sa.Column('created_at', sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(['project_id'], ['projects.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('project_id', 'name', name='uq_music_asset_name'),
    )
    with op.batch_alter_table('jobs') as batch:
        batch.add_column(sa.Column('outputs_json', sa.Text(), nullable=True))
    with op.batch_alter_table('provider_configs') as batch:
        batch.add_column(sa.Column('supports_vision', sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('provider_configs') as batch:
        batch.drop_column('supports_vision')
    with op.batch_alter_table('jobs') as batch:
        batch.drop_column('outputs_json')
    op.drop_table('music_assets')

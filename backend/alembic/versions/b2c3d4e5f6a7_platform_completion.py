"""platform completion: project settings/archive, fingerprints, revision/job/approval metadata, provider tuning

Revision ID: b2c3d4e5f6a7
Revises: 9c4e2f1a7b10
Create Date: 2026-12-23 04:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b2c3d4e5f6a7'
down_revision: Union[str, None] = '9c4e2f1a7b10'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('projects') as batch:
        batch.add_column(sa.Column('archived_at', sa.Text(), nullable=True))
        batch.add_column(sa.Column('settings_json', sa.Text(), nullable=False, server_default='{}'))
        batch.add_column(sa.Column('active_aspect', sa.Text(), nullable=False, server_default='9:16'))
    with op.batch_alter_table('media_assets') as batch:
        batch.add_column(sa.Column('fingerprint', sa.Text(), nullable=True))
    with op.batch_alter_table('edit_plan_revisions') as batch:
        batch.add_column(sa.Column('parent_revision', sa.Integer(), nullable=True))
        batch.add_column(sa.Column('actor', sa.Text(), nullable=False, server_default='user'))
        batch.add_column(sa.Column('ops_json', sa.Text(), nullable=True))
    with op.batch_alter_table('jobs') as batch:
        batch.add_column(sa.Column('revision_id', sa.Integer(), nullable=True))
        batch.add_column(sa.Column('progress', sa.Integer(), nullable=False, server_default='0'))
    with op.batch_alter_table('artifacts') as batch:
        batch.add_column(sa.Column('revision_id', sa.Integer(), nullable=True))
        batch.add_column(sa.Column('source_artifact_id', sa.Text(), nullable=True))
    with op.batch_alter_table('approvals') as batch:
        batch.add_column(sa.Column('revision_id', sa.Integer(), nullable=True))
        batch.add_column(sa.Column('actor', sa.Text(), nullable=False, server_default='user'))
    with op.batch_alter_table('provider_configs') as batch:
        batch.add_column(sa.Column('timeout_s', sa.Float(), nullable=False, server_default='60'))
        batch.add_column(sa.Column('max_retries', sa.Integer(), nullable=False, server_default='1'))


def downgrade() -> None:
    for table, cols in (
        ('provider_configs', ['max_retries', 'timeout_s']),
        ('approvals', ['actor', 'revision_id']),
        ('artifacts', ['source_artifact_id', 'revision_id']),
        ('jobs', ['progress', 'revision_id']),
        ('edit_plan_revisions', ['ops_json', 'actor', 'parent_revision']),
        ('media_assets', ['fingerprint']),
        ('projects', ['active_aspect', 'settings_json', 'archived_at']),
    ):
        with op.batch_alter_table(table) as batch:
            for col in cols:
                batch.drop_column(col)

# The Store redesign (2026-11-30): the "Best for Teams" collection flag and the
# Store card's accent colour. Additive, with database defaults: older code keeps
# working against the new columns, and a rollback leaves them unused.

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("catalog", "0016_trial_and_role_policy"),
    ]

    operations = [
        migrations.AddField(
            model_name="product",
            name="best_for_teams",
            field=models.BooleanField(db_default=False, default=False),
        ),
        migrations.AddField(
            model_name="product",
            name="accent",
            field=models.CharField(blank=True, db_default="", default="", max_length=16),
        ),
    ]

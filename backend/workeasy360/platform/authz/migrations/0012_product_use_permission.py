"""ADR-084: ``platform.product.use`` - a member may take a free seat themselves.

Where a product's seat assignment is optional, a member holding this
permission takes a free seat the first time they open the product, so an
organization's people no longer wait for an administrator to assign each seat.
Seats stay limited (the pool's row lock refuses the 51st of 50) and an
administrator can still remove anyone's access.

Granted to the owner, administrator, billing manager and member system roles -
the people who already use the organization's products. Not to Read Only or
External Collaborator: they get a seat only from an administrator.

The same mechanism as ``0008``: the spec is frozen here, ``authz_role``'s
FORCE RLS is briefly lifted for the migrator, and re-running converges.
Reversing removes the grants and the permission.
"""

from __future__ import annotations

import uuid

from django.db import migrations

KEY = "platform.product.use"
PERMISSION = (
    KEY,
    "Use the organization's products (take a free seat where assignment is optional)",
    "billing",
    False,
    [],
)
ROLES = ("owner", "admin", "billing_manager", "member")


def grant(apps, schema_editor):
    Permission = apps.get_model("authz", "Permission")
    Role = apps.get_model("authz", "Role")
    RolePermission = apps.get_model("authz", "RolePermission")

    key, label, category, dangerous, implies = PERMISSION
    Permission.objects.update_or_create(
        key=key,
        defaults={
            "label": label,
            "product": key.split(".", 1)[0],
            "category": category,
            "dangerous": dangerous,
            "implies": implies,
        },
    )
    for role in Role.objects.filter(key__in=ROLES, organization__isnull=True, is_system=True):
        if not RolePermission.objects.filter(role=role, permission_id=KEY).exists():
            RolePermission.objects.create(id=uuid.uuid4(), role=role, permission_id=KEY)


def revoke(apps, schema_editor):
    Permission = apps.get_model("authz", "Permission")
    RolePermission = apps.get_model("authz", "RolePermission")
    RolePermission.objects.filter(permission_id=KEY).delete()
    schema_editor.execute("SET CONSTRAINTS ALL IMMEDIATE")
    Permission.objects.filter(key=KEY).delete()


class Migration(migrations.Migration):
    dependencies = [("authz", "0011_partner_guest_permission")]

    operations = [
        migrations.RunSQL(
            sql="ALTER TABLE authz_role NO FORCE ROW LEVEL SECURITY;",
            reverse_sql="ALTER TABLE authz_role FORCE ROW LEVEL SECURITY;",
            elidable=False,
        ),
        migrations.RunPython(grant, revoke, elidable=False),
        migrations.RunSQL(
            sql="SET CONSTRAINTS ALL IMMEDIATE;",
            reverse_sql=migrations.RunSQL.noop,
            elidable=False,
        ),
        migrations.RunSQL(
            sql="ALTER TABLE authz_role FORCE ROW LEVEL SECURITY;",
            reverse_sql="ALTER TABLE authz_role NO FORCE ROW LEVEL SECURITY;",
            elidable=False,
        ),
    ]

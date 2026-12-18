"""Tests for :func:`goats_tom.visibility.can_view_dataproduct`."""

import pytest
from django.contrib.auth.models import AnonymousUser
from guardian.shortcuts import assign_perm
from tom_targets.models import Target

from goats_tom.tests.factories import DataProductFactory, UserFactory
from goats_tom.visibility import can_view_dataproduct


@pytest.mark.django_db
class TestCanViewDataproduct:
    def test_superuser_sees_private_target(self):
        dp = DataProductFactory()
        assert can_view_dataproduct(UserFactory(is_superuser=True), dp.pk) is True

    def test_private_target_without_permission_is_hidden(self):
        dp = DataProductFactory()
        assert can_view_dataproduct(UserFactory(), dp.pk) is False

    def test_private_target_with_permission_is_visible(self):
        dp = DataProductFactory()
        user = UserFactory()
        assign_perm("tom_targets.view_target", user, dp.target)
        assert can_view_dataproduct(user, dp.pk) is True

    def test_public_target_is_visible(self):
        dp = DataProductFactory()
        dp.target.permissions = Target.Permissions.PUBLIC
        dp.target.save()
        assert can_view_dataproduct(UserFactory(), dp.pk) is True

    def test_unknown_pk_is_hidden(self):
        assert can_view_dataproduct(UserFactory(is_superuser=True), 999999) is False

    def test_non_numeric_pk_is_hidden(self):
        assert can_view_dataproduct(UserFactory(is_superuser=True), "abc") is False

    def test_anonymous_is_hidden(self):
        dp = DataProductFactory()
        assert can_view_dataproduct(AnonymousUser(), dp.pk) is False

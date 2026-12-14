"""Tests for `goats_tom.tasks.download_goa_files`."""

from unittest.mock import MagicMock, patch

import pytest
from tom_observations.models import ObservationRecord
from tom_targets.tests.factories import SiderealTargetFactory

from goats_tom.credentials import MissingCredentialsError
from goats_tom.models import Download
from goats_tom.tasks.download_goa_files import _download_goa_files
from goats_tom.tests.factories import UserFactory


@pytest.mark.django_db
def test_download_belongs_to_the_requesting_user(tmp_path, settings):
    settings.MEDIA_ROOT = tmp_path
    user = UserFactory()
    record = ObservationRecord.objects.create(
        target=SiderealTargetFactory(), facility="GEM", parameters={}
    )
    goa = MagicMock()
    goa.get_calibration_files.return_value = {
        "downloaded_files": [],
        "num_files_omitted": 0,
    }
    params = {"kwargs": {"progid": "GN-2024A-Q-1", "download_calibrations": "only"}}

    with (
        patch("goats_tom.tasks.download_goa_files.time.sleep"),
        patch(
            "goats_tom.tasks.download_goa_files.DownloadState",
            return_value=MagicMock(unique_id="abc"),
        ),
        patch("goats_tom.tasks.download_goa_files.NotificationInstance"),
        patch(
            "goats_tom.tasks.download_goa_files.require_credentials",
            side_effect=MissingCredentialsError,
        ),
    ):
        # With no files the task returns early, after finishing the Download.
        _download_goa_files(goa, record.pk, params, user.pk)

    assert Download.objects.get(observation_id="GN-2024A-Q-1").user == user

"""Tests for `goats_tom.tasks.download_goa_files`."""

from unittest.mock import MagicMock, patch

import pytest
from tom_observations.models import ObservationRecord
from tom_targets.tests.factories import SiderealTargetFactory

from goats_tom.credentials import MissingCredentialsError
from goats_tom.models import Download
from goats_tom.realtime import DownloadState
from goats_tom.tasks.download_goa_files import _download_goa_files
from goats_tom.tests.factories import UserFactory


@pytest.fixture
def task_run(tmp_path, settings):
    """Run the task up to its early return, as `user`, and give the sent updates."""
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
        patch.object(DownloadState, "_send", autospec=True) as send,
        patch("goats_tom.tasks.download_goa_files.NotificationInstance"),
        patch(
            "goats_tom.tasks.download_goa_files.require_credentials",
            side_effect=MissingCredentialsError,
        ),
    ):
        # With no files the task returns early, after finishing the Download.
        _download_goa_files(goa, record.pk, params, user.pk)

    return user, [call.args[0].as_message() for call in send.call_args_list]


@pytest.mark.django_db
def test_download_belongs_to_the_requesting_user(task_run):
    user, _ = task_run

    assert Download.objects.get(observation_id="GN-2024A-Q-1").user == user


@pytest.mark.django_db
def test_early_return_finishes_the_download(task_run):
    _, messages = task_run

    download = Download.objects.get(observation_id="GN-2024A-Q-1")
    assert (download.done, download.error, download.status) == (
        True,
        False,
        "Completed",
    )
    assert messages[-1]["done"] is True
    assert messages[-1]["status"] == "Done."

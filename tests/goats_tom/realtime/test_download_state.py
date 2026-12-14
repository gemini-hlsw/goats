"""Tests `DownloadState.`"""

import datetime
from unittest.mock import patch

import pytest
from django.utils import timezone

from goats_tom.models import Download
from goats_tom.realtime import DownloadState
from goats_tom.tests.factories import DownloadFactory, UserFactory


def test_format_bytes():
    """Tests the format_bytes function thoroughly."""
    assert DownloadState.format_bytes(500) == "500 B", "Incorrect format for bytes"
    assert DownloadState.format_bytes(1024) == "1 KB", "Incorrect format for kilobytes"
    assert DownloadState.format_bytes(1536) == "2 KB", "Incorrect format for kilobytes"
    assert (
        DownloadState.format_bytes(1048576) == "1.0 MB"
    ), "Incorrect format for megabytes"
    assert (
        DownloadState.format_bytes(1572864) == "1.5 MB"
    ), "Incorrect format for megabytes"
    assert (
        DownloadState.format_bytes(1073741824) == "1.00 GB"
    ), "Incorrect format for gigabytes"
    assert (
        DownloadState.format_bytes(1099511627776) == "1.000 TB"
    ), "Incorrect format for terabytes"
    assert DownloadState.format_bytes(None) == "", "Incorrect format for None"


def test_download_state_complete():
    """Tests a complete download scenario with edge cases."""
    with patch.object(DownloadState, "_send") as mock_send:
        download_state = DownloadState()

        # Send initial updates
        download_state.update_and_send(
            label="File Download",
            status="Started",
            downloaded_bytes=1024,
            message="Download started",
            done=False,
            error=False,
        )
        # Verify that _send was called with the correct parameters.
        mock_send.assert_called_with()
        assert (
            download_state.label == "File Download"
        ), "Label not set correctly for initial update"
        assert (
            download_state.status == "Started"
        ), "Status not set correctly for initial update"
        assert (
            download_state.downloaded_bytes == 1024
        ), "Downloaded bytes not set correctly for initial update"
        assert (
            download_state.message == "Download started"
        ), "Message not set correctly for initial update"
        assert not download_state.done, "Done flag should be False for initial update"
        assert not download_state.error, "Error flag should be False for initial update"

        # Update the download state to in-progress.
        download_state.update_and_send(
            downloaded_bytes=2048, message="Download in progress", status="In Progress",
        )

        # Verify that _send was called again with the updated parameters.
        mock_send.assert_called_with()
        assert (
            download_state.label == "File Download"
        ), "Label should persist during update"
        assert download_state.status == "In Progress", "Status not updated correctly"
        assert (
            download_state.downloaded_bytes == 2048
        ), "Downloaded bytes not updated correctly"
        assert (
            download_state.message == "Download in progress"
        ), "Message not updated correctly"
        assert not download_state.done, "Done flag should be False during update"
        assert not download_state.error, "Error flag should be False during update"

        # Complete the download.
        download_state.update_and_send(
            downloaded_bytes=4096, message="Download complete", done=True,
        )

        # Verify that _send was called again with the completion parameters.
        mock_send.assert_called_with()
        assert (
            download_state.label == "File Download"
        ), "Label should persist during completion"
        assert (
            download_state.status == "In Progress"
        ), "Status should persist during completion"
        assert (
            download_state.downloaded_bytes == 4096
        ), "Downloaded bytes not updated correctly during completion"
        assert (
            download_state.message == "Download complete"
        ), "Message not updated correctly during completion"
        assert download_state.done, "Done flag should be True during completion"
        assert not download_state.error, "Error flag should be False during completion"


@pytest.fixture
def send():
    with patch.object(DownloadState, "_send") as mock_send:
        yield mock_send


@pytest.mark.django_db
def test_start_creates_and_binds_the_row_and_sends(send):
    user = UserFactory()
    state = DownloadState()

    download = state.start(observation_id="GN-2024A-Q-1", user_id=user.pk)

    assert state.download == download
    assert (download.observation_id, download.status, download.user) == (
        "GN-2024A-Q-1",
        "Running",
        user,
    )
    assert download.unique_id == state.unique_id
    download.refresh_from_db()
    assert download.step == "Starting..."
    assert state.label == "GN-2024A-Q-1"
    send.assert_called_once_with()


@pytest.mark.django_db
def test_update_saves_step_and_bytes_before_sending(send):
    state = DownloadState()
    download = state.start(observation_id="GN-2024A-Q-1", user_id=None)

    def saved_when_sent():
        row = Download.objects.get(pk=download.pk)
        assert (row.step, row.downloaded_bytes) == ("Unbundling GHOST data...", 2048)

    send.side_effect = saved_when_sent
    state.update_and_send(status="Unbundling GHOST data...", downloaded_bytes=2048)

    assert send.call_count == 2


@pytest.mark.django_db
def test_update_without_a_row_only_sends(send):
    state = DownloadState()

    state.update_and_send(status="Starting...")

    assert Download.objects.count() == 0
    send.assert_called_once_with()


@pytest.mark.django_db
def test_finish_completes_the_row_and_sends_done(send):
    state = DownloadState()
    download = state.start(observation_id="GN-2024A-Q-1", user_id=None)

    state.finish()

    download.refresh_from_db()
    assert (download.done, download.error, download.status) == (
        True,
        False,
        "Completed",
    )
    assert download.step == "Done."
    assert (state.done, state.error, state.status) == (True, False, "Done.")
    assert send.call_count == 2


@pytest.mark.django_db
def test_finish_with_error_fails_the_row_and_sends_error(send):
    state = DownloadState()
    download = state.start(observation_id="GN-2024A-Q-1", user_id=None)

    state.finish(message="boom", error=True)

    download.refresh_from_db()
    assert (download.done, download.error, download.status) == (True, True, "Failed")
    assert download.message == "boom"
    assert download.step == "Failed."
    assert (state.done, state.error, state.message) == (True, True, "boom")


def test_finish_without_a_row_only_sends(send):
    state = DownloadState()

    state.finish(error=True)

    assert (state.done, state.error, state.status) == (True, True, "Failed.")
    send.assert_called_once_with()


MESSAGE_KEYS = {
    "unique_id", "label", "message", "status", "downloaded_bytes", "done", "error",
}


def test_as_message_has_the_shape_of_the_sent_payload():
    state = DownloadState()
    state.label, state.status, state.downloaded_bytes = "GN-1", "Running", 2048

    message = state.as_message()

    assert set(message) == MESSAGE_KEYS
    assert message["downloaded_bytes"] == "2 KB"


def test_send_adds_the_type_to_the_message():
    state = DownloadState()
    with (
        patch("goats_tom.realtime.download_state.user_group", return_value="g"),
        patch("goats_tom.realtime.download_state.get_channel_layer"),
        patch("goats_tom.realtime.download_state.async_to_sync") as to_sync,
    ):
        state._send()

    group, payload = to_sync.return_value.call_args.args
    assert group == "g"
    assert payload == {"type": "download.message", **state.as_message()}


@pytest.mark.django_db
def test_from_download_builds_the_state_of_the_row():
    download = DownloadFactory(
        observation_id="GN-1", step="Unbundling GHOST data...", downloaded_bytes=1024,
        message=None,
    )

    state = DownloadState.from_download(download)

    assert state.as_message() == {
        "unique_id": download.unique_id,
        "label": "GN-1",
        "message": "",
        "status": "Unbundling GHOST data...",
        "downloaded_bytes": "1 KB",
        "done": False,
        "error": False,
    }
    assert state.download == download


@pytest.mark.django_db
def test_a_full_save_after_an_update_keeps_the_step_and_size(send):
    state = DownloadState()
    download = state.start(observation_id="GN-2024A-Q-1", user_id=None)
    state.update_and_send(status="Unbundling GHOST data...", downloaded_bytes=2048)

    download.save()

    row = Download.objects.get(pk=download.pk)
    assert (row.step, row.downloaded_bytes) == ("Unbundling GHOST data...", 2048)


@pytest.mark.django_db
def test_fail_interrupted_fails_only_old_unfinished_downloads():
    cutoff = timezone.now()
    old = DownloadFactory(step="Unbundling GHOST data...")
    finished = DownloadFactory(done=True, status="Completed", step="Done.")
    newer = DownloadFactory()
    Download.objects.filter(pk__in=[old.pk, finished.pk]).update(
        start_time=cutoff - datetime.timedelta(hours=1)
    )
    Download.objects.filter(pk=newer.pk).update(
        start_time=cutoff + datetime.timedelta(hours=1)
    )

    failed = DownloadState.fail_interrupted(cutoff)

    assert failed == 1
    old.refresh_from_db()
    assert (old.done, old.error, old.status, old.step) == (
        True,
        True,
        "Failed",
        "Failed.",
    )
    assert old.message == "GOATS stopped before the download finished."
    assert old.end_time is not None
    finished.refresh_from_db()
    assert (finished.error, finished.status) == (False, "Completed")
    newer.refresh_from_db()
    assert (newer.done, newer.error, newer.status) == (False, False, "running")

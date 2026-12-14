"""Tests for `goats_tom.middleware.downloads`."""

import logging
from datetime import UTC, datetime
from unittest.mock import patch

import pytest

from goats_common.workers import WORKERS_STARTED_AT_ENV
from goats_tom.middleware import DownloadsMiddleware


@pytest.fixture
def sweep():
    with (
        patch("goats_tom.realtime.DownloadState.fail_interrupted") as mock,
        patch("goats_tom.middleware.downloads.db.connections.close_all"),
    ):
        yield mock


def test_without_the_launch_time_nothing_happens(sweep, monkeypatch):
    monkeypatch.delenv(WORKERS_STARTED_AT_ENV, raising=False)

    DownloadsMiddleware().after_process_boot(None)

    sweep.assert_not_called()


def test_an_invalid_launch_time_does_nothing(sweep, monkeypatch):
    monkeypatch.setenv(WORKERS_STARTED_AT_ENV, "yesterday")

    DownloadsMiddleware().after_process_boot(None)

    sweep.assert_not_called()


def test_the_sweep_gets_the_launch_time(sweep, monkeypatch):
    monkeypatch.setenv(WORKERS_STARTED_AT_ENV, "1700000000.5")

    DownloadsMiddleware().after_process_boot(None)

    expected = datetime(2023, 11, 14, 22, 13, 20, 500000, tzinfo=UTC)
    sweep.assert_called_once_with(expected)


def test_a_failing_sweep_is_logged_and_does_not_raise(sweep, monkeypatch, caplog):
    monkeypatch.setenv(WORKERS_STARTED_AT_ENV, "1700000000")
    sweep.side_effect = RuntimeError("database is locked")

    with caplog.at_level(logging.ERROR):
        DownloadsMiddleware().after_process_boot(None)

    assert "Could not fail the interrupted downloads." in caplog.text

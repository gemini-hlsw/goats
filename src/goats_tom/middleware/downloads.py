__all__ = ["DownloadsMiddleware"]

import logging
import os
from datetime import UTC, datetime

from django import db
from dramatiq import Broker
from dramatiq.middleware import Middleware

from goats_common.workers import WORKERS_STARTED_AT_ENV

logger = logging.getLogger(__name__)


class DownloadsMiddleware(Middleware):
    """Fail the downloads that no worker can still be running."""

    def after_process_boot(self, broker: Broker) -> None:
        """Fail the downloads left unfinished before the workers were launched.

        The queue is not persisted and tasks are not retried, so those downloads
        cannot be alive. A failure here never stops the worker from booting.

        Parameters
        ----------
        broker : `Broker`
            The broker the worker boots with.
        """
        # Imported here: this module loads with the settings, before the models can.
        from goats_tom.realtime import DownloadState  # noqa: PLC0415

        try:
            started_at = float(os.environ[WORKERS_STARTED_AT_ENV])
        except (KeyError, ValueError):
            logger.debug("No valid %s; skipping the sweep.", WORKERS_STARTED_AT_ENV)
            return

        try:
            failed = DownloadState.fail_interrupted(
                datetime.fromtimestamp(started_at, tz=UTC)
            )
            if failed:
                logger.info("Marked %d interrupted downloads as failed.", failed)
        except Exception:
            logger.exception("Could not fail the interrupted downloads.")
        finally:
            db.connections.close_all()

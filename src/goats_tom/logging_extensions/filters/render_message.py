"""Logging filter that renders messages before the handler lock is taken."""

import logging


class RenderMessageFilter(logging.Filter):
    """Render the message and its arguments eagerly.

    Filters run before ``Handler.handle`` takes the handler lock, so formatting
    the arguments (and any ``__repr__`` side effects) cannot block other threads
    that log.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        """Replace ``msg`` with the rendered message and clear ``args``."""
        if record.args or not isinstance(record.msg, str):
            try:
                message = record.getMessage()
            except Exception:
                # Leave the record so the handler reports it via handleError.
                return True
            record.msg = message
            record.args = None
        return True

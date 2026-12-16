"""Module for testing the render message logging filter."""

import io
import logging
import threading
from unittest import TestCase

from goats_tom.logging_extensions.filters import RenderMessageFilter


def make_record(msg, args=None):
    return logging.LogRecord("test", logging.INFO, __file__, 1, msg, args, None)


class TestRenderMessageFilter(TestCase):
    """Test the filter on individual records."""

    def setUp(self):
        self.filter = RenderMessageFilter()

    def test_renders_args(self):
        record = make_record("value %s and %d", ("a", 3))
        self.assertTrue(self.filter.filter(record))
        self.assertEqual(record.msg, "value a and 3")
        self.assertIsNone(record.args)

    def test_plain_record_untouched(self):
        record = make_record("plain 100%")
        self.assertTrue(self.filter.filter(record))
        self.assertEqual(record.msg, "plain 100%")
        self.assertIsNone(record.args)

    def test_non_str_msg_becomes_str(self):
        class Thing:
            def __str__(self):
                return "thing"

        record = make_record(Thing())
        self.assertTrue(self.filter.filter(record))
        self.assertEqual(record.msg, "thing")
        self.assertIsInstance(record.msg, str)

    def test_bad_format_does_not_raise(self):
        record = make_record("%d", ("x",))
        self.assertTrue(self.filter.filter(record))
        self.assertEqual(record.msg, "%d")
        self.assertEqual(record.args, ("x",))

    def test_idempotent(self):
        record = make_record("value %s", ("a",))
        self.filter.filter(record)
        self.filter.filter(record)
        self.assertEqual(record.msg, "value a")
        self.assertIsNone(record.args)


class TestRenderMessageDeadlock(TestCase):
    """Test that a logging call from ``__repr__`` cannot deadlock the handler."""

    def _run(self, with_filter, timeout):
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        if with_filter:
            handler.addFilter(RenderMessageFilter())
        logger = logging.getLogger(f"deadlock.{with_filter}")
        logger.propagate = False
        logger.setLevel(logging.INFO)
        logger.addHandler(handler)
        self.addCleanup(logger.removeHandler, handler)
        finished = []

        class Reentrant:
            def __repr__(self):
                thread = threading.Thread(
                    target=lambda: logger.warning("inner"), daemon=True
                )
                thread.start()
                thread.join(timeout=timeout)
                finished.append(not thread.is_alive())
                return "obj"

        logger.warning("value %r", Reentrant())
        return finished, stream.getvalue()

    def test_filter_prevents_deadlock(self):
        finished, output = self._run(with_filter=True, timeout=5)
        self.assertEqual(finished, [True])
        self.assertIn("inner", output)
        self.assertIn("value obj", output)

    def test_without_filter_inner_thread_blocks(self):
        finished, _ = self._run(with_filter=False, timeout=0.5)
        self.assertEqual(finished, [False])

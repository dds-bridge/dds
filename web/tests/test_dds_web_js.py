"""Unit tests for web/dds_web.js via Node's built-in test runner.

Run with: bazelisk test //web:dds_web_js_test
or: python -m unittest web.tests.test_dds_web_js
or: node --test web/tests/dds_web_test.mjs
"""

from __future__ import annotations

import os
import shutil
import subprocess
import unittest
from pathlib import Path

TESTS_ROOT = Path(__file__).resolve().parent


def _runfiles_root() -> Path:
    for key in ("RUNFILES_DIR", "TEST_SRCDIR"):
        if key in os.environ:
            return Path(os.environ[key])
    return TESTS_ROOT.parent.parent


def rlocation(relpath: str) -> Path:
    root = _runfiles_root()
    for candidate in (root / relpath, root / "_main" / relpath):
        if candidate.exists():
            return candidate
    raise FileNotFoundError(relpath)


class DdsWebJsTest(unittest.TestCase):
    def test_dds_web_js(self) -> None:
        node = shutil.which("node")
        if not node:
            raise unittest.SkipTest("node not found")

        try:
            version = subprocess.run(
                [node, "--version"],
                capture_output=True,
                text=True,
                check=False,
                timeout=5,
            ).stdout.strip()
        except subprocess.TimeoutExpired:
            raise unittest.SkipTest("node --version timed out")
        try:
            major = int(version.lstrip("v").split(".", 1)[0])
        except ValueError:
            raise unittest.SkipTest(f"could not parse node version: {version!r}")
        if major < 18:
            raise unittest.SkipTest(f"node >= 18 required for `node --test` (found {version})")

        test_script = rlocation("web/tests/dds_web_test.mjs")
        dds_web_js = rlocation("web/dds_web.js")
        dds_web_deal_import_js = rlocation("web/dds_web_deal_import.js")
        dds_web_pdf_import_js = rlocation("web/dds_web_pdf_import.js")
        dds_web_core_js = rlocation("web/dds_web_core.js")
        dds_web_solve_js = rlocation("web/dds_web_solve.js")
        dds_web_play_js = rlocation("web/dds_web_play.js")
        dds_web_sample_deals_js = rlocation("web/dds_web_sample_deals.js")
        dds_web_share_url_js = rlocation("web/dds_web_share_url.js")
        env = os.environ.copy()
        env["DDS_WEB_JS"] = str(dds_web_js)
        env["DDS_WEB_DEAL_IMPORT_JS"] = str(dds_web_deal_import_js)
        env["DDS_WEB_PDF_IMPORT_JS"] = str(dds_web_pdf_import_js)
        env["DDS_WEB_CORE_JS"] = str(dds_web_core_js)
        env["DDS_WEB_SOLVE_JS"] = str(dds_web_solve_js)
        env["DDS_WEB_PLAY_JS"] = str(dds_web_play_js)
        env["DDS_WEB_SAMPLE_DEALS_JS"] = str(dds_web_sample_deals_js)
        env["DDS_WEB_SHARE_URL_JS"] = str(dds_web_share_url_js)
        try:
            proc = subprocess.run(
                [node, "--test", str(test_script)],
                capture_output=True,
                text=True,
                check=False,
                env=env,
                timeout=55,
            )
        except subprocess.TimeoutExpired as exc:
            self.fail(f"node --test timed out: {exc}")
        self.assertEqual(
            proc.returncode,
            0,
            msg=proc.stdout + proc.stderr,
        )


if __name__ == "__main__":
    unittest.main()

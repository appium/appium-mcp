import unittest
from unittest.mock import patch

from android_device import release_args, verify_release


class AndroidDeviceTest(unittest.TestCase):
    @patch("sys.stderr")
    def test_requires_exact_flags_and_distinct_emulators(self, _):
        pair = ["emulator-1", "emulator-2"]
        self.assertTrue(release_args(pair + ["--offline"]).offline)
        self.assertFalse(release_args(pair).offline)
        self.assertTrue(release_args(pair + ["--reference"], reference=True).reference)
        with self.assertRaises(SystemExit):
            release_args(pair + ["--reference", "--offline"], reference=True)
        for args in (pair + ["--offlin"], pair + ["extra"], [pair[0]] * 2):
            with self.subTest(args=args), self.assertRaises(SystemExit):
                release_args(args)

    @patch("android_device.shell")
    def test_rejects_physical_devices_before_package_lookup(self, shell):
        with self.assertRaises(ValueError):
            verify_release("physical", "demo", "1.2", 3)
        shell.assert_not_called()

    @patch("android_device.shell")
    def test_requires_both_version_fields(self, shell):
        for name, code in (("1x2", 3), ("1.2", 30)):
            shell.side_effect = ["1", f"versionName={name}\nversionCode={code}"]
            with self.subTest(name=name, code=code), self.assertRaises(AssertionError):
                verify_release("emulator-1", "demo", "1.2", 3)

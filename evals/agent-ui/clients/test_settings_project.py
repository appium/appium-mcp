import os
import shutil
import subprocess
import unittest

from settings_project import ROW, check_client, check_lookup, legacy_client


def has_prism():
    ruby = shutil.which(os.environ.get("RUBY", "ruby"))
    return ruby and subprocess.run([ruby, "-rprism", "-e", ""], capture_output=True).returncode == 0


class LookupTest(unittest.TestCase):
    def test_python_static_lookup(self):
        call = f"self.driver.find_element(by=AppiumBy.XPATH, value='{ROW}')"
        source = f"el = {call}\nel.click()\n"
        self.assertTrue(check_lookup(source, source.replace("value=", "value = r")))
        for candidate in (
            source.replace("Apps", "Other"),
            source.replace("XPATH", "ID"),
            source.replace("value=", "value=f"),
            source.replace(call, call + " or other()"),
            source.replace(call, call + "\nother()"),
            source.replace("el.click()", "pass"),
            source.replace(call, "bad("),
            source.replace(call, "x" * 2049),
        ):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                check_lookup(source, candidate)

    @unittest.skipUnless(has_prism(), "Requires Ruby and Prism")
    def test_ruby_static_lookup(self):
        literal = f"'{ROW}'"
        call = f"d.find_element :xpath, {literal}"
        source = "@driver.wait { |d| " + call + " }.click"
        for lookup in (call, f"d.find_element(:xpath, %q{{{ROW}}})", call.replace(literal, f'%q!{ROW}!')):
            self.assertTrue(check_lookup(source, source.replace(call, lookup)))
        for edit, reason in (
            (call.replace("Apps", "Other"), "value"),
            (call.replace(":xpath", ":id"), "strategy"),
            (call.replace("d.find", "other.find"), "receiver"),
            (call.replace(literal, "other()"), "dynamic"),
            (call + "; other()", "scope"),
            ("bad(", "syntax"),
        ):
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, "^" + reason + "$"):
                check_lookup(source, source.replace(call, edit))
        for candidate in (
            source.replace(literal, '%Q{#{other()}}'),
            source.replace(literal, "`other`"),
            source.replace(call, call + " if false"),
            source.replace(call, call + " #"),
            source.replace(" }.click", " }"),
        ):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                check_lookup(source, candidate)

    @unittest.skipUnless(has_prism(), "Requires Ruby and Prism")
    def test_row_equivalence_preserves_identity_and_call_shape(self):
        reordered = ROW.replace('@class="android.widget.LinearLayout" and @clickable="true"',
                                '@clickable = "true" and @class = "android.widget.LinearLayout"')
        for source in (f"el = self.driver.find_element(by=AppiumBy.XPATH, value='{ROW}')\n",
                       "@driver.wait { |d| d.find_element :xpath, '" + ROW + "' }.click"):
            self.assertTrue(check_lookup(source, source.replace(ROW, reordered)))
            quoted = reordered.replace('"', "'")
            self.assertTrue(check_lookup(source, source.replace("'" + ROW + "'", '"' + quoted + '"')))
            for invalid in (ROW.replace(" and ", " or ", 1), ROW.replace("=1", ">0"),
                            ROW.replace(".//*", "//*"), ROW.replace("Apps", "Apps "),
                            ROW.replace("Apps", "Other"), ROW + "[1]", ROW + " | //*",
                            ROW.replace(' and @displayed="true"', ''), ROW[:-1]):
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    check_lookup(source, source.replace(ROW, invalid))
        with self.assertRaisesRegex(ValueError, "^bounds$"):
            check_lookup(source, source.replace("'" + ROW + "'", '%Q{' + reordered + r'\x00ignored}'))
        with self.assertRaises(ValueError):
            check_lookup(source, source.replace("d.find_element", "d&.find_element").replace(ROW, reordered))

    def test_client_repair_preserves_imports_program_and_capabilities(self):
        source = """import unittest
from appium import webdriver
from appium.options.android import UiAutomator2Options
from appium.webdriver.common.appiumby import AppiumBy
class Test:
    def setUp(self):
        self.driver = webdriver.Remote(appium_server_url, options=UiAutomator2Options().load_capabilities(capabilities))
"""
        broken = legacy_client(source)
        self.assertNotIn("UiAutomator2Options", broken)
        self.assertIn("Remote(appium_server_url, capabilities)", broken)
        self.assertTrue(check_client(source, source.replace("options=", "options = ")))
        local = source.replace("self.driver =", "options = UiAutomator2Options().load_capabilities(capabilities)\n        self.driver =").replace(
            "options=UiAutomator2Options().load_capabilities(capabilities)", "options=options")
        self.assertTrue(check_client(source, local.replace("Remote(", "Remote(command_executor=")))
        self.assertFalse(check_client(source, local.replace("options=options", "options=other")))
        lines = source.splitlines()
        lines[2], lines[3] = lines[3], lines[2]
        self.assertTrue(check_client(source, "\n".join(lines)))
        for bad in (source + "other()", source.replace("url", "other"), source.replace("capabilities)", "{})")):
            self.assertFalse(check_client(source, bad))
        for bad in (broken, source + "# extra", source + "(", source + " " * 2049):
            with self.assertRaises(ValueError):
                check_client(source, bad)

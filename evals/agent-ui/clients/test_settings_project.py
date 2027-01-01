import os
import shutil
import subprocess
import unittest

from settings_project import ROW, check_lookup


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
        for candidate in (
            source.replace("Apps", "Other"),
            source.replace(":xpath", ":id"),
            source.replace(literal, '%Q{#{other()}}'),
            source.replace(literal, 'other()'),
            source.replace(call, "bad("),
            source.replace(literal, "`other`"),
            source.replace(call, call + "; other()"),
            source.replace(call, call + " if false"),
            source.replace(call, call + " #"),
            source.replace("d.find", "other.find"),
            source.replace(" }.click", " }"),
        ):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                check_lookup(source, candidate)

import unittest
from unittest.mock import Mock, patch

from selenium.common.exceptions import NoSuchElementException

import sum_clients
from generated import checked, checked_function, reproduce_missing, settings_source

SELECTOR = '//*[@text="Submit"]'
SOURCE = """def test_submit(driver):
    driver.find_element("xpath", '//*[@text="Submit"]').click()
    assert driver.find_element("xpath", '//*[@text="Done"]').text == "Done"
"""


class GeneratedTest(unittest.TestCase):
    @patch("sum_clients.subprocess.run")
    def test_native_clients_reject_untrusted_statements_before_launch(self, launch):
        for language in sum_clients.FILES:
            code = sum_clients.statements(language, sum_clients.BUTTON, sum_clients.ANSWER)
            self.assertEqual(len(code.splitlines()), 2)
            self.assertIn(sum_clients.BUTTON, code)
            self.assertIn(sum_clients.ANSWER, code)
            for other in (code + "\nextra()", code.replace(sum_clients.ANSWER, sum_clients.STALE),
                          code.replace("5", "6")):
                with self.subTest(language=language), self.assertRaisesRegex(ValueError, "syntax"):
                    sum_clients.run_client(language, "emulator-1", other)
        launch.assert_not_called()

    def test_only_verified_program(self):
        self.assertTrue(callable(checked(SOURCE, SELECTOR)))
        for other in (
            SOURCE.replace("Submit", "Other"),
            SOURCE.replace("Done", "Saved"),
            SOURCE.replace("assert ", "assert True or "),
            SOURCE + "print('extra')",
            "@decorate\n" + SOURCE,
            SOURCE.replace("driver):", "driver=run()):"),
        ):
            with self.subTest(other=other), self.assertRaises(ValueError):
                checked(other, SELECTOR)

    def test_requires_missing_lookup_and_unchanged_screen(self):
        driver = Mock()
        driver.find_elements.return_value = []
        test = Mock(side_effect=NoSuchElementException)
        args = driver, test, ("id", "old"), ("id", "current")
        reproduce_missing(*args)
        driver.find_element.assert_called_once_with("id", "current")
        driver.find_element.return_value.is_displayed.return_value = False
        with self.assertRaises(AssertionError):
            reproduce_missing(*args)
        driver.find_elements.return_value = [Mock()]
        with self.assertRaises(AssertionError):
            reproduce_missing(*args)
        self.assertEqual(test.call_count, 2)

    def test_settings_repair_preserves_destination(self):
        for outcome in (("id", "search"), ("accessibility id", "Model Name")):
            source = settings_source(("xpath", '//Cell[@name="About"]'), outcome)
            checked_function(source, source, "test_settings")
            with self.assertRaises(ValueError):
                checked_function(source.replace(outcome[1], "other"), source, "test_settings")

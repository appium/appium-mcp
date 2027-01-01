import unittest

from generated import checked

SELECTOR = '//*[@text="Submit"]'
SOURCE = """def test_submit(driver):
    driver.find_element("xpath", '//*[@text="Submit"]').click()
    assert driver.find_element("xpath", '//*[@text="Done"]').text == "Done"
"""


class GeneratedTest(unittest.TestCase):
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

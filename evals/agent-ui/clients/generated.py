"""Execute only the two-statement Selenium subset used by the authoring task."""
import ast
import sys

from selenium import webdriver
from selenium.common.exceptions import NoSuchElementException


def checked(source, selector):
    expected = f"""
def test_submit(driver):
    driver.find_element('xpath', {selector!r}).click()
    assert driver.find_element('xpath', '//*[@text="Done"]').text == 'Done'
"""
    return checked_function(source, expected, "test_submit")


def checked_function(source, expected, name):
    if not __debug__:
        raise RuntimeError("Python assertions must be enabled")
    tree = ast.parse(source)
    if ast.dump(tree) != ast.dump(ast.parse(expected)):
        raise ValueError("Unexpected code or changed assertion")
    namespace = {"__builtins__": {}}
    exec(compile(tree, "<agent-test>", "exec"), namespace)
    return namespace[name]


if __name__ == "__main__":
    url, selector, source = sys.argv[1:]
    test = checked(source, selector)
    with webdriver.Remote(command_executor=url, options=webdriver.ChromeOptions()) as driver:
        try:
            test(driver)
        except NoSuchElementException:
            sys.exit(42)

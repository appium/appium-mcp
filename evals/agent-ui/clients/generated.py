"""Compare candidate syntax and execute only the trusted Selenium fixture."""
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


def settings_source(target, expected):
    """Keep the standalone Settings assertion fixed across a locator repair."""
    return f"""def test_settings(driver):
    driver.find_element({target[0]!r}, {target[1]!r}).click()
    assert driver.find_element({expected[0]!r}, {expected[1]!r}).is_displayed()
"""


def checked_function(source, expected, name):
    if not __debug__:
        raise RuntimeError("Python assertions must be enabled")
    tree = ast.parse(expected)
    candidate = source if isinstance(source, ast.Module) else ast.parse(source)
    if ast.dump(tree) != ast.dump(candidate):
        raise ValueError("Unexpected code or changed assertion")
    namespace = {"__builtins__": {}}
    exec(compile(tree, "<agent-test>", "exec"), namespace)
    return namespace[name]


def reproduce_missing(driver, test, missing, visible):
    """Require a stale first lookup while the intended screen remains visible."""
    print("Reproduction screen ready")
    driver.implicitly_wait(0)
    assert not driver.find_elements(*missing)
    try:
        test(driver)
    except NoSuchElementException:
        assert driver.find_element(*visible).is_displayed()
        print("Missing locator reproduced")
        return
    raise AssertionError("Expected the first lookup to fail")


if __name__ == "__main__":
    url, selector, source = sys.argv[1:]
    test = checked(source, selector)
    with webdriver.Remote(command_executor=url, options=webdriver.ChromeOptions()) as driver:
        try:
            test(driver)
        except NoSuchElementException:
            sys.exit(42)

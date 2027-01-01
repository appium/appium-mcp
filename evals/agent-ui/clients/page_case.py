import sys

from selenium import webdriver
from selenium.common.exceptions import NoSuchElementException

from submit_page import SubmitPage


def test_submit(driver):
    page = SubmitPage(driver)
    try:
        page.submit()
    except NoSuchElementException:
        sys.exit(42)
    try:
        confirmation = page.confirmation_text()
    except NoSuchElementException:
        sys.exit(43)
    if confirmation != "Done":
        raise AssertionError("Expected Done")


if __name__ == "__main__":
    with webdriver.Remote(command_executor=sys.argv[1], options=webdriver.ChromeOptions()) as session:
        test_submit(session)

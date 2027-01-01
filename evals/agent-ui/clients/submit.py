import sys

from selenium import webdriver
from selenium.webdriver.common.by import By

url, selector = sys.argv[1:]
with webdriver.Remote(command_executor=url, options=webdriver.ChromeOptions()) as driver:
    buttons = driver.find_elements(By.XPATH, selector)
    if not buttons:
        sys.exit(42)
    if len(buttons) != 1:
        raise AssertionError("Ambiguous button")
    buttons[0].click()
    if driver.find_element(By.XPATH, '//*[@text="Done"]').text != "Done":
        raise AssertionError("Expected Done")

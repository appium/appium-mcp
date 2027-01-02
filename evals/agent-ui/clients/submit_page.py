from selenium.webdriver.common.by import By


class SubmitPage:
    submit_button = (By.XPATH, '//*[@text="Submit"]')
    confirmation = (By.XPATH, '//*[@text="Done"]')

    def __init__(self, driver):
        self.driver = driver

    def submit(self):
        self.driver.find_element(*self.submit_button).click()

    def confirmation_text(self):
        return self.driver.find_element(*self.confirmation).text

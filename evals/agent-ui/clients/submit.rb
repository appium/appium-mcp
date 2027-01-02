require 'selenium-webdriver'

url, selector = ARGV
driver = Selenium::WebDriver.for(:remote, url: url, options: Selenium::WebDriver::Chrome::Options.new)
begin
  buttons = driver.find_elements(xpath: selector)
  exit 42 if buttons.empty?
  raise 'Ambiguous button' unless buttons.size == 1

  buttons.first.click
  raise 'Expected Done' unless driver.find_element(xpath: '//*[@text="Done"]').text == 'Done'
ensure
  driver.quit
end

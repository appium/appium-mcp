require 'selenium-webdriver'

caps = Selenium::WebDriver::Remote::Capabilities.new(
  platformName: 'Android', 'appium:automationName' => 'UiAutomator2', 'appium:udid' => ARGV.fetch(0),
  'appium:appPackage' => 'org.fossify.math', 'appium:appActivity' => '.activities.SplashActivity.Green',
  'appium:appWaitActivity' => '.activities.MainActivity', 'appium:noReset' => true, 'appium:forceAppLaunch' => true
)
driver = Selenium::WebDriver.for(:remote, url: 'http://127.0.0.1:4578', capabilities: caps)
begin
  %w[2 plus 3].each { |key| driver.find_element(xpath: "//*[@resource-id='org.fossify.math:id/btn_#{key}']").click }
  # BEGIN TEST
  driver.find_element(xpath: "//*[@resource-id='BUTTON_ID']").click
  raise unless driver.find_element(xpath: "//*[@resource-id='RESULT_ID']").text == '5'
rescue Selenium::WebDriver::Error::NoSuchElementError
  raise unless driver.find_element(xpath: "//*[@resource-id='org.fossify.math:id/result']").text == '5'
  exit 42
ensure
  driver.quit
end

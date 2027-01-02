import java.net.URI;
import org.openqa.selenium.By;
import org.openqa.selenium.MutableCapabilities;
import org.openqa.selenium.NoSuchElementException;
import org.openqa.selenium.remote.RemoteWebDriver;

class Sum {
    public static void main(String[] args) throws Exception {
        var caps = new MutableCapabilities();
        caps.setCapability("platformName", "Android");
        caps.setCapability("appium:automationName", "UiAutomator2");
        caps.setCapability("appium:udid", args[0]);
        caps.setCapability("appium:appPackage", "org.fossify.math");
        caps.setCapability("appium:appActivity", ".activities.SplashActivity.Green");
        caps.setCapability("appium:appWaitActivity", ".activities.MainActivity");
        caps.setCapability("appium:noReset", true);
        caps.setCapability("appium:forceAppLaunch", true);
        var driver = new RemoteWebDriver(URI.create("http://127.0.0.1:4578").toURL(), caps);
        boolean missing = false;
        try {
            for (var key : new String[]{"2", "plus", "3"}) {
                driver.findElement(By.xpath("//*[@resource-id='org.fossify.math:id/btn_" + key + "']")).click();
            }
            // BEGIN TEST
            driver.findElement(By.xpath("//*[@resource-id='BUTTON_ID']")).click();
            if (!driver.findElement(By.xpath("//*[@resource-id='RESULT_ID']")).getText().equals("5")) throw new AssertionError();
        } catch (NoSuchElementException e) {
            if (!driver.findElement(By.xpath("//*[@resource-id='org.fossify.math:id/result']")).getText().equals("5")) throw e;
            missing = true;
        } finally {
            driver.quit();
        }
        if (missing) System.exit(42);
    }
}

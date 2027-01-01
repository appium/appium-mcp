import java.net.URI;
import org.openqa.selenium.By;
import org.openqa.selenium.MutableCapabilities;
import org.openqa.selenium.remote.RemoteWebDriver;

class Submit {
    public static void main(String[] args) throws Exception {
        var options = new MutableCapabilities();
        options.setCapability("browserName", "chrome");
        var driver = new RemoteWebDriver(URI.create(args[0]).toURL(), options);
        boolean missing;
        try {
            var buttons = driver.findElements(By.xpath(args[1]));
            missing = buttons.isEmpty();
            if (!missing) {
                if (buttons.size() != 1) throw new AssertionError("Ambiguous button");
                buttons.get(0).click();
                var result = driver.findElement(By.xpath("//*[@text=\"Done\"]"));
                if (!"Done".equals(result.getText())) throw new AssertionError("Expected Done");
            }
        } finally {
            driver.quit();
        }
        if (missing) System.exit(42);
    }
}

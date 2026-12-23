#import <XCTest/XCTest.h>
@interface UITestingUITests : XCTestCase
@end
@implementation UITestingUITests
- (void)testRunner {
  XCUIApplication *app = [[XCUIApplication alloc] initWithBundleIdentifier:@"io.appium.mcp.workflow"];
  [app launch];
  XCUIElement *button = app.buttons[@"Travel pass"];
  XCTAssertTrue([button waitForExistenceWithTimeout:5], @"missing button");
  for (int i=0;i<3;i++) {
    double start = NSProcessInfo.processInfo.systemUptime;
    [button tap];
    NSLog(@"LatencyProbe %.4f",NSProcessInfo.processInfo.systemUptime-start);
    [NSThread sleepForTimeInterval:0.45];
  }
}
@end

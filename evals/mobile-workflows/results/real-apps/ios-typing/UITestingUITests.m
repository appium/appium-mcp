#import <XCTest/XCTest.h>
@interface NSObject (TypeProbePrivate)
- (id)initForTextInput;
- (void)typeText:(NSString*)text atOffset:(double)t typingSpeed:(NSUInteger)speed shouldRedact:(BOOL)redact;
- (id)initWithName:(NSString*)name;
- (void)addPointerEventPath:(id)path;
- (id)eventSynthesizer;
- (void)synthesizeEvent:(id)record completion:(void (^)(BOOL,NSError*))done;
@end
@interface UITestingUITests : XCTestCase
@end
@implementation UITestingUITests
- (void)testRunner {
  XCUIApplication *app = [[XCUIApplication alloc] initWithBundleIdentifier:@"net.cozic.joplin"];
  NSString *target=@"Travel plans";
  for (NSNumber *hz in @[@45,@15,@60,@0,@15,@45,@60,@0,@60,@45,@15,@0]) {
    [app launch];
    [NSThread sleepForTimeInterval:1.5];
    XCUICoordinate *origin=[app coordinateWithNormalizedOffset:CGVectorMake(0,0)];
    [[origin coordinateWithOffset:CGVectorMake(27,85)] tap];
    [[origin coordinateWithOffset:CGVectorMake(124,662)] tap];
    XCUIElement *field=app.textFields.firstMatch;
    XCTAssertTrue([field waitForExistenceWithTimeout:3], @"field");
    [field tap];
    NSString *before=field.value;
    if (hz.integerValue==0) { [field typeText:target]; }
    else {
      id path=[[NSClassFromString(@"XCPointerEventPath") alloc] initForTextInput];
      [path typeText:target atOffset:0 typingSpeed:hz.unsignedIntegerValue shouldRedact:YES];
      id record=[[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"Probe"];
      [record addPointerEventPath:path];
      XCTestExpectation *exp=[self expectationWithDescription:@"typed"];
      [[[XCUIDevice sharedDevice] eventSynthesizer] synthesizeEvent:record completion:^(BOOL ok,NSError *err){
        XCTAssertTrue(ok, @"synthesis"); XCTAssertNil(err, @"error"); [exp fulfill];
      }];
      [self waitForExpectationsWithTimeout:5 handler:nil];
    }
    [NSThread sleepForTimeInterval:.4];
    NSLog(@"TypeProbe %@ [%@] [%@]",hz,before,field.value);
    [app terminate];
  }
}
@end

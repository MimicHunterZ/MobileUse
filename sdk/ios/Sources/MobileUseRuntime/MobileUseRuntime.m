#import "MobileUseRuntime.h"

NSString *const MobileUseRuntimeVersion = @"0.1.0";

#if DEBUG && TARGET_OS_IOS
@interface MobileUseBootstrap : NSObject
@end

@implementation MobileUseBootstrap
+ (void)load {
    // SwiftUI reads the recording mask before the first view is built.
    setenv("SWIFTUI_VIEW_DEBUG", "63", 0);
}
@end
#endif

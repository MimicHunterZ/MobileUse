#import "MobileUseRuntime.h"

NSString *const MobileUseRuntimeVersion = @"0.1.0";

#if DEBUG && TARGET_OS_IOS
#if TARGET_OS_SIMULATOR
#import <UIKit/UIKit.h>

// The standalone Core product does not link the application entry point.
extern void MobileUseSetForeground(int active) __attribute__((weak_import));
#endif

@interface MobileUseBootstrap : NSObject
@end

@implementation MobileUseBootstrap
+ (void)load {
    // SwiftUI reads the recording mask before the first view is built.
    setenv("SWIFTUI_VIEW_DEBUG", "63", 0);
#if TARGET_OS_SIMULATOR
    if (!MobileUseSetForeground) return;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:NSOperationQueue.mainQueue
                   usingBlock:^(NSNotification *note) { MobileUseSetForeground(1); }];
    [center addObserverForName:UIApplicationDidEnterBackgroundNotification object:nil queue:NSOperationQueue.mainQueue
                   usingBlock:^(NSNotification *note) { MobileUseSetForeground(0); }];
#endif
}
@end
#endif

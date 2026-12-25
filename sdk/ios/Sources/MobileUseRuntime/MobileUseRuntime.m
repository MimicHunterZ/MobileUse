#import "MobileUseRuntime.h"

#if !TARGET_OS_IOS || (DEBUG && TARGET_OS_SIMULATOR)
NSString *const MobileUseRuntimeVersion = @"0.1.2";
#endif

#if DEBUG && TARGET_OS_IOS && TARGET_OS_SIMULATOR
#import <UIKit/UIKit.h>
#import <dlfcn.h>
#import <objc/runtime.h>

static char creationKey;

@implementation UIView (MobileUseCreation)
- (instancetype)initMobileUseWithFrame:(CGRect)frame {
    self = [self initMobileUseWithFrame:frame];
    if (self) {
        objc_setAssociatedObject(self, &creationKey, NSThread.callStackReturnAddresses, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    return self;
}
@end

NSArray<NSString *> *MobileUseCreationStack(id view) {
    NSArray<NSNumber *> *frames = objc_getAssociatedObject(view, &creationKey);
    if (!frames.count) return @[];
    NSString *root = [NSBundle.mainBundle.bundlePath stringByAppendingString:@"/"];
    NSMutableArray<NSString *> *addresses = [NSMutableArray array];
    // Frame zero is our initializer. Resolve return addresses inside the calling instruction.
    for (NSUInteger i = 1; i < frames.count; i++) {
        const void *pc = (const void *)(frames[i].unsignedLongLongValue - 1);
        Dl_info image;
        if (dladdr(pc, &image) && image.dli_fname && [@(image.dli_fname) hasPrefix:root]) {
            [addresses addObject:[NSString stringWithFormat:@"%p", pc]];
        }
    }
    return addresses;
}

// The standalone Core product does not link the application entry point.
extern void MobileUseSetForeground(int active) __attribute__((weak_import));

@interface MobileUseBootstrap : NSObject
@end

@implementation MobileUseBootstrap
+ (void)load {
    // SwiftUI reads the recording mask before the first view is built.
    setenv("SWIFTUI_VIEW_DEBUG", "511", 0);
    if (!MobileUseSetForeground) return;
    const char *record = getenv("MOBILEUSE_RECORD_CREATION");
    if (record && strcmp(record, "1") == 0) {
        method_exchangeImplementations(class_getInstanceMethod(UIView.class, @selector(initWithFrame:)),
                                       class_getInstanceMethod(UIView.class, @selector(initMobileUseWithFrame:)));
    }
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:NSOperationQueue.mainQueue
                   usingBlock:^(NSNotification *note) { MobileUseSetForeground(1); }];
    [center addObserverForName:UIApplicationWillResignActiveNotification object:nil queue:NSOperationQueue.mainQueue
                   usingBlock:^(NSNotification *note) { MobileUseSetForeground(0); }];
}
@end
#endif

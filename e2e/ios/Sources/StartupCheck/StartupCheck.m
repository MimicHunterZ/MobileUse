#import <UIKit/UIKit.h>

extern int recordedRoots(void);

__attribute__((constructor)) static void checkStartup(void) {
    const char *value = getenv("SWIFTUI_VIEW_DEBUG");
    NSString *mask = value ? @(value) : @"unset";
    [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidBecomeActiveNotification
                                                   object:nil
                                                    queue:NSOperationQueue.mainQueue
                                               usingBlock:^(NSNotification *notification) {
        printf("startup mask=%s roots=%d\n", mask.UTF8String, recordedRoots());
        fflush(stdout);
    }];
}

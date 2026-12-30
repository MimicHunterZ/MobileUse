#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

@class FlutterEngine;

NS_ASSUME_NONNULL_BEGIN

FOUNDATION_EXPORT void MobileUseFlutterInstallPlatformViewTracking(void);
FOUNDATION_EXPORT NSNotificationName const MobileUseFlutterMountInvalidatedNotification;
FOUNDATION_EXPORT NSObject *MobileUseFlutterMountToken(UIView *host, FlutterEngine *engine);

FOUNDATION_EXPORT UIView * _Nullable MobileUseFlutterPlatformViewForId(
    FlutterEngine *engine,
    int64_t viewId
);

NS_ASSUME_NONNULL_END

#import "MobileUseFlutterObjC.h"
#import <Flutter/Flutter.h>
#import <objc/message.h>

#if DEBUG && TARGET_OS_IOS && TARGET_OS_SIMULATOR
#include <unordered_map>

@class FlutterTouchInterceptingView;

// FlutterPlatformViewsController's platformViewForId: inserts a record for missing IDs.
// Keep the type identical to Flutter's private platformViews getter for read-only lookup.
struct PlatformViewData {
    NSObject<FlutterPlatformView>* view;
    FlutterTouchInterceptingView* touch_interceptor;
    UIView* root_view;
};

using PlatformViews = std::unordered_map<int64_t, PlatformViewData>;

@protocol MobileUsePlatformViews
- (PlatformViews&)platformViews;
- (UIView *)platformViewForId:(int64_t)viewId;
@end
#endif

UIView * _Nullable MobileUseFlutterPlatformViewForId(FlutterEngine *engine, int64_t viewId) {
#if DEBUG && TARGET_OS_IOS && TARGET_OS_SIMULATOR
    SEL controllerSel = NSSelectorFromString(@"platformViewsController");
    if (![engine respondsToSelector:controllerSel]) return nil;
    NSObject<MobileUsePlatformViews> *controller = ((id (*)(id, SEL))objc_msgSend)(engine, controllerSel);
    if (![controller respondsToSelector:@selector(platformViews)] ||
        ![controller respondsToSelector:@selector(platformViewForId:)]) return nil;
    const PlatformViews& views = [controller platformViews];
    if (views.find(viewId) == views.end()) return nil;
    return [controller platformViewForId:viewId];
#else
    return nil;
#endif
}

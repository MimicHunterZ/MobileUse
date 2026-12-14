#import "MobileUseFlutterObjC.h"
#import <Flutter/Flutter.h>
#import <objc/message.h>

UIView * _Nullable MobileUseFlutterPlatformViewForId(FlutterEngine *engine, int64_t viewId) {
#if DEBUG && TARGET_OS_IOS && TARGET_OS_SIMULATOR
    if (!engine) return nil;
    SEL controllerSel = NSSelectorFromString(@"platformViewsController");
    if (![engine respondsToSelector:controllerSel]) return nil;
    id controller = ((id (*)(id, SEL))objc_msgSend)(engine, controllerSel);
    if (!controller) return nil;

    SEL platformViewSel = NSSelectorFromString(@"platformViewForId:");
    if ([controller respondsToSelector:platformViewSel]) {
        id candidate = ((id (*)(id, SEL, int64_t))objc_msgSend)(controller, platformViewSel, viewId);
        if ([candidate isKindOfClass:[UIView class]]) {
            return (UIView *)candidate;
        }
        if ([candidate respondsToSelector:@selector(view)]) {
            id view = ((id (*)(id, SEL))objc_msgSend)(candidate, @selector(view));
            if ([view isKindOfClass:[UIView class]]) {
                return (UIView *)view;
            }
        }
    }

    SEL interceptSel = NSSelectorFromString(@"flutterTouchInterceptingViewForId:");
    if ([controller respondsToSelector:interceptSel]) {
        id intercept = ((id (*)(id, SEL, int64_t))objc_msgSend)(controller, interceptSel, viewId);
        SEL embeddedSel = NSSelectorFromString(@"embeddedView");
        if ([intercept respondsToSelector:embeddedSel]) {
            id embedded = ((id (*)(id, SEL))objc_msgSend)(intercept, embeddedSel);
            if ([embedded isKindOfClass:[UIView class]]) {
                return (UIView *)embedded;
            }
        }
    }
#endif
    return nil;
}

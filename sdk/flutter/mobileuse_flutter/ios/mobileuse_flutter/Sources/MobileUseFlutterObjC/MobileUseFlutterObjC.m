#import "MobileUseFlutterObjC.h"
#import <Flutter/Flutter.h>
#import <objc/message.h>
#import <objc/runtime.h>

#if DEBUG && TARGET_OS_IOS && TARGET_OS_SIMULATOR

static char mountKey;
NSNotificationName const MobileUseFlutterMountInvalidatedNotification = @"MobileUseFlutterMountInvalidated";

// UIKit does not publish window changes through KVO. Replace only the Flutter class's implementation.
static void trackAttachment(Class cls, SEL selector) {
    if (objc_getAssociatedObject(cls, &mountKey) != nil) return;
    Method method = class_getInstanceMethod(cls, selector);
    typedef void (*Setter)(id, SEL, id);
    Setter original = (Setter)method_getImplementation(method);
    IMP replacement = imp_implementationWithBlock(^(id object, id next) {
        NSObject *token = objc_getAssociatedObject(object, &mountKey);
        objc_setAssociatedObject(object, &mountKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        if (token) {
            [NSNotificationCenter.defaultCenter postNotificationName:MobileUseFlutterMountInvalidatedNotification object:token];
        }
        original(object, selector, next);
    });
    class_replaceMethod(cls, selector, replacement, method_getTypeEncoding(method));
    objc_setAssociatedObject(cls, &mountKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static const void *kMobileUsePlatformViewsKey = &kMobileUsePlatformViewsKey;

static NSMapTable<NSNumber *, NSObject<FlutterPlatformView> *> * _Nullable MobileUsePlatformViewsTable(
    id controller,
    BOOL create
) {
    NSMapTable<NSNumber *, NSObject<FlutterPlatformView> *> *table =
        objc_getAssociatedObject(controller, kMobileUsePlatformViewsKey);
    if (table == nil && create) {
        table = [NSMapTable strongToWeakObjectsMapTable];
        objc_setAssociatedObject(controller, kMobileUsePlatformViewsKey, table, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    return table;
}

static void MobileUseRecordPlatformView(
    id controller,
    int64_t viewId,
    NSObject<FlutterPlatformView> *platformView
) {
    @synchronized(controller) {
        NSMapTable<NSNumber *, NSObject<FlutterPlatformView> *> *table = MobileUsePlatformViewsTable(controller, YES);
        [table setObject:platformView forKey:@(viewId)];
    }
}

static void MobileUseRemovePlatformView(id controller, int64_t viewId) {
    @synchronized(controller) {
        NSMapTable<NSNumber *, NSObject<FlutterPlatformView> *> *table = MobileUsePlatformViewsTable(controller, NO);
        [table removeObjectForKey:@(viewId)];
    }
}

static void MobileUseClearPlatformViews(id controller) {
    @synchronized(controller) {
        NSMapTable<NSNumber *, NSObject<FlutterPlatformView> *> *table = MobileUsePlatformViewsTable(controller, NO);
        [table removeAllObjects];
    }
}

static NSObject<FlutterPlatformView> * _Nullable MobileUseLookupPlatformView(id controller, int64_t viewId) {
    @synchronized(controller) {
        NSMapTable<NSNumber *, NSObject<FlutterPlatformView> *> *table = MobileUsePlatformViewsTable(controller, NO);
        return [table objectForKey:@(viewId)];
    }
}

@interface _MobileUsePlatformViewFactoryProxy : NSObject <FlutterPlatformViewFactory>
@property (nonatomic, strong, readonly) NSObject<FlutterPlatformViewFactory> *wrapped;
@property (nonatomic, weak, readonly, nullable) id controller;
- (instancetype)initWithFactory:(NSObject<FlutterPlatformViewFactory> *)factory controller:(id)controller;
@end

@implementation _MobileUsePlatformViewFactoryProxy

- (instancetype)initWithFactory:(NSObject<FlutterPlatformViewFactory> *)factory controller:(id)controller {
    self = [super init];
    if (self != nil) {
        _wrapped = factory;
        _controller = controller;
    }
    return self;
}

- (NSObject<FlutterPlatformView> *)createWithFrame:(CGRect)frame
                                    viewIdentifier:(int64_t)viewId
                                         arguments:(id _Nullable)args {
    NSObject<FlutterPlatformView> *platformView =
        [self.wrapped createWithFrame:frame viewIdentifier:viewId arguments:args];
    id controller = self.controller;
    if (platformView != nil && controller != nil) {
        MobileUseRecordPlatformView(controller, viewId, platformView);
    }
    return platformView;
}

- (NSObject<FlutterMessageCodec> *)createArgsCodec {
    return [self.wrapped createArgsCodec];
}

- (BOOL)respondsToSelector:(SEL)aSelector {
    if (aSelector == @selector(createArgsCodec)) {
        return [self.wrapped respondsToSelector:aSelector];
    }
    return [super respondsToSelector:aSelector];
}

@end

@interface _MobileUsePlatformViewTracker : NSObject
@end

@implementation _MobileUsePlatformViewTracker

// Hook factory registration and disposal so read-only lookup avoids Flutter's mutating
// platformViewForId: and cross-libc++ access to private std::unordered_map storage.
+ (void)load {
    MobileUseFlutterInstallPlatformViewTracking();
}

@end

void MobileUseFlutterInstallPlatformViewTracking(void) {
    static BOOL installed = NO;
    @synchronized([_MobileUsePlatformViewTracker class]) {
        if (installed) return;
        Class controllerClass = NSClassFromString(@"FlutterPlatformViewsController");
        if (controllerClass == Nil) return;

        SEL registerSel = NSSelectorFromString(@"registerViewFactory:withId:gestureRecognizersBlockingPolicy:");
        Method registerMethod = class_getInstanceMethod(controllerClass, registerSel);
        if (registerMethod != NULL) {
            typedef void (*RegisterIMP)(
                id,
                SEL,
                NSObject<FlutterPlatformViewFactory> *,
                NSString *,
                FlutterPlatformViewGestureRecognizersBlockingPolicy
            );
            RegisterIMP original = (RegisterIMP)method_getImplementation(registerMethod);
            IMP replacement = imp_implementationWithBlock(^(
                id selfObj,
                NSObject<FlutterPlatformViewFactory> *factory,
                NSString *factoryId,
                FlutterPlatformViewGestureRecognizersBlockingPolicy policy
            ) {
                NSObject<FlutterPlatformViewFactory> *wrapped = factory;
                if (factory != nil && ![factory isKindOfClass:[_MobileUsePlatformViewFactoryProxy class]]) {
                    wrapped = [[_MobileUsePlatformViewFactoryProxy alloc] initWithFactory:factory controller:selfObj];
                }
                original(selfObj, registerSel, wrapped, factoryId, policy);
            });
            method_setImplementation(registerMethod, replacement);
        }

        SEL disposeSel = NSSelectorFromString(@"onDispose:result:");
        Method disposeMethod = class_getInstanceMethod(controllerClass, disposeSel);
        if (disposeMethod != NULL) {
            typedef void (*DisposeIMP)(id, SEL, FlutterMethodCall *, FlutterResult);
            DisposeIMP original = (DisposeIMP)method_getImplementation(disposeMethod);
            IMP replacement = imp_implementationWithBlock(^(id selfObj, FlutterMethodCall *call, FlutterResult result) {
                original(selfObj, disposeSel, call, result);
                id args = call.arguments;
                NSNumber *viewId = nil;
                if ([args isKindOfClass:[NSNumber class]]) {
                    viewId = (NSNumber *)args;
                } else if ([args isKindOfClass:[NSDictionary class]]) {
                    id raw = ((NSDictionary *)args)[@"id"];
                    if ([raw isKindOfClass:[NSNumber class]]) {
                        viewId = (NSNumber *)raw;
                    }
                }
                if (viewId != nil) {
                    MobileUseRemovePlatformView(selfObj, viewId.longLongValue);
                }
            });
            method_setImplementation(disposeMethod, replacement);
        }

        SEL resetSel = NSSelectorFromString(@"reset");
        Method resetMethod = class_getInstanceMethod(controllerClass, resetSel);
        if (resetMethod != NULL) {
            typedef void (*ResetIMP)(id, SEL);
            ResetIMP original = (ResetIMP)method_getImplementation(resetMethod);
            IMP replacement = imp_implementationWithBlock(^(id selfObj) {
                original(selfObj, resetSel);
                MobileUseClearPlatformViews(selfObj);
            });
            method_setImplementation(resetMethod, replacement);
        }

        installed = YES;
    }
}

NSObject *MobileUseFlutterMountToken(UIView *host, FlutterEngine *engine) {
    NSCAssert([NSThread isMainThread], @"Flutter capture must run on the main thread");
    if (host.class != UIView.class) trackAttachment(host.class, @selector(willMoveToWindow:));
    trackAttachment(FlutterEngine.class, @selector(setViewController:));
    NSObject *token = objc_getAssociatedObject(host, &mountKey);
    if (token != nil && token == objc_getAssociatedObject(engine, &mountKey)) return token;
    token = [NSObject new];
    objc_setAssociatedObject(host, &mountKey, token, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    objc_setAssociatedObject(engine, &mountKey, token, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    return token;
}

UIView * _Nullable MobileUseFlutterPlatformViewForId(FlutterEngine *engine, int64_t viewId) {
    MobileUseFlutterInstallPlatformViewTracking();
    SEL controllerSel = NSSelectorFromString(@"platformViewsController");
    if (![engine respondsToSelector:controllerSel]) return nil;
    id controller = ((id (*)(id, SEL))objc_msgSend)(engine, controllerSel);
    if (controller == nil) return nil;
    NSObject<FlutterPlatformView> *platformView = MobileUseLookupPlatformView(controller, viewId);
    if (platformView == nil) return nil;
    UIView *view = [platformView view];
    return [view isKindOfClass:[UIView class]] ? view : nil;
}
#endif

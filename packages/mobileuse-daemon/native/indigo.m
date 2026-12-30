#import <Foundation/Foundation.h>
#import <AppKit/NSEvent.h>
#import <IOKit/hid/IOHIDUsageTables.h>
#import <dlfcn.h>
#import <unistd.h>
#import <signal.h>
#import <poll.h>
#import "indigo-gesture.h"

@protocol Screen
- (unsigned)uiOrientation;
- (CGSize)pixelSize;
@end

@protocol Display
- (id<Display>)state;
- (unsigned short)displayClass;
- (id<Screen>)screenProperties;
@end

@protocol Port
- (NSString *)portIdentifier;
- (id<Display>)descriptor;
@end

@interface NSObject (Simulator)
+ (id)sharedServiceContextForDeveloperDir:(NSString *)path error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSDictionary *)devicesByUDID;
- (NSString *)stateString;
- (NSDate *)lastBootedAt;
- (id)io;
- (NSArray *)ioPorts;
- (instancetype)initWithDevice:(id)device error:(NSError **)error;
- (void)sendWithMessage:(void *)message freeWhenDone:(BOOL)release
        completionQueue:(dispatch_queue_t)queue completion:(void (^)(NSError *))reply;
@end

typedef void *(*ButtonBuilder)(int, int, int);
typedef void *(*KeyboardBuilder)(int, int);

static BOOL unavailable(NSString *reason) {
    NSString *line = [[reason componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]
                      componentsJoinedByString:@" "];
    printf("unavailable %s\n", line.UTF8String);
    return NO;
}

static NSTask *startOrientationProbe(NSUUID *udid) {
    NSString *directory = NSProcessInfo.processInfo.arguments.firstObject.stringByDeletingLastPathComponent;
    NSString *probe = [directory stringByAppendingPathComponent:@"mobileuse-orientation"];
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/xcrun"];
    task.arguments = @[@"simctl", @"spawn", udid.UUIDString, probe];
    task.standardInput = [NSPipe pipe];
    task.standardOutput = [NSPipe pipe];
    return [task launchAndReturnError:NULL] ? task : nil;
}

static unsigned activeOrientation(NSTask *probe) {
    if (!probe) return 0;
    NSPipe *requests = probe.standardInput;
    NSPipe *replies = probe.standardOutput;
    if (write(requests.fileHandleForWriting.fileDescriptor, "?", 1) != 1) return 0;
    // Closing stdin on cancellation must also interrupt the last pre-DOWN screen check.
    struct pollfd inputs[] = {
        { .fd = replies.fileHandleForReading.fileDescriptor, .events = POLLIN },
        { .fd = STDIN_FILENO, .events = POLLIN }
    };
    if (poll(inputs, 2, -1) < 1 || inputs[1].revents) return 0;
    char value;
    if (read(inputs[0].fd, &value, 1) != 1) return 0;
    return value - '0';
}

static BOOL readViewport(id device, NSUUID *udid, NSTask *__strong *probe, Viewport *screen) {
    if (![[device stateString] isEqual:@"Booted"]) return NO;
    for (id<Port> port in [[device io] ioPorts]) {
        if (![port.portIdentifier isEqual:@"com.apple.framebuffer.display"]) continue;
        id<Display> display = port.descriptor;
        if (display.state.displayClass != 0) continue;
        id<Screen> properties = display.screenProperties;
        CGSize size = properties.pixelSize;
        if (!(size.width > 0 && size.height > 0)) return NO;
        unsigned orientation = properties.uiOrientation;
        // CoreSimulator 1051.17.8 may still report unknown after the application becomes active.
        if (orientation == 0) {
            if (![*probe isRunning]) *probe = startOrientationProbe(udid);
            orientation = activeOrientation(*probe);
        }
        switch (orientation) {
            case 1: *screen = (Viewport){size.width, size.height, 0}; break;
            case 2: *screen = (Viewport){size.width, size.height, 180}; break;
            case 3: *screen = (Viewport){size.height, size.width, 270}; break;
            case 4: *screen = (Viewport){size.height, size.width, 90}; break;
            default:
                return NO;
        }
        return YES;
    }
    return NO;
}

CGPoint normalizedPoint(Viewport screen, double x, double y) {
    x /= screen.width;
    y /= screen.height;
    switch (screen.rotation) {
        case 90: return CGPointMake(1 - y, x);
        case 180: return CGPointMake(1 - x, 1 - y);
        case 270: return CGPointMake(y, 1 - x);
        default: return CGPointMake(x, y);
    }
}

HIDResult sendEvent(id client, void *message, dispatch_time_t deadline) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block BOOL success = NO;
    [client sendWithMessage:message freeWhenDone:YES completionQueue:dispatch_get_global_queue(0, 0)
                completion:^(NSError *error) {
        success = error == nil;
        dispatch_semaphore_signal(done);
    }];
    if (dispatch_semaphore_wait(done, deadline) != 0) return HIDInterrupted;
    return success ? HIDAcknowledged : HIDFailed;
}

void reportRelease(HIDResult result) {
    puts(result == HIDInterrupted ? "released" : "failed_released");
}

volatile sig_atomic_t stopping;
static void stopAfterRelease(int signum) {
    stopping = signum;
}

typedef enum { PressFailed, PressComplete, PressInterrupted } PressResult;

static PressResult finishPress(id client, void *up, dispatch_time_t deadline, HIDResult lastResult) {
    dispatch_time_t cleanup = dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC);
    if (!up || sendEvent(client, up, MAX(deadline, cleanup)) != HIDAcknowledged) return PressFailed;
    signal(SIGTERM, SIG_DFL);
    if (lastResult != HIDAcknowledged) {
        reportRelease(lastResult);
        return PressFailed;
    }
    return stopping ? PressInterrupted : PressComplete;
}

static PressResult pressKey(id client, ButtonBuilder button, KeyboardBuilder keyboard,
                            const char *key, dispatch_time_t deadline) {
    int usage = 0;
    if (strcmp(key, "ENTER") == 0) usage = kHIDUsage_KeyboardReturnOrEnter;
    else if (strcmp(key, "DELETE") == 0) usage = kHIDUsage_KeyboardDeleteOrBackspace;
    else if (strcmp(key, "HOME") != 0) {
        unavailable(@"Unknown key");
        return PressFailed;
    }
    if (usage ? !keyboard : !button) {
        unavailable(@"Missing key builder");
        return PressFailed;
    }
    void *down = usage ? keyboard(usage, 1) : button(0, 1, 0x33);
    if (!down) {
        unavailable(@"Cannot construct key down");
        return PressFailed;
    }
    signal(SIGTERM, stopAfterRelease);
    HIDResult pressed = sendEvent(client, down, deadline);
    void *up = usage ? keyboard(usage, 2) : button(0, 2, 0x33);
    return finishPress(client, up, deadline, pressed);
}

static BOOL serve(NSString *developer, NSUUID *udid) {
    if (!udid) return unavailable(@"Invalid simulator UDID");
    if (!dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW))
        return unavailable(@(dlerror()));
    // CoreSimulator is shared across Xcode installations. From 1155.4 Indigo may ACK dropped touches.
    Class deviceClass = NSClassFromString(@"SimDevice");
    if (!deviceClass) return unavailable(@"SimDevice not found");
    NSString *version = [NSBundle bundleForClass:deviceClass].infoDictionary[@"CFBundleVersion"];
    if (![version isKindOfClass:NSString.class] ||
        [version rangeOfString:@"^[0-9]+(\\.[0-9]+)*$" options:NSRegularExpressionSearch].location == NSNotFound)
        return unavailable(@"Unknown CoreSimulator version");
    BOOL universal = [version compare:@"1155.4" options:NSNumericSearch] != NSOrderedAscending;
    NSString *path = [developer stringByAppendingPathComponent:@"Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit"];
    void *kit = universal ? NULL : dlopen(path.fileSystemRepresentation, RTLD_NOW);
    if (!universal && !kit) return unavailable(@(dlerror()));
    TouchBuilder touch = kit ? dlsym(kit, "IndigoHIDMessageForMouseNSEvent") : NULL;
    ButtonBuilder button = kit ? dlsym(kit, "IndigoHIDMessageForButton") : NULL;
    KeyboardBuilder keyboard = kit ? dlsym(kit, "IndigoHIDMessageForKeyboardArbitrary") : NULL;
    NSError *error = nil;
    id context = [NSClassFromString(@"SimServiceContext") sharedServiceContextForDeveloperDir:developer error:&error];
    if (!context) return unavailable(error.localizedDescription ?: @"Missing simulator service");
    id set = [context defaultDeviceSetWithError:&error];
    if (!set) return unavailable(error.localizedDescription ?: @"Missing simulator device set");
    id device = [set devicesByUDID][udid];
    if (!device) return unavailable(@"Simulator not found in default device set");
    id client = nil;
    NSDate *boot = nil;
    __block NSTask *probe = nil;
    SimulatorGesture *plan = nil;
    DTUHID *hid = nil;

    char *line = NULL;
    size_t capacity = 0;
    while (getline(&line, &capacity, stdin) > 0) @autoreleasepool {
        BOOL keys = strcmp(line, "keys\n") == 0;
        BOOL screen = strcmp(line, "screen\n") == 0;
        NSDate *current = [device lastBootedAt];
        if (!current || ![[device stateString] isEqual:@"Booted"]) {
            puts("disconnected");
            return NO;
        }
        if (![boot isEqual:current]) {
            if ((!screen && !keys) || plan) {
                puts("disconnected");
                return NO;
            }
            boot = current;
            probe = nil;
            if (universal) {
                if (keys) return unavailable(@"Simulator keys require Indigo");
                hid = [DTUHID connect:device udid:udid error:&error];
                if (!hid) return unavailable(error.localizedDescription ?: @"UniversalHID touchscreen unavailable");
            } else {
                Class legacy = NSClassFromString(@"SimulatorKit.SimDeviceLegacyHIDClient");
                if (!legacy) return unavailable(@"SimDeviceLegacyHIDClient not found");
                client = [[legacy alloc] initWithDevice:device error:&error];
                if (!client) return unavailable(error.localizedDescription ?: @"HID client initialization failed");
                if (![client respondsToSelector:@selector(sendWithMessage:freeWhenDone:completionQueue:completion:)])
                    return unavailable(@"Missing HID send method");
            }
        }
        if (keys) {
            printf("keys%s%s\n", button ? " HOME" : "", keyboard ? " ENTER DELETE" : "");
            continue;
        }
        if (screen) {
            if (!hid && !touch) return unavailable(@"IndigoHIDMessageForMouseNSEvent not found");
            Viewport viewport;
            if (!readViewport(device, udid, &probe, &viewport)) return unavailable(@"Unable to read simulator display");
            printf("%.0f %.0f %u\n", viewport.width, viewport.height, viewport.rotation);
            continue;
        }
        if (strncmp(line, "plan ", 5) == 0) {
            if (hid && ![hid ready]) {
                puts("disconnected");
                return NO;
            }
            plan = [SimulatorGesture prepare:line + 5 touch:touch hid:hid];
            if (!plan) return unavailable(hid ? @"Unsupported UniversalHID touch plan" : @"Unsupported Indigo touch plan");
            puts(hid ? "ready dtuhid" : "ready indigo");
            continue;
        }
        if (strncmp(line, "release tracks ", 15) == 0) {
            if (!client || !touch ||
                ![SimulatorGesture releaseContacts:line + 15 client:client touch:touch boot:boot]) return NO;
            puts("released");
            continue;
        }
        Viewport expected;
        double deadlineMs;
        char name[sizeof("DELETE")];
        BOOL key = sscanf(line, "key %6s %lf", name, &deadlineMs) == 2;
        if (key) {
            if (!client) return unavailable(@"Simulator keys require Indigo");
        } else if (!plan || sscanf(line, "gesture %lf %lf %u %lf", &expected.width,
                                   &expected.height, &expected.rotation, &deadlineMs) != 4) return NO;
        double remaining = deadlineMs / 1000 - NSDate.date.timeIntervalSince1970;
        struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
        if (remaining <= 0 || poll(&input, 1, 0) != 0) {
            puts("expired");
            return NO;
        }
        dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(remaining * NSEC_PER_SEC));
        if (key) {
            PressResult result = pressKey(client, button, keyboard, name, deadline);
            if (result == PressFailed) return NO;
            puts(result == PressComplete ? "sent" : "released");
            if (stopping) return NO;
            continue;
        }
        signal(SIGTERM, stopAfterRelease);
        BOOL sent = [plan play:client screen:expected boot:boot deadline:deadline remainingMs:remaining * 1000
                      validate:^const char *{
            Viewport actual;
            if (![boot isEqual:[device lastBootedAt]] || ![[device stateString] isEqual:@"Booted"])
                return "disconnected";
            if (!readViewport(device, udid, &probe, &actual) || expected.width != actual.width ||
                expected.height != actual.height || expected.rotation != actual.rotation) return "changed";
            return NULL;
        }];
        signal(SIGTERM, SIG_DFL);
        plan = nil;
        if (!sent || stopping) return NO;
    }
    free(line);
    return YES;
}

int main(int argc, char **argv) {
    if (argc != 3) return 1;
    signal(SIGPIPE, SIG_IGN);
    setbuf(stdout, NULL);
    @autoreleasepool {
        @try {
            return serve(@(argv[1]), [[NSUUID alloc] initWithUUIDString:@(argv[2])]) ? 0 : 1;
        } @catch (NSException *exception) {
            // Exceptions can occur after DOWN. Reserve "unavailable" for preflight failures.
            fprintf(stderr, "%s\n", (exception.reason ?: exception.name).UTF8String);
            return 1;
        }
    }
}

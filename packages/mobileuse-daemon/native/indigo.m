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
    if (![[device stateString] isEqual:@"Booted"]) return unavailable(@"Simulator is not booted");
    for (id<Port> port in [[device io] ioPorts]) {
        if (![port.portIdentifier isEqual:@"com.apple.framebuffer.display"]) continue;
        id<Display> display = port.descriptor;
        if (display.state.displayClass != 0) continue;
        id<Screen> properties = display.screenProperties;
        CGSize size = properties.pixelSize;
        if (!(size.width > 0 && size.height > 0)) return unavailable(@"Empty display size");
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
                return unavailable([NSString stringWithFormat:@"Unknown display orientation %u (%.0fx%.0f)",
                                    orientation, size.width, size.height]);
        }
        return YES;
    }
    return unavailable(@"Missing main display port");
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

BOOL sendEvent(id client, void *message, dispatch_time_t deadline) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block BOOL success = NO;
    [client sendWithMessage:message freeWhenDone:YES completionQueue:dispatch_get_global_queue(0, 0)
                completion:^(NSError *error) {
        success = error == nil;
        dispatch_semaphore_signal(done);
    }];
    return dispatch_semaphore_wait(done, deadline) == 0 && success;
}

volatile sig_atomic_t stopping;
static void stopAfterRelease(int signum) {
    stopping = signum;
}

typedef enum { PressFailed, PressComplete, PressInterrupted } PressResult;

static PressResult finishPress(id client, void *up, dispatch_time_t deadline, BOOL pressed, BOOL complete) {
    dispatch_time_t cleanup = dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC);
    if (!up || !sendEvent(client, up, MAX(deadline, cleanup))) return PressFailed;
    signal(SIGTERM, SIG_DFL);
    if (!pressed) {
        puts("failed_released");
        return PressFailed;
    }
    return complete && !stopping ? PressComplete : PressInterrupted;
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
    BOOL pressed = sendEvent(client, down, deadline);
    void *up = usage ? keyboard(usage, 2) : button(0, 2, 0x33);
    return finishPress(client, up, deadline, pressed, YES);
}

static BOOL waitForInterval(struct pollfd *input, int intervalMs, double deadlineMs) {
    double remaining = deadlineMs - NSDate.date.timeIntervalSince1970 * 1000;
    if (remaining <= 0 || poll(input, 1, (int)ceil(MIN(intervalMs, remaining))) != 0 ||
        NSDate.date.timeIntervalSince1970 * 1000 >= deadlineMs) return NO;
    return YES;
}

typedef struct {
    int holdMs, durationMs, pauseMs;
    BOOL drag;
} GestureTiming;

static PressResult pressGesture(id client, TouchBuilder touch, NSDate *boot, Viewport screen,
                                CGPoint from, CGPoint to, GestureTiming timing, double deadlineMs,
                                dispatch_time_t deadline, struct pollfd *input) {
    CGPoint point = normalizedPoint(screen, from.x, from.y);
    void *down = touch(&point, NULL, 0x32, NSEventTypeLeftMouseDown, CGSizeMake(1, 1), 0);
    if (!down) return PressFailed;
    // A timed-out caller may terminate the helper between down and up.
    signal(SIGTERM, stopAfterRelease);
    const char *trace = getenv("CI138_TRACE");
    BOOL measure = trace && !timing.drag && from.y == to.y;
    NSMutableString *marks = measure ? [NSMutableString stringWithFormat:@"{\"source\":\"hid\",\"duration\":%d,\"start\":%.3f,\"from\":%.3f,\"to\":%.3f,\"events\":[",
        timing.durationMs, NSDate.date.timeIntervalSince1970 * 1000, from.x, to.x] : nil;
    double downAt = NSProcessInfo.processInfo.systemUptime;
    BOOL pressed = sendEvent(client, down, deadline);
    if (measure) [marks appendFormat:@"[\"down\",0,%.3f,%.3f]", (NSProcessInfo.processInfo.systemUptime - downAt) * 1000, from.x];
    BOOL complete = NO;
    BOOL moving = from.x != to.x || from.y != to.y;
    if (moving && pressed) printf("contact %.17g %.17g %.17g\n", boot.timeIntervalSince1970, point.x, point.y);
    BOOL ready = pressed && !stopping && (!timing.holdMs || waitForInterval(input, timing.holdMs, deadlineMs));
    double start = NSProcessInfo.processInfo.systemUptime;
    while (ready && pressed && !stopping) {
        double budgetMs = deadlineMs - NSDate.date.timeIntervalSince1970 * 1000;
        double elapsed = (NSProcessInfo.processInfo.systemUptime - start) * 1000;
        if (budgetMs <= 0) break;
        double waitMs = timing.durationMs - elapsed;
        // SimulatorKit coalesces closely spaced MOVE events. Keep the final MOVE on a full frame.
        if (moving) {
            double frameMs = 1000.0 / 60;
            waitMs = timing.drag ? frameMs : MIN(waitMs, frameMs);
        }
        if (poll(input, 1, (int)MAX(0, ceil(MIN(waitMs, budgetMs)))) != 0 || stopping ||
            NSDate.date.timeIntervalSince1970 * 1000 >= deadlineMs) break;
        double fraction = MIN(1, (NSProcessInfo.processInfo.systemUptime - start) * 1000 / timing.durationMs);
        CGPoint next = fraction >= 1 ? normalizedPoint(screen, to.x, to.y)
            : normalizedPoint(screen, from.x + (to.x - from.x) * fraction,
                              from.y + (to.y - from.y) * fraction);
        if (moving && (fraction < 1 || timing.drag)) {
            double beforeMove = NSProcessInfo.processInfo.systemUptime;
            void *move = touch(&next, NULL, 0x32, NSEventTypeLeftMouseDragged, CGSizeMake(1, 1), 0);
            pressed = move && sendEvent(client, move, deadline);
            if (measure) [marks appendFormat:@",[\"move\",%.3f,%.3f,%.3f]", (beforeMove - downAt) * 1000, (NSProcessInfo.processInfo.systemUptime - downAt) * 1000, next.x * screen.width];
            if (!pressed) break;
            printf("contact %.17g %.17g %.17g\n", boot.timeIntervalSince1970, next.x, next.y);
        }
        point = next;
        if (fraction >= 1) {
            complete = !stopping && (!timing.pauseMs || waitForInterval(input, timing.pauseMs, deadlineMs));
            break;
        }
    }
    void *up = touch(&point, NULL, 0x32, NSEventTypeLeftMouseUp, CGSizeMake(1, 1), 0);
    double beforeUp = NSProcessInfo.processInfo.systemUptime;
    PressResult result = finishPress(client, up, deadline, pressed, complete);
    if (measure) {
        [marks appendFormat:@",[\"up\",%.3f,%.3f,%.3f]]}", (beforeUp - downAt) * 1000, (NSProcessInfo.processInfo.systemUptime - downAt) * 1000, point.x * screen.width];
        FILE *out = fopen(trace, "a");
        if (out) {
            fprintf(out, "%s\n", marks.UTF8String);
            fclose(out);
        }
    }
    return result;
}

static void reportPress(PressResult result, int index, int count) {
    if (result == PressFailed) return;
    if (count > 1) printf("tap %d\n", index);
    if (result == PressInterrupted) puts("released");
    else if (index == count) puts("sent");
}

static BOOL serve(NSString *developer, NSUUID *udid) {
    if (!udid) return unavailable(@"Invalid simulator UDID");
    if (!dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW))
        return unavailable(@(dlerror()));
    // CoreSimulator is shared across Xcode installations. From 1155.4 Indigo may ACK dropped touches.
    Class deviceClass = NSClassFromString(@"SimDevice");
    if (!deviceClass) return unavailable(@"SimDevice not found");
    NSString *version = [NSBundle bundleForClass:deviceClass].infoDictionary[@"CFBundleVersion"];
    if (!version.length || [version compare:@"1155.4" options:NSNumericSearch] != NSOrderedAscending)
        return unavailable([NSString stringWithFormat:@"Indigo unsupported on CoreSimulator %@", version]);
    NSString *path = [developer stringByAppendingPathComponent:@"Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit"];
    void *kit = dlopen(path.fileSystemRepresentation, RTLD_NOW);
    if (!kit) return unavailable(@(dlerror()));
    TouchBuilder touch = dlsym(kit, "IndigoHIDMessageForMouseNSEvent");
    ButtonBuilder button = dlsym(kit, "IndigoHIDMessageForButton");
    KeyboardBuilder keyboard = dlsym(kit, "IndigoHIDMessageForKeyboardArbitrary");
    NSError *error = nil;
    id context = [NSClassFromString(@"SimServiceContext") sharedServiceContextForDeveloperDir:developer error:&error];
    if (!context) return unavailable(error.localizedDescription ?: @"Missing simulator service");
    id set = [context defaultDeviceSetWithError:&error];
    if (!set) return unavailable(error.localizedDescription ?: @"Missing simulator device set");
    id device = [set devicesByUDID][udid];
    if (!device) return unavailable(@"Simulator not found in default device set");
    id client = nil;
    NSDate *boot = nil;
    NSTask *probe = nil;
    IndigoGesture *plan = nil;

    char *line = NULL;
    size_t capacity = 0;
    while (getline(&line, &capacity, stdin) > 0) @autoreleasepool {
        if (strncmp(line, "tracks ", 7) == 0) {
            if (!client || !touch) return unavailable(@"Missing gesture transport");
            plan = [IndigoGesture prepare:line + 7 touch:touch];
            if (!plan) return unavailable(@"Incompatible Indigo touch template");
            puts("ready");
            continue;
        }
        BOOL keys = strcmp(line, "keys\n") == 0;
        BOOL key = strncmp(line, "key ", 4) == 0;
        Viewport screen = {0};
        if (keys || key) {
            if (![[device stateString] isEqual:@"Booted"]) return unavailable(@"Simulator is not booted");
        } else {
            if (!touch) return unavailable(@"IndigoHIDMessageForMouseNSEvent not found");
            if (!readViewport(device, udid, &probe, &screen)) return NO;
        }
        if (keys || strcmp(line, "screen\n") == 0) {
            if (![boot isEqual:[device lastBootedAt]]) {
                if (plan) return unavailable(@"Simulator restarted during gesture preparation");
                boot = [device lastBootedAt];
                if (!boot) return unavailable(@"Missing simulator boot time");
                Class hid = NSClassFromString(@"SimulatorKit.SimDeviceLegacyHIDClient");
                if (!hid) return unavailable(@"SimDeviceLegacyHIDClient not found");
                client = [[hid alloc] initWithDevice:device error:&error];
                if (!client) return unavailable(error.localizedDescription ?: @"HID client initialization failed");
                if (![client respondsToSelector:@selector(sendWithMessage:freeWhenDone:completionQueue:completion:)])
                    return unavailable(@"Missing HID send method");
            }
            if (keys) printf("keys%s%s\n", button ? " HOME" : "", keyboard ? " ENTER DELETE" : "");
            else printf("%.0f %.0f %u\n", screen.width, screen.height, screen.rotation);
            continue;
        }
        double lastBoot, lastX, lastY;
        if (strncmp(line, "release tracks ", 15) == 0) {
            if (!client || ![boot isEqual:[device lastBootedAt]] ||
                ![IndigoGesture releaseContacts:line + 15 client:client touch:touch boot:boot]) return NO;
            puts("released");
            continue;
        }
        if (sscanf(line, "release %lf %lf %lf", &lastBoot, &lastX, &lastY) == 3) {
            if (!client || ![boot isEqual:[device lastBootedAt]] ||
                lastBoot != boot.timeIntervalSince1970 ||
                !(lastX >= 0 && lastX <= 1 && lastY >= 0 && lastY <= 1)) return NO;
            CGPoint last = CGPointMake(lastX, lastY);
            void *up = touch(&last, NULL, 0x32, NSEventTypeLeftMouseUp, CGSizeMake(1, 1), 0);
            if (!up || !sendEvent(client, up, dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC))) return NO;
            puts("released");
            continue;
        }
        Viewport expected;
        double x = 0, y = 0, deadlineMs, endX = 0, endY = 0;
        GestureTiming timing = {0};
        int intervalMs = 0;
        char name[sizeof("DELETE")];
        if (!client || ![boot isEqual:[device lastBootedAt]]) {
            puts("changed");
            continue;
        }
        BOOL gesture = strncmp(line, "gesture ", 8) == 0;
        if (gesture) {
            if (!plan || sscanf(line, "gesture %lf %lf %u %lf", &expected.width, &expected.height,
                                &expected.rotation, &deadlineMs) != 4) return NO;
            if (expected.width != screen.width || expected.height != screen.height ||
                expected.rotation != screen.rotation) {
                puts("changed");
                return NO;
            }
        } else if (key) {
            if (sscanf(line, "key %6s %lf", name, &deadlineMs) != 2) return NO;
        } else {
            if (strncmp(line, "doubletap ", 10) == 0) {
                if (sscanf(line, "doubletap %lf %lf %u %lf %lf %lf %d %d", &expected.width, &expected.height,
                           &expected.rotation, &x, &y, &deadlineMs, &timing.durationMs, &intervalMs) != 8 ||
                    timing.durationMs <= 0 || intervalMs <= 0) return NO;
                endX = x;
                endY = y;
            } else if (strncmp(line, "drag ", 5) == 0) {
                timing.drag = YES;
                if (sscanf(line, "drag %lf %lf %u %lf %lf %lf %d %lf %lf %d %d",
                           &expected.width, &expected.height, &expected.rotation, &x, &y, &deadlineMs,
                           &timing.durationMs, &endX, &endY, &timing.holdMs, &timing.pauseMs) != 11 ||
                    timing.durationMs <= 0 || timing.holdMs < 0 || timing.pauseMs < 0) return NO;
            } else if (sscanf(line, "press %lf %lf %u %lf %lf %lf %d %lf %lf", &expected.width, &expected.height,
                              &expected.rotation, &x, &y, &deadlineMs, &timing.durationMs, &endX, &endY) != 9 ||
                       timing.durationMs <= 0) return NO;
            if (expected.width != screen.width || expected.height != screen.height || expected.rotation != screen.rotation ||
                !(x >= 0 && y >= 0 && x < screen.width && y < screen.height &&
                  endX >= 0 && endY >= 0 && endX < screen.width && endY < screen.height)) {
                puts("changed");
                continue;
            }
        }
        if (timing.drag) {
            CGPoint from = normalizedPoint(screen, x, y);
            CGPoint to = normalizedPoint(screen, endX, endY);
            if (from.x == to.x && from.y == to.y) {
                puts("coincident");
                continue;
            }
        }
        double remaining = deadlineMs / 1000 - NSDate.date.timeIntervalSince1970;
        struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
        if (remaining <= 0 || poll(&input, 1, 0) != 0) {
            puts("expired");
            continue;
        }
        dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(remaining * NSEC_PER_SEC));
        if (gesture) {
            signal(SIGTERM, stopAfterRelease);
            BOOL sent = [plan play:client screen:screen boot:boot deadline:deadline remainingMs:remaining * 1000];
            signal(SIGTERM, SIG_DFL);
            plan = nil;
            if (!sent || stopping) return NO;
            continue;
        }
        if (key) {
            PressResult result = pressKey(client, button, keyboard, name, deadline);
            reportPress(result, 1, 1);
            if (result == PressFailed || stopping) return NO;
            continue;
        }
        CGPoint start = CGPointMake(x, y);
        CGPoint end = CGPointMake(endX, endY);
        int count = intervalMs > 0 ? 2 : 1;
        for (int index = 1; index <= count; ++index) {
            PressResult result = pressGesture(client, touch, boot, screen, start, end,
                                              timing, deadlineMs, deadline, &input);
            reportPress(result, index, count);
            if (result == PressFailed || stopping) return NO;
            if (result == PressInterrupted || index == count) break;
            if (!waitForInterval(&input, intervalMs, deadlineMs)) {
                puts("released");
                break;
            }
            if (!readViewport(device, udid, &probe, &screen)) return NO;
            if (![boot isEqual:[device lastBootedAt]] || expected.width != screen.width ||
                expected.height != screen.height || expected.rotation != screen.rotation) {
                puts("changed");
                break;
            }
            puts("ready");
            char reply[sizeof("continue\n")];
            if (!fgets(reply, sizeof(reply), stdin) || strcmp(reply, "continue\n") != 0 ||
                NSDate.date.timeIntervalSince1970 * 1000 >= deadlineMs || poll(&input, 1, 0) != 0) {
                puts("released");
                break;
            }
        }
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

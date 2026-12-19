// Compile the real gesture path without running CoreSimulator or loading SimulatorKit.
#define main indigoMain
#include "indigo.m"
#undef main

typedef NS_ENUM(NSUInteger, TestCase) {
    ConstructFails,
    SendFails,
    NoAcknowledgement,
    Completes,
};

typedef struct {
    CGPoint point;
    NSUInteger kind;
} Frame;

static TestCase scenario;
static unsigned moves;
static unsigned ups;
static CGPoint lastAcknowledged;
static CGPoint rejectedMove;
static CGPoint releasedAt;

static void *fakeTouch(CGPoint *point, CGPoint *second, unsigned device, NSUInteger kind,
                       CGSize size, unsigned flags) {
    (void)second;
    (void)device;
    (void)size;
    (void)flags;
    if (kind == NSEventTypeLeftMouseDragged && ++moves == 2 && scenario != Completes) {
        rejectedMove = *point;
        if (scenario == ConstructFails) return NULL;
    }
    Frame *frame = malloc(sizeof(*frame));
    *frame = (Frame){*point, kind};
    return frame;
}

@interface FakeHIDClient : NSObject
@end

@implementation FakeHIDClient
- (void)sendWithMessage:(void *)message freeWhenDone:(BOOL)release
        completionQueue:(dispatch_queue_t)queue completion:(void (^)(NSError *))reply {
    (void)queue;
    Frame frame = *(Frame *)message;
    if (release) free(message);
    if (frame.kind == NSEventTypeLeftMouseUp) {
        ++ups;
        releasedAt = frame.point;
    } else if (frame.kind == NSEventTypeLeftMouseDragged && moves == 2 && scenario != Completes) {
        if (scenario == SendFails) reply([NSError errorWithDomain:@"IndigoTest" code:1 userInfo:nil]);
        return;
    } else {
        lastAcknowledged = frame.point;
    }
    reply(nil);
}
@end

static BOOL samePoint(CGPoint first, CGPoint second) {
    return fabs(first.x - second.x) < 1e-12 && fabs(first.y - second.y) < 1e-12;
}

static BOOL checkGesture(TestCase test, const char *name) {
    scenario = test;
    moves = ups = 0;
    lastAcknowledged = rejectedMove = releasedAt = (CGPoint){0};
    NSDate *boot = NSDate.date;
    // A negative fd ignores input while preserving the real frame timer via poll.
    struct pollfd input = {.fd = -1, .events = POLLIN};
    BOOL completed = pressGesture([FakeHIDClient new], fakeTouch, boot,
        (Viewport){1000, 1000, 90}, CGPointMake(100, 200), CGPointMake(600, 800),
        (GestureTiming){.durationMs = 300}, boot.timeIntervalSince1970 * 1000 + 1000,
        dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), &input);
    CGPoint expected = test == Completes ? CGPointMake(0.2, 0.6) : lastAcknowledged;
    BOOL passed = ups == 1 && completed == (test == Completes) && moves >= 2 &&
        (test == Completes || !samePoint(rejectedMove, expected)) && samePoint(releasedAt, expected);
    fprintf(passed ? stdout : stderr, "%s: %s (UP %.6f,%.6f; expected %.6f,%.6f)\n",
            name, passed ? "PASS" : "FAIL", releasedAt.x, releasedAt.y, expected.x, expected.y);
    return passed;
}

int main(void) {
    @autoreleasepool {
        BOOL passed = checkGesture(ConstructFails, "MOVE construction failure");
        passed = checkGesture(SendFails, "MOVE send failure") && passed;
        passed = checkGesture(NoAcknowledgement, "MOVE acknowledgement timeout") && passed;
        passed = checkGesture(Completes, "Completed diagonal gesture") && passed;
        return passed ? 0 : 1;
    }
}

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
    const char *plan = "{\"action\":\"swipe\",\"frames\":["
        "{\"time\":0,\"up\":[],\"segments\":[[0,100,200,300,600,800]]},"
        "{\"time\":300,\"up\":[0],\"segments\":[]}]}";
    SimulatorGesture *gesture = [SimulatorGesture prepare:plan touch:fakeTouch hid:nil];
    BOOL completed = [gesture play:[FakeHIDClient new] screen:(Viewport){1000, 1000, 90}
        boot:boot deadline:dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC) remainingMs:1000
        validate:^const char *{ return NULL; }];
    CGPoint expected = test == Completes ? CGPointMake(0.2, 0.6) : lastAcknowledged;
    BOOL passed = ups == 1 && completed == (test == Completes) && moves >= 2 &&
        (test == Completes || !samePoint(rejectedMove, expected)) && samePoint(releasedAt, expected);
    fprintf(passed ? stdout : stderr, "%s: %s (UP %.6f,%.6f; expected %.6f,%.6f)\n",
            name, passed ? "PASS" : "FAIL", releasedAt.x, releasedAt.y, expected.x, expected.y);
    return passed;
}

int main(void) {
    @autoreleasepool {
        int input[2];
        if (pipe(input) != 0 || dup2(input[0], STDIN_FILENO) < 0) return 1;
        close(input[0]);
        BOOL passed = checkGesture(ConstructFails, "MOVE construction failure");
        passed = checkGesture(SendFails, "MOVE send failure") && passed;
        passed = checkGesture(NoAcknowledgement, "MOVE acknowledgement timeout") && passed;
        passed = checkGesture(Completes, "Completed diagonal gesture") && passed;
        close(input[1]);
        return passed ? 0 : 1;
    }
}

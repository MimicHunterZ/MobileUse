#import "indigo-gesture.h"
#import <malloc/malloc.h>
#import <unistd.h>
extern BOOL delayGestureAck;
extern void reportGestureEvent(const char *, int, int, double);

// Private Indigo records are 4-byte aligned, including the two doubles in the location.
typedef struct {
    uint32_t event, timestamp[2], reserved, index, identity, mask;
    uint32_t location[4], axes[6], inRange, touching, attributes[21];
} Digitizer;

typedef struct {
    uint32_t reserved[6], recordSize, count;
    Digitizer records[];
} TouchMessage;

static BOOL validTemplate(TouchMessage *message, CGPoint first, CGPoint second, BOOL pair, NSUInteger phase) {
    uint32_t count = pair ? 3 : 2;
    if (!message || malloc_size(message) < sizeof(TouchMessage) + count * sizeof(Digitizer) ||
        message->recordSize != sizeof(Digitizer) || message->count != count) return NO;
    for (unsigned i = 0; i < count; ++i) {
        Digitizer *record = &message->records[i];
        CGPoint point = i == 2 ? second : first;
        BOOL down = phase != NSEventTypeLeftMouseUp;
        if (record->event != 11 || (i && record->index != i) || record->identity != i + 1 ||
            record->mask != (phase == NSEventTypeLeftMouseDragged ? 4u : 3u) ||
            record->inRange != down || record->touching != down ||
            memcmp(record->location, &point, sizeof(point)) != 0) return NO;
    }
    return YES;
}

static const double frameMs = 1000.0 / 60;

static BOOL compatible(TouchBuilder build, BOOL pair, BOOL extended) {
    CGPoint first = CGPointMake(0.25, 0.375), second = CGPointMake(0.625, 0.5);
    NSUInteger phases[] = { NSEventTypeLeftMouseDown, NSEventTypeLeftMouseDragged, NSEventTypeLeftMouseUp };
    for (unsigned i = 0; i < 3; ++i) {
        if (phases[i] == NSEventTypeLeftMouseDragged) {
            if (!extended) continue;
            struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
            if (poll(&input, 1, (int)ceil(frameMs)) != 0) return NO;
        }
        TouchMessage *message = build(&first, pair ? &second : NULL, 0x32, phases[i], CGSizeMake(1, 1), 0);
        if (!message) return NO;
        BOOL valid = !extended || validTemplate(message, first, second, pair, phases[i]);
        free(message);
        if (!valid) return NO;
    }
    return YES;
}

@interface GestureContact : NSObject {
@public
    unsigned identifier;
    CGPoint point, from, to;
    double start, end;
}
@end
@implementation GestureContact
@end

static void *touchMessage(TouchBuilder build, NSArray<GestureContact *> *active, BOOL extended,
                          NSUInteger phase, NSIndexSet *departing) {
    NSUInteger count = active.count;
    if (!count) return NULL;
    CGPoint first = active[0]->point, second = count > 1 ? active[1]->point : CGPointMake(0, 0);
    // The pair builder carries its second contact into the next single-touch template.
    // For explicit lifetimes only the aggregate and first digitizer come from SimulatorKit.
    TouchMessage *base = build(&first, !extended && count > 1 ? &second : NULL,
                               0x32, phase, CGSizeMake(1, 1), 0);
    if (!extended) return base;
    if (!validTemplate(base, first, second, NO, phase)) {
        free(base);
        return NULL;
    }
    TouchMessage *message = calloc(1, sizeof(TouchMessage) + (count + 1) * sizeof(Digitizer));
    if (!message) {
        free(base);
        return NULL;
    }
    memcpy(message, base, sizeof(TouchMessage) + sizeof(Digitizer));
    message->count = (uint32_t)count + 1;
    for (NSUInteger i = 0; i < count; ++i) {
        GestureContact *contact = active[i];
        Digitizer *finger = &message->records[i + 1];
        *finger = base->records[1];
        finger->index = contact->identifier + 1;
        finger->identity = finger->index + 1;
        memcpy(finger->location, &contact->point, sizeof(CGPoint));
        // Omitting an ended finger can leave it active in the next gesture on iOS 16.
        if ([departing containsIndex:contact->identifier]) {
            message->records[0].mask = finger->mask = 3;
            finger->inRange = finger->touching = 0;
        }
    }
    free(base);
    return message;
}

static double nowMs(void) {
    return NSProcessInfo.processInfo.systemUptime * 1000;
}

static NSArray *readArray(const char *payload) {
    NSData *data = [NSData dataWithBytes:payload length:strlen(payload)];
    id array = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    return [array isKindOfClass:NSArray.class] ? array : nil;
}

static BOOL releasePoints(id client, TouchBuilder touch, BOOL extended, NSArray *points, dispatch_time_t deadline) {
    if (!points.count || (!extended && points.count > 2)) return NO;
    NSMutableArray *contacts = [NSMutableArray array];
    for (NSArray *record in points) {
        if (record.count != 3) return NO;
        GestureContact *contact = [GestureContact new];
        contact->identifier = [record[0] unsignedIntValue];
        contact->point = CGPointMake([record[1] doubleValue], [record[2] doubleValue]);
        if (!(contact->point.x >= 0 && contact->point.x <= 1 &&
              contact->point.y >= 0 && contact->point.y <= 1)) return NO;
        [contacts addObject:contact];
    }
    void *up = touchMessage(touch, contacts, extended, NSEventTypeLeftMouseUp, nil);
    return up && sendEvent(client, up, deadline) == HIDAcknowledged;
}

@implementation IndigoGesture {
    TouchBuilder _build;
    NSArray<NSDictionary *> *_frames;
    NSMutableArray<GestureContact *> *_active;
    NSArray *_reported;
    BOOL _extended, _started;
    HIDResult _lastEvent;
    id _client;
    double _boot, _expires, _lastSend;
    dispatch_time_t _deadline;
}

+ (instancetype)prepare:(const char *)plan touch:(TouchBuilder)touch {
    unsigned peak;
    int offset;
    if (sscanf(plan, "%u %n", &peak, &offset) != 1 || !peak) return nil;
    NSArray *frames = readArray(plan + offset);
    if (!frames.count) return nil;
    BOOL extended = peak > 2;
    NSMutableIndexSet *ids = [NSMutableIndexSet indexSet];
    for (NSDictionary *frame in frames) {
        NSArray *up = frame[@"up"];
        if (up.count && up.count < ids.count) extended = YES;
        for (NSNumber *key in up) [ids removeIndex:key.unsignedIntegerValue];
        for (NSArray *segment in frame[@"segments"]) [ids addIndex:[segment[0] unsignedIntegerValue]];
    }
    if (ids.count || !compatible(touch, peak > 1, extended) ||
        (extended && !compatible(touch, NO, YES))) return nil;
    IndigoGesture *gesture = [IndigoGesture new];
    gesture->_frames = frames;
    gesture->_extended = extended;
    gesture->_build = touch;
    gesture->_active = [NSMutableArray array];
    return gesture;
}

+ (BOOL)releaseContacts:(const char *)payload client:(id)client touch:(TouchBuilder)touch boot:(NSDate *)boot {
    double lastBoot;
    unsigned extended;
    int offset;
    if (sscanf(payload, "%lf %u %n", &lastBoot, &extended, &offset) != 2 ||
        lastBoot != boot.timeIntervalSince1970 || extended > 1) return NO;
    NSArray *points = readArray(payload + offset);
    return releasePoints(client, touch, extended, points, dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC));
}

- (void)reportContacts {
    if (!_active.count) {
        _reported = nil;
        puts("idle");
        return;
    }
    NSMutableArray *points = [NSMutableArray arrayWithCapacity:_active.count];
    for (GestureContact *contact in _active)
        [points addObject:@[@(contact->identifier), @(contact->point.x), @(contact->point.y)]];
    _reported = points;
    NSData *json = [NSJSONSerialization dataWithJSONObject:_reported options:0 error:NULL];
    printf("contacts tracks %.17g %u %.*s\n", _boot, _extended, (int)json.length, (const char *)json.bytes);
}

- (BOOL)wait:(double)delay {
    struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
    double remaining = _expires - nowMs();
    BOOL interrupted = stopping || remaining <= 0 ||
        poll(&input, 1, (int)ceil(MIN(MAX(0, delay), remaining))) != 0 ||
        stopping || nowMs() >= _expires;
    if (interrupted) _lastEvent = HIDInterrupted;
    return !interrupted;
}

- (BOOL)send:(NSUInteger)phase departing:(NSIndexSet *)up {
    void *message = touchMessage(_build, _active, _extended, phase, up);
    if (!message) {
        _lastEvent = HIDFailed;
        return NO;
    }
    if (![self wait:0]) {
        free(message);
        return NO;
    }
    if (phase == NSEventTypeLeftMouseDown) {
        NSArray *previous = _reported;
        [self reportContacts];
        if (![self wait:0]) {
            _reported = previous;
            free(message);
            return NO;
        }
        _started = YES;
    }
    if (phase == NSEventTypeLeftMouseDragged && _expires - nowMs() < 100 && getenv("CI138_TRACE")) {
        NSString *flag = [@(getenv("CI138_TRACE")) stringByAppendingString:@".delay"];
        delayGestureAck = access(flag.fileSystemRepresentation, F_OK) == 0;
    }
    _lastEvent = sendEvent(_client, message, _deadline);
    if (_lastEvent != HIDAcknowledged)
        reportGestureEvent("move-result", _lastEvent, (int)phase, _expires - nowMs());
    if (_lastEvent != HIDAcknowledged) return NO;
    _lastSend = nowMs();
    if (up.count) {
        NSIndexSet *removed = [_active indexesOfObjectsPassingTest:^BOOL(GestureContact *contact, NSUInteger i, BOOL *stop) {
            (void)i;
            (void)stop;
            return [up containsIndex:contact->identifier];
        }];
        [_active removeObjectsAtIndexes:removed];
    }
    if (phase != NSEventTypeLeftMouseDown) [self reportContacts];
    return YES;
}

- (BOOL)advanceFrom:(double)previous to:(double)target anchor:(double)anchor up:(NSIndexSet *)up
           moveOnly:(BOOL)moveOnly {
    BOOL moving = NO;
    for (GestureContact *c in _active) moving |= !CGPointEqualToPoint(c->from, c->to);
    BOOL partial = up.count && up.count < _active.count;
    while (YES) @autoreleasepool {
        double now = nowMs();
        double remaining = target - previous - (now - anchor);
        double delay = moving && remaining > 2 * frameMs ? frameMs : remaining;
        // SimulatorKit drops closely spaced MOVE constructions, including the first MOVE after DOWN.
        if (moving || partial || moveOnly) delay = MAX(delay, _lastSend + frameMs - now);
        if (![self wait:delay]) return NO;
        double time = MIN(target, previous + (nowMs() - anchor));
        BOOL changed = NO;
        for (GestureContact *c in _active) {
            double fraction = (time - c->start) / (c->end - c->start);
            CGPoint next = time >= c->end ? c->to :
                CGPointMake(c->from.x + (c->to.x - c->from.x) * fraction,
                            c->from.y + (c->to.y - c->from.y) * fraction);
            changed |= !CGPointEqualToPoint(next, c->point);
            c->point = next;
        }
        if (time >= target && partial) return [self send:NSEventTypeLeftMouseDragged departing:up];
        if ((changed || (moveOnly && time >= target)) &&
            ![self send:NSEventTypeLeftMouseDragged departing:nil]) return NO;
        if (time >= target) break;
    }
    return !up.count || [self send:NSEventTypeLeftMouseUp departing:up];
}

- (BOOL)apply:(NSArray *)segments time:(double)time screen:(Viewport)screen {
    BOOL added = NO;
    for (NSArray *segment in segments) {
        unsigned identifier = [segment[0] unsignedIntValue];
        GestureContact *contact = nil;
        for (GestureContact *candidate in _active) {
            if (candidate->identifier == identifier) {
                contact = candidate;
                break;
            }
        }
        if (!contact) {
            contact = [GestureContact new];
            contact->identifier = identifier;
            contact->point = normalizedPoint(screen, [segment[1] doubleValue], [segment[2] doubleValue]);
            [_active addObject:contact];
            added = YES;
        }
        contact->start = time;
        contact->from = contact->point;
        contact->end = [segment[3] doubleValue];
        contact->to = normalizedPoint(screen, [segment[4] doubleValue], [segment[5] doubleValue]);
    }
    return !added || [self send:NSEventTypeLeftMouseDown departing:nil];
}

- (BOOL)play:(id)client screen:(Viewport)screen boot:(NSDate *)boot deadline:(dispatch_time_t)deadline
    remainingMs:(double)remainingMs {
    _client = client;
    _boot = boot.timeIntervalSince1970;
    _deadline = deadline;
    double start = nowMs(), previous = 0, anchor = start;
    _expires = start + remainingMs;
    reportGestureEvent("begin", 0, 0, remainingMs);
    NSUInteger index = 0;
    for (NSDictionary *frame in _frames) @autoreleasepool {
        double time = [frame[@"time"] doubleValue];
        NSMutableIndexSet *up = [NSMutableIndexSet indexSet];
        for (NSNumber *key in frame[@"up"]) [up addIndex:key.unsignedIntegerValue];
        if (![self advanceFrom:previous to:time anchor:anchor up:up moveOnly:[frame[@"moveOnly"] boolValue]] ||
            ![self apply:frame[@"segments"] time:time screen:screen]) {
            if (!_started) {
                if (_lastEvent == HIDInterrupted) puts("expired");
                else puts("unavailable Cannot construct gesture down");
                return NO;
            }
            // The next frame may already have changed _active without reaching the device.
            if (_reported.count) {
                dispatch_time_t cleanup = dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC);
                if (!releasePoints(_client, _build, _extended, _reported, MAX(_deadline, cleanup))) return NO;
            }
            reportRelease(_lastEvent);
            reportGestureEvent("released", _lastEvent, (int)_reported.count, _expires - nowMs());
            return NO;
        }
        anchor = _lastSend;
        printf("frame %lu %.17g\n", (unsigned long)index++, anchor - start);
        previous = time;
    }
    if (_active.count) return NO;
    puts("sent");
    return YES;
}
@end

#import "indigo-gesture.h"
#import <malloc/malloc.h>
#import <unistd.h>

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

static id readJSON(const char *payload) {
    NSData *data = [NSData dataWithBytes:payload length:strlen(payload)];
    return [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
}

static NSArray *restoreContacts(NSArray *points) {
    NSMutableArray *contacts = [NSMutableArray array];
    for (NSArray *record in points) {
        if (record.count != 3) return nil;
        GestureContact *contact = [GestureContact new];
        contact->identifier = [record[0] unsignedIntValue];
        contact->point = CGPointMake([record[1] doubleValue], [record[2] doubleValue]);
        if (!(contact->point.x >= 0 && contact->point.x <= 1 &&
              contact->point.y >= 0 && contact->point.y <= 1)) return nil;
        [contacts addObject:contact];
    }
    return contacts;
}

@implementation SimulatorGesture {
    DTUHID *_hid;
    BOOL _cancel, _doubleTap, _swipe, _drag, _cancelAttempted;
    TouchBuilder _build;
    NSArray<NSDictionary *> *_frames;
    NSMutableArray<GestureContact *> *_active;
    NSArray *_reported;
    BOOL _extended, _started, _tapDown;
    HIDResult _lastResult;
    id _client;
    double _boot, _expires, _lastSend;
    dispatch_time_t _deadline;
}

+ (instancetype)prepare:(const char *)plan touch:(TouchBuilder)touch hid:(DTUHID *)hid {
    NSDictionary *request = readJSON(plan);
    NSArray *frames = request[@"frames"];
    NSString *action = request[@"action"];
    NSUInteger peak = [action isEqual:@"gesture"] ? [request[@"peak"] unsignedIntegerValue] : 1;
    BOOL cancel = [request[@"endAction"] isEqual:@"cancel"];
    if (!frames.count || !peak || (hid ? ![hid supports:peak] : (!touch || cancel))) return nil;
    BOOL extended = peak > 2;
    NSMutableIndexSet *ids = [NSMutableIndexSet indexSet];
    for (NSDictionary *frame in frames) {
        NSArray *up = frame[@"up"];
        if (up.count && up.count < ids.count) extended = YES;
        for (NSNumber *key in up) [ids removeIndex:key.unsignedIntegerValue];
        for (NSArray *segment in frame[@"segments"]) [ids addIndex:[segment[0] unsignedIntegerValue]];
    }
    if (ids.count) return nil;
    if (!hid && (!compatible(touch, peak > 1, extended) || (extended && !compatible(touch, NO, YES)))) return nil;
    SimulatorGesture *gesture = [SimulatorGesture new];
    gesture->_hid = hid;
    gesture->_cancel = cancel;
    gesture->_doubleTap = [action isEqual:@"doubletap"];
    gesture->_swipe = [action isEqual:@"swipe"];
    gesture->_drag = [action isEqual:@"drag"];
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
    NSArray *contacts = restoreContacts(readJSON(payload + offset));
    if (!contacts.count || (!extended && contacts.count > 2)) return NO;
    void *up = touchMessage(touch, contacts, extended, NSEventTypeLeftMouseUp, nil);
    return up && sendEvent(client, up, dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC)) == HIDAcknowledged;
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
    if (_hid) {
        puts("contacts dtuhid");
        return;
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:_reported options:0 error:NULL];
    printf("contacts tracks %.17g %u %.*s\n", _boot, _extended, (int)json.length, (const char *)json.bytes);
}

- (BOOL)wait:(double)delay {
    struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
    double remaining = _expires - nowMs();
    BOOL interrupted = stopping || remaining <= 0 ||
        poll(&input, 1, (int)ceil(MIN(MAX(0, delay), remaining))) != 0 ||
        stopping || nowMs() >= _expires;
    if (interrupted) _lastResult = HIDInterrupted;
    return !interrupted;
}

- (BOOL)send:(NSUInteger)phase departing:(NSIndexSet *)up {
    void *message = _hid ? NULL : touchMessage(_build, _active, _extended, phase, up);
    if (!_hid && !message) {
        _lastResult = HIDFailed;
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
    _cancelAttempted = _cancel && phase == NSEventTypeLeftMouseUp &&
        _active.firstObject->end == [_frames.lastObject[@"time"] doubleValue];
    _lastResult = _hid ? [_hid send:_active departing:up cancel:_cancelAttempted deadline:_deadline]
                       : sendEvent(_client, message, _deadline);
    if (_lastResult != HIDAcknowledged) return NO;
    if (_doubleTap) _tapDown = phase == NSEventTypeLeftMouseDown;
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
        double delay = moving ? MIN(frameMs, remaining) : remaining;
        // SimulatorKit drops closely spaced MOVE constructions, including the first MOVE after DOWN.
        if (!_hid && ((moving && (!_swipe || remaining > frameMs)) || partial || moveOnly))
            delay = MAX(delay, _lastSend + frameMs - now);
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
        if (time >= target && _swipe && !_hid) break;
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

- (BOOL)cleanup {
    if (!_started) {
        puts(_lastResult == HIDInterrupted ? "expired" : "unavailable Cannot construct gesture down");
        return NO;
    }
    // A frame in preparation may have changed positions or added contacts without reaching the device.
    if (_cancelAttempted) {
        puts("unknown");
        return NO;
    }
    if (_reported.count) {
        dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC);
        NSArray *contacts = restoreContacts(_reported);
        HIDResult result;
        if (_hid) {
            result = [_hid send:contacts departing:nil cancel:YES deadline:deadline];
        } else {
            void *up = touchMessage(_build, contacts, _extended, NSEventTypeLeftMouseUp, nil);
            result = up ? sendEvent(_client, up, deadline) : HIDFailed;
        }
        if (result != HIDAcknowledged) {
            puts("unknown");
            return NO;
        }
        // An early Indigo UP completes a confirmed tap. A DTUHID CANCEL does not.
        if (!_hid && _tapDown) puts("idle");
    }
    reportRelease(_lastResult);
    return NO;
}

- (BOOL)play:(id)client screen:(Viewport)screen boot:(NSDate *)boot deadline:(dispatch_time_t)deadline
    remainingMs:(double)remainingMs validate:(const char *(^)(void))validate {
    if (_drag || _swipe) {
        NSArray *first = _frames.firstObject[@"segments"][0];
        NSArray *last = _frames[_frames.count - 2][@"segments"][0];
        CGPoint from = normalizedPoint(screen, [first[1] doubleValue], [first[2] doubleValue]);
        CGPoint to = normalizedPoint(screen, [last[4] doubleValue], [last[5] doubleValue]);
        BOOL same = _hid ? lround(from.x * UINT16_MAX) == lround(to.x * UINT16_MAX) &&
                           lround(from.y * UINT16_MAX) == lround(to.y * UINT16_MAX)
                         : CGPointEqualToPoint(from, to);
        if (same) {
            puts("coincident");
            return NO;
        }
    }
    _client = client;
    _boot = boot.timeIntervalSince1970;
    _deadline = deadline;
    double start = nowMs(), previous = 0, anchor = start;
    _expires = start + remainingMs;
    NSUInteger index = 0;
    for (NSDictionary *frame in _frames) @autoreleasepool {
        double time = [frame[@"time"] doubleValue];
        double priorSend = _lastSend;
        NSMutableIndexSet *up = [NSMutableIndexSet indexSet];
        for (NSNumber *key in frame[@"up"]) [up addIndex:key.unsignedIntegerValue];
        if (![self advanceFrom:previous to:time anchor:anchor up:up moveOnly:[frame[@"moveOnly"] boolValue]])
            return [self cleanup];
        if (!_started || (_doubleTap && index == 2)) {
            const char *failure = validate();
            if (failure) {
                printf("%s%s\n", _started ? "second_" : "", failure);
                return NO;
            }
            if (_started) {
                puts("ready");
                char reply[sizeof("continue\n")];
                if (!fgets(reply, sizeof(reply), stdin) || strcmp(reply, "continue\n") != 0) {
                    puts("released");
                    return NO;
                }
            }
        }
        if (![self apply:frame[@"segments"] time:time screen:screen]) return [self cleanup];
        // A drag hold ends without a MOVE. Its movement starts here, not at DOWN.
        anchor = _lastSend == priorSend ? nowMs() : _lastSend;
        printf("frame %lu %.17g\n", (unsigned long)index++, anchor - start);
        previous = time;
    }
    if (_active.count) return [self cleanup];
    puts("sent");
    return YES;
}
@end

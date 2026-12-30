#import "indigo-gesture.h"
#import <dlfcn.h>
#import <unistd.h>
#import <xpc/xpc.h>

@interface NSObject (UniversalHID)
- (mach_port_t)lookup:(NSString *)name error:(NSError **)error;
@end

static xpc_object_t request(const char *verb, xpc_object_t args) {
    xpc_object_t msg = xpc_dictionary_create_empty();
    xpc_object_t payload = xpc_dictionary_create_empty();
    xpc_dictionary_set_value(payload, verb, args);
    xpc_dictionary_set_bool(msg, "isBarrier", false);
    xpc_dictionary_set_value(msg, "payload", payload);
    return msg;
}

static uint64_t number(xpc_object_t service, const char *key) {
    xpc_object_t value = xpc_dictionary_get_value(service, key);
    if (!value) return 0;
    if (xpc_get_type(value) == XPC_TYPE_UINT64) return xpc_uint64_get_value(value);
    if (xpc_get_type(value) == XPC_TYPE_INT64 && xpc_int64_get_value(value) > 0)
        return (uint64_t)xpc_int64_get_value(value);
    return 0;
}

static uint64_t touchscreen(xpc_connection_t connection) {
    xpc_object_t query = request("connectedServices", xpc_dictionary_create_empty());
    xpc_object_t reply = xpc_connection_send_message_with_reply_sync(connection, query);
    if (xpc_get_type(reply) != XPC_TYPE_DICTIONARY) return 0;
    xpc_object_t services = xpc_dictionary_get_array(reply, "connectedServices");
    if (!services) return 0;
    uint64_t result = 0;
    for (size_t i = 0; i < xpc_array_get_count(services); ++i) {
        xpc_object_t service = xpc_array_get_value(services, i);
        if (xpc_get_type(service) != XPC_TYPE_DICTIONARY ||
            number(service, "PrimaryUsagePage") != 13 || number(service, "PrimaryUsage") != 4) continue;
        if (result) return 0;
        result = number(service, "_ServiceID");
    }
    return result;
}

enum { ReportSlots = 5, ReportBytes = 58 };

static NSData *report(NSArray<GestureContact *> *contacts, NSIndexSet *up, BOOL cancel, uint8_t base) {
    if (!contacts.count || contacts.count > ReportSlots) return nil;
    uint8_t bytes[ReportBytes] = {9, (uint8_t)contacts.count, ReportSlots};
    for (NSUInteger i = 0; i < contacts.count; ++i) {
        GestureContact *finger = contacts[i];
        uint8_t identity = finger->identifier + base;
        uint8_t *slot = bytes + 3 + i * 5;
        slot[0] = identity | (cancel || [up containsIndex:finger->identifier] ? 0 : 0xc0);
        uint16_t x = CFSwapInt16HostToLittle((uint16_t)lround(finger->point.x * UINT16_MAX));
        uint16_t y = CFSwapInt16HostToLittle((uint16_t)lround(finger->point.y * UINT16_MAX));
        memcpy(slot + 1, &x, sizeof(x));
        memcpy(slot + 3, &y, sizeof(y));
        bytes[40 + i] = identity;
        if (cancel) bytes[(454 + i) / 8] |= 1u << ((454 + i) % 8);
    }
    return [NSData dataWithBytes:bytes length:sizeof(bytes)];
}

@interface DTUHID ()
@property (atomic) BOOL disconnected;
@end

@implementation DTUHID {
    xpc_connection_t _connection;
    uint64_t _service;
    NSTask *_counter;
    BOOL _uncertain, _alternate;
}

- (BOOL)startCounter:(NSUUID *)udid error:(NSError **)error {
    NSString *directory = NSProcessInfo.processInfo.arguments.firstObject.stringByDeletingLastPathComponent;
    NSString *path = [directory stringByAppendingPathComponent:@"mobileuse-hid-counter"];
    _counter = [NSTask new];
    _counter.executableURL = [NSURL fileURLWithPath:@"/usr/bin/xcrun"];
    _counter.arguments = @[@"simctl", @"spawn", udid.UUIDString, path];
    _counter.standardInput = [NSPipe pipe];
    _counter.standardOutput = [NSPipe pipe];
    if (![_counter launchAndReturnError:error]) return NO;
    NSPipe *output = _counter.standardOutput;
    char ready;
    return read(output.fileHandleForReading.fileDescriptor, &ready, 1) == 1 && ready == 'R';
}

- (BOOL)check:(char)command deadline:(dispatch_time_t)deadline {
    NSPipe *input = _counter.standardInput;
    NSPipe *output = _counter.standardOutput;
    if (write(input.fileHandleForWriting.fileDescriptor, &command, 1) != 1) return NO;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block BOOL matched;
    dispatch_async(dispatch_get_global_queue(0, 0), ^{
        char answer;
        matched = read(output.fileHandleForReading.fileDescriptor, &answer, 1) == 1 && answer == 'Y';
        dispatch_semaphore_signal(done);
    });
    return dispatch_semaphore_wait(done, deadline) == 0 && matched && !self.disconnected;
}

+ (instancetype)connect:(id)device udid:(NSUUID *)udid error:(NSError **)error {
    xpc_endpoint_t (*endpoint)(mach_port_t, uint64_t, uint64_t) =
        dlsym(RTLD_DEFAULT, "xpc_endpoint_create_mach_port_4sim");
    void (*enable)(xpc_connection_t) = dlsym(RTLD_DEFAULT, "xpc_connection_enable_sim2host_4sim");
    if (!endpoint || !enable || ![device respondsToSelector:@selector(lookup:error:)]) return nil;
    DTUHID *hid = [DTUHID new];
    if (![hid startCounter:udid error:error]) return nil;
    mach_port_t port = [device lookup:@"com.apple.coredevice.feature.remote.universalhidservice" error:error];
    if (!MACH_PORT_VALID(port)) return nil;
    xpc_endpoint_t remote = endpoint(port, 0, 0);
    if (!remote) return nil;
    xpc_connection_t connection = xpc_connection_create_from_endpoint(remote);
    if (!connection) return nil;
    hid->_connection = connection;
    enable(connection);
    __weak DTUHID *weak = hid;
    xpc_connection_set_event_handler(connection, ^(xpc_object_t event) {
        if (xpc_get_type(event) == XPC_TYPE_ERROR) weak.disconnected = YES;
    });
    xpc_connection_resume(connection);
    hid->_service = touchscreen(connection);
    if (!hid->_service || ![hid check:'?' deadline:DISPATCH_TIME_FOREVER]) return nil;
    // Only a fresh, empty connection may reset. A reset during a press can trigger a click.
    xpc_object_t reset = xpc_dictionary_create_empty();
    xpc_dictionary_set_uint64(reset, "_0", hid->_service);
    xpc_connection_send_message(connection, request("resetGestureState", reset));
    if (![hid connectedUntil:DISPATCH_TIME_FOREVER] || ![hid check:'+' deadline:DISPATCH_TIME_FOREVER]) return nil;
    return hid;
}

- (void)dealloc {
    if (_connection) xpc_connection_cancel(_connection);
    NSPipe *input = _counter.standardInput;
    [input.fileHandleForWriting closeFile];
}

- (BOOL)supports:(NSUInteger)peak {
    return peak <= ReportSlots;
}

- (BOOL)connectedUntil:(dispatch_time_t)deadline {
    // Disconnect itself can increment Digitizer. Check the original peer after observing release.
    xpc_object_t barrier = request("connectedServices", xpc_dictionary_create_empty());
    xpc_dictionary_set_bool(barrier, "isBarrier", true);
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block BOOL live;
    xpc_connection_send_message_with_reply(_connection, barrier, dispatch_get_global_queue(0, 0), ^(xpc_object_t reply) {
        live = xpc_get_type(reply) == XPC_TYPE_DICTIONARY && xpc_dictionary_get_count(reply) == 0;
        dispatch_semaphore_signal(done);
    });
    return dispatch_semaphore_wait(done, deadline) == 0 && live && !self.disconnected;
}

- (BOOL)ready {
    return !self.disconnected && [self check:'?' deadline:DISPATCH_TIME_FOREVER];
}

- (HIDResult)send:(NSArray<GestureContact *> *)contacts departing:(NSIndexSet *)up
           cancel:(BOOL)cancel deadline:(dispatch_time_t)deadline {
    NSData *data = report(contacts, up, cancel, _alternate ? 2 + ReportSlots : 2);
    if (!data || self.disconnected) return HIDFailed;
    xpc_object_t args = xpc_dictionary_create_empty();
    xpc_dictionary_set_data(args, "_0", data.bytes, data.length);
    xpc_dictionary_set_uint64(args, "_1", _service);
    xpc_connection_send_message(_connection, request("send", args));
    // One report in flight. A late event after a lost acknowledgement cannot confirm cleanup.
    if (_uncertain) {
        [self connectedUntil:deadline];
        return HIDFailed;
    }
    if ([self check:'+' deadline:deadline] && (!(up.count || cancel) || [self connectedUntil:deadline])) {
        // Reusing a cancelled index immediately suppresses the next contact in UIKit.
        if (cancel) _alternate = !_alternate;
        return HIDAcknowledged;
    }
    _uncertain = YES;
    return self.disconnected ? HIDFailed : HIDInterrupted;
}
@end

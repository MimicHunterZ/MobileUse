#import <Foundation/Foundation.h>
#import <poll.h>
#import <unistd.h>

extern CFTypeRef IOHIDEventSystemClientCreateSimpleClient(CFAllocatorRef);
extern CFTypeRef IOHIDEventSystemClientCopyProperty(CFTypeRef, CFStringRef);

static NSDictionary *screens(CFTypeRef client) {
    NSArray *records = CFBridgingRelease(IOHIDEventSystemClientCopyProperty(client, CFSTR("ServiceRecords")));
    if (![records isKindOfClass:NSArray.class]) return nil;
    NSMutableDictionary *result = [NSMutableDictionary dictionary];
    for (NSDictionary *service in records) {
        if (![service[@"Transport"] isEqual:@"CoreDevice"] || ![service[@"PrimaryUsagePage"] isEqual:@13] ||
            ![service[@"PrimaryUsage"] isEqual:@4]) continue;
        NSNumber *key = service[@"IORegistryEntryID"];
        if (!key) return nil;
        result[key] = service[@"EventTypeCounts"][@"Digitizer"] ?: @0;
    }
    return result;
}

static BOOL observe(CFTypeRef client) {
    // UniversalHID reuses service IDs across connections. Bind the newly registered screen only.
    NSDictionary *existing = screens(client);
    if (!existing || write(STDOUT_FILENO, "R", 1) != 1) return NO;
    NSNumber *screen = nil;
    uint64_t expected = 0;
    char request;
    while (read(STDIN_FILENO, &request, 1) == 1) @autoreleasepool {
        if (request == '+') ++expected;
        else if (request != '?') return NO;
        for (;;) @autoreleasepool {
            NSDictionary *current = screens(client);
            if (!current) return NO;
            if (!screen) {
                for (NSNumber *key in current) {
                    if (existing[key]) continue;
                    if (screen) return NO;
                    screen = key;
                }
            }
            if (screen) {
                NSNumber *count = current[screen];
                if (!count || count.unsignedLongLongValue > expected) return NO;
                if (count.unsignedLongLongValue == expected) break;
                if (request != '+') return NO;
            }
            struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
            if (poll(&input, 1, 1) != 0) return NO;
        }
        if (write(STDOUT_FILENO, "Y", 1) != 1) return NO;
    }
    return YES;
}

int main(void) {
    @autoreleasepool {
        CFTypeRef client = IOHIDEventSystemClientCreateSimpleClient(NULL);
        if (!client) return 1;
        BOOL ok = observe(client);
        CFRelease(client);
        return ok ? 0 : 1;
    }
}

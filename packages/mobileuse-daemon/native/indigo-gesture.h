#import <Foundation/Foundation.h>
#import <AppKit/NSEvent.h>
#import <poll.h>
#import <signal.h>

typedef void *(*TouchBuilder)(CGPoint *, CGPoint *, unsigned, NSUInteger, CGSize, unsigned);
typedef struct { double width, height; unsigned rotation; } Viewport;

extern volatile sig_atomic_t stopping;
CGPoint normalizedPoint(Viewport screen, double x, double y);
typedef enum { HIDAcknowledged, HIDInterrupted, HIDFailed } HIDResult;
HIDResult sendEvent(id client, void *message, dispatch_time_t deadline);
void reportRelease(HIDResult result);

@interface GestureContact : NSObject {
@public
    unsigned identifier;
    CGPoint point, from, to;
    double start, end;
}
@end

@interface DTUHID : NSObject
+ (instancetype)connect:(id)device udid:(NSUUID *)udid error:(NSError **)error;
- (BOOL)ready;
- (BOOL)supports:(NSUInteger)peak;
- (HIDResult)send:(NSArray<GestureContact *> *)contacts departing:(NSIndexSet *)up
           cancel:(BOOL)cancel deadline:(dispatch_time_t)deadline;
@end

@interface SimulatorGesture : NSObject
+ (instancetype)prepare:(const char *)plan touch:(TouchBuilder)touch hid:(DTUHID *)hid;
+ (BOOL)releaseContacts:(const char *)payload client:(id)client touch:(TouchBuilder)touch boot:(NSDate *)boot;
- (BOOL)play:(id)client screen:(Viewport)screen boot:(NSDate *)boot deadline:(dispatch_time_t)deadline
    remainingMs:(double)remainingMs validate:(const char *(^)(void))validate;
@end

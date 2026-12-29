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

@interface IndigoGesture : NSObject
+ (instancetype)prepare:(const char *)plan touch:(TouchBuilder)touch;
+ (BOOL)releaseContacts:(const char *)payload client:(id)client touch:(TouchBuilder)touch boot:(NSDate *)boot;
- (BOOL)play:(id)client screen:(Viewport)screen boot:(NSDate *)boot deadline:(dispatch_time_t)deadline
    remainingMs:(double)remainingMs;
@end

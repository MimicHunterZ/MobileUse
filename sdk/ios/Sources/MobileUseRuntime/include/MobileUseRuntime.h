#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

FOUNDATION_EXPORT NSString *const MobileUseRuntimeVersion;

#if TARGET_OS_IOS && TARGET_OS_SIMULATOR
FOUNDATION_EXPORT NSArray<NSString *> *MobileUseCreationStack(id view);
#endif

#if TARGET_OS_IOS
typedef struct { uint64_t storage[3]; } MobileUseChildIterator;
typedef struct { uint64_t storage[2]; } MobileUseValueIterator;
typedef struct {
    const void *_Nullable address;
    uint8_t flags;
} MobileUseValueRef;

typedef void *_Nullable __attribute__((swiftcall)) (*MobileUseGraphGetter)(void * __attribute__((swift_context)));

static inline void *_Nullable MobileUseGetGraphObject(void *getter, void *instance) {
    return ((MobileUseGraphGetter)getter)(instance);
}
#endif

NS_ASSUME_NONNULL_END

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

FOUNDATION_EXPORT NSString *const MobileUseRuntimeVersion;

#if TARGET_OS_IOS && TARGET_OS_SIMULATOR
FOUNDATION_EXPORT NSArray<NSString *> *MobileUseCreationStack(id view);
#endif

NS_ASSUME_NONNULL_END

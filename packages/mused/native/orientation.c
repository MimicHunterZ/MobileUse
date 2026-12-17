#include <dlfcn.h>
#include <mach/mach.h>
#include <stdio.h>

int main(void) {
    void *services = dlopen("/System/Library/PrivateFrameworks/SpringBoardServices.framework/SpringBoardServices", RTLD_NOW);
    if (!services) return 1;
    mach_port_t (*server)(void) = dlsym(services, "SBSSpringBoardServerPort");
    kern_return_t (*readOrientation)(mach_port_t, int *) = dlsym(services, "SBGetInterfaceOrientation");
    if (!server || !readOrientation) return 1;

    int orientation = 0;
    mach_port_t port = server();
    if (!port || readOrientation(port, &orientation) != KERN_SUCCESS) return 1;
    // SpringBoard and SimScreen use opposite names for the landscape orientations.
    switch (orientation) {
        case 1: puts("1"); break;
        case 2: puts("2"); break;
        case 3: puts("4"); break;
        case 4: puts("3"); break;
        default: return 1;
    }
    return 0;
}

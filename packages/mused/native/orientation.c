#include <dlfcn.h>
#include <mach/mach.h>
#include <unistd.h>

int main(void) {
    void *services = dlopen("/System/Library/PrivateFrameworks/SpringBoardServices.framework/SpringBoardServices", RTLD_NOW);
    if (!services) return 1;
    mach_port_t (*server)(void) = dlsym(services, "SBSSpringBoardServerPort");
    kern_return_t (*readOrientation)(mach_port_t, int *) = dlsym(services, "SBGetInterfaceOrientation");
    if (!server || !readOrientation) return 1;

    char request;
    while (read(STDIN_FILENO, &request, 1) == 1) {
        if (request != '?') return 1;
        int orientation = 0;
        mach_port_t port = server();
        if (!port || readOrientation(port, &orientation) != KERN_SUCCESS) return 1;
        // SpringBoard and SimScreen use opposite names for the landscape orientations.
        if (orientation < 1 || orientation > 4) return 1;
        char value = "01243"[orientation];
        if (write(STDOUT_FILENO, &value, 1) != 1) return 1;
    }
    return 0;
}

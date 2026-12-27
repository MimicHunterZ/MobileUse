#include <node_api.h>

#if __STDC_HOSTED__
#include <poll.h>
#else
// The npm build targets the 64-bit Linux poll ABI without a target libc or sysroot.
struct pollfd {
    int fd;
    short events;
    short revents;
};
extern int poll(struct pollfd *, unsigned long, int);
enum { POLLERR = 0x08, POLLHUP = 0x10 };
#endif

static napi_value check_stdout(napi_env env, napi_callback_info info) {
    (void)info;
    struct pollfd output = {.fd = 1};
    int count = poll(&output, 1, 0);
    if (output.revents & (POLLERR | POLLHUP)) {
        napi_throw_error(env, "EPIPE", "Log pipe closed");
        return NULL;
    }
    if (count != 0) {
        napi_throw_error(env, NULL, "Cannot poll log output");
        return NULL;
    }
    napi_value result;
    if (napi_get_undefined(env, &result) != napi_ok) return NULL;
    return result;
}

NAPI_MODULE_INIT() {
    (void)exports;
    napi_value probe;
    if (napi_create_function(env, "checkStdout", NAPI_AUTO_LENGTH, check_stdout, NULL, &probe) != napi_ok)
        return NULL;
    return probe;
}

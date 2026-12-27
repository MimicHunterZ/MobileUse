#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <termios.h>
#include <unistd.h>
#include <util.h>

// Keep stdout and stderr as independent terminals so Swift flushes interactive output.
static int terminal(int *slave) {
    int master;
    if (openpty(&master, slave, NULL, NULL, NULL) < 0) return -1;
    struct termios settings;
    if (tcgetattr(*slave, &settings) < 0) return -1;
    cfmakeraw(&settings);
    if (tcsetattr(*slave, TCSANOW, &settings) < 0) return -1;
    const char *path = ttyname(*slave);
    if (!path || dprintf(3, "%s\n", path) < 0) return -1;
    return master;
}

static int forward(int source, int destination) {
    char bytes[16384];
    ssize_t count = read(source, bytes, sizeof(bytes));
    if (count < 0 && errno == EINTR) return 1;
    if (count < 0 && errno == EIO) return 0;
    if (count <= 0) return (int)count;
    if (destination < 0) return 1;
    for (ssize_t offset = 0; offset < count;) {
        ssize_t n = write(destination, bytes + offset, (size_t)(count - offset));
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return -1;
        offset += n;
    }
    return 1;
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    int slaves[2];
    struct pollfd inputs[] = {{STDIN_FILENO, POLLIN, 0}, {-1, POLLIN, 0}, {-1, POLLIN, 0}};
    for (int i = 0; i < 2; ++i) {
        inputs[i + 1].fd = terminal(&slaves[i]);
        if (inputs[i + 1].fd < 0) return 1;
    }
    close(3);
    while (inputs[1].fd >= 0 || inputs[2].fd >= 0) {
        if (poll(inputs, 3, -1) < 0) {
            if (errno == EINTR) continue;
            return 1;
        }
        if (inputs[0].revents) {
            char ready;
            ssize_t count = read(STDIN_FILENO, &ready, 1);
            if (count < 0 && errno == EINTR) continue;
            // Hold both slaves until simctl has opened them for the app.
            if (slaves[0] >= 0) {
                close(slaves[0]);
                close(slaves[1]);
                slaves[0] = -1;
            }
            if (count != 1 || ready != '+') {
                // Closing a PTY master underneath a live app turns future writes into EIO.
                inputs[0].fd = -1;
                close(STDIN_FILENO);
                close(STDOUT_FILENO);
                close(STDERR_FILENO);
            }
        }
        for (int i = 1; i <= 2; ++i) {
            if (!inputs[i].revents) continue;
            int result = forward(inputs[i].fd, inputs[0].fd < 0 ? -1 : i);
            if (result < 0 && errno != EPIPE && errno != ECONNRESET) return 1;
            if (result == 0) {
                close(inputs[i].fd);
                inputs[i].fd = -1;
                close(i);
            }
        }
    }
    return 0;
}

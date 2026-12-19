#define main indigoMain
#include "indigo.m"
#undef main

int main(void) {
    reportPress(PressFailed, 1, 2);
    reportPress(PressInterrupted, 1, 2);
    reportPress(PressComplete, 1, 2);
    reportPress(PressInterrupted, 2, 2);
    reportPress(PressComplete, 1, 2);
    reportPress(PressComplete, 2, 2);
    return 0;
}

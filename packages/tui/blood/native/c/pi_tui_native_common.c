#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <io.h>
#else
#include <unistd.h>
#endif

static uint8_t* exit_sequence = 0;
static size_t exit_sequence_length = 0;
static int exit_registered = 0;

static void write_exit_sequence(void) {
    if (!exit_sequence || exit_sequence_length == 0) {
        return;
    }
    const uint8_t* cursor = exit_sequence;
    size_t remaining = exit_sequence_length;
    while (remaining > 0) {
#ifdef _WIN32
        int written = _write(1, cursor, (unsigned int)(remaining > 0x7fffffffu ? 0x7fffffffu : remaining));
#else
        ssize_t written = write(1, cursor, remaining);
#endif
        if (written <= 0) {
            return;
        }
        cursor += (size_t)written;
        remaining -= (size_t)written;
    }
}

int32_t pi_tui_native_set_exit_restore(const uint8_t* data, size_t length) {
    if (!exit_registered) {
        if (atexit(write_exit_sequence) != 0) {
            return -1;
        }
        exit_registered = 1;
    }
    free(exit_sequence);
    exit_sequence = 0;
    exit_sequence_length = 0;
    if (!data || length == 0) {
        return 0;
    }
    uint8_t* copy = (uint8_t*)malloc(length);
    if (!copy) {
        return -1;
    }
    memcpy(copy, data, length);
    exit_sequence = copy;
    exit_sequence_length = length;
    return 0;
}

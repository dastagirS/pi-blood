#include <errno.h>
#include <poll.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <xcb/xcb.h>
#include <xcb/xcbext.h>

#define PI_NATIVE_MAX_CLIPBOARD_BYTES (50u * 1024u * 1024u)
#define PI_NATIVE_CLIPBOARD_TIMEOUT_MS 2000

static const char* const pi_native_text_types[] = {
    "text/plain;charset=utf-8",
    "text/plain;charset=UTF-8",
    "UTF8_STRING",
    "text/plain",
    "STRING",
};

static const char* const pi_native_image_types[] = {
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/bmp",
    "image/tiff",
};

static const char* const pi_native_file_types[] = {
    "text/uri-list",
};

typedef struct {
    uint8_t* data;
    size_t length;
    uint32_t items;
    uint8_t format;
    xcb_atom_t type;
} pi_property_data;

typedef struct {
    xcb_connection_t* connection;
    xcb_window_t window;
    xcb_atom_t clipboard;
    xcb_atom_t property;
    xcb_atom_t targets;
    xcb_atom_t incr;
    int64_t deadline;
} pi_x11_clipboard;

static int64_t pi_monotonic_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static bool pi_append_bytes(pi_property_data* result, const uint8_t* bytes, size_t length) {
    if (length > PI_NATIVE_MAX_CLIPBOARD_BYTES - result->length) {
        return false;
    }
    uint8_t* data = (uint8_t*)realloc(result->data, result->length + length + 1);
    if (!data) {
        return false;
    }
    memcpy(data + result->length, bytes, length);
    result->length += length;
    data[result->length] = 0;
    result->data = data;
    return true;
}

static bool pi_wait_for_input(pi_x11_clipboard* clipboard) {
    for (;;) {
        int64_t remaining = clipboard->deadline - pi_monotonic_ms();
        if (remaining <= 0 || xcb_connection_has_error(clipboard->connection)) {
            return false;
        }
        struct pollfd descriptor = {xcb_get_file_descriptor(clipboard->connection), POLLIN, 0};
        int ready = poll(&descriptor, 1, (int)remaining);
        if (ready >= 0) {
            return ready && (descriptor.revents & POLLIN);
        }
        if (errno != EINTR) {
            return false;
        }
    }
}

static void* pi_wait_for_reply(pi_x11_clipboard* clipboard, unsigned sequence) {
    if (xcb_flush(clipboard->connection) <= 0) {
        return 0;
    }
    while (pi_monotonic_ms() < clipboard->deadline) {
        void* reply = 0;
        xcb_generic_error_t* error = 0;
        if (xcb_poll_for_reply(clipboard->connection, sequence, &reply, &error)) {
            free(error);
            return reply;
        }
        if (!pi_wait_for_input(clipboard)) {
            break;
        }
    }
    xcb_discard_reply(clipboard->connection, sequence);
    return 0;
}

static xcb_generic_event_t* pi_wait_for_event(pi_x11_clipboard* clipboard, uint8_t type) {
    if (xcb_flush(clipboard->connection) <= 0) {
        return 0;
    }
    while (pi_monotonic_ms() < clipboard->deadline) {
        xcb_generic_event_t* event = xcb_poll_for_event(clipboard->connection);
        if (event) {
            if ((event->response_type & 0x7f) == type) {
                return event;
            }
            free(event);
        } else if (!pi_wait_for_input(clipboard)) {
            break;
        }
    }
    return 0;
}

static void* pi_wait_connection_reply(xcb_connection_t* connection, unsigned sequence) {
    pi_x11_clipboard temporary = {0};
    temporary.connection = connection;
    temporary.deadline = pi_monotonic_ms() + 1000;
    return pi_wait_for_reply(&temporary, sequence);
}

static bool pi_read_property(pi_x11_clipboard* clipboard, bool remove, pi_property_data* result) {
    xcb_get_property_cookie_t cookie = xcb_get_property(
        clipboard->connection, remove ? 1 : 0, clipboard->window, clipboard->property,
        XCB_GET_PROPERTY_TYPE_ANY, 0, PI_NATIVE_MAX_CLIPBOARD_BYTES / 4
    );
    xcb_get_property_reply_t* reply = (xcb_get_property_reply_t*)pi_wait_for_reply(clipboard, cookie.sequence);
    if (!reply) {
        return false;
    }
    bool copied = false;
    bool valid_format = reply->format == 8 || reply->format == 16 || reply->format == 32;
    uint64_t length = (uint64_t)reply->value_len * (reply->format / 8);
    if (reply->bytes_after == 0 && reply->type != XCB_NONE && valid_format &&
        length <= PI_NATIVE_MAX_CLIPBOARD_BYTES && length <= (uint64_t)reply->length * 4) {
        result->type = reply->type;
        result->format = reply->format;
        result->items = reply->value_len;
        copied = pi_append_bytes(result, (const uint8_t*)xcb_get_property_value(reply), (size_t)length);
    }
    free(reply);
    return copied;
}

static bool pi_append_property(pi_property_data* result, const pi_property_data* chunk) {
    if ((chunk->format != 8 && chunk->format != 16 && chunk->format != 32) ||
        chunk->type == XCB_NONE ||
        (uint64_t)chunk->items * (chunk->format / 8) != chunk->length ||
        (result->type != XCB_NONE && (result->type != chunk->type || result->format != chunk->format)) ||
        chunk->items > UINT32_MAX - result->items) {
        return false;
    }
    if (!pi_append_bytes(result, chunk->data, chunk->length)) {
        return false;
    }
    result->type = chunk->type;
    result->format = chunk->format;
    result->items += chunk->items;
    return true;
}

static bool pi_request_selection(pi_x11_clipboard* clipboard, xcb_atom_t target, pi_property_data* result) {
    memset(result, 0, sizeof(*result));
    xcb_delete_property(clipboard->connection, clipboard->window, clipboard->property);
    xcb_convert_selection(
        clipboard->connection, clipboard->window, clipboard->clipboard,
        target, clipboard->property, XCB_CURRENT_TIME
    );

    for (;;) {
        xcb_selection_notify_event_t* event = (xcb_selection_notify_event_t*)pi_wait_for_event(clipboard, XCB_SELECTION_NOTIFY);
        if (!event) {
            return false;
        }
        bool matches = event->selection == clipboard->clipboard && event->target == target;
        bool received = event->property != XCB_NONE;
        free(event);
        if (!matches) {
            continue;
        }
        if (!received) {
            return true;
        }
        if (!pi_read_property(clipboard, false, result)) {
            return false;
        }
        break;
    }
    if (result->type != clipboard->incr) {
        return true;
    }

    free(result->data);
    memset(result, 0, sizeof(*result));
    xcb_delete_property(clipboard->connection, clipboard->window, clipboard->property);

    for (;;) {
        xcb_property_notify_event_t* event = (xcb_property_notify_event_t*)pi_wait_for_event(clipboard, XCB_PROPERTY_NOTIFY);
        if (!event) {
            return false;
        }
        bool matches = event->atom == clipboard->property && event->state == XCB_PROPERTY_NEW_VALUE;
        free(event);
        if (!matches) {
            continue;
        }
        pi_property_data chunk = {0};
        if (!pi_read_property(clipboard, true, &chunk)) {
            return false;
        }
        bool appended = pi_append_property(result, &chunk);
        bool finished = chunk.items == 0;
        free(chunk.data);
        if (!appended) {
            return false;
        }
        if (finished) {
            return true;
        }
    }
}

static xcb_atom_t pi_intern_atom(pi_x11_clipboard* clipboard, const char* name) {
    xcb_intern_atom_cookie_t cookie = xcb_intern_atom(clipboard->connection, 0, (uint16_t)strlen(name), name);
    xcb_intern_atom_reply_t* reply = (xcb_intern_atom_reply_t*)pi_wait_for_reply(clipboard, cookie.sequence);
    if (!reply) {
        return XCB_NONE;
    }
    xcb_atom_t atom = reply->atom;
    free(reply);
    return atom;
}

static bool pi_open_clipboard(pi_x11_clipboard* clipboard) {
    memset(clipboard, 0, sizeof(*clipboard));
    clipboard->deadline = pi_monotonic_ms() + PI_NATIVE_CLIPBOARD_TIMEOUT_MS;
    int screen_number = 0;
    clipboard->connection = xcb_connect(0, &screen_number);
    if (!clipboard->connection || xcb_connection_has_error(clipboard->connection)) {
        return false;
    }
    xcb_screen_iterator_t screens = xcb_setup_roots_iterator(xcb_get_setup(clipboard->connection));
    while (screen_number-- > 0 && screens.rem) {
        xcb_screen_next(&screens);
    }
    if (!screens.rem) {
        return false;
    }
    clipboard->window = xcb_generate_id(clipboard->connection);
    uint32_t mask = XCB_EVENT_MASK_PROPERTY_CHANGE;
    xcb_create_window(
        clipboard->connection, XCB_COPY_FROM_PARENT, clipboard->window,
        screens.data->root, 0, 0, 1, 1, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT,
        XCB_COPY_FROM_PARENT, XCB_CW_EVENT_MASK, &mask
    );
    clipboard->clipboard = pi_intern_atom(clipboard, "CLIPBOARD");
    clipboard->property = pi_intern_atom(clipboard, "PI_CLIPBOARD");
    clipboard->targets = pi_intern_atom(clipboard, "TARGETS");
    clipboard->incr = pi_intern_atom(clipboard, "INCR");
    return clipboard->clipboard && clipboard->property && clipboard->targets && clipboard->incr;
}

static void pi_close_clipboard(pi_x11_clipboard* clipboard) {
    if (clipboard->connection) {
        xcb_disconnect(clipboard->connection);
    }
}

static bool pi_preferred_target(pi_x11_clipboard* clipboard, const char* const* types, size_t type_count, xcb_atom_t* target) {
    xcb_atom_t wanted[6];
    for (size_t index = 0; index < type_count; index++) {
        wanted[index] = pi_intern_atom(clipboard, types[index]);
        if (wanted[index] == XCB_NONE) {
            return false;
        }
    }
    pi_property_data targets = {0};
    bool received = pi_request_selection(clipboard, clipboard->targets, &targets);
    bool valid = targets.type == XCB_ATOM_ATOM && targets.format == 32 &&
        targets.items == targets.length / sizeof(xcb_atom_t) && targets.length % sizeof(xcb_atom_t) == 0;
    if (received && valid) {
        xcb_atom_t* offered = (xcb_atom_t*)targets.data;
        for (size_t wanted_index = 0; wanted_index < type_count; wanted_index++) {
            for (uint32_t offered_index = 0; offered_index < targets.items; offered_index++) {
                if (offered[offered_index] == wanted[wanted_index]) {
                    free(targets.data);
                    *target = wanted[wanted_index];
                    return true;
                }
            }
        }
    }
    free(targets.data);
    if (received && type_count == 5 && targets.type == XCB_NONE) {
        *target = pi_intern_atom(clipboard, "UTF8_STRING");
        return *target != XCB_NONE;
    }
    return received && (valid || targets.type == XCB_NONE);
}

static bool pi_read_selection(pi_x11_clipboard* clipboard, const char* const* types, size_t type_count, pi_property_data* result) {
    xcb_atom_t target = XCB_NONE;
    bool received = pi_preferred_target(clipboard, types, type_count, &target) &&
        (target == XCB_NONE || pi_request_selection(clipboard, target, result));
    if (!received) {
        free(result->data);
        memset(result, 0, sizeof(*result));
    }
    return received;
}

static bool pi_text_needs_latin1(pi_x11_clipboard* clipboard, xcb_atom_t type) {
    xcb_atom_t string_atom = pi_intern_atom(clipboard, "STRING");
    return type == XCB_ATOM_STRING || type == string_atom;
}

static uint8_t* pi_latin1_to_utf8(const uint8_t* data, size_t length, size_t* out_length) {
    size_t size = length;
    for (size_t index = 0; index < length; index++) {
        if (data[index] >= 0x80) {
            size++;
        }
    }
    uint8_t* out = (uint8_t*)malloc(size ? size : 1);
    if (!out) {
        return 0;
    }
    size_t at = 0;
    for (size_t index = 0; index < length; index++) {
        uint8_t value = data[index];
        if (value < 0x80) {
            out[at++] = value;
        } else {
            out[at++] = (uint8_t)(0xc0 | (value >> 6));
            out[at++] = (uint8_t)(0x80 | (value & 0x3f));
        }
    }
    *out_length = at;
    return out;
}

static int pi_hex_value(uint8_t value) {
    if (value >= '0' && value <= '9') {
        return value - '0';
    }
    if (value >= 'a' && value <= 'f') {
        return value - 'a' + 10;
    }
    if (value >= 'A' && value <= 'F') {
        return value - 'A' + 10;
    }
    return -1;
}

static bool pi_uri_to_path(const uint8_t* uri, size_t length, uint8_t** out_path, size_t* out_length) {
    const char* prefix = "file://";
    size_t prefix_length = 7;
    if (length < prefix_length || memcmp(uri, prefix, prefix_length) != 0) {
        return false;
    }
    size_t start = prefix_length;
    if (length >= start + 9 && memcmp(uri + start, "localhost", 9) == 0) {
        start += 9;
    }
    if (start >= length || uri[start] != '/') {
        return false;
    }
    uint8_t* path = (uint8_t*)malloc(length - start + 1);
    if (!path) {
        return false;
    }
    size_t at = 0;
    size_t index = start;
    while (index < length) {
        uint8_t value = uri[index];
        if (value == '%' && index + 2 < length) {
            int high = pi_hex_value(uri[index + 1]);
            int low = pi_hex_value(uri[index + 2]);
            if (high >= 0 && low >= 0) {
                value = (uint8_t)((high << 4) | low);
                index += 3;
            } else {
                index++;
            }
        } else {
            index++;
        }
        if (value == 0) {
            free(path);
            return false;
        }
        path[at++] = value;
    }
    path[at] = 0;
    *out_path = path;
    *out_length = at;
    return true;
}

static bool pi_parse_uri_list(const uint8_t* data, size_t length, uint8_t** out_bytes, size_t* out_length) {
    size_t capacity = length + 1;
    uint8_t* paths = (uint8_t*)malloc(capacity);
    if (!paths) {
        return false;
    }
    size_t total = 0;
    size_t index = 0;
    while (index <= length) {
        size_t line_start = index;
        while (index < length && data[index] != '\n' && data[index] != '\r') {
            index++;
        }
        size_t line_end = index;
        while (index < length && (data[index] == '\n' || data[index] == '\r')) {
            index++;
        }
        if (line_end > line_start && data[line_start] != '#') {
            uint8_t* path = 0;
            size_t path_length = 0;
            if (pi_uri_to_path(data + line_start, line_end - line_start, &path, &path_length)) {
                if (total + path_length + 1 > PI_NATIVE_MAX_CLIPBOARD_BYTES) {
                    free(path);
                    free(paths);
                    return false;
                }
                if (total + path_length + 1 > capacity) {
                    capacity = (total + path_length + 1) * 2;
                    uint8_t* grown = (uint8_t*)realloc(paths, capacity);
                    if (!grown) {
                        free(path);
                        free(paths);
                        return false;
                    }
                    paths = grown;
                }
                memcpy(paths + total, path, path_length + 1);
                total += path_length + 1;
            }
            free(path);
        }
        if (index > length || line_start == length) {
            break;
        }
    }
    if (total == 0) {
        free(paths);
        return false;
    }
    *out_bytes = paths;
    *out_length = total;
    return true;
}

static int64_t pi_copy_result(const uint8_t* data, size_t length, uint8_t* out, size_t capacity) {
    if (length == 0) {
        return -2;
    }
    if (length > PI_NATIVE_MAX_CLIPBOARD_BYTES) {
        return -3;
    }
    if (capacity < length || (!out && length > 0)) {
        return (int64_t)length;
    }
    memcpy(out, data, length);
    return (int64_t)length;
}

int64_t pi_tui_native_clipboard_read(int32_t kind, uint8_t* out, size_t capacity) {
    pi_x11_clipboard clipboard;
    if (!pi_open_clipboard(&clipboard)) {
        pi_close_clipboard(&clipboard);
        return -1;
    }
    int64_t result = -3;
    pi_property_data contents = {0};
    if (kind == 0) {
        bool received = pi_read_selection(&clipboard, pi_native_text_types, 5, &contents);
        if (!received) {
            result = -3;
        } else if (!contents.data || contents.length == 0) {
            result = -2;
        } else if (pi_text_needs_latin1(&clipboard, contents.type)) {
            size_t converted_length = 0;
            uint8_t* converted = pi_latin1_to_utf8(contents.data, contents.length, &converted_length);
            result = converted ? pi_copy_result(converted, converted_length, out, capacity) : -3;
            free(converted);
        } else {
            result = pi_copy_result(contents.data, contents.length, out, capacity);
        }
    } else if (kind == 1) {
        bool received = pi_read_selection(&clipboard, pi_native_image_types, 6, &contents);
        if (!received) {
            result = -3;
        } else if (!contents.data || contents.length == 0) {
            result = -2;
        } else {
            result = pi_copy_result(contents.data, contents.length, out, capacity);
        }
    } else if (kind == 2) {
        bool received = pi_read_selection(&clipboard, pi_native_file_types, 1, &contents);
        if (!received) {
            result = -3;
        } else if (!contents.data || contents.length == 0) {
            result = -2;
        } else {
            uint8_t* paths = 0;
            size_t paths_length = 0;
            if (pi_parse_uri_list(contents.data, contents.length, &paths, &paths_length)) {
                result = pi_copy_result(paths, paths_length, out, capacity);
                free(paths);
            } else {
                result = -2;
            }
        }
    } else {
        result = -3;
    }
    free(contents.data);
    pi_close_clipboard(&clipboard);
    return result;
}

int32_t pi_tui_native_clipboard_write_text(const uint8_t* data, size_t length) {
    (void)data;
    (void)length;
    return 1;
}

static const char* pi_modifier_key_name(const uint8_t* name, size_t length, char* buffer, size_t capacity) {
    if (length == 0 || length >= capacity) {
        return 0;
    }
    for (size_t index = 0; index < length; index++) {
        uint8_t value = name[index];
        if (value >= 'A' && value <= 'Z') {
            value = (uint8_t)(value - 'A' + 'a');
        }
        if (value < 0x20 || value > 0x7e) {
            return 0;
        }
        buffer[index] = (char)value;
    }
    buffer[length] = 0;
    return buffer;
}

int32_t pi_tui_native_modifier_pressed(const uint8_t* name, size_t length) {
    char normalized[32];
    const char* key = pi_modifier_key_name(name, length, normalized, sizeof(normalized));
    if (!key) {
        return 0;
    }
    uint32_t symbols[4];
    size_t symbol_count = 0;
    if (strcmp(key, "shift") == 0) {
        symbols[0] = 0xffe1;
        symbols[1] = 0xffe2;
        symbol_count = 2;
    } else if (strcmp(key, "control") == 0) {
        symbols[0] = 0xffe3;
        symbols[1] = 0xffe4;
        symbol_count = 2;
    } else if (strcmp(key, "option") == 0 || strcmp(key, "alt") == 0) {
        symbols[0] = 0xffe9;
        symbols[1] = 0xffea;
        symbols[2] = 0xffe7;
        symbols[3] = 0xffe8;
        symbol_count = 4;
    } else if (strcmp(key, "command") == 0 || strcmp(key, "super") == 0 || strcmp(key, "win") == 0) {
        symbols[0] = 0xffeb;
        symbols[1] = 0xffec;
        symbol_count = 2;
    } else {
        return 0;
    }
    xcb_connection_t* connection = xcb_connect(0, 0);
    if (!connection || xcb_connection_has_error(connection)) {
        if (connection) {
            xcb_disconnect(connection);
        }
        return 0;
    }
    int32_t pressed = 0;
    xcb_get_keyboard_mapping_cookie_t mapping_cookie = xcb_get_keyboard_mapping(connection, 8, 248);
    xcb_get_keyboard_mapping_reply_t* mapping = (xcb_get_keyboard_mapping_reply_t*)pi_wait_connection_reply(connection, mapping_cookie.sequence);
    xcb_query_keymap_reply_t* keymap = 0;
    if (mapping) {
        xcb_query_keymap_cookie_t keymap_cookie = xcb_query_keymap(connection);
        keymap = (xcb_query_keymap_reply_t*)pi_wait_connection_reply(connection, keymap_cookie.sequence);
    }
    if (mapping && keymap) {
        uint8_t per_keycode = mapping->keysyms_per_keycode;
        uint32_t* keysyms = xcb_get_keyboard_mapping_keysyms(mapping);
        uint32_t keysym_count = xcb_get_keyboard_mapping_keysyms_length(mapping) / 4;
        uint32_t keycode_count = per_keycode ? keysym_count / per_keycode : 0;
        for (size_t index = 0; index < symbol_count && !pressed; index++) {
            for (uint32_t offset = 0; offset < keycode_count; offset++) {
                int keycode = 8 + (int)offset;
                if (keycode >= 256) {
                    break;
                }
                bool matches = false;
                for (uint8_t level = 0; level < per_keycode; level++) {
                    uint32_t value = keysyms[offset * per_keycode + level];
                    if (value == symbols[index]) {
                        matches = true;
                        break;
                    }
                }
                if (matches && (keymap->keys[keycode / 8] & (1u << (keycode % 8)))) {
                    pressed = 1;
                    break;
                }
            }
        }
    }
    free(keymap);
    free(mapping);
    xcb_disconnect(connection);
    return pressed;
}

int32_t pi_tui_native_enable_virtual_terminal_input(void) {
    return 0;
}

#include <windows.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifndef BI_ALPHABITFIELDS
#define BI_ALPHABITFIELDS 6
#endif

#define PI_NATIVE_MAX_CLIPBOARD_BYTES ((size_t)67108864)
#define PI_NATIVE_KEY_PRESSED_MASK 0x8000
#define PI_NATIVE_OPEN_CLIPBOARD_ATTEMPTS 10
#define PI_NATIVE_OPEN_CLIPBOARD_RETRY_MS 5
#define PI_NATIVE_BITMAP_FILE_HEADER_SIZE 14

static uint16_t pi_read_u16(const uint8_t* data) {
    return (uint16_t)data[0] | (uint16_t)((uint16_t)data[1] << 8);
}

static uint32_t pi_read_u32(const uint8_t* data) {
    return (uint32_t)data[0] |
        ((uint32_t)data[1] << 8) |
        ((uint32_t)data[2] << 16) |
        ((uint32_t)data[3] << 24);
}

static void pi_write_u32(uint8_t* data, uint32_t value) {
    data[0] = (uint8_t)value;
    data[1] = (uint8_t)(value >> 8);
    data[2] = (uint8_t)(value >> 16);
    data[3] = (uint8_t)(value >> 24);
}

static int64_t pi_copy_result(const uint8_t* data, size_t length, uint8_t* out, size_t capacity) {
    if (length == 0) return -2;
    if (length > PI_NATIVE_MAX_CLIPBOARD_BYTES) return -3;
    if (!data && length > 0) return -3;
    if (!out || capacity < length) return (int64_t)length;
    memcpy(out, data, length);
    return (int64_t)length;
}

static bool pi_utf16_to_utf8(const uint16_t* units, size_t count, uint8_t** out, size_t* out_length) {
    size_t size = 0;
    for (size_t index = 0; index < count; index++) {
        uint32_t code = units[index];
        if (code >= 0xd800 && code <= 0xdbff) {
            if (index + 1 < count && units[index + 1] >= 0xdc00 && units[index + 1] <= 0xdfff) {
                code = 0x10000u + ((code - 0xd800u) << 10) + (units[index + 1] - 0xdc00u);
                index++;
                if (size > PI_NATIVE_MAX_CLIPBOARD_BYTES - 4) return false;
                size += 4;
                continue;
            }
            code = 0xfffd;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            code = 0xfffd;
        }
        size_t added = code < 0x80 ? 1 : (code < 0x800 ? 2 : 3);
        if (size > PI_NATIVE_MAX_CLIPBOARD_BYTES - added) return false;
        size += added;
    }
    uint8_t* data = (uint8_t*)malloc(size > 0 ? size : 1);
    if (!data) return false;
    size_t at = 0;
    for (size_t index = 0; index < count; index++) {
        uint32_t code = units[index];
        if (code >= 0xd800 && code <= 0xdbff) {
            if (index + 1 < count && units[index + 1] >= 0xdc00 && units[index + 1] <= 0xdfff) {
                code = 0x10000u + ((code - 0xd800u) << 10) + (units[index + 1] - 0xdc00u);
                index++;
            } else {
                code = 0xfffd;
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            code = 0xfffd;
        }
        if (code < 0x80) {
            data[at++] = (uint8_t)code;
        } else if (code < 0x800) {
            data[at++] = (uint8_t)(0xc0 | (code >> 6));
            data[at++] = (uint8_t)(0x80 | (code & 0x3f));
        } else if (code < 0x10000) {
            data[at++] = (uint8_t)(0xe0 | (code >> 12));
            data[at++] = (uint8_t)(0x80 | ((code >> 6) & 0x3f));
            data[at++] = (uint8_t)(0x80 | (code & 0x3f));
        } else {
            data[at++] = (uint8_t)(0xf0 | (code >> 18));
            data[at++] = (uint8_t)(0x80 | ((code >> 12) & 0x3f));
            data[at++] = (uint8_t)(0x80 | ((code >> 6) & 0x3f));
            data[at++] = (uint8_t)(0x80 | (code & 0x3f));
        }
    }
    *out = data;
    *out_length = at;
    return true;
}

static bool pi_utf8_to_utf16(const uint8_t* data, size_t length, uint16_t** out, size_t* out_units) {
    if (length > PI_NATIVE_MAX_CLIPBOARD_BYTES) return false;
    size_t units = 0;
    for (size_t index = 0; index < length;) {
        uint8_t first = data[index];
        uint32_t code;
        size_t extra;
        if (first < 0x80) {
            code = first;
            extra = 0;
        } else if (first >= 0xc2 && first <= 0xdf) {
            code = first & 0x1f;
            extra = 1;
        } else if (first >= 0xe0 && first <= 0xef) {
            code = first & 0x0f;
            extra = 2;
        } else if (first >= 0xf0 && first <= 0xf4) {
            code = first & 0x07;
            extra = 3;
        } else {
            return false;
        }
        if (extra > length - 1 - index) return false;
        for (size_t step = 0; step < extra; step++) {
            uint8_t continuation = data[index + 1 + step];
            if ((continuation & 0xc0) != 0x80) return false;
            code = (code << 6) | (continuation & 0x3f);
        }
        if (extra == 2 && code < 0x800) return false;
        if (extra == 3 && code < 0x10000) return false;
        if (code >= 0xd800 && code <= 0xdfff) return false;
        if (code > 0x10ffff) return false;
        index += extra + 1;
        units += code >= 0x10000 ? 2 : 1;
    }
    if (units > (SIZE_MAX / sizeof(uint16_t)) - 1) return false;
    uint16_t* buffer = (uint16_t*)malloc((units + 1) * sizeof(uint16_t));
    if (!buffer) return false;
    size_t at = 0;
    for (size_t index = 0; index < length;) {
        uint8_t first = data[index];
        uint32_t code;
        size_t extra;
        if (first < 0x80) {
            code = first;
            extra = 0;
        } else if (first >= 0xc2 && first <= 0xdf) {
            code = first & 0x1f;
            extra = 1;
        } else if (first >= 0xe0 && first <= 0xef) {
            code = first & 0x0f;
            extra = 2;
        } else {
            code = first & 0x07;
            extra = 3;
        }
        for (size_t step = 0; step < extra; step++) {
            code = (code << 6) | (data[index + 1 + step] & 0x3f);
        }
        index += extra + 1;
        if (code >= 0x10000) {
            code -= 0x10000;
            buffer[at++] = (uint16_t)(0xd800 + (code >> 10));
            buffer[at++] = (uint16_t)(0xdc00 + (code & 0x3ff));
        } else {
            buffer[at++] = (uint16_t)code;
        }
    }
    buffer[at] = 0;
    *out = buffer;
    *out_units = units;
    return true;
}

static bool pi_append_path(
    uint8_t** buffer,
    size_t* length,
    size_t* allocated,
    const uint8_t* path,
    size_t path_length
) {
    if (path_length == 0) return true;
    if (*length >= PI_NATIVE_MAX_CLIPBOARD_BYTES ||
        path_length > PI_NATIVE_MAX_CLIPBOARD_BYTES - 1 - *length) {
        return false;
    }
    size_t required = *length + path_length + 1;
    if (required > *allocated) {
        size_t next = *allocated ? *allocated : 64;
        while (next < required) {
            if (next > PI_NATIVE_MAX_CLIPBOARD_BYTES / 2) {
                next = PI_NATIVE_MAX_CLIPBOARD_BYTES;
                break;
            }
            next *= 2;
        }
        if (next < required) return false;
        uint8_t* grown = (uint8_t*)realloc(*buffer, next);
        if (!grown) return false;
        *buffer = grown;
        *allocated = next;
    }
    memcpy(*buffer + *length, path, path_length);
    (*buffer)[*length + path_length] = 0;
    *length = required;
    return true;
}

static bool pi_ansi_to_utf8(const uint8_t* data, size_t length, uint8_t** out, size_t* out_length) {
    if (length == 0 || length > (size_t)INT_MAX) return false;
    int wide_count = MultiByteToWideChar(CP_ACP, 0, (const char*)data, (int)length, 0, 0);
    if (wide_count <= 0) return false;
    uint16_t* wide = (uint16_t*)malloc((size_t)wide_count * sizeof(uint16_t));
    if (!wide) return false;
    int converted = MultiByteToWideChar(
        CP_ACP, 0, (const char*)data, (int)length, (LPWSTR)wide, wide_count
    );
    bool ok = converted == wide_count &&
        pi_utf16_to_utf8(wide, (size_t)wide_count, out, out_length);
    free(wide);
    return ok;
}

static size_t pi_dib_pixel_offset(const uint8_t* dib, size_t size) {
    if (size < 12) return 0;
    uint32_t header_size = pi_read_u32(dib);
    if (header_size == 12) {
        uint16_t bits_per_pixel = pi_read_u16(dib + 10);
        uint32_t color_count = bits_per_pixel <= 8 ? 1u << bits_per_pixel : 0;
        size_t offset = (size_t)header_size + (size_t)color_count * 3;
        return offset <= size ? offset : 0;
    }
    if (header_size < 40 || header_size > size) return 0;
    uint16_t bits_per_pixel = pi_read_u16(dib + 14);
    uint32_t compression = pi_read_u32(dib + 16);
    uint32_t color_count = pi_read_u32(dib + 32);
    if (!color_count && bits_per_pixel <= 8) color_count = 1u << bits_per_pixel;
    size_t offset = (size_t)header_size + (size_t)color_count * 4;
    if (header_size == 40 && compression == BI_BITFIELDS) offset += 3 * sizeof(uint32_t);
    if (header_size == 40 && compression == BI_ALPHABITFIELDS) offset += 4 * sizeof(uint32_t);
    return offset <= size ? offset : 0;
}

static bool pi_open_clipboard(HWND owner) {
    for (int attempt = 0; attempt < PI_NATIVE_OPEN_CLIPBOARD_ATTEMPTS; attempt++) {
        if (OpenClipboard(owner)) return true;
        Sleep(PI_NATIVE_OPEN_CLIPBOARD_RETRY_MS);
    }
    return false;
}

static int64_t pi_read_clipboard_text(uint8_t* out, size_t capacity) {
    if (!IsClipboardFormatAvailable(CF_UNICODETEXT)) return -2;
    HGLOBAL handle = (HGLOBAL)GetClipboardData(CF_UNICODETEXT);
    if (!handle) return -3;
    const uint16_t* text = (const uint16_t*)GlobalLock(handle);
    if (!text) return -3;
    SIZE_T bytes = GlobalSize(handle);
    int64_t result = -3;
    if (bytes >= sizeof(uint16_t)) {
        size_t capacity_units = (size_t)(bytes / sizeof(uint16_t));
        size_t units = 0;
        while (units < capacity_units && text[units]) units++;
        if (units == 0) {
            result = -2;
        } else {
            uint8_t* utf8 = 0;
            size_t utf8_length = 0;
            if (pi_utf16_to_utf8(text, units, &utf8, &utf8_length)) {
                result = pi_copy_result(utf8, utf8_length, out, capacity);
                free(utf8);
            }
        }
    }
    GlobalUnlock(handle);
    return result;
}

static int64_t pi_read_clipboard_image(uint8_t* out, size_t capacity) {
    UINT png_format = RegisterClipboardFormatW(L"PNG");
    if (!(png_format && IsClipboardFormatAvailable(png_format)) &&
        !IsClipboardFormatAvailable(CF_DIBV5) &&
        !IsClipboardFormatAvailable(CF_DIB)) {
        return -2;
    }
    HGLOBAL handle = png_format && IsClipboardFormatAvailable(png_format)
        ? (HGLOBAL)GetClipboardData(png_format) : 0;
    bool is_png = handle != 0;
    if (!handle && IsClipboardFormatAvailable(CF_DIBV5)) {
        handle = (HGLOBAL)GetClipboardData(CF_DIBV5);
    }
    if (!handle && IsClipboardFormatAvailable(CF_DIB)) {
        handle = (HGLOBAL)GetClipboardData(CF_DIB);
    }
    if (!handle) return -3;
    const uint8_t* source = (const uint8_t*)GlobalLock(handle);
    if (!source) return -3;
    SIZE_T size = GlobalSize(handle);
    int64_t result = -3;
    if (size == 0) {
        result = -2;
    } else if (is_png) {
        result = pi_copy_result(source, (size_t)size, out, capacity);
    } else {
        size_t offset = pi_dib_pixel_offset(source, (size_t)size);
        size_t total = (size_t)size + PI_NATIVE_BITMAP_FILE_HEADER_SIZE;
        if (offset &&
            (size_t)size <= PI_NATIVE_MAX_CLIPBOARD_BYTES - PI_NATIVE_BITMAP_FILE_HEADER_SIZE &&
            size <= UINT32_MAX - PI_NATIVE_BITMAP_FILE_HEADER_SIZE) {
            uint8_t* bitmap = (uint8_t*)malloc(total);
            if (bitmap) {
                memset(bitmap, 0, PI_NATIVE_BITMAP_FILE_HEADER_SIZE);
                bitmap[0] = 'B';
                bitmap[1] = 'M';
                pi_write_u32(bitmap + 2, (uint32_t)total);
                pi_write_u32(bitmap + 10, (uint32_t)(PI_NATIVE_BITMAP_FILE_HEADER_SIZE + offset));
                memcpy(bitmap + PI_NATIVE_BITMAP_FILE_HEADER_SIZE, source, (size_t)size);
                result = pi_copy_result(bitmap, total, out, capacity);
                free(bitmap);
            }
        }
    }
    GlobalUnlock(handle);
    return result;
}

static int64_t pi_read_clipboard_file_paths(uint8_t* out, size_t capacity) {
    if (!IsClipboardFormatAvailable(CF_HDROP)) return -2;
    HGLOBAL handle = (HGLOBAL)GetClipboardData(CF_HDROP);
    if (!handle) return -3;
    const uint8_t* source = (const uint8_t*)GlobalLock(handle);
    if (!source) return -3;
    SIZE_T size = GlobalSize(handle);
    int64_t result = -3;
    if (size >= 20) {
        uint32_t offset = pi_read_u32(source);
        bool is_wide = pi_read_u32(source + 16) != 0;
        if (offset >= 20 && (size_t)offset <= (size_t)size && (!is_wide || offset % sizeof(uint16_t) == 0)) {
            uint8_t* paths = 0;
            size_t total = 0;
            size_t allocated = 0;
            bool ok = true;
            size_t index = (size_t)offset;
            if (is_wide) {
                while (ok && index < (size_t)size) {
                    size_t start = index;
                    bool terminated = false;
                    while ((size_t)size - index >= sizeof(uint16_t)) {
                        if (pi_read_u16(source + index) == 0) {
                            terminated = true;
                            break;
                        }
                        index += sizeof(uint16_t);
                    }
                    if (!terminated) {
                        ok = false;
                        break;
                    }
                    size_t unit_count = (index - start) / sizeof(uint16_t);
                    index += sizeof(uint16_t);
                    if (unit_count == 0) break;
                    uint8_t* utf8 = 0;
                    size_t utf8_length = 0;
                    if (!pi_utf16_to_utf8((const uint16_t*)(source + start), unit_count, &utf8, &utf8_length)) {
                        ok = false;
                        break;
                    }
                    bool appended = pi_append_path(&paths, &total, &allocated, utf8, utf8_length);
                    free(utf8);
                    if (!appended) {
                        ok = false;
                        break;
                    }
                }
            } else {
                while (ok && index < (size_t)size) {
                    size_t start = index;
                    while (index < (size_t)size && source[index] != 0) index++;
                    if (index >= (size_t)size) {
                        ok = false;
                        break;
                    }
                    size_t byte_count = index - start;
                    index++;
                    if (byte_count == 0) break;
                    uint8_t* utf8 = 0;
                    size_t utf8_length = 0;
                    if (!pi_ansi_to_utf8(source + start, byte_count, &utf8, &utf8_length)) {
                        ok = false;
                        break;
                    }
                    bool appended = pi_append_path(&paths, &total, &allocated, utf8, utf8_length);
                    free(utf8);
                    if (!appended) {
                        ok = false;
                        break;
                    }
                }
            }
            if (ok) {
                result = total == 0 ? -2 : pi_copy_result(paths, total, out, capacity);
            } else {
                result = -3;
            }
            free(paths);
        }
    }
    GlobalUnlock(handle);
    return result;
}

int64_t pi_tui_native_clipboard_read(int32_t kind, uint8_t* out, size_t capacity) {
    if (kind < 0 || kind > 2) return -3;
    if (!pi_open_clipboard(0)) return -1;
    int64_t result;
    if (kind == 0) {
        result = pi_read_clipboard_text(out, capacity);
    } else if (kind == 1) {
        result = pi_read_clipboard_image(out, capacity);
    } else {
        result = pi_read_clipboard_file_paths(out, capacity);
    }
    CloseClipboard();
    return result;
}

int32_t pi_tui_native_clipboard_write_text(const uint8_t* data, size_t length) {
    if (!data && length > 0) return -3;
    uint16_t* utf16 = 0;
    size_t units = 0;
    if (!pi_utf8_to_utf16(data, length, &utf16, &units)) return -3;
    HWND owner = CreateWindowExW(
        0, L"STATIC", 0, 0, 0, 0, 0, 0, HWND_MESSAGE, 0, GetModuleHandleW(0), 0
    );
    if (!owner) {
        free(utf16);
        return -3;
    }
    if (!pi_open_clipboard(owner)) {
        DestroyWindow(owner);
        free(utf16);
        return -1;
    }
    size_t bytes = (units + 1) * sizeof(uint16_t);
    HGLOBAL handle = GlobalAlloc(GMEM_MOVEABLE, bytes);
    int32_t result = -3;
    if (handle) {
        void* target = GlobalLock(handle);
        if (target) {
            memcpy(target, utf16, bytes);
            GlobalUnlock(handle);
            if (EmptyClipboard() && SetClipboardData(CF_UNICODETEXT, handle) != 0) {
                result = 0;
                handle = 0;
            }
        }
        if (handle) GlobalFree(handle);
    }
    CloseClipboard();
    DestroyWindow(owner);
    free(utf16);
    return result;
}

static int pi_string_equals(const char* left, const char* right) {
    while (*left && *right && *left == *right) {
        left++;
        right++;
    }
    return *left == 0 && *right == 0;
}

static int pi_key_pressed(int virtual_key) {
    return ((unsigned short)GetAsyncKeyState(virtual_key) & PI_NATIVE_KEY_PRESSED_MASK) != 0;
}

static int pi_modifier_name_pressed(const char* name) {
    if (pi_string_equals(name, "shift")) {
        return pi_key_pressed(VK_SHIFT) || pi_key_pressed(VK_LSHIFT) || pi_key_pressed(VK_RSHIFT);
    }
    if (pi_string_equals(name, "control")) {
        return pi_key_pressed(VK_CONTROL) || pi_key_pressed(VK_LCONTROL) || pi_key_pressed(VK_RCONTROL);
    }
    if (pi_string_equals(name, "option") || pi_string_equals(name, "alt")) {
        return pi_key_pressed(VK_MENU) || pi_key_pressed(VK_LMENU) || pi_key_pressed(VK_RMENU);
    }
    if (pi_string_equals(name, "command") || pi_string_equals(name, "super") || pi_string_equals(name, "win")) {
        return pi_key_pressed(VK_LWIN) || pi_key_pressed(VK_RWIN);
    }
    return 0;
}

int32_t pi_tui_native_modifier_pressed(const uint8_t* name, size_t length) {
    if (!name || length == 0 || length >= 32) return 0;
    char normalized[32];
    for (size_t index = 0; index < length; index++) {
        uint8_t value = name[index];
        if (value >= 'A' && value <= 'Z') value = (uint8_t)(value - 'A' + 'a');
        if (value < 0x20 || value > 0x7e) return 0;
        normalized[index] = (char)value;
    }
    normalized[length] = 0;
    return pi_modifier_name_pressed(normalized) ? 1 : 0;
}

int32_t pi_tui_native_enable_virtual_terminal_input(void) {
    HANDLE handle = GetStdHandle(STD_INPUT_HANDLE);
    DWORD mode = 0;
    BOOL enabled = handle != INVALID_HANDLE_VALUE && handle != 0 &&
        GetConsoleMode(handle, &mode) &&
        SetConsoleMode(handle, mode | ENABLE_VIRTUAL_TERMINAL_INPUT);
    return enabled ? 1 : 0;
}
